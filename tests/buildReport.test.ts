import { describe, expect, test } from "bun:test";
import {
  describeFiles,
  formatBuildReport,
  summarizeBuild,
  type BuildFact,
} from "../src/lib/buildReport";

const facts: BuildFact[] = [
  { label: "Planned", detail: "wrote the plan first", ok: true },
  { label: "Own tests", detail: "3/4 passing", ok: false },
];

describe("formatBuildReport", () => {
  test("renders one line per fact with a status mark", () => {
    const report = formatBuildReport("Bloom Tasks", facts);
    expect(report).toContain("**Bloom Tasks**");
    expect(report).toContain("- ✅ **Planned** — wrote the plan first");
    expect(report).toContain("- ⚠️ **Own tests** — 3/4 passing");
  });

  test("states a partial result instead of claiming success", () => {
    expect(formatBuildReport("X", facts)).toMatch(/⚠️/);
  });

  test("is empty when there is nothing to report", () => {
    expect(formatBuildReport("X", [])).toBe("");
  });
});

describe("summarizeBuild", () => {
  test("is a single line for logs and headers", () => {
    const line = summarizeBuild(facts);
    expect(line).toBe(
      "✓ Planned: wrote the plan first · ! Own tests: 3/4 passing",
    );
    expect(line).not.toContain("\n");
  });
});

describe("describeFiles", () => {
  test("counts files and lines", () => {
    expect(
      describeFiles([
        { path: "index.html", content: "a\nb\nc" },
        { path: "app.js", content: "d\ne" },
      ]),
    ).toBe("2 files · 5 lines");
  });

  test("uses the singular for one file", () => {
    expect(describeFiles([{ path: "index.html", content: "a" }])).toBe(
      "1 file · 1 lines",
    );
  });
});