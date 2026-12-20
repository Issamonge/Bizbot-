"use node";

import { v } from "convex/values";
import type { GenericActionCtx } from "convex/server";
import { action, internalAction } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { DataModel, Id } from "./_generated/dataModel";
import { vly } from "../lib/vly-integrations";
import { cleanAssistantText } from "../lib/assistantText";
import {
  applyFileEdit,
  parseActBatch,
  parseFileEditInput,
  isOpenClawStyleRequest,
  capBuildBudgetMs,
  canDelegate,
  formatPlan,
  formatIntervalMs,
  parseIntervalMs,
  scheduleRoutine,
  searchFileContents,
} from "../lib/openclaw";
import {
  testSkillSpec,
  buildSkillImprovementPrompt,
  parseImprovedSkill,
  fallbackSkillSpec,
} from "../lib/skillTests";
import {
  runDeepResearch,
  isDeepResearchRequest,
} from "../lib/deepResearch";
import {
  acceptanceViews,
  extractDoneWhen,
  parseCriterionVerdicts,
  unmetCriteria,
  type CriterionVerdict,
} from "../lib/acceptance";
import { normalizePlanKey, hashPlanKey } from "../lib/planCache";
import { requiresApproval as requiresApprovalTool } from "../lib/toolApproval";
import {
  AGENT_APP_GUIDANCE,
  AGENT_APP_PLAN_NOTE,
  isAgentAppRequest,
} from "../lib/agentApp";
import {
  auditAccessibility,
  auditArtifactHtml,
  contrastFindings,
  formatAuditReport,
  formatCriticContrastAudit,
  hasBlockingIssues,
  parseCriticReport,
  type ArtifactIssue,
  type ContrastFinding,
} from "../lib/artifactAudit";
import {
  describeFiles,
  formatBuildReport,
  type BuildFact,
} from "../lib/buildReport";
import {
  domHooksPrompt,
  isTestDefect,
  parseTestFile,
  runArtifactTests,
  formatTestReport,
  testIssues,
  suiteBlock,
  testNames,
  PROJECT_TEST_CONTRACT,
  TEST_CONTRACT,
  type TestCaseResult,
  type TestRunResult,
} from "../lib/artifactTests";
import { dataClientContract, makeAppKey } from "../lib/dataBridge";
import {
  extractMemories,
  formatMemory,
  mergeMemories,
  MEMORY_BUILD_NOTE,
  type MemoryFact,
} from "../lib/memory";
import {
  bundleProject,
  entryFile,
  formatProjectIssues,
  hasProjectBlockers,
  isProjectRequest,
  parseProjectFiles,
  parseProjectFunctions,
  projectIssues,
  projectTitle,
  PROJECT_FORMAT,
  PROJECT_PLAN_NOTE,
  testFile,
  type ProjectFile,
} from "../lib/projectFiles";
import {
  describeRender,
  smokeIssues,
  smokeTestHtml,
  type RuntimeIssue,
  type SmokeResult,
} from "../lib/runtimeSmoke";
import {
  budgetBlockedMessage,
  budgetRetryAfter,
  BUILD_MODEL,
  LIGHT_MODEL,
  MODEL_CHAIN,
  type ModelTier,
  tierForModel,
} from "../lib/gateway";
import { callTimeoutMs, withTimeout } from "../lib/llmResilience";
import {
  callDirectFallback,
  configuredProviders,
  DIRECT_KEYS_HINT,
  keysFor,
} from "../lib/freeProviders";
import { classifyCompletion } from "../lib/modelProbe";
import {
  AI_NOT_CONFIGURED,
  BUILD_TIME_LIMIT_MESSAGE,
  callGemini,
  GEMINI_RATE_LIMITED_MESSAGE,
  selectAiProvider,
  type ModelBudget,
} from "../lib/gemini";
import {
  SKILLS,
  buildSkillSystemPrompt,
  detectSkill,
  deriveTitle,
  impliesLearning,
  isBuildRequest,
  isFreshBuildRequest,
  isRevisionRequest,
  shouldBuildInstead,
  type SkillDef,
} from "../lib/skills";

const MAX_CONTEXT_MESSAGES = 20;

/**
 * Model fallback chain, ordered best-first — see MODEL_CHAIN in
 * ../lib/gateway.ts for the measurements behind the order. Two hard rules,
 * both learned the hard way: every id must exist on the gateway's live
 * /v1/models list (a dead id costs a full round-trip on every call), and no
 * thinking model may lead (its reasoning tokens are billed against the same
 * output budget, so it can burn 44s and return zero text).
 */
let preferredModel: string = MODEL_CHAIN[0];

/**
 * When the shared daily budget runs out, every model fails identically, so a
 * long build (which makes many calls) must not re-discover that each time.
 * Convex actions are ephemeral, so this only has to hold for one invocation —
 * which is exactly where the multi-call builds live.
 */
let budgetBlockedUntil = 0;

/**
 * The shared gateway budget is spent. The user's own free-tier keys are the
 * only thing that can still answer, so try them first; when none are
 * configured (or they too are exhausted), report the real wait AND how to
 * make the wait unnecessary — a blocked build should teach the user how to
 * unblock it.
 */
async function directOrBlocked(
  opts: {
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
    temperature?: number;
    maxTokens: number;
  },
  secondsUntilReset: number,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const direct = await callDirectFallback(opts);
  if (direct.ok) {
    console.log(`[model] budget exhausted — answered via ${direct.via}`);
    return { ok: true, text: direct.text };
  }
  const base = budgetBlockedMessage(secondsUntilReset);
  return {
    ok: false,
    error: direct.unconfigured
      ? `${base} ${DIRECT_KEYS_HINT}`
      : `${base} (${direct.error})`,
  };
}

async function completeModel(opts: {
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  temperature?: number;
  maxTokens: number;
  /** Preferred model for this call (e.g. the coder model for code generation). */
  preferred?: string;
  /** Shared attempt budget: every attempt counts against the build cap. */
  budget?: ModelBudget;
}): Promise<
  { ok: true; text: string; model?: string } | { ok: false; error: string }
> {
  // Which AI path this deployment can use. The vly gateway stays preferred and
  // unchanged when its key is set; a free Gemini key is the fallback; with
  // neither, the user gets a clear setup message instead of "Invalid token".
  const provider = selectAiProvider();
  if (provider === "none") return { ok: false, error: AI_NOT_CONFIGURED };
  if (provider === "freeai") {
    // FreeAI is the user's chosen direct provider: OpenAI-compatible chat
    // completions with their own key. Gemini stays as a backup if configured.
    // A build carries a hard deadline: FreeAI can take 1-2 minutes per call,
    // so each call is capped at the time left and never runs past the budget.
    const deadline = opts.budget?.deadline;
    if (deadline !== undefined && deadline - Date.now() <= 1500) {
      return { ok: false, error: BUILD_TIME_LIMIT_MESSAGE };
    }
    // One FreeAI call is one attempt against the build cap, the same as one
    // gateway call. Without this, repairs on FreeAI could exceed the cap.
    if (opts.budget) {
      if (opts.budget.calls >= opts.budget.max) {
        return { ok: false, error: BUILD_CALL_CAP_MESSAGE };
      }
      opts.budget.calls += 1;
    }
    const direct = await callDirectFallback(
      opts,
      process.env,
      fetch,
      configuredProviders(process.env).filter((p) => p.id === "freeai"),
      { deadlineMs: deadline },
    );
    if (direct.ok) return { ok: true, text: direct.text };
    const hasGemini = !!(process.env.GEMINI_API_KEY ?? "").trim();
    if (
      hasGemini &&
      (deadline === undefined || deadline - Date.now() >= 15_000)
    ) {
      return callGemini(opts);
    }
    return { ok: false, error: direct.error };
  }
  if (provider === "gemini") return callGemini(opts);

  // The gateway path has no retries of its own, so one call is one attempt.
  if (opts.budget) {
    if (opts.budget.calls >= opts.budget.max) {
      return { ok: false, error: GEMINI_RATE_LIMITED_MESSAGE };
    }
    opts.budget.calls += 1;
  }

  // An earlier call in this action already proved the shared budget is spent.
  // The direct free-tier fallback is the only path that can still answer.
  if (Date.now() < budgetBlockedUntil) {
    const left = Math.ceil((budgetBlockedUntil - Date.now()) / 1000);
    return directOrBlocked(opts, left);
  }
  const head = opts.preferred ?? preferredModel;
  const candidates = [head, ...MODEL_CHAIN.filter((m) => m !== head)];
  let lastError = "unknown error";
  for (const model of candidates) {
    try {
      // The SDK ignores its own timeout on this path, so a hung gateway call
      // would hang the whole build. Racing it restores the chain's core
      // assumption: a broken model fails fast, and the next one gets a turn.
      const result = await withTimeout(
        vly.ai.completion({
          model,
          messages: opts.messages,
          temperature: opts.temperature,
          maxTokens: opts.maxTokens,
        }),
        callTimeoutMs(opts.maxTokens),
        `model ${model}`,
      );
      // Whitespace-only output is a failure, not a result: it used to pass the
      // truthiness check and only surface later as an unparseable artifact.
      const text = (result.data?.choices?.[0]?.message?.content ?? "").trim();
      if (result.success && text) {
        preferredModel = model;
        // Name the model that ACTUALLY answered: the chain can fall past the
        // preferred id, so the caller cannot assume it served the model it
        // asked for.
        return { ok: true, text, model };
      }
      lastError = result.error ?? (text ? "empty content" : "empty response");
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    // The next model shares the same empty budget, so it cannot succeed:
    // stop here, remember the reset, and fall back to the user's own keys.
    const retryAfter = budgetRetryAfter(lastError);
    if (retryAfter !== null) {
      budgetBlockedUntil = Date.now() + retryAfter * 1000;
      return directOrBlocked(opts, retryAfter);
    }
    // Try the next model in the chain immediately.
  }
  // The gateway chain failed for other reasons too (timeouts, dead models).
  // The user's own free-tier keys may still answer, so the engine runs anyway.
  const direct = await callDirectFallback(opts);
  if (direct.ok) {
    console.log(`[model] gateway chain failed — answered via ${direct.via}`);
    return { ok: true, text: direct.text };
  }
  return {
    ok: false,
    error: direct.unconfigured ? lastError : `${lastError} — ${direct.error}`,
  };
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return "Something went wrong while contacting the AI service.";
}

interface RouterDecision {
  mode: "answer" | "research" | "learn_skill" | "build_tool" | "act" | "deep_research";
  skillId?: string;
  customSkillId?: string;
  searchQuery?: string;
  toolSpec?: string;
}

interface LearnedSkillSpec {
  name: string;
  tagline: string;
  emoji: string;
  systemPrompt: string;
}

/**
 * One JSON-only LLM call that decides how to handle the request. When the
 * conversation already contains a built artifact, revision-style follow-ups
 * ("add products to it", "make it dark mode") are forced to build_tool by a
 * deterministic pre-check, so an indecisive router can never turn them into
 * plain chat answers.
 */
async function routeRequest(
  userText: string,
  builtinSkillIds: string[],
  customSkillNames: string[],
  hasArtifact: boolean,
): Promise<RouterDecision> {
  // Deterministic pre-check #0: deep research takes priority.
  if (isDeepResearchRequest(userText)) return { mode: "deep_research" };

  // Deterministic pre-check #1: acting/automating requests take priority.
  const forcedAct =
    /^\s*automate\s*:/i.test(userText) || isOpenClawStyleRequest(userText);
  if (forcedAct) return { mode: "act" };

  // Deterministic pre-check #1: explicit build requests (interactive tools AND
  // websites / web apps / landing pages) bypass the LLM router entirely.
  const forcedBuild = isBuildRequest(userText);
  if (forcedBuild) return { mode: "build_tool", toolSpec: forcedBuild };

  // Deterministic pre-check #2: modification requests about an artifact that
  // already exists in this chat ("add X to it", "it's empty, fix it").
  if (hasArtifact) {
    const forcedRevision = isRevisionRequest(userText);
    if (forcedRevision) return { mode: "build_tool", toolSpec: forcedRevision };
  }

  const prompt = `You are the router for Forje, an AI teammate for business users.

User request: """${userText}"""
${
  hasArtifact
    ? "\nContext: an artifact (tool or website) was ALREADY built earlier in this conversation. Requests to modify, extend, fix, or populate it must be treated as build_tool.\n"
    : ""
}
Available built-in skill ids: ${builtinSkillIds.join(", ")}
User's previously learned custom skills: ${
    customSkillNames.length ? customSkillNames.join(", ") : "(none)"
  }

Decide how to handle the request:
- "answer": a normal request you can handle well from the active/best-matching skill's expertise, with no web lookup needed.
- "research": the answer depends on current events, prices, laws, product data, news, or other up-to-date facts from the internet.
- "learn_skill": the user asks for a capability/role/skill that is NOT in the lists above (e.g. "act as a YouTube growth strategist", "be my real-estate analyst"). Pick "learn_skill" when no listed skill fits the requested expertise.
- "build_tool": the user wants a usable artifact — an interactive tool (calculator, generator, tracker, planner, dashboard, form, converter, game), a website / web app / landing page / portfolio they can open and use, OR a chatbot / AI assistant / agent app that chats and acts for them. Also pick this when the request modifies/extends a tool or website built earlier in this conversation (e.g. "add a tip field", "make it dark mode", "it's empty, add products"). Include "toolSpec": a 1-2 sentence spec of what to build or change.
- "act": the user asks Forje to ACT or AUTOMATE a task now (research a topic, fetch a page, remember a fact, or run a multi-step agent task) rather than just answer or build. Trigger words: "act", "automate", "do it for me", "run this task", "research and summarize X".
- "deep_research": the user asks for a thorough, multi-source research task with source checking and citations. Trigger words: "deep research", "research in depth", "research thoroughly", "deep-dive research".

Respond with ONLY a JSON object, no prose:
{"mode":"answer","skillId":"<builtin id or omit>","customSkillId":"<one of the custom skill names or omit>"}
{"mode":"research","skillId":"<best builtin id or omit>","searchQuery":"<3-8 word web search>"}
{"mode":"learn_skill","searchQuery":"<3-8 word web search for the new domain>"}
{"mode":"build_tool","toolSpec":"<what to build or change>"}
{"mode":"deep_research"}

Reply with the JSON object ONLY — no explanations, no thinking process, no markdown fences.`;

  const result = await completeModel({
    messages: [{ role: "user", content: prompt }],
    temperature: 0,
    maxTokens: 500,
  });
  if (!result.ok) throw new Error(result.error);
  const raw = result.text;
  // Extract the router's JSON even when the model pads it with thinking text,
  // markdown fences, or trailing commentary.
  const match =
    raw.match(/\{[\s\S]*\}/) ??
    raw.match(/\{[^{}]*\}/) ??
    raw.match(/"mode"\s*:\s*"(answer|research|learn_skill|build_tool|act)"/);
  if (!match) return { mode: "answer" };
  try {
    if (match.length >= 2 && !match[0].startsWith("{")) {
      return { mode: match[1] as RouterDecision["mode"] };
    }
    const parsed = JSON.parse(match[0]) as RouterDecision;
    if (
      !["answer", "research", "learn_skill", "build_tool", "act", "deep_research"].includes(parsed.mode)
    ) {
      return { mode: "answer" };
    }
    return parsed;
  } catch {
    return { mode: "answer" };
  }
}

/** Ask the web-researched material to be turned into a reusable skill. */
async function designSkillFromResearch(
  userText: string,
  sources: Array<{ title: string; url: string; snippet: string }>,
): Promise<LearnedSkillSpec> {
  const digest = sources
    .map((s, i) => `[${i + 1}] ${s.title} (${s.url})\n${s.snippet}`)
    .join("\n\n");

  const fallbackSpec = fallbackSkillSpec("Web Specialist");
  const fallback: LearnedSkillSpec = {
    name: fallbackSpec.name,
    tagline: fallbackSpec.tagline,
    emoji: fallbackSpec.emoji ?? "🌐",
    systemPrompt: fallbackSpec.systemPrompt,
  };

  const result = await completeModel({
    messages: [
      {
        role: "user",
        content: `The user asked Forje for a new skill: """${userText}"""

Web research digest:
${digest}

Design a reusable expert skill for this, grounded in the research above. Output the JSON IMMEDIATELY — do not write any analysis, plan, or thinking process.

Respond with ONLY this JSON shape:
{"name":"<short skill name, 1-4 words>","tagline":"<5-8 word tagline>","emoji":"<one emoji>","systemPrompt":"<expert system prompt, 120-250 words, with rules and output format guidance>"}`,
      },
    ],
    temperature: 0.3,
    // Cheap model is enough here; save the strong model for repair rounds.
    preferred: LIGHT_MODEL,
    maxTokens: 1600,
  });
  if (!result.ok) return fallback;
  const parsed =
    extractJsonObject(result.text, "systemPrompt") ??
    extractJsonObject(result.text);
  if (!parsed) return fallback;
  const name = cleanName(parsed.name);
  const systemPrompt =
    typeof parsed.systemPrompt === "string" ? parsed.systemPrompt : "";
  if (!name || systemPrompt.length < 40) return fallback;
  const spec: LearnedSkillSpec = {
    name: name.slice(0, 40),
    tagline:
      typeof parsed.tagline === "string" && parsed.tagline.trim().length > 2
        ? parsed.tagline.slice(0, 80)
        : fallback.tagline,
    emoji:
      typeof parsed.emoji === "string" && parsed.emoji.trim()
        ? parsed.emoji.slice(0, 4)
        : fallback.emoji,
    systemPrompt: systemPrompt.slice(0, 2000),
  };
  const report = testSkillSpec(spec);
  if (!report.passed) return fallback;
  return spec;
}

/** The Builder's system prompt (shared by initial builds and continuations). */
function builderSystemPrompt(
  learnedGuidance: string | null,
  revising: boolean,
  plan?: string | null,
  agentApp: boolean = false,
  memoryBrief?: string | null,
): string {
  return `You are Forje's Builder — an autonomous build agent. You do not guess-and-dump: you work THINK → BUILD → VERIFY. The think step is already done and its plan is attached below; build that plan completely, then hold the output up against it before returning.

You produce complete, polished, single-file HTML artifacts: interactive tools (calculator, generator, tracker, planner, converter, dashboard, game), complete websites (store, marketplace, booking site, landing page, portfolio, small web app), AND agent apps (chatbots, assistants, AI agents) that run instantly in a browser sandbox.

HARD RULES:
- Output EXACTLY ONE complete HTML document. It MUST start with <!DOCTYPE html> and end with </html>. If you are running low on output budget, SIMPLIFY the design (fewer sections, terser CSS) instead of stopping mid-file — an unfinished document is a failed build.
- All HTML, CSS, and JavaScript inline in that one file. No external requests: no CDN links, no imports, no fetch, no images by remote URL. System font stack. Images may be inline SVG, CSS gradients, or base64 data URLs (data:image/...;base64,...) from the asset library. Never remote image URLs.
- All logic in vanilla JavaScript; state in JS variables or localStorage. No frameworks. Never claim a real backend.
- localStorage and sessionStorage WORK in the preview: the panel supplies both before your script runs. Use them normally — no try/catch wrapper and no in-memory shadow copy. Still treat what you read as untrusted: a missing or corrupt value must fall back to the seeded demo rows instead of leaving the page empty.
- Every inline <script> is COMPILED before the artifact ships, and the whole page is then RUN in a headless DOM where every button, form and input is clicked. One syntax error or one null-reference kills the build, so close every brace, quote and function, guard every getElementById lookup, and never end the file mid-statement.
- Defensive code is not a feature: never wrap a working feature in try/catch to silence a crash — fix the cause. That includes storage: it works, so use it, and guard only the value you read.
- Escape every value inserted into markup: whenever seeded data or user input goes into innerHTML (or a template literal that is assigned to it), pass the value through helper: \`function escapeHtml(s){ return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }\`. Text such as "<script>" or "<style>" must render as visible text, never as real tags that swallow the rest of the page.

ALWAYS SEED REALISTIC DEMO DATA (the #1 quality rule — the user must NEVER open an empty artifact):
- Store / marketplace / catalog: at least 8-12 products, each with name, price, description, category, rating, and stock, rendered in a product grid the moment the page loads.
- Tracker / planner / dashboard / list tool: at least 5-8 pre-filled example rows or entries.
- Dates must agree with today's date: a Pending record has a due date in the FUTURE, an Overdue record has one in the PAST. Never seed a Pending row with a past due date — the app's own status rule then re-labels it and its "Pending" filter shows nothing.
- Website: real-sounding brand copy everywhere — hero headline, feature blurbs, testimonials with names and roles. Never "Lorem ipsum" or placeholder text.
- An empty state is only acceptable AFTER the user can delete or clear the seeded data themselves.
- Every list, grid, and table body must be populated the MOMENT the page loads — an empty container in the first render is a failed build, and the runtime verifier rejects it.

REAL LOGIC, NEVER GAMBLEWARE (the highest rule for finance, trading, simulation and scoring tools):
- Every number the user sees must be COMPUTED by a stated rule: prices from a seeded series, signals from indicator math (SMA/EMA crossover, RSI thresholds), P&L from entry/exit arithmetic, scores from real inputs. Math.random() driving prices, signals or outcomes is a slot machine, not a bot — it is rejected before it ships.
- Random-looking demo data must be REPRODUCIBLE. Generate it with a fixed seed, e.g.:  function rng(seed){ let s = seed >>> 0; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; }  then  const rand = rng(42);  — the identical series on every load, so tests can predict every value.
- Every automated decision must be EXPLAINABLE in one sentence of UI text ("BUY — fast SMA crossed above slow SMA, RSI 43") and simulated data must be labelled "Simulated" in the UI.
- Same input → same output, always. If a value cannot be derived from the data by a formula, it does not belong on the screen.

MODERN CRAFT (2026 vanilla standard — how a senior engineer styles and structures one file):
- CSS: the whole palette in :root custom properties (--bg, --surface, --line, --text, --accent, --up, --down); CSS Grid + Flexbox layout (never tables or floats); clamp() fluid type; layered depth = 1px borders + soft shadows (a subtle backdrop blur on overlays only); 150-250ms transitions on hover/active/state changes; :focus-visible rings; font-variant-numeric: tabular-nums on every number in a table or dashboard; dark surface by default with AA-contrast text.
- JS: const/let only (never var); template literals for markup; one state object + ONE render() that derives the DOM from state — no scattered element-by-element updates; event delegation for lists; small pure functions for every calculation.
- Spacing on a 4/8/12/16/24 scale; aligned numeric columns; semantic colors (green = up/profit, red = down/loss) that also pass contrast.

QUALITY BAR:
- For WEBSITES: multi-section design (hero, features, gallery/listings, testimonials, signup/contact form with client-side validation and a success state, footer), coherent navigation, and a memorable branded look — it must feel like a real product someone could launch tomorrow.
- For CHATBOTS / ASSISTANTS / AGENTS: the chat must genuinely work — a local intent engine over seeded knowledge, streaming replies, tool-call cards, memory, and an editable persona. Never ship a static chat mockup.${agentApp ? `\n\n${AGENT_APP_GUIDANCE}` : ""}
- Professional visual design follows MODERN CRAFT above (custom properties, grid/flex, tabular numerals, layered depth, real transitions). Dark, neutral palette with one accent (e.g. #f97316). Never plain white-on-black.
- Validate inputs; show friendly inline errors; never alert(), never prompt().
- For anything financial or numeric, show formulas or assumptions in a small footnote.
- Every control must be wired to real behavior: buttons act, inputs validate, forms show inline errors plus a success state, search/filter/sort work on the seeded data.
- A RESULT STAYS ON SCREEN: when a button computes and/or saves a value (tip, total, score, conversion), that value must still be displayed AFTER the click. Never clear the input or reset the output inside the click handler — the user, and your own tests, read the result immediately after the click. Clear the form only through a separate reset control.
- Every repeated item (row, card, tile) carries ONE stable semantic class of its own (e.g. class="item-row") so filters can show/hide it and tests can count it — never build rows from unnamed wrapper divs.
- Accessibility: semantic tags, labelled inputs, visible focus, readable contrast.
- Roughly 300-600 lines is normal; completeness always beats brevity. Minimal comments.${
    plan
      ? `\n\nTHE PLAN you must implement exactly (do not re-invent it, do not skip any item):\n${plan}`
      : ""
  }${
    revising
      ? "\n\nYou are REVISING an existing artifact: apply the requested changes and return the COMPLETE updated file — everything that already worked must keep working."
      : ""
  }${memoryBrief ? `\n\n${MEMORY_BUILD_NOTE}\n${memoryBrief}` : ""}${
    learnedGuidance
      ? `\n\nEXPERT GUIDANCE (learned live from current web research — apply it so the artifact reflects up-to-date, real-world know-how):\n${learnedGuidance.slice(0, 1400)}`
      : ""
  }`;
}

/**
 * STEP 1 — THINK. Before a single line of HTML is written, the agent decides
 * what it is building (artifact type, sections, data model, interactions,
 * visual direction) and writes the acceptance criteria it will later verify.
 * This plan is injected into the build prompt and reused as the self-review
 * checklist, so the build has a target instead of an improvisation.
 */
async function planArtifact(
  toolSpec: string,
  revising: boolean,
  learnedGuidance: string | null,
  project = false,
  budget?: ModelBudget,
  ctx?: GenericActionCtx<DataModel>,
): Promise<string | null> {
  // Reuse a cached plan for identical (or near-identical) fresh requests.
  // Revisions are never cached: their plan depends on the existing artifact.
  const cacheKey =
    !revising && ctx
      ? hashPlanKey(normalizePlanKey(toolSpec, project, learnedGuidance))
      : null;
  if (cacheKey && ctx) {
    try {
      const cached = await ctx.runQuery(api.planCache.get, { key: cacheKey });
      if (typeof cached === "string" && cached.length > 40) return cached;
    } catch {
      // cache miss or error: fall through to generation
    }
  }
  const constraints = project
    ? `Constraints: a MULTI-FILE app (index.html + app.js + styles.css + tests.js) · all behaviour in app.js and all styling in styles.css · no network, no CDNs, no frameworks · real user data persisted through the DB data client, not local variables.\n${PROJECT_PLAN_NOTE}`
    : `Constraints: ONE self-contained HTML file · inline CSS + vanilla JS only · no network, no CDNs, no frameworks · seeded realistic demo data · state in localStorage (the preview supplies a working store), with the seeded rows as the fallback when nothing is saved yet.\n${isAgentAppRequest(toolSpec) ? AGENT_APP_PLAN_NOTE : ""}`;
  const result = await completeModel({
    messages: [
      {
        role: "user",
        content: `You are the planning step of Forje's Builder — an autonomous build agent.

${revising ? "This is a REVISION of an existing artifact, so plan only the changes and their impact." : "This is a fresh build."}
Request: """${toolSpec}"""
${learnedGuidance ? `\nDomain guidance from live research:\n${learnedGuidance.slice(0, 800)}\n` : ""}
${constraints}

Think it through, then output a compact build plan in markdown, max 260 words:
**Artifact** — what it is, in one line.
**Layout** — the sections, top to bottom.
**Data model** — the exact fields of the seeded demo records (name them).
**Engine** — for finance/trading/simulation/scoring tools: the exact rules that produce every number the user sees (formulas, thresholds, indicators) and how demo data is seeded reproducibly (fixed seed). Omit this line for plain websites.
**Interactions** — what each control does (buttons, forms, filters, persistence).
**Style** — palette, typography, one memorable detail.
**Done when** — 4-6 acceptance criteria you can check against the finished file.

No code, no prose before the plan, no preamble.`,
      },
    ],
    temperature: 0.3,
    maxTokens: 800,
    budget,
    preferred: LIGHT_MODEL,
  });
  if (!result.ok) return null;
  const plan = cleanAssistantText(result.text);
  const finalPlan = plan.length > 40 ? plan.slice(0, 1800) : null;
  if (finalPlan && cacheKey && ctx) {
    try {
      await ctx.runMutation(api.planCache.set, {
        key: cacheKey,
        plan: finalPlan,
      });
    } catch {
      // cache write failure is non-fatal
    }
  }
  return finalPlan;
}

/**
 * Ask a critic model to review the finished file against the request. Runs
 * only when the deterministic audit found no blockers, so hard violations are
 * repaired without spending a call on judgement.
 */
async function critiqueArtifact(
  html: string,
  toolSpec: string,
  plan: string | null,
  project = false,
  render: string | null = null,
  audit: ArtifactIssue[] = [],
  budget?: ModelBudget,
): Promise<string[]> {
  // The plan's own acceptance criteria ("Done when"). The bot must verify the
  // tool MEETS its conditions, not merely that the code looks plausible.
  const doneWhen = extractDoneWhen(plan)
    .map((c) => `- ${c}`)
    .join("\n");
  const view =
    html.length > 12000
      ? `${html.slice(0, 9000)}\n\n[…middle omitted for review…]\n\n${html.slice(-2500)}`
      : html;
  const contrastAudit = formatCriticContrastAudit(audit);
  const result = await completeModel({
    messages: [
      {
        role: "user",
        content: `You are a strict code reviewer for a single-file HTML artifact that runs in an offline browser sandbox (inline CSS, vanilla JS, seeded data, no network).

What was requested: """${toolSpec}"""
${plan ? `\nThe plan it was built from:\n${plan}\n` : ""}${
          doneWhen
            ? `\nThe plan's DONE-WHEN acceptance criteria. Check EACH criterion one by one against the file; every criterion that is NOT met must be listed as a problem:\n- ${doneWhen
                .split("\n")
                .map((l) => l.replace(/^\s*[-*]\s*/, "").trim())
                .filter(Boolean)
                .join("\n- ")}\n`
            : ""
        }${
          render
            ? `\nWhat the file ACTUALLY rendered when booted in a headless DOM (this is what the user will see):\n${render}\nIf that report shows an empty page or empty data regions, the artifact FAILS.\n`
            : ""
        }${contrastAudit}
The file:
${view}

Judge only what is visible in the file: missing or empty sections, placeholder text, unfinished handlers, controls wired to nothing, forms without validation or a success state, obvious logic errors, leftover TODOs, and anything the spec/plan asked for that is absent. Also FAIL fake logic: results that come from Math.random() instead of computed rules (a trading bot gambling its own signals), indicators/totals that do not match the seeded data, decisions with no stated rule, or simulated data presented as real.${isAgentAppRequest(toolSpec) ? " For a chat/agent app this also means: a static mockup chat that never answers, a send button wired to nothing, or missing memory/tools is a FAILURE." : ""}${project ? " For a multi-file app with a backend this also means: create/edit/delete that never persist through the data client, screens that render hardcoded rows instead of stored records, empty states with no way to add the first record, or forms with no success state, is a FAILURE." : ""}

If the artifact is genuinely complete and usable, answer with exactly: PASS
Otherwise list at most 8 concrete problems, one per line, each starting with "- ", naming what is wrong and where. No praise, no summary.`,
      },
    ],
    temperature: 0,
    maxTokens: 500,
    budget,
    preferred: LIGHT_MODEL,
  });
  if (!result.ok) return [];
  return parseCriticReport(result.text);
}

