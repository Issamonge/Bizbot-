import { Button } from "@/components/ui/button";
import {
  ReportTab,
  TestResults,
  type TestCase,
} from "@/components/chat/Verification";
import { cn } from "@/lib/utils";
import { shareUrl } from "@/lib/share";
import { withSandboxStorage } from "@/lib/sandboxStorage";
import { withErrorReporter } from "@/lib/errorReporter";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import {
  Check,
  Code2,
  Download,
  ImagePlus,
  Eye,
  FlaskConical,
  Link2,
  ListChecks,
  RefreshCw,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

interface ArtifactPanelProps {
  artifact: Doc<"artifacts"> | null;
  onClose: () => void;
  className?: string;
}

type Artifact = Doc<"artifacts">;

/** Save the artifact as a standalone .html file. */
function downloadHtml(artifact: Artifact) {
  const blob = new Blob([artifact.html], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${artifact.title.replace(/[^\w\d-]+/g, "-").toLowerCase()}.html`;
  a.click();
  URL.revokeObjectURL(url);
}

export function ArtifactPanel({
  artifact,
  onClose,
  className,
}: ArtifactPanelProps) {
  const [view, setView] = useState<"preview" | "code" | "tests" | "report">(
    "preview",
  );
  const [refreshKey, setRefreshKey] = useState(0);
  const [copied, setCopied] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const publish = useMutation(api.artifacts.publish);
  const saveAsset = useMutation(api.assets.save);
  const removeAsset = useMutation(api.assets.remove);
  const reportRuntimeError = useMutation(api.errors.report);
  const assets = useQuery(api.assets.list, {}) ?? [];
  const runtimeErrors =
    useQuery(
      api.errors.listByArtifact,
      artifact ? { artifactId: artifact._id } : "skip",
    ) ?? [];

  const copyShareLink = async () => {
    if (!artifact || publishing) return;
    setPublishing(true);
    try {
      const { shareId } = await publish({ artifactId: artifact._id });
      const url = shareUrl(shareId);
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Could not create a share link");
    } finally {
      setPublishing(false);
    }
  };

  // Sandboxed iframe: scripts run, but no same-origin access, no popups. The
  // storage shim keeps apps that read localStorage at load from dying on the
  // sandbox's SecurityError during that first read.
  const srcDoc = useMemo(
    () =>
      withErrorReporter(withSandboxStorage(artifact?.html ?? ""), {
        artifactId: artifact?._id,
      }),
    [artifact?.html, artifact?._id],
  );

  useEffect(() => {
    if (!artifact) return;
    const handler = (event: MessageEvent) => {
      const data = event.data;
      if (!data || data.channel !== "forje:error") return;
      reportRuntimeError({
        artifactId: artifact._id,
        message: String(data.message ?? "Error"),
        stack: data.stack ? String(data.stack) : undefined,
        url: data.url ? String(data.url) : undefined,
      }).catch(() => {});
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [artifact, reportRuntimeError]);

  if (!artifact) return null;

  const tabs: Array<{ key: typeof view; label: string; icon: typeof Eye }> = [
    { key: "preview", label: "Preview", icon: Eye },
    { key: "code", label: "Code", icon: Code2 },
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
      {/* Panel header */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/15">
            <Eye className="size-3.5 text-primary" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold">{artifact.title}</p>
            <p className="text-[10px] text-muted-foreground">
              v{artifact.version} · built by Forje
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
            onClick={copyShareLink}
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
                if (!file || !artifact) return;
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
            title="Download HTML"
            onClick={() => downloadHtml(artifact)}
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

      {/* Body */}
      {view === "preview" && (
        <iframe
          key={refreshKey}
          title={artifact.title}
          srcDoc={srcDoc}
          sandbox="allow-scripts allow-forms allow-modals"
          className="h-full w-full flex-1 bg-white"
        />
      )}
      {view === "code" && (
        <pre className="flex-1 overflow-auto p-3 text-[11px] leading-relaxed">
          <code className="font-mono text-foreground/90">{artifact.html}</code>
        </pre>
      )}
      {view === "tests" && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <TestResults
            cases={artifact.testReport as TestCase[] | undefined}
            emptyNote="This version has no test report yet. Forje writes tests for the features it builds and runs them before shipping."
          />
          {artifact.tests && (
            <details className="border-t border-border/60 px-4 py-3">
              <summary className="cursor-pointer text-[11px] text-muted-foreground">
                The tests Forje wrote for this build
              </summary>
              <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-background/60 p-2 text-[10px] leading-relaxed">
                <code className="font-mono text-foreground/80">
                  {artifact.tests}
                </code>
              </pre>
            </details>
          )}
        </div>
      )}
      {view === "report" && (
        <ReportTab
          report={artifact.report}
          contrast={artifact.contrast}
          runtimeErrors={runtimeErrors}
        />
      )}
    </div>
  );
}
