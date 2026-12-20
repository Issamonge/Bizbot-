/**
 * OpenClaw-style acting capability for Forje.
 *
 * OpenClaw is a self-hosted agent that can ACT (web search, files, commands,
 * memory, browser). Forje cannot run a local GPU or shell, so this module
 * describes the LIGHTWEIGHT, API-key-driven subset that fits inside Forje:
 * web search, memory, and in-app tool calls, all routed through the
 * configured LLM providers (tiny models, round-robin keys).
 */

/** Tools Forje can safely expose to an acting agent (no shell, no FS). */
export const OPENCLAW_TOOLS = [
  { id: "web_search", label: "Web search", risk: "low", needsKey: false },
  { id: "web_fetch", label: "Fetch a page", risk: "medium", needsKey: false },
  { id: "memory_search", label: "Search memory", risk: "medium", needsKey: false },
  { id: "memory_save", label: "Save a memory", risk: "medium", needsKey: false },
  { id: "file_save", label: "Save a file", risk: "medium", needsKey: false },
  { id: "file_read", label: "Read a file", risk: "low", needsKey: false },
  { id: "file_list", label: "List saved files", risk: "low", needsKey: false },
  { id: "code_search", label: "Search saved files", risk: "low", needsKey: false },
  { id: "file_edit", label: "Edit a saved file", risk: "medium", needsKey: false },
  { id: "delegate", label: "Delegate sub-task", risk: "medium", needsKey: false },
  { id: "plan", label: "Plan steps", risk: "low", needsKey: false },
  { id: "schedule", label: "Schedule a routine", risk: "medium", needsKey: false },
  { id: "build_tool", label: "Build an app/tool", risk: "low", needsKey: true },
] as const;

export type OpenClawToolId = (typeof OPENCLAW_TOOLS)[number]["id"];

/** One parsed tool call from a model decision. */
export interface ActToolCall {
  tool: OpenClawToolId;
  input: string;
}

/** Most tool calls the agent may run in one parallel step. */
export const MAX_PARALLEL_CALLS = 4;

