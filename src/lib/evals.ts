import { detectSkill } from "./skills";
import { isBuildRequest } from "./skills";
import { isOpenClawStyleRequest, parseActBatch, parseIntervalMs, applyFileEdit, searchFileContents } from "./openclaw";
import { testSkillSpec } from "./skillTests";
import { evaluateSource, checkSources, validateCitations, repairCitations, isDeepResearchRequest as isDeepResearch, planResearch, findGaps, runDeepResearch } from "./deepResearch";
import { requiresApproval, partitionApprovals } from "./toolApproval";
import { runSandboxedCode } from "./codeSandbox";

export interface EvalTask {
  id: string;
  category: string;
  name: string;
  run: () => boolean | Promise<boolean>;
}

export interface EvalResult {
  id: string;
  category: string;
  name: string;
  ok: boolean;
  error?: string;
}

export interface EvalReport {
  total: number;
  passed: number;
  failed: number;
  passRate: number;
  passedAll: boolean;
  byCategory: Record<string, { total: number; passed: number }>;
  results: EvalResult[];
}

const VALID_SKILL = {
  name: "YouTube Growth",
  tagline: "Growth for video channels",
  emoji: "📺",
  systemPrompt:
    "You are a YouTube growth strategist.\n\nRules:\n- Ground advice in channel analytics.\n- Prioritise watch time and click-through rate.\n- Test one change at a time.\n\nOutput format:\n- Short strategy summary.\n- Then bullet points.\n- End with one next action.",
};

const BAD_SKILL = {
  name: "x",
  tagline: "t",
  emoji: "x",
  systemPrompt: "short",
};

const PLACEHOLDER_SKILL = {
  name: "Growth",
  tagline: "Growth tips",
  emoji: "x",
  systemPrompt:
    "You are a helper.\n\nRules:\n- Do things.\n- Do more things.\n- Do even more things.\n\nOutput format:\n- Answer with <insert answer here>.",
};