/**
 * A SECOND, INDEPENDENT verification pass: re-check the plan's "Done when"
 * acceptance criteria against the finished file. Unlike the critic pass, this
 * call looks at NOTHING else — no audit, no runtime smoke, no other checks —
 * so a criterion the critic waved through still has to survive on its own.
 * Returns the criteria that are NOT met (each as a "- ..." line). An empty
 * list means every criterion is met.
 */
async function verifyDoneWhen(
  html: string,
  toolSpec: string,
  plan: string | null,
  budget?: ModelBudget,
  project = false,
  extraContext?: string | null,
): Promise<string[]> {
  const criteria = extractDoneWhen(plan);
  if (!criteria.length) return [];
  const views = acceptanceViews(html);
  const kind = project
    ? "a bundled multi-file web app with a backend. Its separate files (index.html, app.js, styles.css, functions.js) were inlined into this one HTML document for checking: the single <style> block IS styles.css and the app <script> block IS app.js. So a criterion like 'all behavior in app.js, styling in styles.css' IS MET when the bundle has the app logic in a script block and its CSS in a style block — never mark it unmet just because the bundle is inlined. Forje also injects a real data client as window.DB: DB.list / DB.save / DB.remove / DB.clear / DB.call are REAL server persistence, records saved with DB.save survive a page reload, and localStorage is NOT required for data persistence."
    : "a single-file HTML app that runs offline in a browser sandbox (inline CSS, vanilla JS, seeded data, no network)";
  const allVerdicts: Array<Map<number, CriterionVerdict>> = [];
  for (let i = 0; i < views.length; i++) {
    const partial = views.length > 1;
    const result = await completeModel({
      messages: [
        {
          role: "user",
          content: `You are an independent acceptance tester for ${kind}.

The request was: """${toolSpec}"""

The plan's DONE-WHEN acceptance criteria — check EACH ONE against the part of the file below. Judge each numbered criterion on its own; a list of items inside one criterion is satisfied only when every item is delivered. A criterion counts as MET only if the code here clearly delivers it; "looks plausible" is not enough.${
            partial
              ? `

This is part ${i + 1} of ${views.length} of the file. Other parts are NOT shown. If the code for a criterion is not in this part, answer NOT IN THIS PART — never guess and never fail a criterion just because you cannot see it here.`
              : ""
          }

Criteria:
${criteria.map((c, n) => `${n + 1}. ${c}`).join("\n")}

The file${partial ? " part" : ""}:
${views[i]}
${extraContext ? `\n${extraContext}\n` : ""}
Answer with EXACTLY one line per criterion, in order, and nothing else:
1: MET
2: NOT MET — the reason it fails
3: NOT IN THIS PART`,
        },
      ],
      temperature: 0,
      maxTokens: 400,
      budget,
      preferred: LIGHT_MODEL,
    });
    if (!result.ok) continue;
    allVerdicts.push(parseCriterionVerdicts(result.text, criteria.length));
  }
  if (!allVerdicts.length) return [];
  // A criterion is unmet only when at least one view looked and found it
  // missing, and no view found the code that delivers it.
  return unmetCriteria(criteria, allVerdicts);
}

/**
 * STEP 2 — VERIFY (self-review), in increasing order of cost:
 *  1. deterministic audit (regexes, structure, sandbox contract),
 *  2. RUNTIME smoke test — the artifact's own JavaScript is executed in a headless
 *     DOM and its controls are clicked, so a page that loads but throws is
 *     caught here instead of in front of the user,
 *  3. a critic model pass, only when the cheap checks found nothing wrong.
 * Returns an empty list when the build is shippable.
 */
async function reviewArtifact(
  html: string,
  toolSpec: string,
  plan: string | null,
  budget?: ModelBudget,
  // The caller may pass a memoised runner so the round's own runtime re-check
  // reuses this result instead of executing the same file a second time.
  runSmoke: (source: string) => SmokeResult = smokeTestHtml,
): Promise<string[]> {
  const audit = auditArtifactHtml(html);
  if (hasBlockingIssues(audit)) return formatAuditReport(audit);

  // Runtime verification. Executing generated code must never be able to break
  // a build, so any harness failure degrades to "no runtime findings".
  let runtimeFindings: RuntimeIssue[] = [];
  let smoke: SmokeResult | null = null;
  try {
    smoke = runSmoke(html);
    if (smoke.executed && !smoke.errors.length) {
      console.log(
        `[builder] runtime check passed: ${smoke.controls} control(s), ${smoke.dispatched} handler(s) exercised, ${smoke.bodyChars} rendered text char(s)${
          smoke.emptyRegions.length
            ? `, empty regions: ${smoke.emptyRegions.join(", ")}`
            : ""
        }`,
      );
    }
    runtimeFindings = smokeIssues(smoke);
    // A skipped runtime check is a blind spot, not a pass: without executing
    // the file the bot cannot see crashes or empty regions, and a rebuild
    // would repeat the same mistakes. Push the model to make it runnable.
    if (
      smoke &&
      !smoke.executed &&
      smoke.skipReason !== "artifact has no inline JavaScript"
    ) {
      runtimeFindings.push({
        code: "verification-skipped",
        severity: "warning",
        message: `The runtime check could not run (${smoke.skipReason}) — the bot is blind for this file. Make the artifact runnable in the headless DOM (inline scripts, no unbounded loops) so its behaviour and rendered output can be verified.`,
      });
    }
  } catch (err) {
    console.error(`[builder] runtime smoke test failed: ${String(err)}`);
  }
  if (runtimeFindings.length) {
    return [
      ...runtimeFindings.map((i) => `- [${i.severity}] ${i.message}`),
      ...formatAuditReport(audit),
    ];
  }

  const render =
    smoke?.executed === true
      ? `Rendered after boot: ${smoke.bodyChars} visible text character(s) in the page; ${smoke.controls} control(s); data regions still EMPTY: ${
          smoke.emptyRegions.length ? smoke.emptyRegions.join(", ") : "none"
        }.`
      : null;
  const critic = await critiqueArtifact(
    html,
    toolSpec,
    plan,
    false,
    render,
    audit,
    budget,
  );
  const report = formatAuditReport(audit);
  return [...report, ...critic.map((c) => `- ${c}`)];
}

/**
 * STEP 3 — WRITE ITS OWN TESTS. Smoke tests prove the page does not crash; they
 * cannot prove the feature works. So the agent reads back its own file and
 * writes a test suite against it — which is then executed in the same headless
 * DOM (see artifactTests.ts). Failing tests are blockers and feed the repair
 * loop, so the agent fixes its own bugs instead of shipping them.
 */
async function writeTests(
  html: string,
  toolSpec: string,
  plan: string | null,
  budget?: ModelBudget,
  project = false,
): Promise<string | null> {
  // The test author must see the REAL file. A typical build is ~20k chars, so
  // the old 14k cap cut out the middle — exactly where the ids and handlers
  // live — and the suite ended up guessing hooks that do not exist.
  const view =
    html.length > 32000
      ? `${html.slice(0, 24000)}\n\n[…middle omitted…]\n\n${html.slice(-6000)}`
      : html;
  const kind = project
    ? "a multi-file web app with a backend (bundled into one HTML document with Forje's DB data client)"
    : "a single-file HTML app that runs offline in a browser";
  const result = await completeModel({
    messages: [
      {
        role: "user",
        content: `You are writing the test suite for ${kind}.

What it must do: """${toolSpec}"""
${plan ? `\nPlan it was built from:\n${plan}\n` : ""}
The app:
${view}

${project ? PROJECT_TEST_CONTRACT : TEST_CONTRACT}

${domHooksPrompt(html)}
Reply with the \`\`\`js block ONLY — no prose, no explanation.`,
      },
    ],
    temperature: 0.2,
    maxTokens: 4000,
    budget,
    preferred: LIGHT_MODEL,
  });
  if (!result.ok) return null;
  return parseTestFile(result.text);
}

/** Pull a complete HTML document out of raw model output (fences/prose ok). */
function extractHtmlDocument(raw: string): string | null {
  let text = raw;
  const starts = [text.search(/<!DOCTYPE/i), text.search(/```/)].filter(
    (i) => i >= 0,
  );
  if (starts.length) text = text.slice(Math.min(...starts));
  const fenced = text.match(/```(?:html)?\s*([\s\S]*?<\/html>)\s*```/i);
  const doc =
    fenced?.[1] ?? text.match(/<!DOCTYPE[\s\S]*<\/html>/i)?.[0] ?? null;
  if (!doc) return null;
  const html = doc.trim();
  return /<html[\s\S]*<\/html>/i.test(html) ? html : null;
}

/**
 * STEP 3b — REPAIR THE TESTS. When a suite fails because it asserted a
 * formatting choice the app controls (a thousands separator, a currency
 * symbol, a date layout), repairing the HTML cannot help: the app is right and
 * the assertion is wrong. Rewriting the suite in place lets the loop fix the
 * assertion instead of bending working code to satisfy it, which is what used
 * to stall builds at the same pass-rate for two rounds and ship anyway.
 *
 * Returns null when the rewrite is unusable, in which case the caller keeps
 * the existing suite.
 */
async function repairTests(
  tests: string,
  html: string,
  toolSpec: string,
  run: TestRunResult,
  budget?: ModelBudget,
): Promise<string | null> {
  const failures = run.cases
    .filter((c) => !c.ok)
    .slice(0, 8)
    .map((c) => `- ${c.name}${c.error ? ` — ${c.error}` : ""}`)
    .join("\n");
  const result = await completeModel({
    messages: [
      {
        role: "user",
        content: `You wrote a test suite for a single-file HTML app, and ${run.failed} of its ${run.cases.length} tests FAILED when executed against the real app.

Your job: decide, per failure, WHICH SIDE IS WRONG, and rewrite the suite.
- If the APP is broken, keep the test exactly as it is — it is correctly catching a real defect.
- If the TEST is wrong (it hard-coded a number format, invented a selector, guessed a label, asserted something the app never promised, or held an element reference across a click that re-rendered the list so it read a STALE, detached node whose classes and text never change), FIX THE TEST to assert the real behaviour. Never bend the app to satisfy a bad test.

What the app must do: """${toolSpec}"""

The app:
${html}

The failing tests:
${failures}

The suite as it stands:
\`\`\`js
${tests}
\`\`\`

${TEST_CONTRACT}

${domHooksPrompt(html)}
Reply with the COMPLETE rewritten \`\`\`js block ONLY — no prose. Preserve every passing test unchanged, and keep every test name unchanged — do not drop, rename or weaken a test.`,
      },
    ],
    temperature: 0.2,
    maxTokens: 4000,
    budget,
    preferred: BUILD_MODEL,
  });
  if (!result.ok) return null;
  const parsed = parseTestFile(result.text);
  return parsed.trim().length > 0 ? parsed : null;
}

