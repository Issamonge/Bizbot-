"use node";

import { v } from "convex/values";
import type { GenericActionCtx } from "convex/server";
import { action } from "./_generated/server";
import { api } from "./_generated/api";
import type { DataModel, Id } from "./_generated/dataModel";
import { vly } from "../lib/vly-integrations";
import { cleanAssistantText } from "../lib/assistantText";
import {
  AGENT_APP_GUIDANCE,
  AGENT_APP_PLAN_NOTE,
  isAgentAppRequest,
} from "../lib/agentApp";
import {
  auditArtifactHtml,
  formatAuditReport,
  hasBlockingIssues,
  parseCriticReport,
} from "../lib/artifactAudit";
import {
  describeFiles,
  formatBuildReport,
  type BuildFact,
} from "../lib/buildReport";
import {
  domHooksPrompt,
  parseTestFile,
  runArtifactTests,
  formatTestReport,
  testIssues,
  TEST_CONTRACT,
  type TestCaseResult,
  type TestRunResult,
} from "../lib/artifactTests";
import {
  dataClientContract,
  makeAppKey,
} from "../lib/dataBridge";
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
}): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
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
        return { ok: true, text };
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
  mode: "answer" | "research" | "learn_skill" | "build_tool";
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

Respond with ONLY a JSON object, no prose:
{"mode":"answer","skillId":"<builtin id or omit>","customSkillId":"<one of the custom skill names or omit>"}
{"mode":"research","skillId":"<best builtin id or omit>","searchQuery":"<3-8 word web search>"}
{"mode":"learn_skill","searchQuery":"<3-8 word web search for the new domain>"}
{"mode":"build_tool","toolSpec":"<what to build or change>"}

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
    raw.match(/"mode"\s*:\s*"(answer|research|learn_skill|build_tool)"/);
  if (!match) return { mode: "answer" };
  try {
    if (match.length >= 2 && !match[0].startsWith("{")) {
      return { mode: match[1] as RouterDecision["mode"] };
    }
    const parsed = JSON.parse(match[0]) as RouterDecision;
    if (!["answer", "research", "learn_skill", "build_tool"].includes(parsed.mode)) {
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

  const fallback: LearnedSkillSpec = {
    name: "Web Specialist",
    tagline: "Learned from live web research",
    emoji: "🌐",
    systemPrompt:
      "You are a helpful specialist. Use best practices for the user's domain and answer with structured markdown.",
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
    // Prefer the coder model: it answers directly instead of spending the whole
    // budget on a hidden "thinking" preamble (which truncates the JSON and
    // silently degrades to the fallback skill).
    preferred: BUILD_MODEL,
    maxTokens: 1600,
  });
  if (!result.ok) return fallback;
  const parsed =
    extractJsonObject(result.text, "systemPrompt") ?? extractJsonObject(result.text);
  if (!parsed) return fallback;
  const name = cleanName(parsed.name);
  const systemPrompt =
    typeof parsed.systemPrompt === "string" ? parsed.systemPrompt : "";
  if (!name || systemPrompt.length < 40) return fallback;
  return {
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
- All HTML, CSS, and JavaScript inline in that one file. No external requests: no CDN links, no imports, no fetch, no images by URL. System font stack. Images only as inline SVG or CSS gradients.
- All logic in vanilla JavaScript; state in JS variables or localStorage. No frameworks. Never claim a real backend.
- Every inline <script> is COMPILED before the artifact ships, and the whole page is then RUN in a headless DOM where every button, form and input is clicked. One syntax error or one null-reference kills the build, so close every brace, quote and function, guard every getElementById lookup, and never end the file mid-statement.
- Defensive code is not a feature: never wrap a working feature in try/catch to silence a crash — fix the cause.

ALWAYS SEED REALISTIC DEMO DATA (the #1 quality rule — the user must NEVER open an empty artifact):
- Store / marketplace / catalog: at least 8-12 products, each with name, price, description, category, rating, and stock, rendered in a product grid the moment the page loads.
- Tracker / planner / dashboard / list tool: at least 5-8 pre-filled example rows or entries.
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
  }${
    memoryBrief
      ? `\n\n${MEMORY_BUILD_NOTE}\n${memoryBrief}`
      : ""
  }${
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
): Promise<string | null> {
  const constraints = project
    ? `Constraints: a MULTI-FILE app (index.html + app.js + styles.css + tests.js) · all behaviour in app.js and all styling in styles.css · no network, no CDNs, no frameworks · real user data persisted through the DB data client, not local variables.\n${PROJECT_PLAN_NOTE}`
    : `Constraints: ONE self-contained HTML file · inline CSS + vanilla JS only · no network, no CDNs, no frameworks · seeded realistic demo data · state in localStorage.\n${isAgentAppRequest(toolSpec) ? AGENT_APP_PLAN_NOTE : ""}`;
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
    preferred: LIGHT_MODEL,
  });
  if (!result.ok) return null;
  const plan = cleanAssistantText(result.text);
  return plan.length > 40 ? plan.slice(0, 1800) : null;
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
): Promise<string[]> {
  // The plan's own acceptance criteria ("Done when"). The bot must verify the
  // tool MEETS its conditions, not merely that the code looks plausible.
  const doneWhen =
    plan?.match(/\*\*Done when\*\*([\s\S]*?)(?=\n\s*\*\*|$)/i)?.[1]?.trim() ?? "";
  const view =
    html.length > 12000
      ? `${html.slice(0, 9000)}\n\n[…middle omitted for review…]\n\n${html.slice(-2500)}`
      : html;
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
  }
