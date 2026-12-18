/**
 * Build reports.
 *
 * An agent that silently ships a file gives the user no way to judge it. After
 * every build Forje shows exactly what it did and what it verified — planned,
 * built, ran, tested, fixed — so "it works" is a claim the user can check
 * instead of take on faith.
 */

export interface BuildFact {
  /** What happened, e.g. "Self-written tests". */
  label: string;
  /** The number that matters, e.g. "6/6 passing". */
  detail: string;
  /** False when the step did not succeed (reported, not hidden). */
  ok: boolean;
}

/**
 * Render the run as a short markdown block. Fails are stated plainly: a build
 * that shipped with failing tests says so instead of claiming success.
 */
export function formatBuildReport(
  title: string,
  facts: BuildFact[],
): string {
  if (!facts.length) return "";
  const lines = facts.map(
    (f) => `- ${f.ok ? "✅" : "⚠️"} **${f.label}** — ${f.detail}`,
  );
  return `**${title}**\n${lines.join("\n")}`;
}

/** One-line summary for storage, log lines and the panel header. */
export function summarizeBuild(facts: BuildFact[]): string {
  return facts.map((f) => `${f.ok ? "✓" : "!"} ${f.label}: ${f.detail}`).join(" · ");
}

/** Count files and total lines, for the "what did you build" line. */
export function describeFiles(
  files: Array<{ path: string; content: string }>,
): string {
  const lines = files.reduce(
    (total, file) => total + file.content.split("\n").length,
    0,
  );
  return `${files.length} file${files.length === 1 ? "" : "s"} · ${lines} lines`;
}