/**
 * Rewrite the suite, then prove the rewrite helped: it must keep every test,
 * keep every test name, and leave fewer failures behind. A rewrite that lost
 * a test or fixed nothing is rejected and the old suite is kept.
 */
async function repairTestSuite(
  tests: string,
  html: string,
  toolSpec: string,
  run: TestRunResult,
  budget?: ModelBudget,
): Promise<{
  tests: string;
  run: TestRunResult;
  fixed: number;
  names: string;
} | null> {
  const names = run.cases
    .filter((c) => !c.ok)
    .map((c) => c.name)
    .join(", ");
  const rewritten = await repairTests(tests, html, toolSpec, run, budget);
  if (!rewritten) return null;
  const rerun = await runArtifactTests(html, rewritten);
  // A rewrite may correct assertions, never delete them: a suite that lost a
  // test is rejected even when its pass-rate went up.
  const kept = testNames(rewritten);
  const dropped = testNames(tests).filter((n) => !kept.includes(n));
  if (dropped.length > 0) {
    console.log(
      `[builder] rejected test rewrite: dropped test(s) ${dropped.join(", ")}`,
    );
    return null;
  }
  if (rerun.failed >= run.failed) return null;
  return {
    tests: rewritten,
    run: rerun,
    fixed: run.failed - rerun.failed,
    names,
  };
}

/**
 * Compact system prompt for repairs. The full builder prompt is written for a
 * fresh build and is mostly irrelevant here; it also makes the model think
 * longer. Repair needs the contract and the failure, nothing else.
 */
function repairSystemPrompt(
  plan: string | null,
  revising: boolean,
  agentApp: boolean,
): string {
  return `You are Forje's Builder fixing a failed verification of a single-file HTML app. Output EXACTLY ONE complete HTML document: start with <!DOCTYPE html> and end with </html>.

REPAIR RULES:
- Fix the code so every failed check passes. Fix the cause; never hide an error in try/catch.
- Do not delete or weaken any test, and do not remove a feature that already works.
- If a failed check is itself wrong about the app (it asks for something the user never requested), keep the app's real behaviour; the pipeline fixes the test itself.
- Keep the same app, the same page title, file name and ids.
- Inline HTML, CSS and vanilla JS only. No external requests, frameworks or network calls.
- Close every brace, quote and function; guard every getElementById lookup.
- Escape every value inserted into innerHTML with an escapeHtml() helper: function escapeHtml(s){ return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }. Text such as "<script>" must render as visible text, never as real tags.
- Return the COMPLETE corrected file. Keep everything that already works identical. Do not explain your changes.${revising ? "\n- This is a revision of an existing artifact: apply the requested changes and keep every working feature." : ""}${agentApp ? "\n- This is a chat/assistant app: its chat must answer through its local intent engine, never a static mockup." : ""}${
    plan ? `\n\nBuild plan (keep its features and acceptance criteria):\n${plan.slice(0, 1200)}` : ""
  }`;
}

/**
 * STEP 3 — REPAIR. Hand the agent its own output plus the failed checks and
 * let it rewrite the file. Returns null when the rewrite is unusable, in
 * which case the caller keeps the previous (working) document.
 */
async function repairArtifact(
  html: string,
  toolSpec: string,
  plan: string | null,
  issues: string[],
  revising: boolean,
  _learnedGuidance: string | null,
  agentApp = false,
  testSource: string | null = null,
  budget?: ModelBudget,
  failingTests: string[] = [],
): Promise<{ html: string | null; busy: boolean; model?: string }> {
  // Show the model what its CURRENT file does when it runs — its own build,
  // seen the way the user sees it (visible text, runtime errors, empty data
  // regions) — so it repairs the real behaviour instead of guessing from the
  // source. A rebuild that never sees its render repeats the same mistakes.
  let render: string | null = null;
  try {
    render = describeRender(smokeTestHtml(html));
  } catch {
    render = null;
  }
  // Send only the failing test blocks, not the whole suite: the failing test
  // shows the exact hooks it drives, and the rest is unrelated context that
  // only slows the model down.
  let failingSource = "";
  if (testSource) {
    const blocks = failingTests
      .map((name) => suiteBlock(testSource, name))
      .filter((b): b is string => !!b);
    failingSource = blocks.length
      ? blocks.slice(0, 3).join("\n\n").slice(0, 6000)
      : testSource.slice(0, 4000);
  }
  const result = await completeModel({
    messages: [
      {
        role: "system",
        content: repairSystemPrompt(plan, revising, agentApp),
      },
      {
        role: "user",
        content: `Failed checks:\n${issues.map((i) => i.replace(/^- /, "")).join("\n")}\n\nWhat the CURRENT file does when it runs (the headless-browser view of what the user SEES — treat this as ground truth):\n${render ?? "(runtime view unavailable)"}\n\nOriginal request: ${toolSpec}\n${failingSource ? `\nFailing tests (from the suite you wrote — these show the ids and controls they drive):\n\`\`\`js\n${failingSource}\n\`\`\`\n` : ""}\nYour current file:\n\`\`\`html\n${html}\n\`\`\`\n\nMake the smallest fixes that make every failed check pass. Return the COMPLETE corrected HTML file only.`,
      },
    ],
    temperature: 0.3,
    // Repair is the most quality-critical call in the pipeline — it must use
    // the same strong model as the build, not whatever model happened to
    // succeed most recently.
    preferred: BUILD_MODEL,
    maxTokens: 14000,
    budget,
  });
  if (!result.ok) {
    console.error(
      `[builder] repair call failed: ${result.error.slice(0, 200)}`,
    );
    return {
      html: null,
      busy: result.error === GEMINI_RATE_LIMITED_MESSAGE,
    };
  }
  return {
    html: extractHtmlDocument(result.text),
    busy: false,
    model: result.model,
  };
}

/** Slice one function body out of the app by brace counting. */
function sliceFunction(src: string, start: number): string {
  let depth = 0;
  let seen = false;
  for (let i = start; i < src.length && i < start + 5000; i++) {
    if (src[i] === "{") {
      depth++;
      seen = true;
    } else if (src[i] === "}") {
      depth--;
      if (seen && depth === 0) return src.slice(start, i + 1);
    }
  }
  return src.slice(start, start + 1200);
}

/**
 * Only the parts of the app a failing test touches: the elements it looks up
 * and the functions it calls. A narrow view keeps the final round cheap and
 * keeps the model focused on one behaviour instead of rewriting the app.
 */
