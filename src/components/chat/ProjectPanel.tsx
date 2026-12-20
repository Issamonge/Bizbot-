import { Button } from "@/components/ui/button";
import {
  ReportTab,
  TestResults,
  type TestCase,
} from "@/components/chat/Verification";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import {
  Check,
  Code2,
  Download,
  Eye,
  Files,
  FlaskConical,
  ImagePlus,
  Link2,
  ListChecks,
  RefreshCw,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  BRIDGE_CHANNEL,
  parseBridgeRequest,
  type BridgeResponse,
} from "@/lib/dataBridge";
import { forwardBridgeCall } from "@/lib/projectBridge";
import { bundleProject, type ProjectFile } from "@/lib/projectFiles";
import { withSandboxStorage } from "@/lib/sandboxStorage";
import { withErrorReporter } from "@/lib/errorReporter";
import { shareUrl } from "@/lib/share";
import { cn } from "@/lib/utils";

interface ProjectPanelProps {
  project: Doc<"projects"> | null;
  onClose: () => void;
  className?: string;
}

type Project = Doc<"projects">;

/** Files as the frontend sees them (Convex returns plain objects). */
function asFiles(files: Project["files"]): ProjectFile[] {
  return files.map((f) => ({
    path: f.path,
    language: f.language,
    content: f.content,
  }));
}

function errorOf(err: unknown): string {
  return err instanceof Error ? err.message.slice(0, 200) : "request failed";
}

/**
 * The project panel: a multi-file app with a live backend.
 *
 * Two things make this different from the single-file artifact preview:
 *  - every file is readable, because this is real source code; and
 *  - the iframe's data client talks to Forje over a postMessage bridge, so a
 *    record a customer adds is written to Convex through the appData functions,
 *    scoped to the signed-in user. That is what turns a demo into software
 *    with a backend.
 */