/** Parse a decision that may hold one tool call, several parallel calls, or a final answer. */
export function parseActBatch(
  raw: string,
): { calls: ActToolCall[] } | { final: string } | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]) as {
      tools?: unknown;
      tool?: string;
      input?: unknown;
      final?: string;
    };
    if (typeof parsed.final === "string" && parsed.final.trim()) {
      return { final: parsed.final.trim() };
    }
    if (Array.isArray(parsed.tools)) {
      const calls: ActToolCall[] = [];
      for (const item of parsed.tools) {
        if (!item || typeof item !== "object") continue;
        const rec = item as { tool?: unknown; input?: unknown };
        if (typeof rec.tool !== "string") continue;
        const tool = OPENCLAW_TOOLS.find((t) => t.id === rec.tool);
        if (!tool) continue;
        calls.push({ tool: tool.id, input: String(rec.input ?? "").trim() });
        if (calls.length >= MAX_PARALLEL_CALLS) break;
      }
      return calls.length ? { calls } : null;
    }
    if (typeof parsed.tool === "string") {
      const tool = OPENCLAW_TOOLS.find((t) => t.id === parsed.tool);
      if (tool) {
        return {
          calls: [{ tool: tool.id, input: String(parsed.input ?? "").trim() }],
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** True when the request asks Forje to act/automate like an OpenClaw agent. */
export function isOpenClawStyleRequest(text: string): boolean {
  const t = (text ?? "").toLowerCase().trim();
  if (!t) return false;
  // Definition questions are not build/act requests.
  if (
    /^(what|who|why|how|when|where)\b/.test(t) &&
    /openclaw|agent|acting|cursor|claude code|tasklet|deepseek|grok|freebuff/.test(t)
  ) {
    return false;
  }
  const explicitAgent =
    /\b(?:use|run|with|via)\s+(?:claude code|claude-code|cursor|tasklet|deepseek(?: harness)?|grok bot|grok|freebuff)\b|\b(?:claude code|cursor|tasklet|deepseek|grok bot|freebuff)\s+(?:mode|agent)\b/;
  if (explicitAgent.test(t)) return true;
  return /\b(openclaw|act(?:ing)?|automate|run (?:a |this )?task|do it for me|agent that (?:acts|runs|executes)|tool[- ]?using agent)\b/.test(
    t,
  );
}

/** Parse a model decision into a tool call or a final answer. */
export function parseActDecision(
  raw: string,
): { tool: OpenClawToolId; input: string } | { final: string } | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]) as {
      tool?: string;
      input?: string;
      final?: string;
    };
    if (typeof parsed.final === "string" && parsed.final.trim()) {
      return { final: parsed.final.trim() };
    }
    if (typeof parsed.tool === "string") {
      const tool = OPENCLAW_TOOLS.find((t) => t.id === parsed.tool);
      if (tool) {
        return { tool: tool.id, input: String(parsed.input ?? "").trim() };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Cap a build budget so it never outlasts the acting loop's deadline.
 * Returns the effective budget in ms (never negative).
 */
export function capBuildBudgetMs(
  buildBudgetMs: number,
  deadlineMs: number,
  startedAt: number,
): number {
  const remaining = deadlineMs - startedAt;
  return Math.max(0, Math.min(buildBudgetMs, remaining));
}

/** One saved-file search hit. */
export interface FileSearchHit {
  path: string;
  line: number;
  text: string;
}

/** Parse the file_edit tool input: "path: old text => new text". */
export function parseFileEditInput(
  input: string,
): { path: string; find: string; replace: string } | null {
  const text = (input ?? "").trim();
  const colon = text.indexOf(":");
  if (colon <= 0) return null;
  const path = text.slice(0, colon).trim();
  const body = text.slice(colon + 1);
  const arrow = body.indexOf("=>");
  if (!path || arrow < 0) return null;
  const find = body.slice(0, arrow).trim();
  const replace = body.slice(arrow + 2).trim();
  if (!find) return null;
  return { path, find, replace };
}

/** Replace every exact occurrence of find with replace in a saved file. */
export function applyFileEdit(
  content: string,
  find: string,
  replace: string,
): { ok: true; content: string; replaced: number } | { ok: false; error: string } {
  if (!find) return { ok: false, error: "file_edit needs text to find" };
  const parts = content.split(find);
  const replaced = parts.length - 1;
  if (replaced === 0) {
    return { ok: false, error: "file_edit: text to find was not found" };
  }
  return { ok: true, content: parts.join(replace), replaced };
}

/** Search saved files line by line for a case-insensitive substring. */
export function searchFileContents(
  files: Array<{ path: string; content: string }>,
  query: string,
  maxHits: number = 12,
): FileSearchHit[] {
  const needle = (query ?? "").trim().toLowerCase();
  if (!needle) return [];
  const hits: FileSearchHit[] = [];
  for (const file of files) {
    const lines = file.content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      if (!line.toLowerCase().includes(needle)) continue;
      hits.push({ path: file.path, line: i + 1, text: line.trim().slice(0, 160) });
      if (hits.length >= maxHits) return hits;
    }
  }
  return hits;
}

/** True when delegation is still allowed at the given depth. */
export function canDelegate(depth: number, maxDepth: number = 2): boolean {
  return depth < maxDepth;
}

/** Format a task description into a numbered step plan (plan tool). */
export function formatPlan(input: string): string {
  const text = (input ?? "").trim();
  if (!text) return "plan:\n1. (no steps provided)";
  const steps = text
    .split(/\n|;|\.\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const numbered =
    steps.length > 1
      ? steps.map((s, i) => `${i + 1}. ${s}`).join("\n")
      : `1. ${text}`;
  return `plan:\n${numbered}`;
}

/** Shortest allowed gap between two runs of a scheduled routine. */
export const MIN_SCHEDULE_INTERVAL_MS = 60_000;
/** Default gap when the routine names no timing: once a day. */
export const DEFAULT_SCHEDULE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Read a repeat interval from routine text. Understands "every 15 minutes",
 * "hourly", "daily" and "weekly". Defaults to daily; never goes below 1 minute.
 */
export function parseIntervalMs(input: string): number {
  const t = (input ?? "").toLowerCase();
  const num = t.match(
    /(?:every\s+)?(\d+)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?)\b/,
  );
  if (num) {
    const count = Number(num[1]);
    const unit = num[2] ?? "";
    const factor = unit.startsWith("min")
      ? 60_000
      : unit.startsWith("h")
        ? 3_600_000
        : unit.startsWith("d")
          ? 86_400_000
          : 604_800_000;
    if (Number.isFinite(count) && count >= 0) {
      return Math.max(MIN_SCHEDULE_INTERVAL_MS, count * factor);
    }
  }
  if (/\b(?:hourly|every hour|each hour)\b/.test(t)) return 3_600_000;
  if (/\b(?:weekly|every week|each week)\b/.test(t)) return 604_800_000;
  if (/\b(?:daily|every day|each day)\b/.test(t)) return 86_400_000;
  return DEFAULT_SCHEDULE_INTERVAL_MS;
}

/** Human label for a repeat interval. */
export function formatIntervalMs(ms: number): string {
  if (ms >= 86_400_000 && ms % 86_400_000 === 0) {
    const days = ms / 86_400_000;
    return days === 1 ? "daily" : `every ${days} days`;
  }
  if (ms >= 3_600_000 && ms % 3_600_000 === 0) {
    const hours = ms / 3_600_000;
    return hours === 1 ? "hourly" : `every ${hours} hours`;
  }
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes === 1 ? "every minute" : `every ${minutes} minutes`;
}

/** Build a scheduled-routine record (schedule tool). */
export function scheduleRoutine(input: string): {
  name: string;
  path: string;
  content: string;
  summary: string;
} {
  const text = (input ?? "").trim();
  const idx = text.indexOf(":");
  const name = (idx >= 0 ? text.slice(0, idx) : text).trim() || "routine";
  const desc = (idx >= 0 ? text.slice(idx + 1) : text).trim();
  const safeName = name.replace(/[^a-z0-9_-]/gi, "_") || "routine";
  const path = `schedules/${safeName}.md`;
  const content = `# ${name}\n\n${desc || name}\n\nScheduled by acting agent.`;
  return { name, path, content, summary: `scheduled: ${name}` };
}

/** Strength rating of adding OpenClaw's acting ability into Forje. */
export function openClawStrengthRating(): {
  score: number;
  max: number;
  breakdown: Array<{ area: string; score: number; max: number; note: string }>;
} {
  const breakdown = [
    {
      area: "Web search / fetch",
      score: 5,
      max: 5,
      note: "Keyless DuckDuckGo + Wikipedia + web_fetch already shipped.",
    },
    {
      area: "Memory",
      score: 5,
      max: 5,
      note: "Persistent memory + extraction + acting-loop save/search.",
    },
    {
      area: "Tool calling loop",
      score: 5,
      max: 5,
      note: "ReAct loop over the tiny model ships in the AI reply path; can build tools end-to-end and delegate sub-tasks.",
    },
    {
      area: "File / shell / browser",
      score: 4,
      max: 5,
      note: "In-app file storage with list, search, read, save and edit tools, plus scheduled routines and step plans; no real shell or browser in serverless.",
    },
    {
      area: "Coding-agent skills",
      score: 5,
      max: 5,
      note: "Claude Code, Cursor, Tasklet Agent, DeepSeek Harness, Grok Bot and Freebuff skills ship in the catalog with routing triggers.",
    },
    {
      area: "Low GPU / API keys",
      score: 5,
      max: 5,
      note: "Fully API-key driven across many free providers; tiny light model.",
    },
  ];
  const score = breakdown.reduce((a, b) => a + b.score, 0);
  const max = breakdown.reduce((a, b) => a + b.max, 0);
  return { score, max, breakdown };
}