function appExcerpt(html: string, testSource: string): string {
  const ids = [
    ...testSource.matchAll(/getElementById\(\s*["'`]([\w-]+)["'`]\s*\)/g),
  ].map((m) => m[1]!);
  const classes = [
    ...testSource.matchAll(/querySelector(?:All)?\(\s*["'`]\.([\w-]+)["'`]/g),
  ].map((m) => m[1]!);
  const chunks: string[] = [];
  for (const id of [...new Set(ids)].slice(0, 8)) {
    const at = html.search(new RegExp(`id=["']${id}["']`));
    if (at < 0) continue;
    chunks.push(
      `/* element #${id} */\n${html.slice(Math.max(0, at - 200), at + 700)}`,
    );
  }
  for (const cls of [...new Set(classes)].slice(0, 4)) {
    const at = html.search(new RegExp(`class=["'][^"']*${cls}`));
    if (at < 0) continue;
    chunks.push(
      `/* element .${cls} */\n${html.slice(Math.max(0, at - 150), at + 500)}`,
    );
  }
  const names = [...testSource.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)].map(
    (m) => m[1]!,
  );
  for (const name of [...new Set(names)].slice(0, 8)) {
    const at = html.search(new RegExp(`function\\s+${name}\\s*\\(`));
    if (at < 0) continue;
    chunks.push(`/* function ${name} */\n${sliceFunction(html, at)}`);
  }
  return chunks.join("\n\n").slice(0, 8000) || html.slice(0, 4000);
}

/**
 * A narrow repair keeps the app's name and the hooks the failing test uses.
 * Returns the reason it was rejected, or null when the reply may ship — the
 * reason is logged so a rejection is never a mystery in the run output.
 */
function keepsApp(src: string, next: string, testSource: string): string | null {
  const title = (s: string) =>
    s.match(/<title>([^<]+)<\/title>/i)?.[1]?.trim() ?? "";
  if (title(src) && title(next) !== title(src))
    return `page title changed from "${title(src)}" to "${title(next)}"`;
  if (next.length < src.length * 0.6)
    return `reply is ${next.length} chars, under 60% of the ${src.length}-char file`;
  const ids = [
    ...testSource.matchAll(/getElementById\(\s*["'`]([\w-]+)["'`]\s*\)/g),
  ].map((m) => m[1]!);
  const lost = [...new Set(ids)].filter(
    (id) => !next.includes(`id="${id}"`) && !next.includes(`id='${id}'`),
  );
  if (lost.length) return `missing the id(s) the test uses: ${lost.join(", ")}`;
  return null;
}

/**
 * Final-round repair: one failing test, its error, and only the app parts it
 * touches. The reply must still be the complete file, but the change should be
 * small — this is the round that turns 6/7 into 7/7.
 */
async function repairArtifactFocused(
  html: string,
  toolSpec: string,
  failing: TestCaseResult,
  tests: string,
  budget?: ModelBudget,
): Promise<{ html: string | null; busy: boolean; model?: string }> {
  const testSource = suiteBlock(tests, failing.name) ?? tests.slice(0, 2500);
  const excerpt = appExcerpt(html, testSource);
  const result = await completeModel({
    messages: [
      {
        role: "system",
        content:
          repairSystemPrompt(null, false, false) +
          "\n\nNARROW REPAIR MODE: exactly one self-written test fails. Fix the behaviour it checks with the smallest possible change. Do not rewrite the app, do not rename it, do not remove any feature, and return the COMPLETE file.",
      },
      {
        role: "user",
        content: `The failing test:\n\`\`\`js\n${testSource}\n\`\`\`\n\nIts error when run against the real app: ${failing.error ?? "(no message)"}\n\nOriginal request: ${toolSpec}\n\nThe parts of the app this test touches (for focus):\n\`\`\`html\n${excerpt}\n\`\`\`\n\nThe COMPLETE current file (return this file corrected — keep every part this test does not touch identical):\n\`\`\`html\n${html}\n\`\`\`\n\nMake the smallest correction that makes this test pass without changing what the app does anywhere else. Keep the same page title and the same ids. Return the COMPLETE corrected file only (starts <!DOCTYPE html>, ends </html>).`,
      },
    ],
    temperature: 0.2,
    maxTokens: 12000,
    budget,
    preferred: BUILD_MODEL,
  });
  if (!result.ok) {
    console.error(
      `[builder] narrow repair failed: ${result.error.slice(0, 200)}`,
    );
    return {
      html: null,
      busy: result.error === GEMINI_RATE_LIMITED_MESSAGE,
    };
  }
  const next = extractHtmlDocument(result.text);
  const why = next ? keepsApp(html, next, testSource) : "reply was not a complete HTML document";
  if (!next || next.length < 200 || why) {
    console.error(`[builder] narrow repair rejected: ${why ?? "reply too short"}`);
    return { html: null, busy: false };
  }
  return { html: next, busy: false, model: result.model };
}

/** How many self-repair rounds a build may spend before shipping. */
const MAX_REPAIR_ROUNDS = 4;
/**
 * Hard cap on the model calls one payload of repair rounds may spend. Each
 * round costs up to two calls (repair + test rewrite); without a cap a model
 * that keeps failing could keep the action busy until the platform kills it.
 */
const MAX_BUILD_MODEL_CALLS = 16;
/** A repair that returns more than this is a runaway rewrite, not a fix. */
const MAX_ARTIFACT_CHARS = 240_000;
/**
 * Wall-clock budget for a MULTI-FILE project. A project costs more than a tool:
 * the plan, several files, a test suite written against those files, and the
 * repair rounds those failing tests can trigger.
 */
const PROJECT_BUDGET_MS = 330_000;

/**
 * Wall-clock budget for one build. The agent plans, generates, reviews and
 * possibly repairs — several 10k-token calls — so it must stop adding work and
 * ship the best document it already has before the action runs out of time.
 */
const BUILD_BUDGET_MS = 420_000;
/** Minimum head-room required before starting another multi-minute step. */
const STEP_MIN_BUDGET_MS = 45_000;
/**
 * A round that only re-runs tests and repairs the file is cheap, so it may
 * start with far less head-room than the initial plan/build/test steps.
 */
const TEST_ROUND_MIN_BUDGET_MS = 20_000;

/** Agent stages published to the chat so the UI can show live progress. */
type BuildStage = "plan" | "build" | "test" | "review" | "repair" | "report";

/**
 * Build an artifact the way an agent should: PLAN → GENERATE → SELF-REVIEW →
 * REPAIR. When `currentHtml` is provided the model revises that artifact
 * instead of building from scratch. If generation is cut off by the token cap
 * the document is continued (up to 3 times) so the artifact is never
 * truncated.
 */
async function generateTool(
  toolSpec: string,
  conversation: Array<{ role: "user" | "assistant"; content: string }>,
  currentHtml: string | null,
  learnedGuidance: string | null = null,
  onStage?: (stage: BuildStage) => void,
  memoryBrief: string | null = null,
  ctx?: GenericActionCtx<DataModel>,
  deadlineMs?: number,
): Promise<{
  title: string;
  description: string;
  html: string;
  tests: string | null;
  testReport: TestCaseResult[] | null;
  facts: BuildFact[];
  /** Measured contrast results, for the report tab's visual preview. */
  contrast: ContrastFinding[];
  /** Which model wrote the shipped build; "unknown" when none was named. */
  modelTier: ModelTier;
  /** Repair-loop numbers: rounds used, model calls, tests before/after. */
  stats: {
    rounds: number;
    modelCalls: number;
    testsBefore: { passed: number; total: number } | null;
    testsAfter: { passed: number; total: number } | null;
  };
} | null> {
  void conversation;
  const revising = currentHtml !== null;
  // Chatbot / assistant / agent builds get extra rules so the artifact is a
  // working conversational app, not a static chat mockup.
  const agentApp = isAgentAppRequest(toolSpec);
  const startedAt = Date.now();
  const effectiveBudgetMs = capBuildBudgetMs(
    BUILD_BUDGET_MS,
    deadlineMs ?? startedAt + BUILD_BUDGET_MS,
    startedAt,
  );
  const timeLeft = (): number => effectiveBudgetMs - (Date.now() - startedAt);
  /**
   * Shared attempt counter: every Gemini HTTP attempt (retries included) is
   * counted here, so the build cannot run past its call cap.
   */
  const budget: ModelBudget = {
    calls: 0,
    max: MAX_BUILD_MODEL_CALLS,
    deadline: startedAt + effectiveBudgetMs,
  };

  // THINK first: the plan defines the target and the acceptance criteria used
  // by the self-review below. If planning fails the build still proceeds.
  onStage?.("plan");
  const plan = await planArtifact(
    toolSpec,
    revising,
    learnedGuidance,
    false,
    budget,
    ctx,
  );

  const reviseBlock = currentHtml
    ? [
        "",
        "",
        "You are REVISING an existing artifact. Current HTML:",
        "```html",
        currentHtml.slice(0, 16000),
        "```",
        "",
        "Apply the requests in the spec and return the COMPLETE updated file (starts <!DOCTYPE html>, ends </html>). Keep everything that already works.",
      ].join("\n")
    : "";

  // Reasoning models burn tokens on hidden thinking before writing code, and a
  // full multi-section website is long — so the budget is generous, with one
  // larger retry if the first attempt fails. The model-fallback chain in
  // completeModel() handles dead/blocked models.
  const budgets = [10000, 14000];
  let lastError = "unknown error";
  /** The gateway model that actually answered, for the tier and the report. */
  let servedModel: string | undefined;
  /** Its tier; "unknown" unless a provider named the model. */
  let modelTier: ModelTier = "unknown";
  for (let attempt = 0; attempt < budgets.length; attempt++) {
    // A full regeneration only earns its cost when there is time left for it.
    if (attempt > 0 && timeLeft() < STEP_MIN_BUDGET_MS) break;
    onStage?.("build");
    const result = await completeModel({
      preferred: attempt === 0 ? LIGHT_MODEL : BUILD_MODEL,
      messages: [
        {
          role: "system",
          content: builderSystemPrompt(
            learnedGuidance,
            revising,
            plan,
            agentApp,
            memoryBrief,
          ),
        },
        {
          role: "user",
          content: `Build this: ${toolSpec}${reviseBlock}`,
        },
      ],
      temperature: 0.4,
      maxTokens: budgets[attempt] ?? 2000,
      budget,
    });

    if (!result.ok) {
      lastError = result.error;
      console.error(
        `[generateTool] attempt ${attempt + 1} failed: ${lastError}`,
      );
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      continue;
    }

    const raw0 = result.text;
    if (!raw0) {
      lastError = "empty response from model";
      continue;
    }

    // Some reasoning models emit a "thinking process" preamble before the
    // artifact; strip everything before <!DOCTYPE or the opening fence.
    let full = raw0;
    const starts = [full.search(/<!DOCTYPE/i), full.search(/```/)].filter(
      (i) => i >= 0,
    );
    const start = starts.length ? Math.min(...starts) : 0;
    if (start > 0) full = full.slice(start);

    // CONTINUATION LOOP: if the document was cut off before </html> (token-cap
    // truncation), ask the model to continue exactly where it stopped instead
    // of salvaging a broken half-file. Up to 3 continuations.
    const MAX_CONTINUATIONS = 3;
    let continuations = 0;
    while (!/<\/html>/i.test(full) && continuations < MAX_CONTINUATIONS) {
      continuations++;
      const cont = await completeModel({
        preferred: attempt === 0 ? LIGHT_MODEL : BUILD_MODEL,
        messages: [
          {
            role: "system",
            content:
              builderSystemPrompt(
                learnedGuidance,
                revising,
                plan,
                agentApp,
                memoryBrief,
              ) +
              "\n\nCONTINUATION MODE: The document below is INCOMPLETE — generation was cut off. Continue it EXACTLY where it stops. Output ONLY the raw continuation (the next characters of the file), starting mid-tag/mid-line exactly where the excerpt ends. Do NOT repeat content already written. Do NOT restart the document. Do NOT add commentary or fences.",
          },
          {
            role: "user",
            content: `The file so far (it ends mid-line, possibly mid-tag):\n\n${full.slice(-6000)}\n\nContinue the file from exactly this point.`,
          },
        ],
        temperature: 0.2,
        maxTokens: 4000,
        budget,
      });
      if (!cont.ok) {
        lastError = cont.error;
        break;
      }
      let addition = cont.text;
      // The continuation may itself be padded with fences or prose; trim to
      // the code-ish body if fences are present.
      const fenceMatch = addition.match(/```(?:html)?\s*([\s\S]*?)```/i);
      if (fenceMatch?.[1] && fenceMatch[1].length > 20)
        addition = fenceMatch[1];
      // If the model restarted the whole document, prefer the fresh copy.
      if (/^<!DOCTYPE/i.test(addition.trim())) {
        full = addition.trim();
      } else {
        // Drop a duplicated leading fence/prose before appending.
        full += addition;
      }
    }

    // Extract the HTML document (model may wrap it in fences or prose).
    const fence = full.match(/```(?:html)?\s*([\s\S]*?<\/html>)\s*```/i);
    let doc = fence?.[1] ?? full.match(/<!DOCTYPE[\s\S]*<\/html>/i)?.[1];

    // Truncation salvage (last resort after failed continuations): close the
    // open <script> and </html> so the sandbox can still render what was built.
    if (!doc && /<html/i.test(full) && full.length > 1500) {
      doc = `${full.trim()}\n</script></body></html>`;
    }
    if (!doc) {
      lastError = "model did not return a complete HTML document";
      continue;
    }
    let html = doc.trim();
    if (!/<html[\s\S]*<\/html>/i.test(html) || html.length < 200) {
      lastError = "HTML document incomplete";
      continue;
    }
    // Which model produced this document: the attempt only says which model
    // was asked for, and the gateway chain may answer with a different one.
    servedModel = result.model;
    modelTier = tierForModel(servedModel);

    // SELF-REVIEW + SELF-WRITTEN TESTS + SELF-REPAIR: the agent checks its own
    // build against the plan and the sandbox contract, writes tests for the
    // features it just built, runs them, and rewrites whatever fails instead of
    // shipping the first draft. A failed repair keeps the working document.
    let tests: string | null = null;
    let testRun: TestRunResult | null = null;
    /** Repair rounds actually run, and every model call spent on the build. */
    let rounds = 0;
    /** Set when a repair could not run because Google was busy. */
    let busyNote: string | null = null;
    /** Test results of the first run, kept for the build report. */
    let testsBefore: { passed: number; total: number } | null = null;
    /** Notes about self-written tests the loop had to correct. */
    const testNotes: string[] = [];
    // One smoke result per exact file. The review already runs the document in
    // the headless DOM, so the round's own re-check asks the same question
    // about the same file: reuse that answer instead of running it twice.
    let smokeCache: { html: string; result: SmokeResult } | null = null;
    const runSmoke = (source: string): SmokeResult => {
      if (smokeCache && smokeCache.html === source) return smokeCache.result;
      const result = smokeTestHtml(source);
      smokeCache = { html: source, result };
      return result;
    };
    /**
     * Correct a suite whose own assertion is the defect. Returns true when the
     * rewrite was accepted (it keeps every test and fixes at least one).
     */
    const correctTests = async (): Promise<boolean> => {
      if (!tests || !testRun?.ran) return false;
      if (timeLeft() < TEST_ROUND_MIN_BUDGET_MS || budget.calls >= budget.max)
        return false;
      try {
        const fixed = await repairTestSuite(
          tests,
          html,
          toolSpec,
          testRun,
          budget,
        );
        if (!fixed) return false;
        testNotes.push(
          `${fixed.fixed} self-written test(s) had wrong assertions (invented hook / value compared to a quoted copy); corrected them: ${fixed.names.slice(0, 140)}`,
        );
        tests = fixed.tests;
        testRun = fixed.run;
        console.log(
          `[builder] corrected a wrong test: ${testRun.passed}/${testRun.cases.length} passing`,
        );
        return true;
      } catch (err) {
        console.error(`[builder] could not repair tests: ${String(err)}`);
        return false;
      }
    };

    // The loop is now driven by whatever is still broken. Round 0 does the
    // full review (audit + runtime + critic); later rounds go straight to the
    // failing checks, so the four repair rounds are spent on real defects
    // instead of re-running a costly review that already passed.
    for (let round = 0; round < MAX_REPAIR_ROUNDS; round++) {
      const budgetLeft = tests ? TEST_ROUND_MIN_BUDGET_MS : STEP_MIN_BUDGET_MS;
      if (timeLeft() < budgetLeft || budget.calls >= budget.max) {
        console.log(
          `[builder] loop stops: ${Math.round(timeLeft() / 1000)}s left, ${budget.calls} attempt(s)`,
        );
        break;
      }
      let issues: string[] = [];
      if (round === 0) {
        try {
          onStage?.("review");
          issues = await reviewArtifact(html, toolSpec, plan, budget, runSmoke);
        } catch (err) {
          console.error(`[builder] self-review failed: ${String(err)}`);
        }
      }

      // Second, independent pass: re-check the plan's "Done when" criteria on
      // their own. Runs on round 0 and again as a final gate below.
      if (round === 0 && timeLeft() >= STEP_MIN_BUDGET_MS) {
        try {
          const unmet = await verifyDoneWhen(html, toolSpec, plan, budget);
          if (unmet.length) {
            issues.push(
              ...unmet.map((u) => `- [blocker] ${u.replace(/^-\s*/, "")}`),
            );
          }
        } catch (err) {
          console.error(`[builder] done-when verify failed: ${String(err)}`);
        }
      }

      // Write and RUN the agent's own test suite — once, and only while there
      // is budget left for the extra model call.
      if (!tests && timeLeft() >= STEP_MIN_BUDGET_MS) {
        try {
          onStage?.("test");
          tests = await writeTests(html, toolSpec, plan, budget);
          if (tests) {
            testRun = await runArtifactTests(html, tests);
            testsBefore = {
              passed: testRun.passed,
              total: testRun.cases.length,
            };
            console.log(
              `[builder] self-written tests: ${testRun.passed}/${testRun.cases.length} passing`,
            );
          }
        } catch (err) {
          console.error(`[builder] could not write tests: ${String(err)}`);
        }
      }
      // A test that dereferenced a missing element, compared a number with a
      // quoted copy of itself, or asked for a class the app never uses is
      // WRONG — no rewrite of the app can make it pass. Correct the suite FIRST,
      // before spending a full-file app rewrite on it.
      const defects = (testRun?.cases ?? []).filter(
        (c) => !c.ok && isTestDefect(c, html, tests ?? undefined),
      );
      const corrected = defects.length > 0 && (await correctTests());
      if (testRun?.ran) {
        // Ignore a test defect only when this round's rewrite corrected it. If
        // it did not, keep it as a blocker so the round never ends with a
        // failing suite and no issue at all.
        const appRun: TestRunResult = corrected
          ? testRun
          : {
              ...testRun,
              cases: testRun.cases.filter((c) => !defects.includes(c)),
            };
        issues.push(...testIssues(appRun).map((i) => `- ${i.message}`));
        if (!corrected && defects.length && !issues.length) {
          issues.push(
            `- [blocker] ${defects.length} test(s) use hooks or assertions the app cannot satisfy (${defects
              .map((c) => c.name)
              .join(
                " | ",
              )}), and the suite rewrite did not fix them. Make the app match what the test checks, or fix the real behaviour it describes.`,
          );
        }
      }

      // The loop used to look for runtime errors only in round 0 (inside the
      // review). A repair could add a crash after that check, and the loop
      // still stopped on green tests — the report then called the crashing
      // build "not clean" only at the end, with no round left to fix it. This
      // check is local, so it costs no model call.
      if (!issues.length) {
        try {
          issues.push(
            ...smokeIssues(runSmoke(html))
              .filter((i) => i.severity === "blocker")
              .map((i) => `- ${i.message}`),
          );
        } catch (err) {
          console.error(`[builder] runtime re-check failed: ${String(err)}`);
        }
      }
      if (!issues.length) break;
      if (timeLeft() < TEST_ROUND_MIN_BUDGET_MS || budget.calls >= budget.max) {
        console.log(
          `[builder] stopping with ${issues.length} issue(s): budget or call cap reached`,
        );
        break;
      }
      rounds++;
      console.log(
        `[builder] round ${rounds}: ${issues.length} issue(s) — repairing`,
      );
      console.log(
        `[builder]   failing tests: ${
          (testRun?.cases ?? [])
            .filter((c) => !c.ok)
            .map((c) => `${c.name} (${(c.error ?? "").slice(0, 80)})`)
            .join(" | ") || "none"
        }`,
      );
      onStage?.("repair");
      const failing = (testRun?.cases ?? []).filter((c) => !c.ok);
      // A narrow repair — one failing test, its error and only the app parts
      // it touches — is the round that turns 6/7 into 7/7. It used to run only
      // in the LAST allowed round, so earlier rounds rewrote the whole file for
      // a single failure and risked breaking what already worked. Use it as
      // soon as it applies, and only when nothing else needs the rewrite.
      const narrow =
        failing.length === 1 &&
        tests !== null &&
        issues.length === failing.length;
      let repaired = await (narrow
        ? repairArtifactFocused(html, toolSpec, failing[0]!, tests!, budget)
        : repairArtifact(
            html,
            toolSpec,
            plan,
            issues,
            revising,
            learnedGuidance,
            agentApp,
            tests,
            budget,
            failing.map((c) => c.name),
          ));
      if (!repaired.html && !repaired.busy) {
        // A rate-limited, truncated or empty reply is not a defect in the file.
        // Retry once when there is time for another full repair call; when the
        // build is nearly out of time, keep the working document and ship.
        if (timeLeft() < STEP_MIN_BUDGET_MS || budget.calls >= budget.max) {
          console.log(
            `[builder] repair returned nothing with ${Math.round(timeLeft() / 1000)}s left — skipping the retry`,
          );
        } else {
          console.log(
            "[builder] repair returned nothing — waiting 5s and retrying once",
          );
          await new Promise((r) => setTimeout(r, 5_000));
          // A narrow reply that changed too much is rejected, so retry with the
          // full repair instead of repeating the same narrow request.
          repaired = await repairArtifact(
            html,
            toolSpec,
            plan,
            issues,
            revising,
            learnedGuidance,
            agentApp,
            tests,
            budget,
            failing.map((c) => c.name),
          );
        }
      }
      if (!repaired.html && repaired.busy) {
        // The model is busy, not the app. Keep the last good file and say so
        // in plain words instead of calling the tool broken.
        busyNote =
          "The repair could not run because Google was busy. The last good file is kept. Send the request again to retry the repair.";
        console.log("[builder] stopping: Google was busy");
        break;
      }
      // A rewrite this large is a runaway generation, not a repair: keep the
      // working document that is already in hand.
      if (!repaired.html || repaired.html.length < 200) {
        console.log(
          "[builder] repair returned nothing — keeping the previous file",
        );
        break;
      }
      if (repaired.html.length > MAX_ARTIFACT_CHARS) {
        console.error(
          `[builder] repair returned ${repaired.html.length} chars — over the cap, keeping the previous file`,
        );
        break;
      }
      html = repaired.html;
      // The repair rewrote the shipped file, so its model is the one that
      // counts — and the chain may have answered with another model again.
      servedModel = repaired.model;
      modelTier = tierForModel(repaired.model);
      // Re-run the suite against the repaired file so the next round — and the
      // report the user reads — describe the file that actually ships.
      if (tests) {
        try {
          testRun = await runArtifactTests(html, tests);
        } catch {
          testRun = null;
        }
      }

      // If tests STILL fail after the HTML was repaired, the assertion itself
      // may be the defect — a hard-coded thousands separator, an invented
      // label. Editing the HTML again cannot fix that; rewriting the test can.
      if (!corrected && testRun?.ran && testRun.failed > 0) {
        await correctTests();
      }
    }

    // The report must describe the shipped file, so run both checks one last
    // time against the final HTML. These are local, so they cost nothing.
    let smoke: SmokeResult | null = null;
    try {
      // A repair may have changed the file since the last run; if not, this is
      // the same answer the round already got.
      smoke = runSmoke(html);
    } catch {
      smoke = null;
    }
    if (tests) {
      try {
        testRun = await runArtifactTests(html, tests);
      } catch {
        testRun = null;
      }
    }

    // Final independent re-check of the plan's "Done when" criteria against the
    // shipped file. Costs one model call; skipped when the budget is gone.
    let doneWhenUnmet: string[] = [];
    if (timeLeft() >= STEP_MIN_BUDGET_MS && budget.calls < budget.max) {
      try {
        doneWhenUnmet = await verifyDoneWhen(html, toolSpec, plan, budget);
      } catch (err) {
        console.error(
          `[builder] final done-when verify failed: ${String(err)}`,
        );
      }
    }

    const facts: BuildFact[] = [
      {
        label: "Planned",
        detail: plan
          ? "wrote the plan and its acceptance criteria first"
          : "planned and built in one pass",
        ok: true,
      },
      {
        label: "Built",
        detail: `single-file app · ${html.split("\n").length} lines`,
        ok: true,
      },
      {
        label: "Model",
        detail:
          modelTier === "unknown"
            ? "the provider did not name its model, so the tier is unknown"
            : `${modelTier} pass (${servedModel}) — the model that wrote the shipped file`,
        ok: true,
      },
      {
        label: "Ran it",
        detail:
          smoke && smoke.executed
            ? `${smoke.controls} controls exercised in a headless browser · rendered ${smoke.bodyChars} chars of visible text · ${
                smoke.emptyRegions.length
                  ? `EMPTY regions: ${smoke.emptyRegions.join(", ")}`
                  : "no empty regions"
              }${
                smoke.errors.length
                  ? ` · ${smoke.errors.length} runtime error(s)`
                  : " · no crashes"
              }`
            : (smoke?.skipReason ?? "runtime check skipped"),
        ok:
          smoke !== null &&
          smoke.executed &&
          !smoke.errors.length &&
          smoke.bodyChars > 0 &&
          !smoke.emptyRegions.length,
      },
      {
        label: "Own tests",
        detail:
          testRun && testRun.ran
            ? `${testRun.passed}/${testRun.cases.length} passing${
                rounds
                  ? ` after ${rounds} repair round(s)${testsBefore ? ` (first run: ${testsBefore.passed}/${testsBefore.total})` : ""}`
                  : ""
              }`
            : (testRun?.skipReason ?? "no tests written"),
        ok: testRun !== null && testRun.ran && testRun.failed === 0,
      },
    ];

    // The loop's own numbers, so a report can say how much work a build took.
    facts.push({
      label: "Repair loop",
      detail: `${rounds} repair round(s) · ${budget.calls} model attempt(s)${
        testsBefore
          ? ` · tests ${testsBefore.passed}/${testsBefore.total} → ${testRun?.passed ?? 0}/${testRun?.cases.length ?? testsBefore.total}`
          : ""
      }`,
      ok: true,
    });
    for (const note of testNotes.slice(0, 2)) {
      facts.push({ label: "Fixed a test", detail: note, ok: true });
    }

    // What survived the repair loop, if anything — the report must never
    // claim a clean run when the final file still has blockers. A rebuild that
    // "saw nothing" was exactly this blind spot.
    const finalBlockers = [
      ...(smoke
        ? smokeIssues(smoke)
            .filter((i) => i.severity === "blocker")
            .map((i) => i.message)
        : []),
      // A busy model is not a defect in the tool: the report says so in plain
      // words instead of marking a working build as broken.
      ...(testRun?.ran && testRun.failed > 0 && !busyNote
        ? [
            `${testRun.failed} of ${testRun.cases.length} self-written test(s) still fail: ${testRun.cases
              .filter((c) => !c.ok)
              .slice(0, 6)
              .map((c) => c.name)
              .join(", ")}`,
          ]
        : []),
      ...doneWhenUnmet.map(
        (u) =>
          `Done-when criterion unmet: ${u
            .replace(/^-\s*/, "")
            .replace(/^Done-when criterion unmet:\s*/i, "")}`,
      ),
    ];
    if (busyNote) {
      facts.push({ label: "Google was busy", detail: busyNote, ok: true });
    }
    if (finalBlockers.length) {
      facts.push({
        label: "Still failing",
        detail: `${finalBlockers.length} issue(s) survived the repair loop — this build is NOT clean: ${finalBlockers
          .slice(0, 3)
          .map((m) => m.slice(0, 160))
          .join(" | ")}`,
        ok: false,
      });
    }

    // Title from <title> or first heading.
    const titleTag = html.match(/<title>([^<]+)<\/title>/i)?.[1]?.trim();
    const hTag = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
    const title = (
      titleTag ||
      stripTagsLocal(hTag || "") ||
      "Custom Tool"
    ).slice(0, 60);

    return {
      title,
      description: toolSpec.slice(0, 200),
      html,
      tests,
      testReport: testRun?.ran ? testRun.cases : null,
      facts,
      contrast: contrastFindings(auditAccessibility(html)),
      modelTier,
      stats: {
        rounds,
        modelCalls: budget.calls,
        testsBefore,
        testsAfter: testRun?.ran
          ? { passed: testRun.passed, total: testRun.cases.length }
          : null,
      },
    };
  }
  console.error(`[generateTool] all attempts failed: ${lastError}`);
  return null;
}

/** The Project Builder's system prompt: a multi-file app with a live backend. */
function projectSystemPrompt(
  learnedGuidance: string | null,
  plan: string | null,
  appKey: string,
  memoryBrief: string | null,
  revising: boolean,
): string {
  return `You are Forje's Project Builder — an autonomous software engineer. You do not ship mockups: you ship a real multi-file app with a working backend, and Forje runs your own tests before your user ever sees it.

THIS APP IS BOUND TO THE DATA STORE "${appKey}". The backend is already deployed. Forje injects the client at runtime: you never write fetch(), never write your own storage layer, and never fake persistence with a module-level array. Call DB.list / DB.save / DB.remove / DB.clear.

${PROJECT_FORMAT}

${PROJECT_TEST_CONTRACT}

${dataClientContract(appKey)}

HARD RULES:
- index.html is a COMPLETE document (<!DOCTYPE html> … </html>) carrying every \`id\` your JavaScript looks up. All CSS lives in styles.css; all JavaScript lives in app.js.
- No external requests of any kind: no CDN, no web fonts, no images by remote URL, no fetch, no imports. System font stack; inline SVG or base64 data URLs for graphics.
- Vanilla JS only (ES2020). No frameworks, no build step, no bundler config.
- Real logic, never gambware: no Math.random() in business logic — seed demo data deterministically (fixed seed or hardcoded records) and compute every visible result with a real rule. Style to the 2026 vanilla standard: :root custom properties for the palette, grid/flex layout, clamp() type, tabular-nums on numbers, real transitions.
- Every control must work end to end: create, edit, delete, search/filter, totals, validation with inline errors and a success state.
- The app is RUN in a headless DOM and your tests.js is EXECUTED, so one null reference or one dead handler is caught before shipping.\n- REAL BACKEND POWER: beyond DB.list/save/remove/clear, you may define custom backend functions (queries/mutations) for this app. Emit them in a file named functions.js using this marker, one per function:\n  // @function name query|mutation\n  async function name(ctx, args) { /* body; use ctx.list/get/put/remove/clear and return a value */ }\n  Forje stores and runs them; the app calls them with await DB.call(name, args).
- Never wrap working code in try/catch to hide an error — fix the cause.
- Output ONLY the file sections. No prose before or after them.
- If you run low on output budget, cut scope (fewer screens, simpler CSS) — never stop mid-file; an unclosed document is a failed build.${
    plan
      ? `\n\nTHE PLAN you must implement exactly (do not re-invent it, skip nothing):\n${plan}`
      : ""
  }${memoryBrief ? `\n\n${MEMORY_BUILD_NOTE}\n${memoryBrief}` : ""}${
    revising
      ? "\n\nYou are REVISING an existing project. Return the COMPLETE set of files — every file, not only the ones that change."
      : ""
  }${
    learnedGuidance
      ? `\n\nEXPERT GUIDANCE (learned live from current web research):\n${learnedGuidance.slice(0, 1200)}`
      : ""
  }`;
}

/** Render a project back into the wire format, so a revision can edit it. */
function renderProjectFiles(files: ProjectFile[]): string {
  return files
    .map(
      (f) =>
        `=== FILE: ${f.path} ===\n\`\`\`${f.language}\n${f.content.slice(0, 12000)}\n\`\`\``,
    )
    .join("\n\n");
}

/** Plain words for the user when a build spends all of its model calls. */
const BUILD_CALL_CAP_MESSAGE =
  "The build reached its model-call limit before it finished.";

/** A project is only usable when it has a closed entry document and real JS. */
function projectLooksComplete(raw: string): boolean {
  const files = parseProjectFiles(raw);
  const entry = entryFile(files);
  if (!entry || !/<\/html>\s*$/i.test(entry.content.trim())) return false;
  return files.some((f) => f.language === "javascript");
}

/** Ask the builder to fix its own project and return the whole file set. */
async function repairProject(
  files: ProjectFile[],
  toolSpec: string,
  plan: string | null,
  issues: string[],
  appKey: string,
  learnedGuidance: string | null,
  memoryBrief: string | null,
  budget?: ModelBudget,
): Promise<{ files: ProjectFile[] | null; model?: string }> {
  // The repairer must see what the current bundle RENDERS, not only the
  // failed checks — same as the single-file path.
  let render: string | null = null;
  try {
    render = describeRender(smokeTestHtml(bundleProject(files, appKey) ?? ""));
  } catch {
    render = null;
  }
  const result = await completeModel({
    messages: [
      {
        role: "system",
        content: projectSystemPrompt(
          learnedGuidance,
          plan,
          appKey,
          memoryBrief,
          true,
        ),
      },
      {
        role: "user",
        content: `Failed checks:\n${issues
          .map((i) => i.replace(/^- /, ""))
          .join(
            "\n",
          )}\n\nWhat the CURRENT files do when the bundle runs (the headless-browser view of what the user SEES — treat this as ground truth):\n${
          render ?? "(runtime view unavailable)"
        }\n\nOriginal request: ${toolSpec}\n\nYour current project:\n${renderProjectFiles(
          files,
        )}\n\nReturn the COMPLETE corrected set of files (same format, starting with === FILE: index.html ===). Keep everything that already works.`,
      },
    ],
    temperature: 0.3,
    preferred: BUILD_MODEL,
    maxTokens: 16000,
    budget,
  });
  if (!result.ok) return { files: null };
  const parsed = parseProjectFiles(result.text);
  return { files: parsed.length ? parsed : null, model: result.model };
}

/**
 * Build a real multi-file app: PLAN → GENERATE FILES → COMPILE + RUN + TEST →
 * REPAIR. The difference from a single-file tool is that the output is a set of
 * files bound to a live per-user backend, verified by compiling every file,
 * running the bundle in a headless DOM and executing the agent's own tests.
 */
async function generateProject(
  toolSpec: string,
  currentFiles: ProjectFile[] | null,
  appKey: string,
  learnedGuidance: string | null = null,
  memoryBrief: string | null = null,
  onStage?: (stage: BuildStage) => void,
  ctx?: GenericActionCtx<DataModel>,
  deadlineMs?: number,
): Promise<{
  title: string;
  description: string;
  files: ProjectFile[];
  tests: string | null;
  testReport: TestCaseResult[] | null;
  facts: BuildFact[];
  contrast: ContrastFinding[];
  modelTier: ModelTier;
} | null> {
  const revising = currentFiles !== null && currentFiles.length > 0;
  const startedAt = Date.now();
  const effectiveBudgetMs = capBuildBudgetMs(
    PROJECT_BUDGET_MS,
    deadlineMs ?? startedAt + PROJECT_BUDGET_MS,
    startedAt,
  );
  const timeLeft = (): number => effectiveBudgetMs - (Date.now() - startedAt);
  /** Shared call cap and wall-clock deadline for every step of this project. */
  const budget: ModelBudget = {
    calls: 0,
    max: MAX_BUILD_MODEL_CALLS,
    deadline: startedAt + effectiveBudgetMs,
  };

  onStage?.("plan");
  const plan = await planArtifact(
    toolSpec,
    revising,
    learnedGuidance,
    true,
    budget,
    ctx,
  );

  const reviseBlock = revising
    ? [
        "",
        "",
        "You are REVISING an existing project. Its current files:",
        renderProjectFiles(currentFiles!),
        "",
        "Apply the requested changes and return the COMPLETE set of files.",
      ].join("\n")
    : "";

  const budgets = [14000, 16000];
  let lastError = "unknown error";
  /** The gateway model that actually answered, for the tier and the report. */
  let servedModel: string | undefined;
  /** Its tier; "unknown" unless a provider named the model. */
  let modelTier: ModelTier = "unknown";
  for (let attempt = 0; attempt < budgets.length; attempt++) {
    if (
      attempt > 0 &&
      (timeLeft() < STEP_MIN_BUDGET_MS || budget.calls >= budget.max)
    )
      break;
    onStage?.("build");
    const result = await completeModel({
      preferred: attempt === 0 ? LIGHT_MODEL : BUILD_MODEL,
      messages: [
        {
          role: "system",
          content: projectSystemPrompt(
            learnedGuidance,
            plan,
            appKey,
            memoryBrief,
            revising,
          ),
        },
        {
          role: "user",
          content: `Build this project: ${toolSpec}${reviseBlock}`,
        },
      ],
      temperature: 0.35,
      maxTokens: budgets[attempt] ?? 14000,
      budget,
    });
    if (!result.ok) {
      lastError = result.error;
      console.error(
        `[generateProject] attempt ${attempt + 1} failed: ${lastError}`,
      );
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      continue;
    }

    let raw = result.text ?? "";
    // CONTINUATION: a multi-file project can be cut off mid-file by the token
    // cap. Continue the file list rather than shipping a half project.
    let continuations = 0;
    while (
      !projectLooksComplete(raw) &&
      continuations < 2 &&
      timeLeft() >= STEP_MIN_BUDGET_MS
    ) {
      continuations++;
      const cont = await completeModel({
        preferred: attempt === 0 ? LIGHT_MODEL : BUILD_MODEL,
        messages: [
          {
            role: "system",
            content: `${projectSystemPrompt(
              learnedGuidance,
              plan,
              appKey,
              memoryBrief,
              revising,
            )}\n\nCONTINUATION MODE: your output was cut off by the token limit. Continue the file list EXACTLY where it stops. If you were mid-file, continue that file's raw content; if a file had just ended, start the next one with \`=== FILE: path ===\` on its own line. Output ONLY the continuation — no fences, no commentary, no repeated content.`,
          },
          {
            role: "user",
            content: `The project so far (it ends mid-line):\n\n${raw.slice(-6000)}\n\nContinue exactly from this point.`,
          },
        ],
        temperature: 0.2,
        maxTokens: 6000,
        budget,
      });
      if (!cont.ok) {
        lastError = cont.error;
        break;
      }
      let addition = cont.text;
      const fenced = addition.match(/```(?:html|js|css)?\s*([\s\S]*?)```/i);
      if (fenced?.[1] && fenced[1].length > 20) addition = fenced[1];
      raw += addition;
    }

    let files = parseProjectFiles(raw);
    if (!entryFile(files)) {
      lastError = "the model did not return an index.html";
      continue;
    }
    // Which model produced these files: the attempt only says which model was
    // asked for, and the gateway chain may answer with a different one.
    servedModel = result.model;
    modelTier = tierForModel(servedModel);
    // The app key is passed in so Forje injects its own data client: the app
    // gets a working backend whether or not the model remembered the snippet.
    let bundle = bundleProject(files, appKey) ?? "";

    // VERIFY + REPAIR: compile every file, run the bundle, execute the agent's
    // own tests, then hand it everything that failed.
    let testRun: TestRunResult | null = null;
    for (let round = 0; round < MAX_REPAIR_ROUNDS; round++) {
      if (timeLeft() < STEP_MIN_BUDGET_MS || budget.calls >= budget.max) break;
      let issues: string[] = [];
      try {
        onStage?.("review");
        const audit = projectIssues(files);
        issues = formatProjectIssues(audit);

        // Only run the app when the static checks found nothing fatal —
        // executing a bundle that cannot even parse just produces noise.
        let smoke: SmokeResult | null = null;
        if (!hasProjectBlockers(audit)) {
          try {
            smoke = smokeTestHtml(bundle);
          } catch {
            smoke = null;
          }
          for (const issue of smokeIssues(
            smoke ?? {
              executed: false,
              skipReason: null,
              errors: [],
              loadErrors: [],
              interactionErrors: [],
              dispatched: 0,
              controls: 0,
              bodyChars: 0,
              emptyRegions: [],
              canvas: false,
            },
          )) {
            issues.push(`- ${issue.message}`);
          }

          // The builder ships tests.js with the app; only ask for one if it
          // forgot, and then only while there is budget for the call.
          if (
            !testFile(files) &&
            timeLeft() >= STEP_MIN_BUDGET_MS &&
            budget.calls < budget.max
          ) {
            onStage?.("test");
            const written = await writeTests(bundle, toolSpec, plan, budget, true);
            if (written) {
              files = [
                ...files.filter((f) => f.path !== "tests.js"),
                {
                  path: "tests.js",
                  language: "javascript",
                  content: written,
                },
              ];
              bundle = bundleProject(files, appKey) ?? bundle;
            }
          }
          const testSource = testFile(files)?.content;
          if (testSource) {
            try {
              testRun = await runArtifactTests(bundle, testSource);
            } catch {
              testRun = null;
            }
            // A tests.js that declares no test() cases (it wrote its own
            // runner instead) proves nothing. Rewrite it once with the real
            // harness while there is budget, then report whatever is left as
            // a blocker so the repair loop can act on it.
            if (
              (!testRun || !testRun.ran) &&
              timeLeft() >= STEP_MIN_BUDGET_MS &&
              budget.calls < budget.max
            ) {
              const why = testRun?.skipReason ?? "the test file could not be executed";
              console.warn(`[project] tests.js unusable (${why}) — rewriting`);
              const rewritten = await writeTests(
                bundle,
                toolSpec,
                plan,
                budget,
                true,
              );
              if (rewritten) {
                files = [
                  ...files.filter((f) => f.path !== "tests.js"),
                  {
                    path: "tests.js",
                    language: "javascript",
                    content: rewritten,
                  },
                ];
                try {
                  testRun = await runArtifactTests(bundle, rewritten);
                } catch {
                  testRun = null;
                }
              }
            }
            if (testRun?.ran) {
              console.log(
                `[project] self-written tests: ${testRun.passed}/${testRun.cases.length} passing`,
              );
              issues.push(...formatTestReport(testRun));
            } else {
              const why =
                testRun?.skipReason ?? "the test file could not be executed";
              console.warn(`[project] tests.js did not run: ${why}`);
              issues.push(
                `- [blocker] tests.js did not run any test cases (${why}). Rewrite tests.js to use the built-in test("name", async function () { ... }) harness only — no custom runTests() runner, no results array.`,
              );
            }
          }
        }

        if (!issues.length) {
          const projectRender =
            smoke?.executed === true
              ? `Rendered after boot: ${smoke.bodyChars} visible text character(s); data regions still EMPTY: ${
                  smoke.emptyRegions.length
                    ? smoke.emptyRegions.join(", ")
                    : "none"
                }.`
              : null;
          issues = (
            await critiqueArtifact(
              bundle,
              toolSpec,
              plan,
              true,
              projectRender,
              [],
              budget,
            )
          ).map((c) => `- ${c}`);
          // Second, independent pass on the plan's "Done when" criteria.
          if (timeLeft() >= STEP_MIN_BUDGET_MS && budget.calls < budget.max) {
            try {
              const testSource = testFile(files)?.content ?? null;
              const unmet = await verifyDoneWhen(
                bundle,
                toolSpec,
                plan,
                budget,
                true,
                testSource
                  ? `tests.js is a SEPARATE project file (NOT inlined in the bundle above). Forje executes it with the built-in test()/expect() harness. Judge any criterion about tests against this file:\n${testSource}`
                  : null,
              );
              issues.push(
                ...unmet.map((u) => `- [blocker] ${u.replace(/^-\s*/, "")}`),
              );
            } catch (err) {
              console.error(
                `[project] done-when verify failed: ${String(err)}`,
              );
            }
          }
        }
      } catch (err) {
        console.error(`[project] self-review failed: ${String(err)}`);
        break;
      }

      if (!issues.length) break;
      if (timeLeft() < TEST_ROUND_MIN_BUDGET_MS || budget.calls >= budget.max)
        break;
      console.log(
        `[project] round ${round + 1}: ${issues.length} issue(s) — repairing`,
      );
      onStage?.("repair");
      const repaired = await repairProject(
        files,
        toolSpec,
        plan,
        issues,
        appKey,
        learnedGuidance,
        memoryBrief,
        budget,
      );
      if (!repaired.files || !entryFile(repaired.files)) break;
      files = repaired.files;
      servedModel = repaired.model;
      modelTier = tierForModel(repaired.model);
      bundle = bundleProject(files, appKey) ?? bundle;
    }

    let smoke: SmokeResult | null = null;
    try {
      smoke = smokeTestHtml(bundle);
    } catch {
      smoke = null;
    }
    // Always re-run the final test file against the final bundle: a late
    // repair may have changed app.js or tests.js after the last in-loop run.
    if (testFile(files)) {
      try {
        testRun = await runArtifactTests(
          bundle,
          testFile(files)?.content ?? "",
        );
      } catch {
        testRun = null;
      }
    } else {
      testRun = null;
    }

    let projectDoneWhenUnmet: string[] = [];
    if (timeLeft() >= STEP_MIN_BUDGET_MS && budget.calls < budget.max) {
      try {
        const testSource = testFile(files)?.content ?? null;
        projectDoneWhenUnmet = await verifyDoneWhen(
          bundle,
          toolSpec,
          plan,
          budget,
          true,
          testSource
            ? `tests.js is a SEPARATE project file (NOT inlined in the bundle above). Forje executes it with the built-in test()/expect() harness. Judge any criterion about tests against this file:\n${testSource}`
            : null,
        );
      } catch (err) {
        console.error(
          `[project] final done-when verify failed: ${String(err)}`,
        );
      }
    }

    const title = projectTitle(files) ?? "New project";
    const facts: BuildFact[] = [
      {
        label: "Planned",
        detail: plan
          ? "wrote the plan and its acceptance criteria first"
          : "planned and built in one pass",
        ok: true,
      },
      {
        label: "Built",
        detail: `${describeFiles(files)} · data store ${appKey}`,
        ok: true,
      },
      {
        label: "Model",
        detail:
          modelTier === "unknown"
            ? "the provider did not name its model, so the tier is unknown"
            : `${modelTier} pass (${servedModel}) — the model that wrote the shipped file`,
        ok: true,
      },
      {
        label: "Ran it",
        detail:
          smoke && smoke.executed
            ? `${smoke.controls} controls exercised in a headless browser · rendered ${smoke.bodyChars} chars of visible text · ${
                smoke.emptyRegions.length
                  ? `EMPTY regions: ${smoke.emptyRegions.join(", ")}`
                  : "no empty regions"
              }${
                smoke.errors.length
                  ? ` · ${smoke.errors.length} runtime error(s)`
                  : " · no crashes"
              }`
            : (smoke?.skipReason ?? "runtime check skipped"),
        ok:
          smoke !== null &&
          smoke.executed &&
          !smoke.errors.length &&
          smoke.bodyChars > 0 &&
          !smoke.emptyRegions.length,
      },
      {
        label: "Own tests",
        detail:
          testRun && testRun.ran
            ? `${testRun.passed}/${testRun.cases.length} passing`
            : (testRun?.skipReason ?? "no test suite shipped"),
        ok: testRun !== null && testRun.ran && testRun.failed === 0,
      },
    ];

    // What survived the repair loop — the report must never claim a clean run
    // when the final files still have blockers.
    const finalProjectBlockers = [
      ...(smoke
        ? smokeIssues(smoke)
            .filter((i) => i.severity === "blocker")
            .map((i) => i.message)
        : []),
      ...(testRun?.ran && testRun.failed > 0
        ? [
            `${testRun.failed} of ${testRun.cases.length} self-written test(s) still fail: ${testRun.cases
              .filter((c) => !c.ok)
              .slice(0, 6)
              .map((c) => c.name)
              .join(", ")}`,
          ]
        : []),
      ...projectDoneWhenUnmet.map(
        (u) =>
          `Done-when criterion unmet: ${u
            .replace(/^-\s*/, "")
            .replace(/^Done-when criterion unmet:\s*/i, "")}`,
      ),
    ];
    if (finalProjectBlockers.length) {
      facts.push({
        label: "Still failing",
        detail: `${finalProjectBlockers.length} issue(s) survived the repair loop — this build is NOT clean: ${finalProjectBlockers
          .slice(0, 3)
          .map((m) => m.slice(0, 160))
          .join(" | ")}`,
        ok: false,
      });
    }

    return {
      title,
      description: toolSpec.slice(0, 200),
      files,
      tests: testFile(files)?.content ?? null,
      testReport: testRun?.ran ? testRun.cases : null,
      facts,
      contrast: contrastFindings(auditAccessibility(bundle)),
      modelTier,
    };
  }
  console.error(`[generateProject] all attempts failed: ${lastError}`);
  return null;
}

function stripTagsLocal(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extract the first balanced JSON object from noisy model output. Reasoning
 * models pad a long "Thinking Process:" preamble (often quoting braces) before
 * the real JSON, so a greedy regex fails. This brace-counts from each `{`,
 * respecting strings/escapes, and returns the first object that parses —
 * optionally one that contains a required key.
 */
function extractJsonObject(
  raw: string,
  requiredKey?: string,
): Record<string, unknown> | null {
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== "{") continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < raw.length; j++) {
      const c = raw[j]!;
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(raw.slice(i, j + 1)) as Record<
              string,
              unknown
            >;
            if (!requiredKey || requiredKey in parsed) return parsed;
          } catch {
            // Not valid JSON here — keep scanning for the real object.
          }
          break;
        }
      }
    }
  }
  return null;
}

/** Reject placeholder junk like "..." or "<name>" from model output. */
function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length < 2 || /^[.\s]+$/.test(trimmed) || trimmed.includes("<")) {
    return null;
  }
  return trimmed;
}

/** The short voice Forje uses to hand off a freshly built artifact or project. */
function builderHandoffPrompt(built: {
  title: string;
  version: number;
  isProject?: boolean;
}): string {
  const what = built.isProject
    ? `A multi-file APP with a real backend was just ${built.version > 1 ? "updated" : "created"} for the user: "${built.title}" (v${built.version}). It is split into real files and its data persists in their Forje account across reloads and devices.`
    : `An artifact was just ${built.version > 1 ? "updated" : "created"} for the user: "${built.title}" (v${built.version}).`;
  return `You are Forje's ${built.isProject ? "Project" : "Tool"} Builder. ${what}\n\nWrite a short handoff message (2-4 sentences): what it does, how to use it, and one concrete suggestion for a follow-up improvement.${built.isProject ? " Mention that the files are editable and that their data is saved." : ""} Do NOT output code. Do NOT use headers. Do NOT repeat the verification checklist — it is shown separately. Keep it tight and friendly.`;
}

function formatSources(sources: Array<{ title: string; url: string }>): string {
  if (!sources.length) return "";
  return (
    "\n\n---\n**Sources:**\n" +
    sources
      .slice(0, 5)
      .map((s, i) => `${i + 1}. [${s.title}](${s.url})`)
      .join("\n")
  );
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Shared build helpers used by reply and resumeActing. */
function createBuildHelpers(deps: {
  ctx: GenericActionCtx<DataModel>;
  chatId: Id<"chats">;
  userText: string;
  lastArtifact: any;
  lastProject: any;
  memoryBrief: string | null;
  contextMessages: Array<{ role: "user" | "assistant"; content: string }>;
  publishStage?: (stage: BuildStage) => Promise<void>;
  onBuildFacts?: (facts: BuildFact[]) => void;
}): {
  buildArtifact: (
    spec: string,
    guidance: string | null,
    freshOverride: boolean,
    deadlineMs?: number,
  ) => Promise<{ id: any; title: string; version: number } | null>;
  buildProjectArtifact: (
    spec: string,
    guidance: string | null,
    freshOverride: boolean,
    deadlineMs?: number,
  ) => Promise<{ id: any; title: string; version: number } | null>;
  buildAnything: (
    spec: string,
    guidance: string | null,
    freshOverride: boolean,
    deadlineMs?: number,
  ) => Promise<
    | { kind: "tool"; id: any; title: string; version: number }
    | { kind: "project"; id: any; title: string; version: number }
    | null
  >;
} {
  const {
    ctx,
    chatId,
    userText,
    lastArtifact,
    lastProject,
    memoryBrief,
    contextMessages,
    publishStage,
    onBuildFacts,
  } = deps;

  const buildArtifact = async (
    spec: string,
    guidance: string | null,
    freshOverride: boolean,
    deadlineMs?: number,
  ): Promise<{ id: any; title: string; version: number } | null> => {
    const isRevision = lastArtifact !== null && !freshOverride;
    const generated = await generateTool(
      spec,
      contextMessages,
      isRevision ? (lastArtifact?.html ?? null) : null,
      guidance,
      publishStage,
      memoryBrief,
      ctx,
      deadlineMs,
    );
    if (!generated) return null;
    onBuildFacts?.(generated.facts);
    const artifactId = await ctx.runMutation(api.artifacts.create, {
      chatId,
      title: generated.title,
      description: generated.description,
      html: generated.html,
      parentId: isRevision ? lastArtifact?._id : undefined,
      tests: generated.tests ?? undefined,
      testReport: generated.testReport ?? undefined,
      report: formatBuildReport(generated.title, generated.facts),
      contrast: generated.contrast,
      modelTier: generated.modelTier,
    });
    return {
      id: artifactId,
      title: generated.title,
      version: isRevision ? (lastArtifact?.version ?? 0) + 1 : 1,
    };
  };

  const buildProjectArtifact = async (
    spec: string,
    guidance: string | null,
    freshOverride: boolean,
    deadlineMs?: number,
  ): Promise<{ id: any; title: string; version: number } | null> => {
    // Re-query so a project built earlier in this same reply counts as the
    // revision base (matches the original reply behaviour). Fall back to the
    // captured value if the query fails.
    let latestProject: any = lastProject;
    try {
      const recentProjects = await ctx.runQuery(api.projects.listByChat, {
        chatId,
      });
      latestProject = recentProjects[0] ?? null;
    } catch {
      latestProject = lastProject;
    }
    const isRevision = latestProject !== null && !freshOverride;
    const appKey = isRevision ? latestProject.appKey : makeAppKey(spec);
    const generated = await generateProject(
      spec,
      isRevision ? (latestProject?.files ?? null) : null,
      appKey,
      guidance,
      memoryBrief,
      publishStage,
      ctx,
      deadlineMs,
    );
    if (!generated) return null;
    try {
      const fnFile = generated.files.find((f: any) => f.path === "functions.js");
      if (fnFile) {
        for (const fn of parseProjectFunctions(fnFile.content)) {
          await ctx.runAction(api.appfunctionRunner.save, {
            appKey,
            name: fn.name,
            kind: fn.kind,
            code: fn.code,
          });
        }
      }
    } catch (err) {
      console.error(`[buildProject] could not store functions: ${String(err)}`);
    }
    onBuildFacts?.(generated.facts);
    const projectId = await ctx.runMutation(api.projects.create, {
      chatId,
      title: generated.title,
      description: generated.description,
      appKey,
      files: generated.files,
      parentId: isRevision ? latestProject?._id : undefined,
      testReport: generated.testReport ?? undefined,
      report: formatBuildReport(generated.title, generated.facts),
      contrast: generated.contrast,
      modelTier: generated.modelTier,
    });
    return {
      id: projectId,
      title: generated.title,
      version: isRevision ? (latestProject?.version ?? 0) + 1 : 1,
    };
  };

  const buildAnything = async (
    spec: string,
    guidance: string | null,
    freshOverride: boolean,
    deadlineMs?: number,
  ): Promise<
    | { kind: "tool"; id: any; title: string; version: number }
    | { kind: "project"; id: any; title: string; version: number }
    | null
  > => {
    const asProject = isProjectRequest(userText) || isProjectRequest(spec);
    if (asProject) {
      const built = await buildProjectArtifact(spec, guidance, freshOverride, deadlineMs);
      return built ? { kind: "project", ...built } : null;
    }
    const built = await buildArtifact(spec, guidance, freshOverride, deadlineMs);
    return built ? { kind: "tool", ...built } : null;
  };

  return { buildArtifact, buildProjectArtifact, buildAnything };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const reply = action({
  args: { chatId: v.id("chats") },
  handler: async (
    ctx,
    { chatId },
  ): Promise<{
    learnedSkillName: string | null;
    builtArtifactId: string | null;
    builtProjectId: string | null;
    pendingApproval: { tool: string; input: string } | null;
    paused: boolean;
    resumeState?: {
      step: number;
      callsUsed: number;
      observations: string[];
      trace: TraceStepRec[];
    };
  }> => {
    const chat = await ctx.runQuery(api.chats.get, { chatId });
    if (!chat) throw new Error("Chat not found");

    const history = await ctx.runQuery(api.chats.listMessages, { chatId });
    const latestUserMsg = [...history].reverse().find((m) => m.role === "user");
    if (!latestUserMsg) throw new Error("No user message to reply to");

    // Custom skills this user has already taught Forje.
    const customSkills = await ctx.runQuery(api.customSkills.list, {});
    const customSkill =
      customSkills.find((s) => s._id === chat.skill) ?? null;

    const contextMessages = history
      .slice(-MAX_CONTEXT_MESSAGES)
      .filter((m) => !m.error)
      .map((m) => ({
        role: m.role === "user" ? ("user" as const) : ("assistant" as const),
        content: m.content,
      }));

    let skill: SkillDef | null = null;
    let customSpec: {
      name: string;
      tagline: string;
      emoji: string;
      systemPrompt: string;
    } | null = customSkill
      ? {
          name: customSkill.name,
          tagline: customSkill.tagline,
          emoji: customSkill.emoji ?? "🌐",
          systemPrompt: customSkill.systemPrompt,
        }
      : null;
    let sources: Array<{ title: string; url: string; snippet: string }> = [];
    let learnedNewSkill = false;
    let builtTool: {
      id: Id<"artifacts">;
      title: string;
      version: number;
    } | null = null;
    let builtProject: {
      id: Id<"projects">;
      title: string;
      version: number;
    } | null = null;
    let toolBuildFailed = false;
    let actResult: {
      text: string;
      failed: boolean;
      trace: TraceStepRec[];
      pendingApproval?: { tool: string; input: string };
      step: number;
      callsUsed: number;
      observations: string[];
      builtArtifactId?: string | null;
      builtProjectId?: string | null;
    } | null = null;
    let deepReport: string | null = null;
    let deepTrace: TraceStepRec[] = [];
    /** What the agent planned, built, ran and tested — shown after the build. */
    let buildFacts: BuildFact[] = [];

    // The most recent tool built in this chat, for revision requests.
    const recentArtifacts = await ctx.runQuery(api.artifacts.listByChat, {
      chatId,
    });
    const lastArtifact = recentArtifacts[0] ?? null;

    // Durable client/project memory: what Forje already knows about this user,
    // injected into every answer and every build. A failed read must never
    // break a reply — it just means "no memory this time".
    let memoryBrief: string | null = null;
    let memories: MemoryFact[] = [];
    try {
      memories = await ctx.runQuery(api.memory.list, {});
      memoryBrief = formatMemory(memories) || null;
    } catch (err) {
      console.error(`[ai.reply] memory unavailable: ${String(err)}`);
    }

    // Research a domain on the live web, then distill it into a reusable skill
    // that Forje keeps for future chats. Returns the learned skill's prompt so
    // the Builder can ground the artifact in it. Returning (rather than setting
    // an outer variable in this closure) keeps the value visible to
    // TypeScript's control-flow analysis at the call sites.
    const researchAndLearn = async (
      query: string,
      userText: string,
    ): Promise<string | null> => {
      const results = (await ctx.runAction(api.research.webSearch, {
        query,
        numResults: 5,
      })) as Array<{ title: string; url: string; snippet: string }>;
      sources = results;

      const spec = await designSkillFromResearch(userText, results);
      customSpec = spec;
      learnedNewSkill = true;

      await ctx.runMutation(api.customSkills.create, {
        name: spec.name,
        tagline: spec.tagline,
        systemPrompt: spec.systemPrompt,
        emoji: spec.emoji,
        sources: results.map((r) => r.url),
      });

      return spec.systemPrompt;
    };

    // Publish the agent's current step so the chat can show live progress
    // ("planning", "building", "reviewing", "repairing") instead of a spinner.
    // Progress reporting must never break the build, so failures are ignored.
    const publishStage = async (stage: BuildStage): Promise<void> => {
      try {
        await ctx.runMutation(api.chats.setStage, { chatId, stage });
      } catch (err) {
        console.error(
          `[ai.reply] could not publish stage "${stage}": ${String(err)}`,
        );
      }
    };

    const clearStage = async (): Promise<void> => {
      try {
        await ctx.runMutation(api.chats.setStage, { chatId });
      } catch {
        // A stale stage is cosmetic only — never fail a finished reply over it.
      }
    };

    const recentProjects = await ctx.runQuery(api.projects.listByChat, { chatId });
    const lastProject = recentProjects[0] ?? null;
    const helpers = createBuildHelpers({
      ctx,
      chatId,
      userText: latestUserMsg.content,
      lastArtifact,
      lastProject,
      memoryBrief,
      contextMessages,
      publishStage,
      onBuildFacts: (facts) => {
        buildFacts = facts;
      },
    });
    const { buildAnything } = helpers;


    // Assigned at each call site (not inside a closure) so TypeScript's
    // control-flow narrowing on builtTool/builtProject stays intact below.

    try {
      const decision = await routeRequest(
        latestUserMsg.content,
        SKILLS.map((s) => s.id),
        customSkills.map((s) => s.name),
        lastArtifact !== null,
      );

      if (decision.mode === "build_tool") {
        const spec = decision.toolSpec ?? latestUserMsg.content;
        // "Learn it from the web, then build it": when the same request also
        // asks Forje to learn/research the domain, do the web research and
        // design a reusable skill FIRST, then feed that learned guidance into
        // the builder so the artifact is grounded in current know-how.
        const guidance = impliesLearning(latestUserMsg.content)
          ? await researchAndLearn(
              decision.searchQuery ?? latestUserMsg.content,
              latestUserMsg.content,
            )
          : null;
        const built = await buildAnything(
          spec,
          guidance,
          // Revision vs fresh build: with no artifact everything is fresh;
          // with one, only requests that DON'T point back at it build anew.
          lastArtifact === null || isFreshBuildRequest(latestUserMsg.content),
        );
        if (built?.kind === "project") builtProject = built;
        else if (built?.kind === "tool") builtTool = built;
        else toolBuildFailed = true;
      } else if (decision.mode === "learn_skill") {
        // Research the new domain and design a reusable skill from it.
        const guidance = await researchAndLearn(
          decision.searchQuery ?? latestUserMsg.content,
          latestUserMsg.content,
        );

        // "Learn it AND build it" in one turn: if the request also asks for an
        // artifact, build one now using the freshly learned skill. This is
        // normally unreachable — routeRequest() forces build_tool whenever
        // isBuildRequest() or isRevisionRequest() matches — but it keeps the
        // behaviour correct if that pre-check is ever loosened.
        const buildSpec =
          isBuildRequest(latestUserMsg.content) ??
          (lastArtifact !== null
            ? isRevisionRequest(latestUserMsg.content)
            : null);
        if (buildSpec) {
          const built = await buildAnything(
            buildSpec,
            guidance,
            lastArtifact === null || isFreshBuildRequest(latestUserMsg.content),
          );
          if (built?.kind === "project") builtProject = built;
          else if (built?.kind === "tool") builtTool = built;
          else toolBuildFailed = true;
        }
      } else if (decision.mode === "research") {
        const results = (await ctx.runAction(api.research.webSearch, {
          query: decision.searchQuery ?? latestUserMsg.content,
          numResults: 5,
        })) as Array<{ title: string; url: string; snippet: string }>;
        sources = results;
      } else if (decision.mode === "deep_research") {
        const research = await runDeepResearch({
          question: latestUserMsg.content,
          search: async (q: string) =>
            (await ctx.runAction(api.research.webSearch, {
              query: q,
              numResults: 6,
            })) as Array<{ title: string; url: string; snippet: string }>,
          fetchPage: async (url: string) => {
            const res = await fetch(url, {
              signal: AbortSignal.timeout(8000),
              headers: { "User-Agent": "Mozilla/5.0 (compatible; ForjeAssistant/1.0)" },
            });
            if (!res.ok) throw new Error(`fetch ${res.status}`);
            const html = await res.text();
            return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").slice(0, 4000);
          },
          complete: async (prompt: string) => {
            const r = await completeModel({
              messages: [{ role: "user", content: prompt }],
              temperature: 0.3,
              maxTokens: 1600,
              preferred: LIGHT_MODEL,
            });
            return { ok: r.ok, text: r.ok ? r.text : "" };
          },
        });
        deepReport = research.answer;
        deepTrace = research.trace.map((s) => ({
          step: s.step,
          kind: "tool" as const,
          label: s.label,
          detail: s.detail,
          status: s.status,
          startedAt: Date.now() - s.durationMs,
          durationMs: s.durationMs,
        }));
        sources = research.sources.map((s) => ({
          title: s.title,
          url: s.url,
          snippet: s.snippet,
        }));
      } else if (decision.mode === "act") {
        const actDeadline = Date.now() + 180_000;
        const actRun = await runActingLoop({
          ctx,
          userText: latestUserMsg.content,
          memoryBrief,
          approved: [],
          buildTool: async (spec: string) => {
            const built = await buildAnything(
              spec,
              null,
              lastArtifact === null ||
                isFreshBuildRequest(latestUserMsg.content),
              actDeadline,
            );
            if (built?.kind === "project") {
              builtProject = built;
              return { kind: "project", title: built.title, id: built.id };
            }
            if (built?.kind === "tool") {
              builtTool = built;
              return { kind: "tool", title: built.title, id: built.id };
            }
            toolBuildFailed = true;
            return null;
          },
          deadlineMs: actDeadline,
          chatId,
        });
        actResult = {
          text: actRun.text,
          failed: actRun.failed,
          trace: actRun.trace,
          pendingApproval: actRun.pendingApproval,
          step: actRun.step,
          callsUsed: actRun.callsUsed,
          observations: actRun.observations,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          builtArtifactId: actRun.builtArtifactId ?? ((builtTool as any)?.id ?? null),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          builtProjectId: actRun.builtProjectId ?? ((builtProject as any)?.id ?? null),
        };
      }

      if (!customSpec) {
        const skillId =
          decision.skillId ?? detectSkill(latestUserMsg.content) ?? chat.skill;
        skill = SKILLS.find((s) => s.id === skillId) ?? SKILLS[0]!;
      }
    } catch {
      // Router or research failed; fall back to a normal expert answer.
      const skillId = detectSkill(latestUserMsg.content) ?? chat.skill;
      skill = SKILLS.find((s) => s.id === skillId) ?? SKILLS[0]!;
    }

    // Build the system prompt for the final answer.
    let system: string;
    if (toolBuildFailed) {
      const skillId = detectSkill(latestUserMsg.content) ?? chat.skill;
      skill = SKILLS.find((s) => s.id === skillId) ?? SKILLS[0]!;
      system =
        `You are Forje, an AI teammate. The user asked you to build a tool, but the tool-generation service is temporarily unavailable, so you could not deliver a runnable artifact.\n\n` +
        `Do NOT apologize repeatedly and do NOT claim you built anything. Instead, be maximally useful right now:\n` +
        `- Provide the expert answer for their request in text form (the spec, the plan, the math, a checklist, or a table).\n` +
        `- Include a compact "What the tool would include" list.\n` +
        `- End by telling them to try again in a minute — generation is temporary and will likely succeed on retry.`;
    } else if (builtTool) {
      // Tool-building responses get their own builder voice.
      system = builderHandoffPrompt(builtTool);
    } else if (builtProject) {
      const project = builtProject;
      system = builderHandoffPrompt({ ...project, isProject: true });
    } else if (customSpec) {
      system = `You are Forje, an AI teammate for business owners, operators, and builders.\n\nActive skill: ${customSpec.emoji} ${customSpec.name} — ${customSpec.tagline}.\n\n${customSpec.systemPrompt}\n\nGeneral rules:\n- Format with markdown: headers, bullets, bold, tables when comparing.\n- Keep answers tight. Depth over length.\n- Current date: September 2026.${
        memoryBrief ? `\n\n${memoryBrief}` : ""
      }`;
    } else if (skill) {
      system = memoryBrief
        ? `${buildSkillSystemPrompt(skill)}\n\n${memoryBrief}`
        : buildSkillSystemPrompt(skill);
    } else {
      skill = SKILLS[0]!;
      system = buildSkillSystemPrompt(skill);
    }

    let completion;
    if (deepReport) {
      completion = { text: deepReport, failed: false };
    } else if (actResult) {
      completion = actResult;
    } else {
      completion = await complete(system, contextMessages);
    }

    // SAFETY NET — "code, not a tool". If the user asked for something
    // buildable (or the reply is a full HTML document / a wall of fenced code)
    // and no artifact exists yet, build it now instead of shipping source code
    // and advice. This is what makes Forje build from ANY idea, including
    // phrasings the deterministic pre-check could not recognise.
    if (
      !builtTool &&
      !builtProject &&
      !toolBuildFailed &&
      !deepReport &&
      !completion.failed &&
      shouldBuildInstead(latestUserMsg.content, completion.text)
    ) {
      console.log(
        "[ai.reply] answer was code/advice — escalating to a real build",
      );
      const built = await buildAnything(
        latestUserMsg.content,
        null,
        lastArtifact === null || isFreshBuildRequest(latestUserMsg.content),
      );
      if (built?.kind === "project") builtProject = built;
      else if (built?.kind === "tool") builtTool = built;
      if (built) {
        publishStage("report");
        completion = await complete(
          builderHandoffPrompt({
            ...built,
            isProject: built.kind === "project",
          }),
          contextMessages,
        );
      }
    }

    // Client/project memory: remember what the user just told us, so the next
    // answer and the next build already know it. Best-effort — never let a
    // memory write turn a finished reply into an error.
    const newFacts = mergeMemories(
      memories,
      extractMemories(latestUserMsg.content),
    ).add;
    for (const fact of newFacts) {
      try {
        await ctx.runMutation(api.memory.remember, {
          kind: fact.kind,
          content: fact.content,
          source: "chat",
        });
      } catch (err) {
        console.error(`[ai.reply] could not remember a fact: ${String(err)}`);
      }
    }

    // The verification checklist is appended to the handoff so the user can
    // see what Forje actually checked rather than taking "it works" on faith.
    const builtTitle = builtProject?.title ?? builtTool?.title ?? null;
    const reportBlock =
      builtTitle && buildFacts.length
        ? `\n\n${formatBuildReport(builtTitle, buildFacts)}`
        : "";
    const baseText = completion.failed
      ? completion.text
      : cleanAssistantText(completion.text);
    const content =
      baseText +
      reportBlock +
      (learnedNewSkill && customSpec
        ? `\n\n> 🧠 **New skill learned: ${customSpec.emoji} ${customSpec.name}** — it's now in your skill picker for every future chat.`
        : "") +
      (deepReport ? "" : formatSources(sources));

    await finish(
      ctx,
      chatId,
      chat.title,
      history,
      latestUserMsg,
      content,
      customSpec ? "custom" : (skill?.id ?? "generalist"),
      completion.failed,
      sources,
      builtTool ? builtTool.id : undefined,
      builtProject ? builtProject.id : undefined,
      actResult?.trace.length
        ? actResult.trace
        : deepTrace.length
          ? deepTrace
          : undefined,
    );
    await clearStage();

    return {
      learnedSkillName: learnedNewSkill && customSpec ? customSpec.name : null,
      builtArtifactId: builtTool?.id ?? null,
      builtProjectId: builtProject?.id ?? null,
      pendingApproval: actResult?.pendingApproval ?? null,
      paused: Boolean(actResult?.pendingApproval),
      resumeState: actResult?.pendingApproval
        ? {
            step: actResult.step,
            callsUsed: actResult.callsUsed,
            observations: actResult.observations,
            trace: actResult.trace,
          }
        : undefined,
    };
  },
});

export const resumeActing = action({
  args: {
    chatId: v.id("chats"),
    approved: v.boolean(),
    tool: v.string(),
    input: v.string(),
    step: v.number(),
    callsUsed: v.number(),
    observations: v.array(v.string()),
    trace: v.array(v.any()),
  },
  handler: async (ctx, args) => {
    const chat = await ctx.runQuery(api.chats.get, { chatId: args.chatId });
    if (!chat) return { ok: false, error: "chat not found" };
    const messages = await ctx.runQuery(api.chats.listMessages, { chatId: args.chatId });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const latestUserMsg = [...messages].reverse().find((m: any) => m.role === "user");
    if (!latestUserMsg) return { ok: false, error: "no user message" };

    let memoryBrief: string | null = null;
    try {
      const memories = await ctx.runQuery(api.memory.list, {});
      memoryBrief = formatMemory(memories) || null;
    } catch {
      memoryBrief = null;
    }

    const recentArtifacts = await ctx.runQuery(api.artifacts.listByChat, {
      chatId: args.chatId,
    });
    const recentProjects = await ctx.runQuery(api.projects.listByChat, {
      chatId: args.chatId,
    });
    const lastArtifact = recentArtifacts[0] ?? null;
    const lastProject = recentProjects[0] ?? null;
    let builtToolRef: { id: string; title: string; version: number } | null = null;
    let builtProjectRef: { id: string; title: string; version: number } | null = null;

    const contextMessages = messages
      .slice(-MAX_CONTEXT_MESSAGES)
      .filter((m: any) => !m.error) // eslint-disable-line @typescript-eslint/no-explicit-any
      .map((m: any) => ({ // eslint-disable-line @typescript-eslint/no-explicit-any
        role: m.role === "user" ? ("user" as const) : ("assistant" as const),
        content: m.content,
      }));

    const helpers = createBuildHelpers({
      ctx,
      chatId: args.chatId,
      userText: latestUserMsg.content,
      lastArtifact,
      lastProject,
      memoryBrief,
      contextMessages,
      publishStage: undefined,
    });
    const { buildAnything } = helpers;


    const buildTool = async (spec: string) => {
      const built = await buildAnything(
        spec,
        null,
        lastArtifact === null || isFreshBuildRequest(latestUserMsg.content),
        Date.now() + 120_000,
      );
      if (built?.kind === "project") {
        builtProjectRef = { id: built.id, title: built.title, version: built.version };
        return { kind: "project", title: built.title, id: built.id };
      }
      if (built?.kind === "tool") {
        builtToolRef = { id: built.id, title: built.title, version: built.version };
        return { kind: "tool", title: built.title, id: built.id };
      }
      return null;
    };

    const approved = args.approved ? [`${args.tool}::${args.input}`] : [];
    const actRun = await runActingLoop({
      ctx,
      userText: latestUserMsg.content,
      memoryBrief,
      approved,
      buildTool,
      deadlineMs: Date.now() + 180_000,
      chatId: args.chatId,
      resume: {
        step: args.step,
        callsUsed: args.callsUsed,
        observations: args.observations,
        trace: args.trace as any, // eslint-disable-line @typescript-eslint/no-explicit-any
        pendingApproval: { tool: args.tool, input: args.input },
      },
    });

    if (!actRun.pendingApproval && actRun.text) {
      await ctx.runMutation(api.chats.appendAssistantMessage, {
        chatId: args.chatId,
        content: actRun.text,
        skill: "generalist",
        error: actRun.failed,
        trace: actRun.trace,
      });
    }

    return {
      ok: true,
      text: actRun.text,
      failed: actRun.failed,
      pendingApproval: actRun.pendingApproval ?? null,
      paused: Boolean(actRun.pendingApproval),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      builtArtifactId: actRun.builtArtifactId ?? (builtToolRef as any)?.id ?? null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      builtProjectId: actRun.builtProjectId ?? (builtProjectRef as any)?.id ?? null,
      resumeState: actRun.pendingApproval
        ? {
            step: actRun.step,
            callsUsed: actRun.callsUsed,
            observations: actRun.observations,
            trace: actRun.trace,
          }
        : undefined,
      trace: actRun.trace,
    };
  },
});

/**
 * Diagnostics: probe the LLM gateway (key presence, health, model catalog,
 * live completions). Run with `bunx convex run ai:diag` to check whether the
 * platform's LLM upstream has recovered from an outage.
 */
export const diag = action({
  args: {},
  handler: async (): Promise<
    Array<{ probe: string; ok: boolean; detail: string; ms: number }>
  > => {
    const out: Array<{
      probe: string;
      ok: boolean;
      detail: string;
      ms: number;
    }> = [];
    const provider = selectAiProvider();
    out.push({
      probe: "AI provider",
      ok: provider !== "none",
      detail:
        provider === "vly"
          ? "vly gateway (VLY_INTEGRATION_KEY)"
          : provider === "freeai"
            ? "FreeAI (FREEAI_API_KEY)"
            : provider === "gemini"
              ? "Google Gemini (GEMINI_API_KEY)"
              : "not configured — set FREEAI_API_KEY or GEMINI_API_KEY or VLY_INTEGRATION_KEY",
      ms: 0,
    });
    const key = process.env.VLY_INTEGRATION_KEY;
    out.push({
      probe: "VLY_INTEGRATION_KEY present",
      ok: !!key,
      detail: key
        ? `yes (${key.length} chars, starts ${key.slice(0, 5)}...)`
        : "MISSING",
      ms: 0,
    });
    out.push({
      probe: "VLY_INTEGRATION_BASE_URL",
      ok: true,
      detail: process.env.VLY_INTEGRATION_BASE_URL ?? "(unset, default)",
      ms: 0,
    });

    // Direct free-tier fallback keys (used when the shared budget is spent).
    const providers = configuredProviders(process.env);
    out.push({
      probe: "direct fallback keys",
      ok: providers.length > 0,
      detail: providers.length
        ? providers
            .map((p) => `${p.label}: ${keysFor(process.env, p).length} key(s)`)
            .join(" · ")
        : `none configured — ${DIRECT_KEYS_HINT}`,
      ms: 0,
    });

    // Exercise the fallback itself — the full error, never truncated to a
    // hint, so a dead model id or rejected key is visible instead of guessed.
    if (providers.length) {
      const t = Date.now();
      const direct = await callDirectFallback({
        messages: [{ role: "user", content: "Reply with the single word: OK" }],
        temperature: 0,
        maxTokens: 500,
      });
      out.push({
        probe: "direct fallback call",
        ok: direct.ok,
        detail: direct.ok
          ? `success via ${direct.via} · "${direct.text.slice(0, 60)}"`
          : direct.error.slice(0, 700),
        ms: Date.now() - t,
      });

      // For OpenRouter specifically, list the live :free catalog so model ids
      // can be corrected against reality instead of a point-in-time list.
      const orKey = (process.env.OPENROUTER_API_KEY ?? "")
        .split(",")[0]
        ?.trim();
      if (orKey) {
        try {
          const res = await fetch("https://openrouter.ai/api/v1/models", {
            headers: { Authorization: `Bearer ${orKey}` },
            signal: AbortSignal.timeout(15000),
          });
          const data = (await res.json()) as {
            data?: Array<{ id?: string; pricing?: { prompt?: string } }>;
          };
          const free = (data.data ?? [])
            .filter((m) => m.id?.endsWith(":free"))
            .map((m) => m.id as string);
          out.push({
            probe: "openrouter free catalog",
            ok: free.length > 0,
            detail: `${free.length} free models: ${free.slice(0, 25).join(", ")}`,
            ms: 0,
          });
        } catch (e) {
          out.push({
            probe: "openrouter free catalog",
            ok: false,
            detail: (e instanceof Error ? e.message : String(e)).slice(0, 200),
            ms: 0,
          });
        }
      }
    }

    // List live models to find alternatives that may work during the outage.
    const base = (
      process.env.VLY_INTEGRATION_BASE_URL ?? "https://integrations.vly.ai/"
    ).replace(/\/$/, "");
    try {
      const mres = await fetch(`${base}/v1/models`, {
        headers: { Authorization: `Bearer ${key ?? "missing"}` },
        signal: AbortSignal.timeout(15000),
      });
      const mdata = (await mres.json()) as { data?: Array<{ id?: string }> };
      const ids = (mdata.data ?? [])
        .map((m) => m.id)
        .filter((x): x is string => !!x)
        .slice(0, 40);
      out.push({
        probe: "live models",
        ok: true,
        detail: ids.join(", ").slice(0, 900) || "(none)",
        ms: 0,
      });
    } catch (e) {
      out.push({
        probe: "live models",
        ok: false,
        detail: (e instanceof Error ? e.message : String(e)).slice(0, 160),
        ms: 0,
      });
    }

    // Probe a few model ids for actual completability during the outage.
    for (const model of [...MODEL_CHAIN]) {
      const t0 = Date.now();
      try {
        const res = await fetch(`${base}/v1/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${key ?? "missing"}`,
          },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: "Say OK" }],
            max_tokens: 20,
          }),
          signal: AbortSignal.timeout(20000),
        });
        const body = await res.text().catch(() => "");
        out.push({
          probe: `complete ${model}`,
          ok: res.ok,
          detail: `status ${res.status} · ${body.slice(0, 120)}`,
          ms: Date.now() - t0,
        });
      } catch (err) {
        out.push({
          probe: `complete ${model}`,
          ok: false,
          detail: (err instanceof Error ? err.message : String(err)).slice(
            0,
            160,
          ),
          ms: Date.now() - t0,
        });
      }
    }

    // Probe the SDK path the app actually uses (completeModel → vly.ai.completion).
    const t1 = Date.now();
    try {
      const probe = await completeModel({
        messages: [
          { role: "user", content: "Reply with the single word: ALIVE" },
        ],
        temperature: 0,
        maxTokens: 30,
      });
      out.push({
        probe: "SDK app path (completeModel)",
        ok: probe.ok,
        detail: probe.ok
          ? `success via ${
              provider === "gemini"
                ? "Google Gemini (gemini-2.5-flash)"
                : provider === "freeai"
                  ? "FreeAI"
                  : preferredModel
            } · "${probe.text.trim().slice(0, 60)}"`
          : `all models failed · ${probe.error.slice(0, 140)}`,
        ms: Date.now() - t1,
      });
    } catch (err) {
      out.push({
        probe: "SDK app path (completeModel)",
        ok: false,
        detail: (err instanceof Error ? err.message : String(err)).slice(
          0,
          160,
        ),
        ms: Date.now() - t1,
      });
    }

    return out;
  },
});