The file:
${view}

Judge only what is visible in the file: missing or empty sections, placeholder text, unfinished handlers, controls wired to nothing, forms without validation or a success state, obvious logic errors, leftover TODOs, and anything the spec/plan asked for that is absent. Also FAIL fake logic: results that come from Math.random() instead of computed rules (a trading bot gambling its own signals), indicators/totals that do not match the seeded data, decisions with no stated rule, or simulated data presented as real.${isAgentAppRequest(toolSpec) ? " For a chat/agent app this also means: a static mockup chat that never answers, a send button wired to nothing, or missing memory/tools is a FAILURE." : ""}${project ? " For a multi-file app with a backend this also means: create/edit/delete that never persist through the data client, screens that render hardcoded rows instead of stored records, empty states with no way to add the first record, or forms with no success state, is a FAILURE." : ""}

If the artifact is genuinely complete and usable, answer with exactly: PASS
Otherwise list at most 8 concrete problems, one per line, each starting with "- ", naming what is wrong and where. No praise, no summary.`,
      },
    ],
    temperature: 0,
    maxTokens: 500,
    preferred: LIGHT_MODEL,
  });
  if (!result.ok) return [];
  return parseCriticReport(result.text);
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
): Promise<string[]> {
  const audit = auditArtifactHtml(html);
  if (hasBlockingIssues(audit)) return formatAuditReport(audit);

  // Runtime verification. Executing generated code must never be able to break
  // a build, so any harness failure degrades to "no runtime findings".
  let runtimeFindings: RuntimeIssue[] = [];
  let smoke: SmokeResult | null = null;
  try {
    smoke = smokeTestHtml(html);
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
  const critic = await critiqueArtifact(html, toolSpec, plan, false, render);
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
): Promise<string | null> {
  // The test author must see the REAL file. A typical build is ~20k chars, so
  // the old 14k cap cut out the middle — exactly where the ids and handlers
  // live — and the suite ended up guessing hooks that do not exist.
  const view =
    html.length > 32000
      ? `${html.slice(0, 24000)}\n\n[…middle omitted…]\n\n${html.slice(-6000)}`
      : html;
  const result = await completeModel({
    messages: [
      {
        role: "user",
        content: `You are writing the test suite for a single-file HTML app that runs offline in a browser.

What it must do: """${toolSpec}"""
${plan ? `\nPlan it was built from:\n${plan}\n` : ""}
The app:
${view}

${TEST_CONTRACT}

