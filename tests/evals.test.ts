import { describe, expect, test } from "bun:test";
import { EVAL_TASKS, runEvals, formatEvalReport } from "../src/lib/evals";

describe("eval harness", () => {
  test("fixed task set has at least 30 tasks across all categories", () => {
    expect(EVAL_TASKS.length).toBeGreaterThanOrEqual(30);
    const categories = new Set(EVAL_TASKS.map((t) => t.category));
    for (const cat of [
      "skill_route",
      "intent",
      "parse_act",
      "schedule",
      "file_ops",
      "skill_quality",
      "citations",
      "source_check",
      "research_plan",
    ]) {
      expect(categories.has(cat)).toBe(true);
    }
  });

  test("all fixed tasks pass", async () => {
    const report = await runEvals();
    const failed = report.results.filter((r) => !r.ok);
    expect(failed).toEqual([]);
    expect(report.passedAll).toBe(true);
    expect(report.passRate).toBe(1);
  });

  test("a failing task lowers the score", async () => {
    const report = await runEvals([
      { id: "ok", category: "x", name: "passes", run: () => true },
      { id: "bad", category: "x", name: "fails", run: () => false },
      { id: "boom", category: "y", name: "throws", run: () => { throw new Error("boom"); } },
    ]);
    expect(report.total).toBe(3);
    expect(report.passed).toBe(1);
    expect(report.failed).toBe(2);
    expect(report.passedAll).toBe(false);
    expect(report.byCategory.x).toEqual({ total: 2, passed: 1 });
    expect(report.results.find((r) => r.id === "boom")?.error).toBe("boom");
  });

  test("report shows totals, categories and failures", async () => {
    const text = formatEvalReport(await runEvals());
    expect(text).toContain("# Eval report");
    expect(text).toContain("Pass rate: 100.0%");
    expect(text).toContain("- skill_route:");
    expect(text).toContain("[x] sr-1");
  });
});