/**
 * Builder health diagnostic: measures the things `diag` cannot.
 *
 *  1. MODEL PROBE — asks every candidate build model for a real (small) HTML
 *     artifact and classifies what came back: complete document or not, how
 *     much of the output budget was spent on hidden reasoning/prose preamble,
 *     latency. This is how the fallback chain gets ordered by measured
 *     behaviour on the BUILD task instead of by name or benchmark.
 *  2. ONE REAL BUILDER PASS — runs the full autonomous pipeline (plan →
 *     generate → deterministic audit → headless-DOM run → self-written tests →
 *     repair) on a representative spec and reports exactly what the user
 *     would receive. No user data is read or written.
 *
 * Run with `bunx convex run ai:diagBuild`.
 */
export const diagBuild = action({
  args: {
    // "probes" runs only the model sweep (fast); "build" runs only the real
    // builder pass; omit for both. Split so each phase fits a single bounded
    // invocation instead of one long call that a client may not outlive.
    mode: v.optional(v.union(v.literal("probes"), v.literal("build"))),
    /** Optional spec to build instead of the default invoice tracker. */
    spec: v.optional(v.string()),
  },
  handler: async (
    _ctx,
    { mode, spec },
  ): Promise<{
    buildModel: string;
    /** Repair-loop numbers for the build pass (null when it did not run). */
    stats: {
      rounds: number;
      modelCalls: number;
      testsBefore: { passed: number; total: number } | null;
      testsAfter: { passed: number; total: number } | null;
    } | null;
    probes: Array<{
      model: string;
      ok: boolean;
      latencyMs: number;
      isCompleteDoc: boolean;
      chars: number;
      contentChars: number;
      preambleChars: number;
      completionTokens: number;
      error: string | null;
    }>;
    build: {
      title: string;
      lines: number;
      facts: BuildFact[];
      tests: { ran: boolean; passed: number; total: number } | null;
      testCases: Array<{
        name: string;
        ok: boolean;
        error: string | null;
      }> | null;
      head: string;
      /** Full artifact + its test suite, so a failure can be reproduced and
       * inspected offline with the same harness the platform uses. */
      html: string;
      testSource: string | null;
    } | null;
    buildError: string | null;
  }> => {
    // Candidate build models, verified present on the gateway's live catalog.
    const candidates = [
      "alibaba/qwen3.8-max-0902",
      "alibaba/qwen3.8-max",
      "alibaba/qwen3.8-max-prime",
      "alibaba/qwen3-coder-next",
      "alibaba/qwen3-coder",
      "alibaba/qwen3.7-max",
      "alibaba/qwen3.5-flash",
    ];

    const probes: Array<{
      model: string;
      ok: boolean;
      latencyMs: number;
      isCompleteDoc: boolean;
      chars: number;
      contentChars: number;
      preambleChars: number;
      completionTokens: number;
      error: string | null;
    }> = [];

    for (const model of candidates) {
      if (mode === "build") break;
      const t0 = Date.now();
      try {
        const result = await withTimeout(
          vly.ai.completion({
            model,
            messages: [
              {
                role: "user",
                content:
                  "Build a tip calculator as ONE self-contained HTML file (inline CSS + vanilla JS, no external requests). Keep it under 150 lines. Output ONLY the file, starting with <!DOCTYPE html>.",
              },
            ],
            temperature: 0.4,
            maxTokens: 1500,
          }),
          90_000,
          `probe ${model}`,
        );
        const text = result.data?.choices?.[0]?.message?.content ?? "";
        const shape = classifyCompletion(text);
        probes.push({
          model,
          ok: result.success && text.trim().length > 0,
          latencyMs: Date.now() - t0,
          isCompleteDoc: shape.isCompleteDoc,
          chars: shape.chars,
          contentChars: shape.contentChars,
          preambleChars: shape.preambleChars,
          completionTokens: result.data?.usage?.completionTokens ?? 0,
          error: result.success
            ? null
            : (result.error ?? "empty response").slice(0, 120),
        });
      } catch (err) {
        probes.push({
          model,
          ok: false,
          latencyMs: Date.now() - t0,
          isCompleteDoc: false,
          chars: 0,
          contentChars: 0,
          preambleChars: 0,
          completionTokens: 0,
          error: (err instanceof Error ? err.message : String(err)).slice(
            0,
            120,
          ),
        });
      }
    }

    // One real autonomous build, exactly as the user would get it. The spec
    // exercises the quality bar: seeded demo data, a working form with
    // validation, computed totals, and status handling.
    let build: {
      title: string;
      lines: number;
      facts: BuildFact[];
      tests: { ran: boolean; passed: number; total: number } | null;
      testCases: Array<{
        name: string;
        ok: boolean;
        error: string | null;
      }> | null;
      head: string;
      html: string;
      testSource: string | null;
    } | null = null;
    let buildError: string | null = null;
    let buildStats: {
      rounds: number;
      modelCalls: number;
      testsBefore: { passed: number; total: number } | null;
      testsAfter: { passed: number; total: number } | null;
    } | null = null;
    if (mode !== "probes") {
      try {
        const generated = await generateTool(
          spec ??
            "Build an invoice tracker for a freelance designer: a list of invoices with client, amount, due date and status badges; seed 8 realistic invoices; an add-invoice form with inline validation and a success state; totals by status; mark-as-paid action; filter by status.",
          [],
          null,
        );
        if (!generated) {
          buildError =
            "generateTool returned null (all attempts failed — see action logs)";
        } else {
          const testCases = generated.testReport;
          build = {
            title: generated.title,
            lines: generated.html.split("\n").length,
            facts: generated.facts,
            tests: testCases
              ? {
                  ran: true,
                  passed: testCases.filter((c) => c.ok).length,
                  total: testCases.length,
                }
              : null,
            testCases: testCases
              ? testCases.map((c) => ({
                  name: c.name,
                  ok: c.ok,
                  error: c.error ?? null,
                }))
              : null,
            head: generated.html.slice(0, 400),
            html: generated.html,
            testSource: generated.tests,
          };
          buildStats = generated.stats;
        }
      } catch (err) {
        buildError = (err instanceof Error ? err.message : String(err)).slice(
          0,
          300,
        );
      }
    }

    return {
      buildModel: BUILD_MODEL,
      stats: buildStats,
      probes,
      build,
      buildError,
    };
  },
});