${domHooksPrompt(html)}
Reply with the \`\`\`js block ONLY — no prose, no explanation.`,
      },
    ],
    temperature: 0.2,
    maxTokens: 2500,
    preferred: BUILD_MODEL,
  });
  if (!result.ok) return null;
  return parseTestFile(result.text);
}

/** Pull a complete HTML document out of raw model output (fences/prose ok). */
function extractHtmlDocument(raw: string): string | null {
  let text = raw;
  const starts = [
    text.search(/<!DOCTYPE/i),
    text.search(/```/),
  ].filter((i) => i >= 0);
  if (starts.length) text = text.slice(Math.min(...starts));
  const fenced = text.match(/```(?:html)?\s*([\s\S]*?<\/html>)\s*```/i);
  const doc = fenced?.[1] ?? text.match(/<!DOCTYPE[\s\S]*<\/html>/i)?.[0] ?? null;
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
- If the TEST is wrong (it hard-coded a number format, invented a selector, guessed a label, or asserted something the app never promised), FIX THE TEST to assert the real behaviour.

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
Reply with the COMPLETE rewritten \`\`\`js block ONLY — no prose. Preserve every passing test unchanged.`,
      },
    ],
    temperature: 0.2,
    maxTokens: 3000,
    preferred: BUILD_MODEL,
  });
  if (!result.ok) return null;
  const parsed = parseTestFile(result.text);
  return parsed.trim().length > 0 ? parsed : null;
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
  learnedGuidance: string | null,
  agentApp = false,
  memoryBrief: string | null = null,
): Promise<string | null> {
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
  const result = await completeModel({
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
          "\n\nREPAIR MODE: your build failed verification. Fix every listed problem and return the COMPLETE corrected file. Do not explain your changes.",
      },
      {
        role: "user",
        content: `Failed checks:\n${issues.map((i) => i.replace(/^- /, "")).join("\n")}\n\nWhat the CURRENT file does when it runs (the headless-browser view of what the user SEES — treat this as ground truth, not as an opinion):\n${render ?? "(runtime view unavailable)"}\n\nOriginal request: ${toolSpec}\n\nYour current file:\n\`\`\`html\n${html}\n\`\`\`\n\nReturn the COMPLETE corrected file (starts <!DOCTYPE html>, ends </html>). Keep everything that already works identical.`,
      },
    ],
    temperature: 0.3,
    // Repair is the most quality-critical call in the pipeline — it must use
    // the same strong model as the build, not whatever model happened to
    // succeed most recently.
    preferred: BUILD_MODEL,
    maxTokens: 14000,
  });
  if (!result.ok) return null;
  return extractHtmlDocument(result.text);
}

/** How many self-repair rounds a build may spend before shipping. */
const MAX_REPAIR_ROUNDS = 4;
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
const BUILD_BUDGET_MS = 240_000;
/** Minimum head-room required before starting another multi-minute step. */
const STEP_MIN_BUDGET_MS = 45_000;