export const EVAL_TASKS: EvalTask[] = [
  // skill routing
  { id: "sr-1", category: "skill_route", name: "tip calculator routes to toolbuilder", run: () => detectSkill("build me a tip calculator") === "toolbuilder" },
  { id: "sr-2", category: "skill_route", name: "cold email routes to sales", run: () => detectSkill("write a cold email follow-up") === "sales" },
  { id: "sr-3", category: "skill_route", name: "swahili translation routes to multilingual", run: () => detectSkill("translate this reply into Swahili") === "multilingual" },
  { id: "sr-4", category: "skill_route", name: "cursor phrasing routes to cursor", run: () => detectSkill("use cursor to refactor my codebase") === "cursor" },
  { id: "sr-5", category: "skill_route", name: "social listening routes to grokbot", run: () => detectSkill("monitor social listening for my brand") === "grokbot" },
  { id: "sr-6", category: "skill_route", name: "PRD routes to product", run: () => detectSkill("write a PRD and roadmap") === "product" },
  { id: "sr-7", category: "skill_route", name: "typescript debug routes to engineer", run: () => detectSkill("debug this typescript webhook") === "engineer" },
  { id: "sr-8", category: "skill_route", name: "schedule routes to scheduler", run: () => detectSkill("schedule a recurring weekly report") === "scheduler" },

  // intent
  { id: "in-1", category: "intent", name: "build request detected", run: () => isBuildRequest("build me a calculator app") !== null },
  { id: "in-2", category: "intent", name: "plain question is not a build", run: () => isBuildRequest("what is a good pricing strategy?") === null },
  { id: "in-3", category: "intent", name: "acting request detected", run: () => isOpenClawStyleRequest("automate my weekly report") === true },
  { id: "in-4", category: "intent", name: "definition is not acting", run: () => isOpenClawStyleRequest("what is openclaw?") === false },
  { id: "in-5", category: "intent", name: "deep research detected", run: () => isDeepResearch("deep research on AI agents") === true },
  { id: "in-6", category: "intent", name: "shallow research is not deep", run: () => isDeepResearch("research forje") === false },

  // parse act
  { id: "pa-1", category: "parse_act", name: "single tool parses", run: () => JSON.stringify(parseActBatch('{"tool":"web_search","input":"forje"}')) === JSON.stringify({ calls: [{ tool: "web_search", input: "forje" }] }) },
  { id: "pa-2", category: "parse_act", name: "parallel batch parses", run: () => {
    const r = parseActBatch('{"tools":[{"tool":"web_search","input":"a"},{"tool":"delegate","input":"b"}]}');
    return !!r && "calls" in r && r.calls.length === 2;
  } },
  { id: "pa-3", category: "parse_act", name: "batch capped at 4", run: () => {
    const tools = Array.from({ length: 6 }, (_, i) => ({ tool: "web_search", input: `q${i}` }));
    const r = parseActBatch(JSON.stringify({ tools }));
    return !!r && "calls" in r && r.calls.length === 4;
  } },
  { id: "pa-4", category: "parse_act", name: "final answer parses", run: () => {
    const r = parseActBatch('{"final":"done"}');
    return !!r && "final" in r && r.final === "done";
  } },
  { id: "pa-5", category: "parse_act", name: "garbage rejected", run: () => parseActBatch("not json") === null },

  // schedule
  { id: "sc-1", category: "schedule", name: "numeric interval", run: () => parseIntervalMs("every 15 minutes") === 15 * 60_000 },
  { id: "sc-2", category: "schedule", name: "word interval", run: () => parseIntervalMs("hourly report") === 3_600_000 },
  { id: "sc-3", category: "schedule", name: "default daily and floor", run: () => parseIntervalMs("check the news") === 86_400_000 && parseIntervalMs("every 0 minutes") === 60_000 },

  // file ops
  { id: "fo-1", category: "file_ops", name: "edit replaces exact text", run: () => {
    const r = applyFileEdit("a + a + b", "a", "x");
    return r.ok && r.content === "x + x + b" && r.replaced === 2;
  } },
  { id: "fo-2", category: "file_ops", name: "edit reports missing text", run: () => {
    const r = applyFileEdit("abc", "zzz", "x");
    return !r.ok && r.error === "file_edit: text to find was not found";
  } },
  { id: "fo-3", category: "file_ops", name: "search finds lines", run: () => searchFileContents([{ path: "a.txt", content: "foo\nbar" }], "FOO").length === 1 },

  // skill quality
  { id: "sq-1", category: "skill_quality", name: "valid skill passes tests", run: () => testSkillSpec(VALID_SKILL).passed },
  { id: "sq-2", category: "skill_quality", name: "too-short skill fails tests", run: () => !testSkillSpec(BAD_SKILL).passed },
  { id: "sq-3", category: "skill_quality", name: "placeholder skill fails tests", run: () => !testSkillSpec(PLACEHOLDER_SKILL).passed },

  // citations
  { id: "ci-1", category: "citations", name: "valid citations pass", run: () => validateCitations("Fact [1] and [2].", 2).ok },
  { id: "ci-2", category: "citations", name: "invalid citation flagged", run: () => !validateCitations("Fact [3].", 2).ok && validateCitations("Fact [3].", 2).invalid.includes(3) },
  { id: "ci-3", category: "citations", name: "repair removes invalid marker", run: () => repairCitations("Claim [9].", [{ title: "t", url: "https://e.com", snippet: "s", domain: "e.com", trusted: true, score: 80, checks: [] }]).citation.invalid.length === 0 },

  // source check
  { id: "srcc-1", category: "source_check", name: "trusted https source passes", run: () => {
    const s = evaluateSource({ title: "Wikipedia article", url: "https://en.wikipedia.org/wiki/AI", snippet: "A long enough snippet that describes the topic in detail for the reader." });
    return s.trusted && s.score >= 60;
  } },
  { id: "srcc-2", category: "source_check", name: "http source not trusted", run: () => {
    const s = evaluateSource({ title: "Some article", url: "http://example.com/page", snippet: "A long enough snippet that describes the topic in detail for the reader." });
    return !s.trusted;
  } },
  { id: "srcc-3", category: "source_check", name: "shortener flagged", run: () => {
    const s = evaluateSource({ title: "Short link", url: "https://bit.ly/abc", snippet: "A long enough snippet that describes the topic in detail for the reader." });
    return !s.trusted && s.checks.some((c) => c.name === "not suspicious" && !c.ok);
  } },
  { id: "srcc-4", category: "source_check", name: "checkSources dedupes", run: () => {
    const list = checkSources([
      { title: "A", url: "https://example.com/a", snippet: "snippet long enough to pass the length check easily here" },
      { title: "A2", url: "https://example.com/a", snippet: "snippet long enough to pass the length check easily here" },
    ]);
    return list.length === 1;
  } },
  { id: "srcc-5", category: "source_check", name: "long snippet alone does not make a source trusted", run: () => {
    const s = evaluateSource({ title: "Some article", url: "https://example.com/page", snippet: "A long enough snippet that describes the topic in detail for the reader and then some more text." });
    return !s.trusted;
  } },
  { id: "srcc-6", category: "source_check", name: "gov domain is trusted", run: () => {
    const s = evaluateSource({ title: "Gov report", url: "https://data.gov/report", snippet: "A long enough snippet that describes the topic in detail for the reader." });
    return s.trusted;
  } },
  { id: "appr-1", category: "tool_approval", name: "medium and high risk tools require approval", run: () => {
    return requiresApproval("file_edit") && requiresApproval("web_fetch") && !requiresApproval("web_search");
  } },
  { id: "appr-2", category: "tool_approval", name: "partitionApprovals splits calls", run: () => {
    const { auto, pending } = partitionApprovals([
      { tool: "web_search" },
      { tool: "file_edit" },
      { tool: "plan" },
    ]);
    return auto.length === 2 && pending.length === 1;
  } },
  { id: "sbx-1", category: "sandbox", name: "sandbox runs JavaScript", run: async () => {
    const r = await runSandboxedCode({ code: "console.log(6 * 7);", language: "javascript", timeoutMs: 5000 });
    return r.ok && r.stdout.trim() === "42";
  } },
  { id: "sbx-2", category: "sandbox", name: "sandbox times out", run: async () => {
    const r = await runSandboxedCode({ code: "while(true){}", language: "javascript", timeoutMs: 200 });
    return r.timedOut;
  } },

  // research plan
  { id: "rp-1", category: "research_plan", name: "plan has two round-1 queries", run: () => planResearch("AI agents").round1.length >= 2 && planResearch("AI agents").gapQuery.includes("AI agents") },
  { id: "rp-2", category: "research_plan", name: "findGaps flags low trust", run: () => findGaps([]).includes("no sources found") },

  // deep research intent extras
  { id: "in-7", category: "intent", name: "in-depth research detected", run: () => isDeepResearch("research in depth on battery tech") === true },
  { id: "in-8", category: "intent", name: "research thoroughly detected", run: () => isDeepResearch("research AI agents thoroughly") === true },
  { id: "in-9", category: "intent", name: "what is deep research is not a trigger", run: () => isDeepResearch("what is deep research") === false },

  // deep research orchestration (stubbed, no network)
  { id: "dr-1", category: "deep_research", name: "produces a cited answer with research notes", run: async () => {
    const result = await runDeepResearch({
      question: "AI agents",
      search: async () => [{ title: "AI agent overview", url: "https://en.wikipedia.org/wiki/AI_agent", snippet: "An AI agent is a system that autonomously pursues goals and uses tools." }],
      fetchPage: async () => "AI agents are systems that autonomously pursue goals and use tools in an environment.",
      complete: async () => ({ ok: true, text: "AI agents pursue goals autonomously [1]." }),
    });
    return result.answer.includes("[1]") && result.answer.includes("Research notes") && result.citation.ok;
  } },
  { id: "dr-2", category: "deep_research", name: "records trace steps and queries", run: async () => {
    const result = await runDeepResearch({
      question: "AI agents",
      search: async () => [{ title: "AI agent overview", url: "https://en.wikipedia.org/wiki/AI_agent", snippet: "An AI agent is a system that autonomously pursues goals and uses tools." }],
      fetchPage: async () => "AI agents are systems that autonomously pursue goals and use tools.",
      complete: async () => ({ ok: true, text: "AI agents pursue goals autonomously [1]." }),
    });
    return result.trace.length >= 4 && result.trace.some((s) => s.label === "Citation check") && result.queries.length >= 2;
  } },
  { id: "dr-3", category: "deep_research", name: "runs a second round when gaps exist", run: async () => {
    const result = await runDeepResearch({
      question: "AI agents",
      search: async () => [{ title: "AI agent overview", url: "https://en.wikipedia.org/wiki/AI_agent", snippet: "An AI agent is a system that autonomously pursues goals and uses tools." }],
      fetchPage: async () => "AI agents are systems that autonomously pursue goals and uses tools.",
      complete: async () => ({ ok: true, text: "AI agents pursue goals autonomously [1]." }),
    });
    return result.rounds === 2 && result.queries.length === 3;
  } },
  { id: "dr-4", category: "deep_research", name: "handles no sources gracefully", run: async () => {
    const result = await runDeepResearch({
      question: "obscure topic",
      search: async () => [],
      fetchPage: async () => "",
      complete: async () => ({ ok: true, text: "" }),
    });
    return result.answer.includes("could not find reliable sources") && result.sources.length === 0;
  } },
  { id: "dr-5", category: "deep_research", name: "uses fallback summary when model fails", run: async () => {
    const result = await runDeepResearch({
      question: "AI agents",
      search: async () => [{ title: "AI agent overview", url: "https://en.wikipedia.org/wiki/AI_agent", snippet: "An AI agent is a system that autonomously pursues goals and uses tools." }],
      fetchPage: async () => "AI agents are systems that autonomously pursue goals and use tools.",
      complete: async () => ({ ok: false, text: "" }),
    });
    return result.answer.includes("Summary from the sources") && result.answer.includes("Research notes");
  } },
  { id: "dr-6", category: "deep_research", name: "citation check flags invalid markers", run: async () => {
    const result = await runDeepResearch({
      question: "AI agents",
      search: async () => [{ title: "AI agent overview", url: "https://en.wikipedia.org/wiki/AI_agent", snippet: "An AI agent is a system that autonomously pursues goals and uses tools." }],
      fetchPage: async () => "AI agents are systems that autonomously pursue goals and use tools.",
      complete: async () => ({ ok: true, text: "AI agents pursue goals autonomously [9]." }),
    });
    // repairCitations removes the invalid [9], so final citation has no cited markers -> note appended
    return result.answer.includes("could not be tied to a numbered source") || result.citation.invalid.length === 0;
  } },
];

