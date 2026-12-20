/**
 * Acceptance-check helpers for the "Done when" verification pass.
 *
 * The pass used to read a 16k-char app as "first 9000 chars + last 2500
 * chars", so code in the dropped middle was reported as missing and a working
 * build shipped labelled "NOT clean" with all tests passing. Now small files
 * are checked whole and large ones in evenly spaced overlapping slices. A
 * criterion is unmet only when at least one view looked and did not find it,
 * and no view found the code that delivers it.
 */

const CHUNK = 32_000;
const OVERLAP = 2_000;
const MAX_VIEWS = 6;

/** Views that together cover the WHOLE file. */
export function acceptanceViews(html: string): string[] {
  if (html.length <= CHUNK) return [html];
  const count = Math.min(MAX_VIEWS, Math.ceil(html.length / (CHUNK - OVERLAP)));
  const span = html.length - CHUNK;
  const step = count > 1 ? span / (count - 1) : 0;
  const views: string[] = [];
  for (let i = 0; i < count; i++) {
    const start = Math.round(i * step);
    views.push(html.slice(start, start + CHUNK));
  }
  return views;
}

/**
 * Split one "Done when" line that lists its criteria inline, as plans often
 * do: "— (1) persist across reload; (2) search filters by name". Returns the
 * line unchanged when it holds a single criterion.
 */
function splitInlineCriteria(line: string): string[] {
  const re = /(?:^|[\s;:,])(?:\((\d{1,2})\)|(\d{1,2})[.)])\s+/g;
  const marks: Array<{ bodyStart: number; start: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    const num = Number(m[1] ?? m[2]);
    if (num !== marks.length + 1) continue;
    marks.push({ start: m.index, bodyStart: re.lastIndex });
  }
  if (marks.length < 2) return [line];
  const parts: string[] = [];
  for (let i = 0; i < marks.length; i++) {
    const end = i + 1 < marks.length ? marks[i + 1]!.start : line.length;
    const body = line
      .slice(marks[i]!.bodyStart, end)
      .trim()
      .replace(/[;,]+\s*$/, "")
      .trim();
    if (body) parts.push(body);
  }
  return parts.length ? parts : [line];
}

/**
 * Pull the plan's "Done when" acceptance criteria out of a plan. Plans put
 * them on separate bullet/numbered lines, or in one inline numbered line
 * after a dash. Each criterion must be its own numbered check; a whole
 * compound list treated as one criterion makes the verdict meaningless.
 */
export function extractDoneWhen(plan: string | null): string[] {
  if (!plan) return [];
  const block =
    plan.match(/\*\*Done when\*\*([\s\S]*?)(?=\n\s*\*\*|$)/i)?.[1]?.trim() ??
    "";
  if (!block) return [];
  const items: string[] = [];
  for (const raw of block.split("\n")) {
    const line = raw
      .trim()
      .replace(/^[-*•—–]+\s*/, "")
      .trim();
    if (!line) continue;
    for (const part of splitInlineCriteria(line)) {
      const cleaned = part
        .replace(/^[-*•—–]+\s*/, "")
        .replace(/^\(?\d{1,2}[.)]\s*/, "")
        .trim();
      if (cleaned) items.push(cleaned);
    }
  }
  return items;
}

/** One verdict per criterion from one view of the file. */
export type CriterionVerdict = "met" | "unmet" | "unknown";

/** Reads the numbered verdict lines a view answered with. */
export function parseCriterionVerdicts(
  text: string,
  count: number,
): Map<number, CriterionVerdict> {
  const verdicts = new Map<number, CriterionVerdict>();
  for (const line of text.split("\n")) {
    const m = /^\s*(\d{1,2})\s*[:.)-]\s*(NOT IN THIS PART|NOT MET|MET)\b/i.exec(
      line,
    );
    if (!m) continue;
    const n = Number(m[1]);
    if (!Number.isInteger(n) || n < 1 || n > count) continue;
    const word = m[2]!.toUpperCase();
    const verdict: CriterionVerdict =
      word === "MET" ? "met" : word === "NOT MET" ? "unmet" : "unknown";
    // MET wins over a later "NOT MET" for the same number, and "unknown" never
    // overrides a real verdict.
    const previous = verdicts.get(n);
    if (previous === "met") continue;
    if (previous === "unmet" && verdict === "unknown") continue;
    verdicts.set(n, verdict);
  }
  return verdicts;
}

/**
 * Merges the per-view verdicts. A criterion is unmet only when some view said
 * it is missing and no view said it is met. Views that could not see the
 * criterion ("unknown") never fail it, and a criterion no view answered about
 * is not failed either.
 */
export function unmetCriteria(
  criteria: string[],
  allVerdicts: Array<Map<number, CriterionVerdict>>,
): string[] {
  const unmet: string[] = [];
  criteria.forEach((criterion, index) => {
    const n = index + 1;
    const seen = allVerdicts
      .map((v) => v.get(n))
      .filter((v): v is CriterionVerdict => Boolean(v));
    if (seen.includes("met")) return;
    if (seen.includes("unmet")) {
      unmet.push(`Done-when criterion unmet: ${n}. ${criterion}`);
    }
  });
  return unmet;
}
