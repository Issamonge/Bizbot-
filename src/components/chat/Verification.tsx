import { Markdown } from "@/components/chat/Markdown";
import { Badge } from "@/components/ui/badge";
import type { ContrastFinding } from "@/lib/artifactAudit";
import { CheckCircle2, XCircle } from "lucide-react";

/**
 * Verification UI shared by the tool panel and the project panel: the results
 * of the tests the agent wrote for itself, and the step-by-step report of what
 * it planned, built, ran and fixed.
 */

export interface TestCase {
  name: string;
  ok: boolean;
  error?: string;
}

export function TestResults({
  cases,
  emptyNote,
}: {
  cases: TestCase[] | undefined;
  emptyNote: string;
}) {
  if (!cases || !cases.length) {
    return (
      <p className="p-4 text-xs leading-relaxed text-muted-foreground">
        {emptyNote}
      </p>
    );
  }
  const passed = cases.filter((c) => c.ok).length;
  const failed = cases.length - passed;
  return (
    <div className="space-y-3 p-4">
      <div className="flex items-center gap-2">
        <Badge variant={failed ? "destructive" : "secondary"}>
          {passed}/{cases.length} passing
        </Badge>
        {failed > 0 && (
          <span className="text-[11px] text-destructive">
            {failed} failing — Forje fixed what it could, the rest are listed
            below.
          </span>
        )}
      </div>
      <ul className="space-y-1.5">
        {cases.map((c, i) => (
          <li
            key={`${c.name}-${i}`}
            className="flex items-start gap-2 rounded-lg border border-border/60 bg-card px-3 py-2"
          >
            {c.ok ? (
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
            ) : (
              <XCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
            )}
            <div className="min-w-0">
              <p className="text-xs font-medium">{c.name}</p>
              {c.error && (
                <p className="mt-0.5 break-words text-[11px] text-muted-foreground">
                  {c.error}
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Visual contrast results: the measured text color drawn on the surface it
 * sits on, so a user can see the ratio instead of reading a number alone.
 */
export function ContrastPreview({
  findings,
}: {
  findings?: ContrastFinding[] | null;
}) {
  if (!findings?.length) return null;
  return (
    <div className="border-t border-border/60 px-4 py-3">
      <p className="text-[11px] font-semibold">Contrast preview</p>
      <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">
        Each box is the text color on the surface it was measured against.
      </p>
      <ul className="mt-2 space-y-2">
        {findings.map((f, i) => (
          <li
            key={`${f.foreground}-${f.background}-${f.ratio}-${i}`}
            className="rounded-lg border border-border/60 p-2"
          >
            <span
              className="inline-flex min-h-8 items-center rounded-md px-2 text-xs font-medium"
              style={{ backgroundColor: f.background, color: f.foreground }}
            >
              Aa — sample text
            </span>
            <span className="ml-2 text-[10px] text-muted-foreground">
              {f.ratio.toFixed(2)}:1 · needs {f.threshold}:1
              {f.large ? " for large text" : ""}
              {f.inherited ? " · inherited background" : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function BuildReport({
  report,
  contrast,
}: {
  report?: string | null;
  contrast?: ContrastFinding[] | null;
}) {
  if (!report) {
    return (
      <>
        <p className="p-4 text-xs leading-relaxed text-muted-foreground">
          No build report for this version yet.
        </p>
        <ContrastPreview findings={contrast} />
      </>
    );
  }
  return (
    <>
      <div className="p-4 text-xs">
        <Markdown content={report} />
      </div>
      <ContrastPreview findings={contrast} />
    </>
  );
}

/** One runtime error reported by a shipped app. */
export interface ReportRuntimeError {
  _id: string;
  reportedAt: number;
  message: string;
}

/**
 * The report ("Verified") tab, shared by the tool panel and the project panel:
 * what the build did, the measured contrast, and any error the shipped app
 * reported while running.
 */
export function ReportTab({
  report,
  contrast,
  runtimeErrors,
}: {
  report?: string | null;
  contrast?: ContrastFinding[] | null;
  runtimeErrors?: ReportRuntimeError[] | null;
}) {
  const errors = runtimeErrors ?? [];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <BuildReport report={report} contrast={contrast} />
      <div className="border-t border-border/60 px-4 py-3">
        <p className="text-[11px] font-semibold text-destructive">
          Runtime errors reported ({errors.length})
        </p>
        {errors.length > 0 ? (
          <ul className="mt-2 space-y-1 text-[10px] text-muted-foreground">
            {errors.slice(0, 10).map((e) => (
              <li key={e._id} className="truncate">
                {new Date(e.reportedAt).toLocaleString()} — {e.message}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-[10px] text-muted-foreground">
            No runtime errors reported.
          </p>
        )}
      </div>
    </div>
  );
}