/** Agent stages published to the chat so the UI can show live progress. */
type BuildStage =
  | "plan"
  | "build"
  | "test"
  | "review"
  | "repair"
  | "report";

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
): Promise<{
  title: string;
  description: string;
  html: string;
  tests: string | null;
  testReport: TestCaseResult[] | null;
  facts: BuildFact[];
} | null> {
  void conversation;
  const revising = currentHtml !== null;
  // Chatbot / assistant / agent builds get extra rules so the artifact is a
  // working conversational app, not a static chat mockup.
  const agentApp = isAgentAppRequest(toolSpec);
  const startedAt = Date.now();
  const timeLeft = (): number => BUILD_BUDGET_MS - (Date.now() - startedAt);

  // THINK first: the plan defines the target and the acceptance criteria used
  // by the self-review below. If planning fails the build still proceeds.
  onStage?.("plan");
  const plan = await planArtifact(toolSpec, revising, learnedGuidance);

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
  for (let attempt = 0; attempt < budgets.length; attempt++) {
    // A full regeneration only earns its cost when there is time left for it.
    if (attempt > 0 && timeLeft() < STEP_MIN_BUDGET_MS) break;
    onStage?.("build");
    const result = await completeModel({
      preferred: BUILD_MODEL,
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
    });

    if (!result.ok) {
      lastError = result.error;
      console.error(`[generateTool] attempt ${attempt + 1} failed: ${lastError}`);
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
    while (
      !/<\/html>/i.test(full) &&
      continuations < MAX_CONTINUATIONS
    ) {
      continuations++;
      const cont = await completeModel({
        preferred: BUILD_MODEL,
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
      });
      if (!cont.ok) {
        lastError = cont.error;
        break;
      }
      let addition = cont.text;
      // The continuation may itself be padded with fences or prose; trim to
      // the code-ish body if fences are present.
      const fenceMatch = addition.match(/```(?:html)?\s*([\s\S]*?)```/i);
      if (fenceMatch?.[1] && fenceMatch[1].length > 20) addition = fenceMatch[1];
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

    // SELF-REVIEW + SELF-WRITTEN TESTS + SELF-REPAIR: the agent checks its own
    // build against the plan and the sandbox contract, writes tests for the
    // features it just built, runs them, and rewrites whatever fails instead of
    // shipping the first draft. A failed repair keeps the working document.
    let tests: string | null = null;
    let testRun: TestRunResult | null = null;

    for (let round = 0; round <= MAX_REPAIR_ROUNDS; round++) {
      // Each round is two or three more model calls: only run one when the
      // build can actually finish inside the remaining budget.
      if (timeLeft() < STEP_MIN_BUDGET_MS) break;
      let issues: string[] = [];
      try {
        onStage?.("review");
        issues = await reviewArtifact(html, toolSpec, plan);
      } catch (err) {
        console.error(`[builder] self-review failed: ${String(err)}`);
        break;
      }

      // Write and RUN the agent's own test suite — once, and only while there
      // is budget left for the extra model call.
      if (!tests && timeLeft() >= STEP_MIN_BUDGET_MS) {
        try {
          onStage?.("test");
          tests = await writeTests(html, toolSpec, plan);
          if (tests) {
            testRun = await runArtifactTests(html, tests);
            console.log(
              `[builder] self-written tests: ${testRun.passed}/${testRun.cases.length} passing`,
            );
          }
        } catch (err) {
          console.error(`[builder] could not write tests: ${String(err)}`);
        }
      }
      if (testRun?.ran) {
        // Pass the file so a failure that dereferenced a nonexistent element
        // is reported as a TEST defect — repairing the app cannot invent an
        // id the suite made up.
        issues.push(...testIssues(testRun, html).map((i) => `- ${i.message}`));
      }

      if (!issues.length) break;
      console.log(
        `[builder] round ${round + 1}: ${issues.length} issue(s) — repairing`,
      );
      onStage?.("repair");
      const repaired = await repairArtifact(
        html,
        toolSpec,
        plan,
        issues,
        revising,
        learnedGuidance,
        agentApp,
        memoryBrief,
      );
      if (!repaired || repaired.length < 200) break;
      html = repaired;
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
      if (
        testRun?.ran &&
        testRun.failed > 0 &&
        tests &&
        timeLeft() >= STEP_MIN_BUDGET_MS
      ) {
        try {
          const rewritten = await repairTests(tests, html, toolSpec, testRun);
          if (rewritten) {
            const rerun = await runArtifactTests(html, rewritten);
            // Only adopt the rewrite when it actually improves the suite.
            if (rerun.failed < testRun.failed) {
              tests = rewritten;
              testRun = rerun;
              console.log(
                `[builder] repaired the test suite: ${testRun.passed}/${testRun.cases.length} passing`,
              );
            }
          }
        } catch (err) {
          console.error(`[builder] could not repair tests: ${String(err)}`);
        }
      }
    }

    // The report must describe the shipped file, so run both checks one last
    // time against the final HTML. These are local, so they cost nothing.
    let smoke: SmokeResult | null = null;
    try {
      smoke = smokeTestHtml(html);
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
            : (testRun?.skipReason ?? "no tests written"),
        ok: testRun !== null && testRun.ran && testRun.failed === 0,
      },
    ];

    // What survived the repair loop, if anything — the report must never
    // claim a clean run when the final file still has blockers. A rebuild that
    // "saw nothing" was exactly this blind spot.
    const finalBlockers = [
      ...(smoke
        ? smokeIssues(smoke)
            .filter((i) => i.severity === "blocker")
            .map((i) => i.message)
        : []),
      ...(testRun?.ran && testRun.failed > 0
        ? [`${testRun.failed} of ${testRun.cases.length} self-written test(s) still fail`]
        : []),
    ];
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
    const title = (titleTag || stripTagsLocal(hTag || "") || "Custom Tool").slice(
      0,
      60,
    );

    return {
      title,
      description: toolSpec.slice(0, 200),
      html,
      tests,
      testReport: testRun?.ran ? testRun.cases : null,
      facts,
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

${dataClientContract(appKey)}

HARD RULES:
- index.html is a COMPLETE document (<!DOCTYPE html> … </html>) carrying every \`id\` your JavaScript looks up. All CSS lives in styles.css; all JavaScript lives in app.js.
- No external requests of any kind: no CDN, no web fonts, no images by URL, no fetch, no imports. System font stack; inline SVG for graphics.
- Vanilla JS only (ES2020). No frameworks, no build step, no bundler config.
- Real logic, never gambware: no Math.random() in business logic — seed demo data deterministically (fixed seed or hardcoded records) and compute every visible result with a real rule. Style to the 2026 vanilla standard: :root custom properties for the palette, grid/flex layout, clamp() type, tabular-nums on numbers, real transitions.
- Every control must work end to end: create, edit, delete, search/filter, totals, validation with inline errors and a success state.
- The app is RUN in a headless DOM and your tests.js is EXECUTED, so one null reference or one dead handler is caught before shipping.
- Never wrap working code in try/catch to hide an error — fix the cause.
- Output ONLY the file sections. No prose before or after them.
- If you run low on output budget, cut scope (fewer screens, simpler CSS) — never stop mid-file; an unclosed document is a failed build.${
    plan ? `\n\nTHE PLAN you must implement exactly (do not re-invent it, skip nothing):\n${plan}` : ""
  }${
    memoryBrief ? `\n\n${MEMORY_BUILD_NOTE}\n${memoryBrief}` : ""
  }${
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
): Promise<ProjectFile[] | null> {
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
        content:          `Failed checks:\n${issues
            .map((i) => i.replace(/^- /, ""))
            .join("\n")}\n\nWhat the CURRENT files do when the bundle runs (the headless-browser view of what the user SEES — treat this as ground truth):\n${
            render ?? "(runtime view unavailable)"
          }\n\nOriginal request: ${toolSpec}\n\nYour current project:\n${renderProjectFiles(
            files,
          )}\n\nReturn the COMPLETE corrected set of files (same format, starting with === FILE: index.html ===). Keep everything that already works.`,
      },
    ],
    temperature: 0.3,
    preferred: BUILD_MODEL,
    maxTokens: 16000,
  });
  if (!result.ok) return null;
  const parsed = parseProjectFiles(result.text);
  return parsed.length ? parsed : null;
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
): Promise<{
  title: string;
  description: string;
  files: ProjectFile[];
  tests: string | null;
  testReport: TestCaseResult[] | null;
  facts: BuildFact[];
} | null> {
  const revising = currentFiles !== null && currentFiles.length > 0;
  const startedAt = Date.now();
  const timeLeft = (): number => PROJECT_BUDGET_MS - (Date.now() - startedAt);

  onStage?.("plan");
  const plan = await planArtifact(toolSpec, revising, learnedGuidance, true);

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
  for (let attempt = 0; attempt < budgets.length; attempt++) {
    if (attempt > 0 && timeLeft() < STEP_MIN_BUDGET_MS) break;
    onStage?.("build");
    const result = await completeModel({
      preferred: BUILD_MODEL,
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
    });
    if (!result.ok) {
      lastError = result.error;
      console.error(`[generateProject] attempt ${attempt + 1} failed: ${lastError}`);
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
        preferred: BUILD_MODEL,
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
    // The app key is passed in so Forje injects its own data client: the app
    // gets a working backend whether or not the model remembered the snippet.
    let bundle = bundleProject(files, appKey) ?? "";

    // VERIFY + REPAIR: compile every file, run the bundle, execute the agent's
    // own tests, then hand it everything that failed.
    let testRun: TestRunResult | null = null;
    for (let round = 0; round <= MAX_REPAIR_ROUNDS; round++) {
      if (timeLeft() < STEP_MIN_BUDGET_MS) break;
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
          for (const issue of smokeIssues(smoke ?? {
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
          })) {
            issues.push(`- ${issue.message}`);
          }

          // The builder ships tests.js with the app; only ask for one if it
          // forgot, and then only while there is budget for the call.
          if (!testFile(files) && timeLeft() >= STEP_MIN_BUDGET_MS) {
            onStage?.("test");
            const written = await writeTests(bundle, toolSpec, plan);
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
              console.log(
                `[project] self-written tests: ${testRun.passed}/${testRun.cases.length} passing`,
              );
            } catch {
              testRun = null;
            }
            if (testRun?.ran) issues.push(...formatTestReport(testRun));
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
            await critiqueArtifact(bundle, toolSpec, plan, true, projectRender)
          ).map(
            (c) => `- ${c}`,
          );
        }
      } catch (err) {
        console.error(`[project] self-review failed: ${String(err)}`);
        break;
      }

      if (!issues.length) break;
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
      );
      if (!repaired || !entryFile(repaired)) break;
      files = repaired;
      bundle = bundleProject(files, appKey) ?? bundle;
    }

    let smoke: SmokeResult | null = null;
    try {
      smoke = smokeTestHtml(bundle);
    } catch {
      smoke = null;
    }
    if (!testRun && testFile(files)) {
      try {
        testRun = await runArtifactTests(bundle, testFile(files)?.content ?? "");
      } catch {
        testRun = null;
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
        ? [`${testRun.failed} of ${testRun.cases.length} self-written test(s) still fail`]
        : []),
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
    };
  }
  console.error(`[generateProject] all attempts failed: ${lastError}`);
  return null;
}

function stripTagsLocal(html: string): string {
  return html.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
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
            const parsed = JSON.parse(raw.slice(i, j + 1)) as Record<string, unknown>;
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

export const reply = action({
  args: { chatId: v.id("chats") },
  handler: async (
    ctx,
    { chatId },
  ): Promise<{
    learnedSkillName: string | null;
    builtArtifactId: string | null;
    builtProjectId: string | null;
  }> => {
    const chat = await ctx.runQuery(api.chats.get, { chatId });
    if (!chat) throw new Error("Chat not found");

    const history = await ctx.runQuery(api.chats.listMessages, { chatId });
    const latestUserMsg = [...history].reverse().find((m) => m.role === "user");
    if (!latestUserMsg) throw new Error("No user message to reply to");

    // Custom skills this user has already taught Forje.
    const customSkills = await ctx.runQuery(api.customSkills.list, {});
    const customSkill = customSkills.find((s) => s._id === chat.skill) ?? null;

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
    let builtTool: { id: Id<"artifacts">; title: string; version: number } | null =
      null;
    let builtProject: {
      id: Id<"projects">;
      title: string;
      version: number;
    } | null = null;
    let toolBuildFailed = false;
    /** What the agent planned, built, ran and tested — shown after the build. */
    let buildFacts: BuildFact[] = [];

    // The most recent tool built in this chat, for revision requests.
    const recentArtifacts = await ctx.runQuery(api.artifacts.listByChat, { chatId });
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
        console.error(`[ai.reply] could not publish stage "${stage}": ${String(err)}`);
      }
    };

    const clearStage = async (): Promise<void> => {
      try {
        await ctx.runMutation(api.chats.setStage, { chatId });
      } catch {
        // A stale stage is cosmetic only — never fail a finished reply over it.
      }
    };

    // Generate an artifact (tool OR website) and persist it, returning the
    // build descriptor so the caller can track the latest build. Returning
    // (instead of assigning an outer var inside this closure) keeps
    // TypeScript's control-flow narrowing on `builtTool` intact.
    const buildArtifact = async (
      spec: string,
      guidance: string | null,
      freshOverride: boolean,
    ): Promise<{
      id: Id<"artifacts">;
      title: string;
      version: number;
    } | null> => {
      // A fresh build ("build me a tip calculator" right after a store) must
      // NOT inherit the previous artifact as its revision base — otherwise new
      // requests silently edit the old tool. Revision only when the request
      // points back at the existing artifact (no fresh override).
      const isRevision = lastArtifact !== null && !freshOverride;
      const generated = await generateTool(
        spec,
        contextMessages,
        isRevision ? lastArtifact!.html : null,
        guidance,
        publishStage,
        memoryBrief,
      );
      if (!generated) return null;
      buildFacts = generated.facts;
      const artifactId = await ctx.runMutation(api.artifacts.create, {
        chatId,
        title: generated.title,
        description: generated.description,
        html: generated.html,
        parentId: isRevision ? lastArtifact!._id : undefined,
        tests: generated.tests ?? undefined,
        testReport: generated.testReport ?? undefined,
        report: formatBuildReport(generated.title, generated.facts),
      });
      return {
        id: artifactId,
        title: generated.title,
        version: isRevision ? lastArtifact!.version + 1 : 1,
      };
    };

    // Build a multi-file app with a real backend and persist it.
    const buildProjectArtifact = async (
      spec: string,
      guidance: string | null,
      freshOverride: boolean,
    ): Promise<{
      id: Id<"projects">;
      title: string;
      version: number;
    } | null> => {
      const recentProjects = await ctx.runQuery(api.projects.listByChat, { chatId });
      const lastProject = recentProjects[0] ?? null;
      const isRevision = lastProject !== null && !freshOverride;
      // Revisions keep the same data namespace, so v2 sees the records v1 saved.
      const appKey = lastProject?.appKey ?? makeAppKey(spec);
      const generated = await generateProject(
        spec,
        isRevision ? lastProject!.files : null,
        appKey,
        guidance,
        memoryBrief,
        publishStage,
      );
      if (!generated) return null;
      buildFacts = generated.facts;
      const projectId = await ctx.runMutation(api.projects.create, {
        chatId,
        title: generated.title,
        description: generated.description,
        appKey,
        files: generated.files,
        parentId: isRevision ? lastProject!._id : undefined,
        testReport: generated.testReport ?? undefined,
        report: formatBuildReport(generated.title, generated.facts),
      });
      return {
        id: projectId,
        title: generated.title,
        version: isRevision ? lastProject!.version + 1 : 1,
      };
    };

    /**
     * One entry point for every build. A request that needs persistence gets
     * the multi-file + backend path; everything else stays a single-file tool
     * or website, which is still the right answer for most asks.
     */
    const buildAnything = async (
      spec: string,
      guidance: string | null,
      freshOverride: boolean,
    ): Promise<
      | { kind: "tool"; id: Id<"artifacts">; title: string; version: number }
      | { kind: "project"; id: Id<"projects">; title: string; version: number }
      | null
    > => {
      const asProject =
        isProjectRequest(latestUserMsg.content) || isProjectRequest(spec);
      if (asProject) {
        const built = await buildProjectArtifact(spec, guidance, freshOverride);
        return built ? { kind: "project", ...built } : null;
      }
      const built = await buildArtifact(spec, guidance, freshOverride);
      return built ? { kind: "tool", ...built } : null;
    };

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
          (lastArtifact !== null ? isRevisionRequest(latestUserMsg.content) : null);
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
      }

      if (!customSpec) {
        const skillId = decision.skillId ?? detectSkill(latestUserMsg.content) ?? chat.skill;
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

    let completion = await complete(system, contextMessages);

    // SAFETY NET — "code, not a tool". If the user asked for something
    // buildable (or the reply is a full HTML document / a wall of fenced code)
    // and no artifact exists yet, build it now instead of shipping source code
    // and advice. This is what makes Forje build from ANY idea, including
    // phrasings the deterministic pre-check could not recognise.
    if (
      !builtTool &&
      !builtProject &&
      !toolBuildFailed &&
      !completion.failed &&
      shouldBuildInstead(latestUserMsg.content, completion.text)
    ) {
      console.log("[ai.reply] answer was code/advice — escalating to a real build");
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
          builderHandoffPrompt({ ...built, isProject: built.kind === "project" }),
          contextMessages,
        );
      }
    }

    // Client/project memory: remember what the user just told us, so the next
    // answer and the next build already know it. Best-effort — never let a
    // memory write turn a finished reply into an error.
    const newFacts = mergeMemories(memories, extractMemories(latestUserMsg.content))
      .add;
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
    const content =
      (completion.failed ? completion.text : cleanAssistantText(completion.text)) +
      reportBlock +
      (learnedNewSkill && customSpec
        ? `\n\n> 🧠 **New skill learned: ${customSpec.emoji} ${customSpec.name}** — it's now in your skill picker for every future chat.`
        : "") +
      formatSources(sources);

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
    );
    await clearStage();

    return {
      learnedSkillName: learnedNewSkill && customSpec ? customSpec.name : null,
      builtArtifactId: builtTool?.id ?? null,
      builtProjectId: builtProject?.id ?? null,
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
    const out: Array<{ probe: string; ok: boolean; detail: string; ms: number }> = [];
    const key = process.env.VLY_INTEGRATION_KEY;
    out.push({
      probe: "VLY_INTEGRATION_KEY present",
      ok: !!key,
      detail: key ? `yes (${key.length} chars, starts ${key.slice(0, 5)}...)` : "MISSING",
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
      const orKey = (process.env.OPENROUTER_API_KEY ?? "").split(",")[0]?.trim();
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
    for (const model of [
      ...MODEL_CHAIN,
    ]) {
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
          detail: (err instanceof Error ? err.message : String(err)).slice(0, 160),
          ms: Date.now() - t0,
        });
      }
    }

    // Probe the SDK path the app actually uses (completeModel → vly.ai.completion).
    const t1 = Date.now();
    try {
      const probe = await completeModel({
        messages: [{ role: "user", content: "Reply with the single word: ALIVE" }],
        temperature: 0,
        maxTokens: 30,
      });
      out.push({
        probe: "SDK app path (completeModel)",
        ok: probe.ok,
        detail: probe.ok
          ? `success via ${preferredModel} · "${probe.text.trim().slice(0, 60)}"`
          : `all models failed · ${probe.error.slice(0, 140)}`,
        ms: Date.now() - t1,
      });
    } catch (err) {
      out.push({
        probe: "SDK app path (completeModel)",
        ok: false,
        detail: (err instanceof Error ? err.message : String(err)).slice(0, 160),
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
  },
  handler: async (
    _ctx,
    { mode },
  ): Promise<{
    buildModel: string;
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
      testCases: Array<{ name: string; ok: boolean; error: string | null }> | null;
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
          error: result.success ? null : (result.error ?? "empty response").slice(0, 120),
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
          error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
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
      testCases: Array<{ name: string; ok: boolean; error: string | null }> | null;
      head: string;
      html: string;
      testSource: string | null;
    } | null = null;
    let buildError: string | null = null;
    if (mode !== "probes") {
      try {
        const generated = await generateTool(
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
        }
      } catch (err) {
        buildError = (err instanceof Error ? err.message : String(err)).slice(0, 300);
      }
    }

    return { buildModel: BUILD_MODEL, probes, build, buildError };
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
) {
  void sources;
  await ctx.runMutation(api.chats.appendAssistantMessage, {
    chatId,
    content,
    skill: skillId,
    error: failed,
    artifactId,
    projectId,
  });
  const userCount = history.filter((m) => m.role === "user").length;
  if (userCount === 1 && chatTitle === "New chat") {
    await ctx.runMutation(api.chats.maybeSetTitle, {
      chatId,
      title: deriveTitle(latestUserMsg.content),
    });
  }
}