import { describe, expect, test } from "bun:test";
import {
  OPENCLAW_TOOLS,
  isOpenClawStyleRequest,
  parseActDecision,
  parseFileEditInput,
  applyFileEdit,
  searchFileContents,
  openClawStrengthRating,
  capBuildBudgetMs,
  canDelegate,
  formatPlan,
  scheduleRoutine,
  parseActBatch,
  parseIntervalMs,
  formatIntervalMs,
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
    expect(isOpenClawStyleRequest("use Cursor to refactor my codebase")).toBe(true);
    expect(isOpenClawStyleRequest("use Freebuff to build and ship an app")).toBe(true);
    expect(isOpenClawStyleRequest("run this task to update my notes")).toBe(true);
  });
  test("ignores definitions and empty", () => {
    expect(isOpenClawStyleRequest("what is openclaw?")).toBe(false);
    expect(isOpenClawStyleRequest("what is Cursor?")).toBe(false);
    expect(isOpenClawStyleRequest("how does Freebuff work?")).toBe(false);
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
  test("parses new coding-agent file tools", () => {
    expect(parseActDecision('{"tool":"file_list","input":""}')).toEqual({
      tool: "file_list",
      input: "",
    });
    expect(parseActDecision('{"tool":"code_search","input":"createTask"}')).toEqual({
      tool: "code_search",
      input: "createTask",
    });
    expect(
      parseActDecision('{"tool":"file_edit","input":"app.js: old => new"}'),
    ).toEqual({ tool: "file_edit", input: "app.js: old => new" });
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
    expect(r.breakdown.length).toBe(6);
    expect(r.breakdown.some((b) => b.area === "Coding-agent skills")).toBe(true);
  });
  test("exposes coding-agent file tools", () => {
    const ids = OPENCLAW_TOOLS.map((t) => t.id);
    expect(ids).toContain("file_list");
    expect(ids).toContain("code_search");
    expect(ids).toContain("file_edit");
  });
});

describe("file editing and search helpers", () => {
  test("parseFileEditInput parses path, old text and new text", () => {
    expect(parseFileEditInput("app.js: const x = 1 => const x = 2")).toEqual({
      path: "app.js",
      find: "const x = 1",
      replace: "const x = 2",
    });
  });
  test("parseFileEditInput rejects malformed input", () => {
    expect(parseFileEditInput("app.js no colon")).toBeNull();
    expect(parseFileEditInput("app.js: old text only")).toBeNull();
    expect(parseFileEditInput("app.js: => new only")).toBeNull();
    expect(parseFileEditInput("")).toBeNull();
  });
  test("applyFileEdit replaces every exact match", () => {
    const result = applyFileEdit("a + a + b", "a", "x");
    expect(result).toEqual({ ok: true, content: "x + x + b", replaced: 2 });
  });
  test("applyFileEdit reports missing text without changing the file", () => {
    expect(applyFileEdit("abc", "zzz", "x")).toEqual({
      ok: false,
      error: "file_edit: text to find was not found",
    });
    expect(applyFileEdit("abc", "", "x")).toEqual({
      ok: false,
      error: "file_edit needs text to find",
    });
  });
  test("searchFileContents finds matching lines case-insensitively", () => {
    const files = [
      { path: "app.js", content: "const total = 0;\nfunction addItem() { total += 1; }" },
      { path: "styles.css", content: ".total { color: red; }" },
    ];
    expect(searchFileContents(files, "TOTAL")).toEqual([
      { path: "app.js", line: 1, text: "const total = 0;" },
      { path: "app.js", line: 2, text: "function addItem() { total += 1; }" },
      { path: "styles.css", line: 1, text: ".total { color: red; }" },
    ]);
    expect(searchFileContents(files, "missing")).toEqual([]);
    expect(searchFileContents(files, "   ")).toEqual([]);
  });
  test("searchFileContents respects maxHits", () => {
    const files = [{ path: "a.txt", content: "x\nx\nx\nx" }];
    expect(searchFileContents(files, "x", 2).length).toBe(2);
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

describe("parseActBatch", () => {
  test("wraps a single tool call in a one-item batch", () => {
    expect(parseActBatch('{"tool":"web_search","input":"forje"}')).toEqual({
      calls: [{ tool: "web_search", input: "forje" }],
    });
  });
  test("parses several parallel tool calls", () => {
    const raw =
      '{"tools":[{"tool":"web_search","input":"forje"},{"tool":"delegate","input":"research pricing"},{"tool":"code_search","input":"todo"}]}';
    expect(parseActBatch(raw)).toEqual({
      calls: [
        { tool: "web_search", input: "forje" },
        { tool: "delegate", input: "research pricing" },
        { tool: "code_search", input: "todo" },
      ],
    });
  });
  test("caps a parallel batch at four calls", () => {
    const tools = Array.from({ length: 6 }, (_, i) => ({
      tool: "web_search",
      input: `q${i}`,
    }));
    const parsed = parseActBatch(JSON.stringify({ tools }));
    expect(parsed && "calls" in parsed ? parsed.calls.length : 0).toBe(4);
  });
  test("skips unknown tools and rejects an empty batch", () => {
    expect(parseActBatch('{"tools":[{"tool":"exec","input":"rm"}]}')).toBeNull();
    expect(parseActBatch('{"tools":[]}')).toBeNull();
  });
  test("parses a final answer", () => {
    expect(parseActBatch('{"final":"done"}')).toEqual({ final: "done" });
  });
  test("handles garbage", () => {
    expect(parseActBatch("not json")).toBeNull();
    expect(parseActBatch("")).toBeNull();
  });
});

describe("parseIntervalMs", () => {
  test("reads numeric intervals and units", () => {
    expect(parseIntervalMs("every 15 minutes: check stock")).toBe(15 * 60_000);
    expect(parseIntervalMs("every 2 hours")).toBe(2 * 3_600_000);
    expect(parseIntervalMs("every 7 days")).toBe(7 * 86_400_000);
  });
  test("reads word intervals", () => {
    expect(parseIntervalMs("hourly report")).toBe(3_600_000);
    expect(parseIntervalMs("daily summary")).toBe(86_400_000);
    expect(parseIntervalMs("weekly digest")).toBe(604_800_000);
  });
  test("defaults to daily and never goes below one minute", () => {
    expect(parseIntervalMs("check the news")).toBe(86_400_000);
    expect(parseIntervalMs("every 0 minutes")).toBe(60_000);
  });
  test("formats intervals for the user", () => {
    expect(formatIntervalMs(86_400_000)).toBe("daily");
    expect(formatIntervalMs(3_600_000)).toBe("hourly");
    expect(formatIntervalMs(15 * 60_000)).toBe("every 15 minutes");
  });
});
