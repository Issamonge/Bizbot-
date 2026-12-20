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
  { id: "delegate", label: "Delegate sub-task", risk: "medium", needsKey: false },
  { id: "plan", label: "Plan steps", risk: "low", needsKey: false },
  { id: "schedule", label: "Schedule a routine", risk: "medium", needsKey: false },
  { id: "build_tool", label: "Build an app/tool", risk: "low", needsKey: true },
] as const;

export type OpenClawToolId = (typeof OPENCLAW_TOOLS)[number]["id"];

/** True when the request asks Forje to act/automate like an OpenClaw agent. */
export function isOpenClawStyleRequest(text: string): boolean {
  const t = (text ?? "").toLowerCase().trim();
  if (!t) return false;
  // Definition questions are not build/act requests.
  if (/^(what|who|why|how|when|where)\b/.test(t) && /openclaw|agent|acting/.test(t)) {
    return false;
  }
  return /\b(openclaw|act(?:ing)?|automate|run (?:a )?task|do it for me|agent that (?:acts|runs|executes)|tool[- ]?using agent)\b/.test(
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
      score: 3,
      max: 5,
      note: "In-app file storage (save/read) plus scheduled routines and step plans; no real shell or browser in serverless.",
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