export function ProjectPanel({
  project,
  onClose,
  onOpenProject,
  className,
}: ProjectPanelProps & {
  onOpenProject?: (projectId: Id<"projects">) => void;
}) {
  const [view, setView] = useState<"preview" | "code" | "tests" | "report">(
    "preview",
  );
  const [activePath, setActivePath] = useState<string>("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [copied, setCopied] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const convex = useConvex();
  const publish = useMutation(api.projects.publish);
  const saveAsset = useMutation(api.assets.save);
  const removeAsset = useMutation(api.assets.remove);
  const reportRuntimeError = useMutation(api.errors.report);
  const assets = useQuery(api.assets.list, {}) ?? [];
  const runtimeErrors =
    useQuery(
      api.errors.listByProject,
      project ? { projectId: project._id } : "skip",
    ) ?? [];
  const unpublish = useMutation(api.projects.unpublish);
  const putRecord = useMutation(api.appdata.put);
  const removeRecord = useMutation(api.appdata.remove);
  const clearCollection = useMutation(api.appdata.clear);
  const runFunction = useAction(api.appfunctionRunner.run);
  const importFromGithub = useAction(api.projects.importFromGithub);
  const restoreVersion = useMutation(api.projects.restoreVersion);
  const versions = useQuery(
    api.projects.listVersions,
    project ? { chatId: project.chatId, appKey: project.appKey } : "skip",
  );
  const [selectedVersion, setSelectedVersion] = useState<string>("");
  const [importing, setImporting] = useState(false);
  const [importUrl, setImportUrl] = useState("");

  const files = useMemo(
    () => (project ? asFiles(project.files) : []),
    [project],
  );
  const bundle = useMemo(
    () => (project ? bundleProject(files, project.appKey) : null),
    [files, project],
  );
  const activeFile =
    files.find((f) => f.path === activePath) ?? files[0] ?? null;

  const copyShareLink = useCallback(async () => {
    if (!project || publishing) return;
    setPublishing(true);
    try {
      const { shareId } = await publish({ projectId: project._id });
      await navigator.clipboard.writeText(shareUrl(shareId, "p"));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Could not create a share link");
    } finally {
      setPublishing(false);
    }
  }, [project, publish, publishing]);

  // ---- THE BACKEND BRIDGE -------------------------------------------------
  // The artifact runs in an opaque-origin sandbox, so it cannot call Convex
  // itself. It posts a request to this window; we run the authenticated
  // query/mutation and post the result back. Both directions are validated:
  // the message must come from OUR iframe and name THIS project's data store.
  useEffect(() => {
    if (!project) return;
    const appKey = project.appKey;

    const onMessage = (event: MessageEvent): void => {
      const frame = iframeRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      if (event.data && event.data.channel === "forje:error") {
        reportRuntimeError({
          projectId: project._id,
          appKey: project.appKey,
          message: String(event.data.message ?? "Error"),
          stack: event.data.stack ? String(event.data.stack) : undefined,
          url: event.data.url ? String(event.data.url) : undefined,
        }).catch(() => {});
        return;
      }
      const request = parseBridgeRequest(event.data);
      if (!request || request.app !== appKey) return;

      const reply = (response: BridgeResponse): void => {
        frame.contentWindow?.postMessage(
          {
            channel: BRIDGE_CHANNEL,
            source: "forje-host",
            ...response,
            id: request.id,
          },
          "*",
        );
      };
      const fail = (err: unknown): void =>
        reply({ id: request.id, ok: false, error: errorOf(err) });

      switch (request.op) {
        case "list":
          void convex
            .query(api.appdata.list, {
              appKey,
              collection: request.collection,
            })
            .then(
              (rows) => reply({ id: request.id, ok: true, data: rows }),
              fail,
            );
          break;
        case "put":
          if (!request.recordId) {
            reply({ id: request.id, ok: false, error: "missing record id" });
            break;
          }
          void putRecord({
            appKey,
            collection: request.collection,
            recordId: request.recordId,
            value: request.value ?? {},
          }).then(
            () =>
              reply({ id: request.id, ok: true, data: request.value ?? {} }),
            fail,
          );
          break;
        case "del":
          if (!request.recordId) {
            reply({ id: request.id, ok: false, error: "missing record id" });
            break;
          }
          void removeRecord({
            appKey,
            collection: request.collection,
            recordId: request.recordId,
          }).then(() => reply({ id: request.id, ok: true, data: null }), fail);
          break;
        case "clear":
          void clearCollection({
            appKey,
            collection: request.collection,
          }).then(() => reply({ id: request.id, ok: true, data: [] }), fail);
          break;
        case "call":
          void forwardBridgeCall(request, appKey, runFunction).then(
            (result) => reply({ id: request.id, ok: true, data: result }),
            fail,
          );
          break;
      }
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [clearCollection, convex, project, putRecord, removeRecord, runFunction]);

  if (!project) return null;

  const download = (): void => {
    const blob = new Blob([bundle ?? ""], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project.title.replace(/[^\w\d-]+/g, "-").toLowerCase()}.html`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const tabs: Array<{ key: typeof view; label: string; icon: typeof Eye }> = [
    { key: "preview", label: "Preview", icon: Eye },
    { key: "code", label: "Files", icon: Code2 },
    { key: "tests", label: "Tests", icon: FlaskConical },
    { key: "report", label: "Verified", icon: ListChecks },
  ];

  return (
    <div
      className={cn(
        "flex h-full w-full flex-col border-l border-border/60 bg-sidebar",
        className,
      )}
    >
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/15">
            <Files className="size-3.5 text-primary" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold">{project.title}</p>
            <p className="truncate text-[10px] text-muted-foreground">
              v{project.version} · {files.length} files · saved data in{" "}
              {project.appKey}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <div className="flex overflow-hidden rounded-md border border-border/60">
            {tabs.map((tab) => (
              <button
                key={tab.key}
                className={cn(
                  "flex cursor-pointer items-center gap-1 px-2 py-1 text-[11px]",
                  view === tab.key
                    ? "bg-accent text-accent-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onClick={() => setView(tab.key)}
              >
                <tab.icon className="size-3" />
                <span className="hidden sm:inline">{tab.label}</span>
              </button>
            ))}
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 cursor-pointer"
            title={
              copied
                ? "Share link copied"
                : "Copy a public link. Custom domains: one HTTP-actions domain per Convex deployment."
            }
            disabled={publishing}
            onClick={() => void copyShareLink()}
          >
            {copied ? (
              <Check className="size-3.5 text-emerald-500" />
            ) : (
              <Link2 className="size-3.5" />
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 cursor-pointer"
            title="Reload preview"
            onClick={() => setRefreshKey((k) => k + 1)}
          >
            <RefreshCw className="size-3.5" />
          </Button>
          <label
            className="flex size-7 cursor-pointer items-center justify-center rounded-md hover:bg-accent/40"
            title="Upload an image asset"
          >
            <ImagePlus className="size-3.5" />
            <input
              type="file"
              accept="image/*"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file || !project) return;
                try {
                  const dataUrl = await new Promise<string>(
                    (resolve, reject) => {
                      const r = new FileReader();
                      r.onload = () => resolve(String(r.result));
                      r.onerror = () => reject(r.error);
                      r.readAsDataURL(file);
                    },
                  );
                  await saveAsset({
                    projectId: project._id,
                    name: file.name,
                    contentType: file.type || "image/png",
                    size: file.size,
                    dataUrl,
                  });
                  await navigator.clipboard.writeText(dataUrl);
                  toast.success("Asset uploaded; data URL copied");
                } catch {
                  toast.error("Asset upload failed");
                }
              }}
            />
          </label>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 cursor-pointer"
            title="Download the app"
            onClick={download}
          >
            <Download className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 cursor-pointer"
            title="Export project as JSON"
            onClick={() => {
              const blob = new Blob([JSON.stringify(project, null, 2)], {
                type: "application/json",
              });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `${project.title.replace(/[^\w\d-]+/g, "-").toLowerCase()}.json`;
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            <Download className="size-3.5" />
          </Button>
          {importing ? (
            <>
              <input
                className="h-7 w-40 rounded border border-border/60 bg-background px-1 text-xs"
                placeholder="GitHub repo URL"
                value={importUrl}
                onChange={(e) => setImportUrl(e.target.value)}
              />
              <Button
                size="sm"
                variant="secondary"
                className="h-7 px-2 text-xs"
                onClick={async () => {
                  if (!importUrl.trim()) return;
                  try {
                    const projectId = await importFromGithub({
                      chatId: project.chatId,
                      repoUrl: importUrl.trim(),
                    });
                    toast.success("Imported repo");
                    setImportUrl("");
                    setImporting(false);
                    onOpenProject?.(projectId);
                  } catch {
                    toast.error("Import failed");
                  }
                }}
              >
                Go
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  setImportUrl("");
                  setImporting(false);
                }}
              >
                Cancel
              </Button>
            </>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs cursor-pointer"
              title="Import a public GitHub repo"
              onClick={() => setImporting(true)}
            >
              Import
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="size-7 cursor-pointer"
            title="Close"
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>

      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-1.5 text-xs">
        <span className="text-muted-foreground">Version:</span>
        <select
          className="rounded border border-border/60 bg-background px-1 py-0.5 text-xs"
          value={selectedVersion}
          onChange={(e) => setSelectedVersion(e.target.value)}
        >
          <option value="">v{project.version} (current)</option>
          {(versions ?? [])
            .filter((v) => v._id !== project._id)
            .map((v) => (
              <option key={v._id} value={v._id}>
                v{v.version}
              </option>
            ))}
        </select>
        {selectedVersion && (
          <>
            {(() => {
              const src = (versions ?? []).find(
                (v) => v._id === selectedVersion,
              );
              if (!src) return null;
              const srcPaths = new Set(
                src.files.map((f: { path: string }) => f.path),
              );
              let changed = 0;
              let added = 0;
              let removed = 0;
              for (const f of src.files) {
                const cur = project.files.find((x) => x.path === f.path);
                if (!cur) added++;
                else if (cur.content !== f.content) changed++;
              }
              for (const f of project.files) {
                if (!srcPaths.has(f.path)) removed++;
              }
              return (
                <span className="text-muted-foreground">
                  {changed} changed, {added} added, {removed} removed
                </span>
              );
            })()}
            <Button
              size="sm"
              variant="secondary"
              className="h-6 px-2 text-xs"
              onClick={async () => {
                try {
                  await restoreVersion({
                    projectId: project._id,
                    sourceProjectId: selectedVersion as Id<"projects">,
                  });
                  toast.success("Reverted to selected version");
                  setSelectedVersion("");
                } catch {
                  toast.error("Revert failed");
                }
              }}
            >
              Revert
            </Button>
          </>
        )}
      </div>

      {assets.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/60 px-3 py-1.5">
          <span className="text-[10px] text-muted-foreground">Assets:</span>
          {assets.map((a) => (
            <div
              key={a._id}
              className="relative size-8 overflow-hidden rounded border border-border/60"
            >
              <button
                title={`${a.name} — click to copy data URL`}
                className="size-full"
                onClick={() => {
                  navigator.clipboard.writeText(a.dataUrl);
                  toast.success("Asset data URL copied");
                }}
              >
                <img
                  src={a.dataUrl}
                  alt={a.name}
                  className="size-full object-cover"
                />
              </button>
              <button
                title="Delete asset"
                className="absolute -right-1 -top-1 flex size-4 items-center justify-center rounded-full bg-destructive text-[9px] text-destructive-foreground"
                onClick={async () => {
                  try {
                    await removeAsset({ assetId: a._id });
                    toast.success("Asset deleted");
                  } catch {
                    toast.error("Delete failed");
                  }
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {view === "preview" && (
        <iframe
          key={refreshKey}
          ref={iframeRef}
          title={project.title}
          srcDoc={
            bundle
              ? withErrorReporter(withSandboxStorage(bundle), {
                  projectId: project?._id,
                  appKey: project?.appKey,
                })
              : ""
          }
          sandbox="allow-scripts allow-forms allow-modals"
          className="h-full w-full flex-1 bg-white"
        />
      )}

      {view === "code" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border/60 px-2 py-1.5">
            {files.map((file) => (
              <button
                key={file.path}
                onClick={() => setActivePath(file.path)}
                className={cn(
                  "shrink-0 cursor-pointer rounded-md px-2 py-1 font-mono text-[11px]",
                  (activeFile?.path ?? "") === file.path
                    ? "bg-accent text-accent-foreground"
                    : "text-muted-foreground hover:bg-accent/40",
                )}
              >
                {file.path}
              </button>
            ))}
          </div>
          <pre className="flex-1 overflow-auto p-3 text-[11px] leading-relaxed">
            <code className="font-mono text-foreground/90">
              {activeFile?.content ?? ""}
            </code>
          </pre>
        </div>
      )}

      {view === "tests" && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <TestResults
            cases={project.testReport as TestCase[] | undefined}
            emptyNote="This version has no test report yet. Forje writes and runs tests for every app it builds."
          />
        </div>
      )}

      {view === "report" && (
        <ReportTab
          report={project.report}
          contrast={project.contrast}
          runtimeErrors={runtimeErrors}
        />
      )}
    </div>
  );
}
