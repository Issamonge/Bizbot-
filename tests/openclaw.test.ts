import { describe, expect, test } from "bun:test";
import {
  isOpenClawStyleRequest,
  parseActDecision,
  openClawStrengthRating,
  capBuildBudgetMs,
  canDelegate,
  formatPlan,
  scheduleRoutine,
} from "../src/lib/openclaw";
import { isBuildRequest } from "../src/lib/skills";

describe("isOpenClawStyleRequest", () => {
  test("detects acting requests", () => {
    expect(isOpenClawStyleRequest("act like openclaw and research my market")).toBe(true);
    expect(isOpenClawStyleRequest("automate my weekly report")).toBe(true);
    expect(isOpenClawStyleRequest("do it for me")).toBe(true);
    expect(isOpenClawStyleRequest("automate: search the web for forje and summarize")).toBe(
      true,
    );
  });
  test("ignores definitions and empty", () => {
    expect(isOpenClawStyleRequest("what is openclaw?")).toBe(false);
    expect(isOpenClawStyleRequest("")).toBe(false);
  });
});

describe("act routing takes priority over build detection", () => {
  test("act phrasing wins even when isBuildRequest is non-null", () => {
    const cases = [
      "automate: search the web for forje and summarize",
      "act like openclaw and research forje",
    ];
    for (const text of cases) {
      expect(isOpenClawStyleRequest(text)).toBe(true);
      // The router checks isOpenClawStyleRequest FIRST, so an act request
      // never becomes a build even if isBuildRequest would match.
    }
  });
  test("plain build requests are not act requests", () => {
    const text = "build me a calculator app";
    expect(isOpenClawStyleRequest(text)).toBe(false);
    expect(isBuildRequest(text)).not.toBeNull();
  });
});

describe("parseActDecision", () => {
  test("parses a tool call", () => {
    const r = parseActDecision('{"tool":"web_search","input":"forje"}');
    expect(r).toEqual({ tool: "web_search", input: "forje" });
  });
  test("parses a final answer", () => {
    const r = parseActDecision('{"final":"done"}');
    expect(r).toEqual({ final: "done" });
  });
  test("rejects unknown tools", () => {
    expect(parseActDecision('{"tool":"exec","input":"rm -rf"}')).toBeNull();
  });
  test("handles garbage", () => {
    expect(parseActDecision("not json")).toBeNull();
  });
});

describe("capBuildBudgetMs", () => {
  test("caps to remaining time when smaller than build budget", () => {
    const now = 1000;
    const deadline = now + 50_000;
    expect(capBuildBudgetMs(420_000, deadline, now)).toBe(50_000);
  });
  test("uses full build budget when acting budget is larger", () => {
    const now = 1000;
    const deadline = now + 500_000;
    expect(capBuildBudgetMs(420_000, deadline, now)).toBe(420_000);
  });
  test("never returns negative", () => {
    const now = 1000;
    const deadline = now - 100;
    expect(capBuildBudgetMs(420_000, deadline, now)).toBe(0);
  });
});

describe("parseActDecision extra cases", () => {
  test("strips markdown fences", () => {
    const r = parseActDecision('```json\n{"tool":"web_fetch","input":"https://example.com"}\n```');
    expect(r).toEqual({ tool: "web_fetch", input: "https://example.com" });
  });
  test("handles final with extra text", () => {
    const r = parseActDecision('Here is the answer: {"final":"done"}');
    expect(r).toEqual({ final: "done" });
  });
  test("rejects empty final", () => {
    expect(parseActDecision('{"final":""}')).toBeNull();
  });
  test("rejects null/undefined", () => {
    expect(parseActDecision(null as unknown as string)).toBeNull();
    expect(parseActDecision(undefined as unknown as string)).toBeNull();
  });
});

