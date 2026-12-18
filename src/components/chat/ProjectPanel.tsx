import { Button } from "@/components/ui/button";
import {
  BuildReport,
  TestResults,
  type TestCase,
} from "@/components/chat/Verification";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { useMutation, useConvex } from "convex/react";
import {
  Check,
  Code2,
  Download,
  Eye,
  Files,
  FlaskConical,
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
import { bundleProject, type ProjectFile } from "@/lib/projectFiles";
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
export function ProjectPanel({ project, onClose, className }: ProjectPanelProps) {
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
  const putRecord = useMutation(api.appdata.put);
  const removeRecord = useMutation(api.appdata.remove);
  const clearCollection = useMutation(api.appdata.clear);

  const files = useMemo(
    () => (project ? asFiles(project.files) : []),
    [project],
  );
  const bundle = useMemo(
    () => (project ? bundleProject(files, project.appKey) : null),
    [files, project],
  );
  const activeFile = files.find((f) => f.path === activePath) ?? files[0] ?? null;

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
            .then((rows) => reply({ id: request.id, ok: true, data: rows }), fail);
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
            () => reply({ id: request.id, ok: true, data: request.value ?? {} }),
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
      }
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [clearCollection, convex, project, putRecord, removeRecord]);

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
            title={copied ? "Share link copied" : "Copy a public link"}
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
            title="Close"
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>

      {view === "preview" && (
        <iframe
          key={refreshKey}
          ref={iframeRef}
          title={project.title}
          srcDoc={bundle ?? ""}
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
        <div className="min-h-0 flex-1 overflow-y-auto">
          <BuildReport report={project.report} />
        </div>
      )}
    </div>
  );
}