async function complete(
  system: string,
  contextMessages: Array<{ role: "user" | "assistant"; content: string }>,
) {
  try {
    const result = await completeModel({
      messages: [{ role: "system", content: system }, ...contextMessages],
      temperature: 0.7,
      maxTokens: 1400,
    });
    if (!result.ok) {
      return {
        text: `⚠️ ${result.error}`,
        failed: true,
      };
    }
    return {
      text: result.text,
      failed: false,
    };
  } catch (err) {
    return { text: errorMessage(err), failed: true };
  }
}

const MAX_DELEGATION_DEPTH = 2;

/** One tool call inside a trace step. */
interface TraceCallRec {
  tool: string;
  input: string;
  output: string;
  ok: boolean;
  durationMs: number;
}

/** One step of an acting run, shown as a timeline under the reply. */
interface TraceStepRec {
  step: number;
  kind: "tool" | "parallel" | "final" | "error";
  label: string;
  detail?: string;
  status: "ok" | "error";
  startedAt: number;
  durationMs: number;
  calls?: TraceCallRec[];
}

function toolOutputOk(output: string): boolean {
  return !/^(?:tool error:|file not found:|no matches for:|not enough time|delegation depth limit|file_edit:|build failed|schedule needs)/i.test(
    output.trim(),
  );
}

