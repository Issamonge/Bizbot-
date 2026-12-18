import { Markdown } from "@/components/chat/Markdown";
import { Badge } from "@/components/ui/badge";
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

export function BuildReport({ report }: { report?: string | null }) {
  if (!report) {
    return (
      <p className="p-4 text-xs leading-relaxed text-muted-foreground">
        No build report for this version yet.
      </p>
    );
  }
  return (
    <div className="p-4 text-xs">
      <Markdown content={report} />
    </div>
  );
}