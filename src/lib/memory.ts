/**
 * Client + project memory.
 *
 * The #1 complaint about an AI teammate is amnesia: you explain your brand on
 * Monday and it asks you again on Friday. Forje now keeps a small, explicit
 * memory of the facts that make every future answer and every future build
 * better — the user's name, their business, who their clients are, how they
 * like things done.
 *
 * Extraction here is deterministic on purpose: no LLM call, no cost, no
 * latency, and never a hallucinated memory. It only lifts facts the user
 * actually stated, in their own words.
 */

export type MemoryKind =
  | "identity"
  | "business"
  | "brand"
  | "client"
  | "preference";

export interface MemoryCandidate {
  kind: MemoryKind;
  content: string;
}

/** A memory already stored for the user. */
export interface MemoryFact {
  _id?: string;
  kind: string;
  content: string;
  updatedAt?: number;
}

/** Hard cap so memory can never grow into a wall of text in the prompt. */
export const MEMORY_LIMIT = 40;
/** Per-fact cap. */
const MAX_FACT_CHARS = 160;

const PATTERNS: Array<{ kind: MemoryKind; re: RegExp }> = [
  {
    kind: "identity",
    re: /\b(?:my name(?:'s| is)|call me|i go by)\s+([A-Za-z][\w'’-]{1,20}(?:\s+[A-Z][\w'’-]{1,20})?)/g,
  },
  {
    kind: "business",
    re: /\bmy\s+(?:business|company|brand|store|shop|agency|studio|gym|salon|clinic|restaurant|bar|cafe)\s+(?:is|was|called|name'?s)\s+([^.;!?\n]{2,40})/gi,
  },
  {
    kind: "business",
    re: /\bI(?:'m| am)\s+(?:a|an)\s+([^.;!?\n]{3,60}?\b(?:owner|founder|co-founder|manager|consultant|designer|developer|freelancer|photographer|dentist|therapist|accountant|broker|contractor|marketer|editor))\b/gi,
  },
  {
    kind: "business",
    re: /\b(?:we are|we're)\s+(?:based in|located in|operating in|serving)\s+([^.;!?\n]{2,40})/gi,
  },
  {
    kind: "client",
    re: /\bmy\s+(?:clients|customers|audience|students|patients|team|members|followers)\s+(?:are|is|include|includes)\s+([^.;!?\n]{2,60})/gi,
  },
  {
    kind: "brand",
    re: /\b(?:my|our)\s+(?:brand|logo|colou?rs?|typeface|font|tone of voice|tagline)\s+(?:is|are|should (?:be|feel)|feels? like|should look like)\s+([^.;!?\n]{2,60})/gi,
  },
  {
    kind: "preference",
    re: /\b(?:always|never|from now on|going forward|i prefer|i'd prefer|please always|make sure (?:you|to)|remember to)\s+([^.;!?\n]{4,90})/gi,
  },
  {
    kind: "preference",
    re: /\bI\s+use\s+([^.;!?\n]{2,60})/g,
  },
];

/** Facts worth remembering even when phrased differently. */
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]{2,}/g;

/** Lowercase, strip punctuation/articles — the shape used for de-duplication. */
export function normalizeMemory(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/\b(?:the|a|an|my|our|is|are|was|were|be|to|of|and)\b/g, " ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tidy(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:.-]+/, "")
    .replace(/[\s,;.-]+$/, "")
    .slice(0, MAX_FACT_CHARS);
}

/**
 * Lift durable facts out of one user message. Deterministic and cheap: only
 * what the user literally said, nothing invented.
 */
export function extractMemories(text: string): MemoryCandidate[] {
  if (!text || text.length < 4) return [];
  const found: MemoryCandidate[] = [];
  const push = (kind: MemoryKind, raw: string): void => {
    const content = tidy(raw);
    if (content.length < 3) return;
    found.push({ kind, content });
  };

  for (const { kind, re } of PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      push(kind, m[1] ?? "");
    }
  }
  for (const email of text.match(EMAIL_RE) ?? []) {
    push("business", `Contact email: ${email}`);
  }

  // Same fact twice in one message → keep the first.
  const seen = new Set<string>();
  return found.filter((f) => {
    const key = `${f.kind}:${normalizeMemory(f.content)}`;
    if (!key.split(":")[1] || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Merge new candidates into what is already remembered: skip duplicates
 * (including when the new wording is a superset of the old one) and keep the
 * newest `MEMORY_LIMIT` facts.
 */
export function mergeMemories(
  existing: MemoryFact[],
  incoming: MemoryCandidate[],
): { add: MemoryCandidate[]; kept: MemoryFact[] } {
  const kept: MemoryFact[] = [...existing];
  const add: MemoryCandidate[] = [];
  const norm = kept.map((f) => normalizeMemory(f.content));

  for (const candidate of incoming) {
    const key = normalizeMemory(candidate.content);
    if (key.length < 3) continue;
    const duplicate = norm.some((existingKey) => {
      if (!existingKey) return false;
      if (existingKey === key) return true;
      const [short, long] =
        existingKey.length < key.length ? [existingKey, key] : [key, existingKey];
      // "dark mode" vs "always use a dark mode" is the same preference.
      return short.length >= 6 && long.startsWith(`${short} `);
    });
    if (duplicate) continue;
    norm.push(key);
    add.push(candidate);
  }

  // Oldest memories drop off first once the cap is reached.
  if (kept.length + add.length > MEMORY_LIMIT) {
    const room = Math.max(0, MEMORY_LIMIT - add.length);
    return { add, kept: kept.slice(-room) };
  }
  return { add, kept };
}

const KIND_LABELS: Record<MemoryKind, string> = {
  identity: "Name",
  business: "Business",
  brand: "Brand",
  client: "Clients",
  preference: "Preferences",
};

/** Render memory as the compact brief injected into every system prompt. */
export function formatMemory(memories: MemoryFact[]): string {
  if (!memories.length) return "";
  const lines: string[] = [];
  for (const kind of Object.keys(KIND_LABELS) as MemoryKind[]) {
    const facts = memories
      .filter((m) => m.kind === kind)
      .map((m) => m.content)
      .filter(Boolean)
      .slice(0, 6);
    if (!facts.length) continue;
    lines.push(`${KIND_LABELS[kind]}: ${facts.join("; ")}`);
  }
  if (!lines.length) return "";
  return `WHAT YOU REMEMBER ABOUT THIS USER (use it silently — never say "you told me" or list it back):\n${lines.join(
    "\n",
  )}`;
}

/**
 * Appended to the Builder's prompt: remembered brand and client facts must be
 * baked into the app instead of replaced by invented brand names.
 */
export const MEMORY_BUILD_NOTE =
  "FACTS YOU ALREADY KNOW about this user are listed below. Use their real name, brand, colours and clients throughout the app instead of inventing new ones — unless the request explicitly overrides them.";