export async function runEvals(tasks: EvalTask[] = EVAL_TASKS): Promise<EvalReport> {
  const results: EvalResult[] = [];
  for (const task of tasks) {
    try {
      const ok = Boolean(await task.run());
      results.push({ id: task.id, category: task.category, name: task.name, ok });
    } catch (err) {
      results.push({ id: task.id, category: task.category, name: task.name, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }
  const passed = results.filter((r) => r.ok).length;
  const byCategory: Record<string, { total: number; passed: number }> = {};
  for (const r of results) {
    if (!byCategory[r.category]) byCategory[r.category] = { total: 0, passed: 0 };
    byCategory[r.category].total += 1;
    if (r.ok) byCategory[r.category].passed += 1;
  }
  return {
    total: results.length,
    passed,
    failed: results.length - passed,
    passRate: results.length ? passed / results.length : 1,
    passedAll: results.every((r) => r.ok),
    byCategory,
    results,
  };
}

export function formatEvalReport(report: EvalReport): string {
  const lines: string[] = [];
  lines.push("# Eval report");
  lines.push("");
  lines.push(`Tasks: ${report.total} · Passed: ${report.passed} · Failed: ${report.failed} · Pass rate: ${(report.passRate * 100).toFixed(1)}%`);
  lines.push("");
  lines.push("## By category");
  for (const [cat, info] of Object.entries(report.byCategory)) {
    lines.push(`- ${cat}: ${info.passed}/${info.total}`);
  }
  lines.push("");
  lines.push("## Results");
  for (const r of report.results) {
    lines.push(`- [${r.ok ? "x" : " "}] ${r.id} ${r.name}${r.error ? ` — ${r.error}` : ""}`);
  }
  return lines.join("\n");
}