/** Prompt for one acting step. Tools in a `tools` list run in parallel. */
function buildActingPrompt(
  userText: string,
  memoryBrief: string | null,
  observations: string[],
): string {
  return `You are Forje's acting agent (OpenClaw-style, lightweight). You may call ONE tool, SEVERAL independent tools in one step, or finish.

Available tools:
- web_search: input = search query. Returns snippets.
- web_fetch: input = URL. Returns page text.
- memory_search: input = topic. Returns remembered facts.
- memory_save: input = "kind: content". Saves a fact.
- file_save: input = "path: content". Saves a file in the app store.
- file_read: input = path. Reads a saved file.
- file_list: input = (ignore). Lists saved file paths and sizes.
- code_search: input = text. Searches saved file contents and returns path:line matches.
- file_edit: input = "path: old text => new text". Replaces exact text in a saved file.
- delegate: input = sub-task. Runs a sub-agent for the sub-task and returns its summary.
- plan: input = task. Returns a numbered step plan. Use before complex actions.
- schedule: input = "name: description [every N minutes|hourly|daily|weekly]". Creates a real recurring routine in this chat that runs in the background.
- build_tool: input = spec. Builds a full app/tool with tests. USE THIS when the user asks to build or create a tool/app.

PARALLEL TOOLS: when two or more calls do not depend on each other (for example two web searches, or two delegate sub-agents), put them in one "tools" list. They run at the same time, which saves time. Calls that need the earlier result must stay in separate steps.

CODING WORKFLOW: For code changes, inspect first with file_list and code_search, read with file_read, edit with file_edit or save with file_save, then verify the result. Use plan before complex work, and delegate independent sub-tasks in parallel.

APPROVAL: For sensitive actions (saving files, editing files, scheduling, building), state the action and its effect in one line before calling the tool so the user can see what will happen.
- final: input = final answer to user.

User request: """${userText}"""
${memoryBrief ? `Memory: ${memoryBrief}` : ""}
Observations so far:
${observations.length ? observations.join("\n") : "(none)"}

Reply with ONLY one JSON object:
{"tool":"web_search","input":"..."}
or {"tools":[{"tool":"web_search","input":"..."},{"tool":"web_search","input":"..."}]}
or {"final":"..."}`;
}

