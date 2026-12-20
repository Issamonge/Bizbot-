import { describe, expect, test } from "bun:test";
import {
  acceptanceViews,
  extractDoneWhen,
  parseCriterionVerdicts,
  unmetCriteria,
  type CriterionVerdict,
} from "../src/lib/acceptance";

const CHUNK = 32_000;

/** A file of `length` chars where every 1000th char encodes its position. */
function largeFile(length: number): string {
  const chars = Array.from({ length }, (_, i) => "x");
  for (let i = 0; i < length; i += 1000) {
    const tag = String(i).padStart(6, "0");
    for (let j = 0; j < tag.length && i + j < length; j++) {
      chars[i + j] = tag[j]!;
    }
  }
  return chars.join("");
}

describe("acceptanceViews", () => {
  test("a small file is checked whole, in one view", () => {
    const html = "<html><body>hi</body></html>";
    expect(acceptanceViews(html)).toEqual([html]);
    expect(acceptanceViews("x".repeat(CHUNK))).toEqual(["x".repeat(CHUNK)]);
  });

  test("a large file is split into views that cover every char", () => {
    const html = largeFile(90_000);
    const views = acceptanceViews(html);
    expect(views.length).toBeGreaterThan(1);
    for (const view of views) expect(view.length).toBeLessThanOrEqual(CHUNK);

    // The middle of the old dropped window is in some view now.
    const middle = html.slice(16_000, 17_000);
    expect(views.some((v) => v.includes(middle))).toBe(true);

    // Walk the file and check each view starts before the previous one ends.
    let covered = views[0]!.length;
    for (let i = 1; i < views.length; i++) {
      const start = html.indexOf(views[i]!);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(start).toBeLessThanOrEqual(covered); // a real overlap, no gap
      covered = Math.max(covered, start + views[i]!.length);
    }
    expect(covered).toBe(html.length);
  });

  test("a very large file stays within the six-view cap", () => {
    const html = largeFile(400_000);
    const views = acceptanceViews(html);
    expect(views.length).toBeLessThanOrEqual(6);
    expect(views[0]).toBe(html.slice(0, CHUNK));
    expect(views[views.length - 1]).toBe(html.slice(-CHUNK));
  });
});

describe("extractDoneWhen", () => {
  test("splits a single inline numbered line into separate criteria", () => {
    const plan = [
      "**Artifact** — Customer records app.",
      "",
      "**Done when** — (1) Add/edit/delete persist across reload; (2) Search filters by name case-insensitively; (3) Empty state shows when no matches; (4) Modal validates required name; (5) All behavior in app.js, styling in styles.css; (6) tests.js covers CRUD + search.",
    ].join("\n");
    expect(extractDoneWhen(plan)).toEqual([
      "Add/edit/delete persist across reload",
      "Search filters by name case-insensitively",
      "Empty state shows when no matches",
      "Modal validates required name",
      "All behavior in app.js, styling in styles.css",
      "tests.js covers CRUD + search.",
    ]);
  });

  test("reads bulleted, numbered and dash-prefixed lines", () => {
    const plan = [
      "**Artifact** — Tip calculator.",
      "**Done when**",
      "- the total updates live",
      "— bad input shows an inline error",
      "1. reset clears the fields",
      "2. split count changes the per-person amount",
      "",
      "**Style** — calm blue.",
    ].join("\n");
    expect(extractDoneWhen(plan)).toEqual([
      "the total updates live",
      "bad input shows an inline error",
      "reset clears the fields",
      "split count changes the per-person amount",
    ]);
  });

  test("returns no criteria when the plan has none", () => {
    expect(extractDoneWhen(null)).toEqual([]);
    expect(extractDoneWhen("**Artifact** — just a page.")).toEqual([]);
  });
});

describe("parseCriterionVerdicts", () => {
  test("reads numbered verdicts and ignores other lines", () => {
    const text = [
      "Here is my check:",
      "1: MET",
      "2: NOT MET — no seeded rows",
      "3: NOT IN THIS PART",
      "9: MET",
    ].join("\n");
    const verdicts = parseCriterionVerdicts(text, 3);
    expect(verdicts.get(1)).toBe("met");
    expect(verdicts.get(2)).toBe("unmet");
    expect(verdicts.get(3)).toBe("unknown");
    expect(verdicts.has(9)).toBe(false);
  });

  test("accepts other number separators and case", () => {
    const verdicts = parseCriterionVerdicts(
      "1) met\n2. Not Met\n3 - nOt In ThIs PaRt",
      3,
    );
    expect(verdicts.get(1)).toBe("met");
    expect(verdicts.get(2)).toBe("unmet");
    expect(verdicts.get(3)).toBe("unknown");
  });

  test("MET wins over a later NOT MET, and unknown never wins", () => {
    const verdicts = parseCriterionVerdicts(
      "1: MET\n1: NOT MET\n2: NOT MET\n2: NOT IN THIS PART",
      2,
    );
    expect(verdicts.get(1)).toBe("met");
    expect(verdicts.get(2)).toBe("unmet");
  });
});

describe("unmetCriteria", () => {
  const criteria = ["shows the total", "seeds three rows", "filters by status"];
  const view = (...verdicts: CriterionVerdict[]) =>
    new Map(verdicts.map((v, i) => [i + 1, v] as const));

  test("a criterion one view found met is never reported", () => {
    // View 1 could not see criterion 1; view 2 found it and said NOT MET.
    // No view saw it delivered, so it is unmet.
    expect(
      unmetCriteria([criteria[0]!], [view("unmet"), view("unmet")]),
    ).toEqual(["Done-when criterion unmet: 1. shows the total"]);
  });

  test("a later MET overrides an earlier NOT MET", () => {
    expect(unmetCriteria([criteria[1]!], [view("unmet"), view("met")])).toEqual(
      [],
    );
  });

  test("a slice that says nothing fails nothing", () => {
    expect(
      unmetCriteria(criteria, [view("unknown", "unknown", "met")]),
    ).toEqual([]);
    expect(unmetCriteria(criteria, [new Map(), view("met")])).toEqual([]);
  });

  test("reports only the criteria every looking view called missing", () => {
    const unmet = unmetCriteria(criteria, [
      view("unmet", "met", "met"),
      view("unknown", "met", "unmet"),
    ]);
    expect(unmet).toEqual(["Done-when criterion unmet: 1. shows the total"]);
  });

  test("all views missing the same criterion reports it once", () => {
    const unmet = unmetCriteria(criteria, [
      view("unmet", "met", "met"),
      view("unmet", "met", "met"),
    ]);
    expect(unmet).toHaveLength(1);
    expect(unmet[0]).toContain("1. shows the total");
  });
});