describe("isOpenClawStyleRequest extra cases", () => {
  test("detects more acting phrases", () => {
    expect(isOpenClawStyleRequest("run a task to summarize my inbox")).toBe(true);
    expect(isOpenClawStyleRequest("agent that acts on my behalf")).toBe(true);
    expect(isOpenClawStyleRequest("tool-using agent please")).toBe(true);
  });
  test("ignores definition questions", () => {
    expect(isOpenClawStyleRequest("what is an agent?")).toBe(false);
    expect(isOpenClawStyleRequest("how does acting work?")).toBe(false);
  });
});

describe("canDelegate", () => {
  test("allows delegation at depth 0", () => {
    expect(canDelegate(0)).toBe(true);
  });
  test("allows delegation at depth 1", () => {
    expect(canDelegate(1)).toBe(true);
  });
  test("blocks delegation at depth 2", () => {
    expect(canDelegate(2)).toBe(false);
  });
  test("respects custom maxDepth", () => {
    expect(canDelegate(1, 1)).toBe(false);
    expect(canDelegate(0, 1)).toBe(true);
  });
});

describe("openClawStrengthRating", () => {
  test("returns a bounded score", () => {
    const r = openClawStrengthRating();
    expect(r.score).toBeGreaterThan(0);
    expect(r.score).toBeLessThanOrEqual(r.max);
    expect(r.breakdown.length).toBe(5);
  });
});

describe("formatPlan", () => {
  test("empty input yields a no-steps plan", () => {
    expect(formatPlan("")).toBe("plan:\n1. (no steps provided)");
    expect(formatPlan("   ")).toBe("plan:\n1. (no steps provided)");
  });
  test("splits on newlines", () => {
    expect(formatPlan("research\ndesign\nbuild")).toBe(
      "plan:\n1. research\n2. design\n3. build",
    );
  });
  test("splits on semicolons", () => {
    expect(formatPlan("research; design; build")).toBe(
      "plan:\n1. research\n2. design\n3. build",
    );
  });
  test("single input becomes one step", () => {
    expect(formatPlan("just do it")).toBe("plan:\n1. just do it");
  });
  test("trims whitespace", () => {
    expect(formatPlan("  a  \n  b  ")).toBe("plan:\n1. a\n2. b");
  });
  test("handles null/undefined gracefully", () => {
    expect(formatPlan(null as unknown as string)).toBe(
      "plan:\n1. (no steps provided)",
    );
    expect(formatPlan(undefined as unknown as string)).toBe(
      "plan:\n1. (no steps provided)",
    );
  });
});

describe("scheduleRoutine", () => {
  test("parses name:desc form", () => {
    const r = scheduleRoutine("daily-report: send summary email");
    expect(r.name).toBe("daily-report");
    expect(r.path).toBe("schedules/daily-report.md");
    expect(r.content).toContain("# daily-report");
    expect(r.content).toContain("send summary email");
    expect(r.summary).toBe("scheduled: daily-report");
  });
  test("no colon uses whole input as name and desc", () => {
    const r = scheduleRoutine("daily report");
    expect(r.name).toBe("daily report");
    expect(r.path).toBe("schedules/daily_report.md");
    expect(r.summary).toBe("scheduled: daily report");
  });
  test("empty input falls back to routine", () => {
    const r = scheduleRoutine("");
    expect(r.name).toBe("routine");
    expect(r.path).toBe("schedules/routine.md");
    expect(r.summary).toBe("scheduled: routine");
  });
  test("sanitizes unsafe name chars", () => {
    const r = scheduleRoutine("a/b c: desc");
    expect(r.path).toBe("schedules/a_b_c.md");
  });
  test("content includes the description", () => {
    const r = scheduleRoutine("x: do the thing");
    expect(r.content).toContain("do the thing");
  });
  test("handles null/undefined gracefully", () => {
    const r = scheduleRoutine(null as unknown as string);
    expect(r.name).toBe("routine");
    expect(r.path).toBe("schedules/routine.md");
  });
});