async function executeActTool(
  ctx: GenericActionCtx<DataModel>,
  tool: string,
  input: string,
  deadline: number,
  buildTool?: (spec: string) => Promise<{ kind: string; title: string; id?: string } | null>,
  depth: number = 0,
  chatId?: Id<"chats">,
  userId?: Id<"users">,
): Promise<string> {
  // Scheduled jobs have a user id but no signed-in identity. Use the internal
  // helpers for them and the public, auth-scoped functions for chat replies.
  const listFiles = async (): Promise<
    Array<{ path: string; content: string }>
  > =>
    userId
      ? ((await ctx.runQuery(internal.files.listForUser, { userId })) as Array<{
          path: string;
          content: string;
        }>)
      : ((await ctx.runQuery(api.files.list, {})) as Array<{
          path: string;
          content: string;
        }>);
  const readFile = async (
    path: string,
  ): Promise<{ path: string; content: string } | null> =>
    userId
      ? ((await ctx.runQuery(internal.files.readForUser, {
          userId,
          path,
        })) as { path: string; content: string } | null)
      : ((await ctx.runQuery(api.files.read, { path })) as {
          path: string;
          content: string;
        } | null);
  const saveFile = async (path: string, content: string): Promise<void> => {
    if (userId) {
      await ctx.runMutation(internal.files.saveForUser, { userId, path, content });
    } else {
      await ctx.runMutation(api.files.save, { path, content });
    }
  };
  const listMemories = async (): Promise<Array<{ kind: string; content: string }>> =>
    userId
      ? ((await ctx.runQuery(internal.memory.listForUser, { userId })) as Array<{
          kind: string;
          content: string;
        }>)
      : ((await ctx.runQuery(api.memory.list, {})) as Array<{
          kind: string;
          content: string;
        }>);
  const saveMemory = async (
    kind: string,
    content: string,
  ): Promise<void> => {
    if (userId) {
      await ctx.runMutation(internal.memory.rememberForUser, {
        userId,
        kind,
        content,
        source: "acting agent",
      });
    } else {
      await ctx.runMutation(api.memory.remember, {
        kind,
        content,
        source: "acting agent",
      });
    }
  };

  try {
    switch (tool) {
      case "web_search": {
        const res = (await ctx.runAction(api.research.webSearch, {
          query: input,
          numResults: 5,
        })) as Array<{ title: string; url: string; snippet: string }>;
        return res
          .map((r) => `${r.title}: ${r.snippet} (${r.url})`)
          .join("\n")
          .slice(0, 1500);
      }
      case "web_fetch": {
        const res = await fetch(input, { signal: AbortSignal.timeout(8000) });
        const text = await res.text();
        return text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").slice(0, 1500);
      }
      case "memory_search": {
        const rows = await listMemories();
        return (
          rows
            .map((r) => `${r.kind}: ${r.content}`)
            .join("\n")
            .slice(0, 1500) || "(no memories)"
        );
      }
      case "memory_save": {
        const idx = input.indexOf(":");
        const kind = (idx >= 0 ? input.slice(0, idx) : "preference").trim();
        const content = (idx >= 0 ? input.slice(idx + 1) : input).trim();
        await saveMemory(kind || "preference", content || input);
        return `saved: ${content || input}`;
      }
      case "file_save": {
        const idx = input.indexOf(":");
        const path = (idx >= 0 ? input.slice(0, idx) : input).trim();
        const content = (idx >= 0 ? input.slice(idx + 1) : "").trim();
        await saveFile(path || "untitled", content || input);
        return `file saved: ${path || "untitled"} (${(content || input).length} chars)`;
      }
      case "file_read": {
        const row = await readFile(input.trim());
        return row ? row.content.slice(0, 1500) : `file not found: ${input.trim()}`;
      }
      case "file_list": {
        const rows = await listFiles();
        return (
          rows
            .map((r) => `${r.path} (${r.content.length} chars)`)
            .join("\n")
            .slice(0, 1500) || "(no files saved)"
        );
      }
      case "code_search": {
        const query = input.trim();
        if (!query) return "code_search needs text to find";
        const rows = await listFiles();
        const hits = searchFileContents(rows, query);
        return hits.length
          ? hits
              .map((h) => `${h.path}:${h.line}: ${h.text}`)
              .join("\n")
              .slice(0, 1500)
          : `no matches for: ${query}`;
      }
      case "file_edit": {
        const edit = parseFileEditInput(input);
        if (!edit) return 'file_edit needs "path: old text => new text"';
        const row = await readFile(edit.path);
        if (!row) return `file not found: ${edit.path}`;
        const updated = applyFileEdit(row.content, edit.find, edit.replace);
        if (!updated.ok) return updated.error;
        await saveFile(edit.path, updated.content);
        return `file edited: ${edit.path} (${updated.replaced} replacement(s))`;
      }
      case "delegate": {
        if (!canDelegate(depth, MAX_DELEGATION_DEPTH)) {
          return "delegation depth limit reached; handle the sub-task directly";
        }
        // Run a nested acting loop for a sub-task and return its summary.
        const subDeadline = Math.min(deadline, Date.now() + 60_000);
        const sub = await runActingLoop({
          ctx,
          userText: input,
          memoryBrief: null,
          deadlineMs: subDeadline,
          depth: depth + 1,
          chatId,
          userId,
        });
        return sub.failed ? `delegate failed: ${sub.text}` : `delegate result: ${sub.text}`;
      }
      case "plan": {
        return formatPlan(input);
      }
      case "schedule": {
        const raw = input.trim();
        const idx = raw.indexOf(":");
        const name = (idx >= 0 ? raw.slice(0, idx) : raw).trim() || "routine";
        const description =
          (idx >= 0 ? raw.slice(idx + 1) : raw).trim() || name;
        const intervalMs = parseIntervalMs(raw);
        if (!chatId) {
          // No chat to report into: keep the file-only routine record.
          const routine = scheduleRoutine(input);
          await saveFile(routine.path, routine.content);
          return routine.summary;
        }
        const args = {
          chatId,
          name: name.slice(0, 60),
          description: description.slice(0, 300),
          prompt: description,
          intervalMs,
        };
        const created = userId
          ? await ctx.runMutation(internal.schedules.createForUser, {
              userId,
              ...args,
            })
          : await ctx.runMutation(api.schedules.create, args);
        return `scheduled: ${created.name} (${formatIntervalMs(created.intervalMs)}), next run ${new Date(created.nextRunAt).toISOString()}`;
      }
      case "build_tool": {
        if (Date.now() > deadline - 5_000) {
          return "not enough time left in the acting budget to build";
        }
        if (buildTool) {
          const built = await buildTool(input);
          return built
            ? `built ${built.kind}: ${built.title}`
            : "build failed; tell the user to retry";
        }
        return "build requested; use the normal build path instead of acting.";
      }
      default:
        return "unknown tool";
    }
  } catch (e) {
    return `tool error: ${e instanceof Error ? e.message : String(e)}`;
  }
}

interface ActingRunOptions {
  ctx: GenericActionCtx<DataModel>;
  userText: string;
  memoryBrief: string | null;
  buildTool?: (spec: string) => Promise<{ kind: string; title: string } | null>;
  deadlineMs?: number;
  depth?: number;
  /** Chat that receives the run; needed by the schedule tool. */
  chatId?: Id<"chats">;
  /** Set for scheduled jobs, which have no signed-in identity. */
  userId?: Id<"users">;
  /** Tool calls the user has approved, keyed as "tool::input". */
  approved?: string[];
  /** Resume a saved job from its first unfinished step. */
  resume?: {
    step: number;
    callsUsed: number;
    observations: string[];
    trace: TraceStepRec[];
    /** Stop after this many steps and return paused, so a job can resume later. */
    sliceSteps?: number;
    /** A tool call that was paused for approval; run it once on resume. */
    pendingApproval?: { tool: string; input: string };
  };
}

interface ActingRunResult {
  text: string;
  failed: boolean;
  paused: boolean;
  pendingApproval?: { tool: string; input: string };
  builtArtifactId?: string | null;
  builtProjectId?: string | null;
  step: number;
  callsUsed: number;
  observations: string[];
  trace: TraceStepRec[];
}

async function runActingLoop(
  opts: ActingRunOptions,
): Promise<ActingRunResult> {
  const {
    ctx,
    userText,
    memoryBrief,
    depth = 0,
    chatId,
    userId,
  } = opts;
  const observations = [...(opts.resume?.observations ?? [])];
  const trace: TraceStepRec[] = [...(opts.resume?.trace ?? [])];
  let builtArtifactId: string | null = null;
  let builtProjectId: string | null = null;
  const maxSteps = 6;
  // Stay below the 220s integration-test ceiling so the loop always returns a
  // summary even when a slow free provider burns time on network calls.
  const ACTING_BUDGET_MS = 180_000;
  const deadline = opts.deadlineMs ?? Date.now() + ACTING_BUDGET_MS;
  const budget = {
    calls: opts.resume?.callsUsed ?? 0,
    max: 8,
    deadline,
  };
  let step = opts.resume?.step ?? 0;
  const sliceSteps = opts.resume?.sliceSteps ?? Number.POSITIVE_INFINITY;
  let stepsThisSlice = 0;

  const approvedSet = new Set(opts.approved ?? []);
  const executedSet = new Set<string>();
  const approvalKey = (tool: string, input: string) => `${tool}::${input}`;
  const baseBuildTool = opts.buildTool;
  const wrappedBuildTool = baseBuildTool
    ? async (spec: string) => {
        const built = await baseBuildTool(spec);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (built?.kind === "project" && (built as any).id)
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          builtProjectId = (built as any).id;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (built?.kind === "tool" && (built as any).id)
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          builtArtifactId = (built as any).id;
        return built;
      }
    : undefined;
  const result = (
    text: string,
    failed: boolean,
    paused = false,
    pendingApproval?: { tool: string; input: string },
  ): ActingRunResult => ({
    text,
    failed,
    paused,
    pendingApproval,
    builtArtifactId,
    builtProjectId,
    step,
    callsUsed: budget.calls,
    observations,
    trace,
  });

  // Run an approved/rejected tool that was paused for approval exactly once,
  // without re-asking the model to decide it. This prevents the approved tool
  // from being re-issued or skipped on resume.
  const pendingApproval = opts.resume?.pendingApproval;
  if (pendingApproval && !executedSet.has(approvalKey(pendingApproval.tool, pendingApproval.input))) {
    const approved = approvedSet.has(approvalKey(pendingApproval.tool, pendingApproval.input));
    if (stepsThisSlice < sliceSteps && Date.now() <= deadline - 2_000) {
      const t0 = Date.now();
      let output: string;
      if (approved) {
        output = await executeActTool(
          ctx,
          pendingApproval.tool,
          pendingApproval.input,
          deadline,
          wrappedBuildTool,
          depth,
          chatId,
          userId,
        );
      } else {
        output = "user rejected this action; skipped";
      }
      observations.push(
        `Step ${step + 1} ${pendingApproval.tool}(${pendingApproval.input}) -> ${output}`,
      );
      const callRec = {
        tool: pendingApproval.tool,
        input: pendingApproval.input,
        output,
        ok: toolOutputOk(output),
        durationMs: Date.now() - t0,
      };
      trace.push({
        step: step + 1,
        kind: "tool",
        label: pendingApproval.tool,
        detail: pendingApproval.input.slice(0, 160),
        status: callRec.ok ? "ok" : "error",
        startedAt: t0,
        durationMs: callRec.durationMs,
        calls: [callRec],
      });
      step += 1;
      stepsThisSlice += 1;
      budget.calls += 1;
      // Mark as executed so the model does not re-issue it; if it does, the
      // approval gate lets it pass (already approved) but we skip re-running.
      const pk = approvalKey(pendingApproval.tool, pendingApproval.input);
      approvedSet.add(pk);
      executedSet.add(pk);
    }
  }

  for (; step < maxSteps; ) {
    if (Date.now() > deadline - 2_000) break;
    if (stepsThisSlice >= sliceSteps) return result("", false, true);
    const prompt = buildActingPrompt(userText, memoryBrief, observations);
    const decisionRes = await completeModel({
      messages: [{ role: "user", content: prompt }],
      temperature: 0,
      maxTokens: 500,
      preferred: LIGHT_MODEL,
      budget,
    });
    if (!decisionRes.ok) return result(`⚠️ ${decisionRes.error}`, true);
    const decision = parseActBatch(decisionRes.text);
    const startedAt = Date.now();
    if (!decision) {
      // The model answered in plain text instead of JSON. That text IS the
      // final answer, so show it as a finished step, not as an error.
      trace.push({
        step: step + 1,
        kind: "final",
        label: "Final answer (plain text)",
        detail: decisionRes.text.slice(0, 160),
        status: "ok",
        startedAt,
        durationMs: 0,
      });
      return result(decisionRes.text, false);
    }
    if ("final" in decision) {
      trace.push({
        step: step + 1,
        kind: "final",
        label: "Final answer",
        status: "ok",
        startedAt,
        durationMs: 0,
      });
      return result(decision.final, false);
    }

    // Every call in the batch starts together: independent searches and
    // sub-agents run in parallel instead of one after another.
    const calls = decision.calls;
    // Approval gate: medium/high risk tools need explicit user approval.
    const pending = calls.find(
      (c) => requiresApprovalTool(c.tool) && !approvedSet.has(approvalKey(c.tool, c.input)),
    );
    if (pending) {
      return result(
        `Approval needed for ${pending.tool}: ${pending.input}`,
        false,
        true,
        { tool: pending.tool, input: pending.input },
      );
    }
    const outcomes: TraceCallRec[] = await Promise.all(
      calls.map(async (call) => {
        const key = approvalKey(call.tool, call.input);
        if (executedSet.has(key)) {
          const output = "already ran this exact call; skipped";
          return {
            tool: call.tool,
            input: call.input,
            output,
            ok: true,
            durationMs: 0,
          };
        }
        const t0 = Date.now();
        const output = await executeActTool(
          ctx,
          call.tool,
          call.input,
          deadline,
          wrappedBuildTool,
          depth,
          chatId,
          userId,
        );
        executedSet.add(key);
        approvedSet.add(key);
        return {
          tool: call.tool,
          input: call.input,
          output,
          ok: toolOutputOk(output),
          durationMs: Date.now() - t0,
        };
      }),
    );
    const durationMs = Date.now() - startedAt;
    for (const o of outcomes) {
      observations.push(`Step ${step + 1} ${o.tool}(${o.input}) -> ${o.output}`);
    }
    trace.push({
      step: step + 1,
      kind: calls.length > 1 ? "parallel" : "tool",
      label:
        calls.length > 1
          ? `Parallel: ${calls.map((c) => c.tool).join(" + ")}`
          : calls[0]!.tool,
      detail: calls.length > 1 ? undefined : calls[0]!.input.slice(0, 160),
      status: outcomes.every((o) => o.ok) ? "ok" : "error",
      startedAt,
      durationMs,
      calls: outcomes,
    });
    step += 1;
    stepsThisSlice += 1;
    if (Date.now() > deadline - 2_000) break;
  }

  const finalPrompt = `Summarize the acting steps for the user in a helpful reply.\nObservations:\n${observations.join("\n")}`;
  const finalRes = await completeModel({
    messages: [{ role: "user", content: finalPrompt }],
    temperature: 0.7,
    maxTokens: 800,
    preferred: LIGHT_MODEL,
    budget,
  });
  if (!finalRes.ok) return result(observations.join("\n"), false);
  return result(finalRes.text, false);
}

/**
 * Resumable job runner. A Convex scheduled function starts it; it runs a short
 * slice of the acting loop, saves the progress, and schedules itself again
 * until the job reaches a final answer.
 */
export const runJob = internalAction({
  args: { jobId: v.id("jobs") },
  handler: async (
    ctx,
    { jobId },
  ): Promise<{ ok: boolean; paused?: boolean; step?: number }> => {
    const job = await ctx.runQuery(internal.jobs.get, { jobId });
    if (!job) return { ok: false };
    if (job.status !== "queued" && job.status !== "running") {
      return { ok: true, paused: false, step: job.step };
    }
    if (job.status === "queued") {
      await ctx.runMutation(internal.jobs.saveProgress, {
        jobId,
        step: job.step,
        callsUsed: job.callsUsed,
        observations: job.observations,
        trace: job.trace,
      });
    }
    let run: ActingRunResult;
    try {
      run = await runActingLoop({
        ctx,
        userText: job.goal,
        memoryBrief: null,
        deadlineMs: Date.now() + 240_000,
        chatId: job.chatId,
        userId: job.userId,
        resume: {
          step: job.step,
          callsUsed: job.callsUsed,
          observations: job.observations,
          trace: job.trace,
          // Two steps per invocation keeps each Convex action short. The
          // next slice resumes from the saved step.
          sliceSteps: 2,
        },
      });
      if (run.paused) {
        await ctx.runMutation(internal.jobs.saveProgress, {
          jobId,
          step: run.step,
          callsUsed: run.callsUsed,
          observations: run.observations,
          trace: run.trace,
        });
        await ctx.scheduler.runAfter(0, internal.ai.runJob, { jobId });
        return { ok: true, paused: true, step: run.step };
      }
      await ctx.runMutation(internal.jobs.finishJob, {
        jobId,
        status: run.failed ? "failed" : "done",
        result: run.text,
        error: run.failed ? run.text : undefined,
        step: run.step,
        callsUsed: run.callsUsed,
        observations: run.observations,
        trace: run.trace,
      });
      return { ok: true, paused: false, step: run.step };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await ctx.runMutation(internal.jobs.finishJob, {
        jobId,
        status: "failed",
        result: `⚠️ ${message}`,
        error: message,
        step: job.step,
        callsUsed: job.callsUsed,
        observations: job.observations,
        trace: job.trace,
      });
      return { ok: false, step: job.step };
    }
  },
});

/** Improve a learned skill: propose an update, test it, save only if tests pass. */
export const improveSkill = action({
  args: {
    id: v.id("customSkills"),
    feedback: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { id, feedback },
  ): Promise<{
    saved: boolean;
    version?: number;
    name?: string;
    report: { passed: boolean; results: Array<{ name: string; ok: boolean; error?: string; detail?: string }>; score: number; summary: string };
    error?: string;
  }> => {
    const skill = await ctx.runQuery(api.customSkills.get, { id });
    if (!skill) {
      return {
        saved: false,
        report: { passed: false, results: [], score: 0, summary: "skill not found" },
        error: "Skill not found",
      };
    }
    const previous = {
      name: skill.name,
      tagline: skill.tagline,
      emoji: skill.emoji,
      systemPrompt: skill.systemPrompt,
      sources: skill.sources,
    };
    const prompt = buildSkillImprovementPrompt(previous, feedback);
    const res = await completeModel({
      messages: [{ role: "user", content: prompt }],
      temperature: 0.3,
      maxTokens: 1600,
      preferred: LIGHT_MODEL,
    });
    if (!res.ok) {
      return {
        saved: false,
        report: { passed: false, results: [], score: 0, summary: "model unavailable" },
        error: res.error,
      };
    }
    const proposal = parseImprovedSkill(res.text, previous);
    if (!proposal) {
      return {
        saved: false,
        report: { passed: false, results: [], score: 0, summary: "no valid proposal" },
        error: "The model did not return a valid skill update.",
      };
    }
    const preCheck = testSkillSpec(proposal, previous);
    if (!preCheck.passed) {
      return {
        saved: false,
        report: preCheck,
        error: "Proposed skill failed tests; kept the current version.",
      };
    }
    try {
      const saved = await ctx.runMutation(api.customSkills.saveImprovement, {
        id,
        name: proposal.name,
        tagline: proposal.tagline,
        systemPrompt: proposal.systemPrompt,
        emoji: proposal.emoji,
        note: feedback?.slice(0, 200) ?? "Improved after use",
      });
      return {
        saved: true,
        version: saved.version,
        name: proposal.name,
        report: saved.report,
      };
    } catch (e) {
      return {
        saved: false,
        report: preCheck,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  },
});

// Only `runMutation` is used here, but keep the real (typed) signature so the
// arguments passed to each mutation below are checked instead of erased.
type RunMutationOnly = Pick<GenericActionCtx<DataModel>, "runMutation">;

async function finish(
  ctx: RunMutationOnly,
  chatId: Id<"chats">,
  chatTitle: string,
  history: Array<{ role: string }>,
  latestUserMsg: { content: string },
  content: string,
  skillId: string,
  failed: boolean,
  sources: Array<{ url: string }>,
  artifactId?: Id<"artifacts">,
  projectId?: Id<"projects">,
  trace?: TraceStepRec[],
) {
  void sources;
  await ctx.runMutation(api.chats.appendAssistantMessage, {
    chatId,
    content,
    skill: skillId,
    error: failed,
    artifactId,
    projectId,
    trace,
  });
  const userCount = history.filter((m) => m.role === "user").length;
  if (userCount === 1 && chatTitle === "New chat") {
    await ctx.runMutation(api.chats.maybeSetTitle, {
      chatId,
      title: deriveTitle(latestUserMsg.content),
    });
  }
}
