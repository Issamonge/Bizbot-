/**
 * Google Gemini (free tier) — the AI path used when the shared vly gateway key
 * is not set. It calls the plain REST generateContent API with fetch, so no
 * SDK or extra dependency is needed.
 *
 * The app prefers the vly gateway (better models), then Gemini, then reports a
 * clear "not configured" message. See selectAiProvider().
 *
 * The free tier is flaky under load: a busy model answers 429/5xx. Every call
 * walks a short model chain with a little backoff, and only when the whole
 * chain fails does the caller get a plain message — never a raw error body.
 */

/** The free-tier model. Override with GEMINI_MODEL when a newer id is wanted. */
export const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";

/** Second model tried when the first is busy. */
export const GEMINI_SECOND_MODEL = "gemini-2.0-flash";

/** The lighter model used when the bigger ones are out of free quota. */
export const GEMINI_FALLBACK_MODEL = "gemini-2.5-flash-lite";

/** Waits before the retries of one model: about 2s, then 4s. */
export const GEMINI_BACKOFF_MS = [2_000, 4_000] as const;

/** Plain words for the user when every model in the chain is unavailable. */
export const GEMINI_RATE_LIMITED_MESSAGE =
  "Google's free limit is reached. Try again in a minute.";

/**
 * Shared count of model attempts for one build. The build loop owns the cap;
 * every HTTP attempt the Gemini client makes is counted against it, so retries
 * can never let a single build run far past its budget.
 */
export interface ModelBudget {
  calls: number;
  max: number;
  /**
   * Epoch ms after which no model call may run (the build's wall-clock cap).
   * When set, every call aborts at this time instead of outlasting the budget.
   */
  deadline?: number;
}

/** Plain words used when a call is stopped because the build ran out of time. */
export const BUILD_TIME_LIMIT_MESSAGE =
  "The build time limit was reached before the model answered.";

const GEMINI_API = "https://generativelanguage.googleapis.com/v1beta/models";

export const AI_NOT_CONFIGURED =
  "AI is not configured for this project yet, so I cannot answer or build anything. Set FREEAI_API_KEY (a free key from freeai.com) or GEMINI_API_KEY (a free key from aistudio.google.com) on the Convex deployment to switch the AI on.";

export type AiProviderId = "vly" | "freeai" | "gemini" | "none";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface GeminiCallOpts {
  messages: ChatMessage[];
  temperature?: number;
  maxTokens: number;
  /** Optional shared attempt counter (see ModelBudget). */
  budget?: ModelBudget;
}

export type GeminiResult =
  | { ok: true; text: string }
  | { ok: false; error: string };

type Env = Record<string, string | undefined>;

/** One attempt: either a reply, a busy stop (retryable) or a real error. */
type Attempt =
  | { ok: true; text: string }
  /** skip = this model id no longer exists: move straight to the next one. */
  | { ok: false; busy: boolean; skip?: boolean; error: string };

/**
 * Which AI path this deployment can use. The vly gateway stays preferred and
 * behaves exactly as before when its key is present.
 */
export function selectAiProvider(env: Env = process.env): AiProviderId {
  if ((env.VLY_INTEGRATION_KEY ?? "").trim()) return "vly";
  if ((env.FREEAI_API_KEY ?? "").trim()) return "freeai";
  if ((env.GEMINI_API_KEY ?? "").trim()) return "gemini";
  return "none";
}

/** The first model id to call: GEMINI_MODEL when set, else the default. */
export function geminiModel(env: Env = process.env): string {
  const override = (env.GEMINI_MODEL ?? "").trim();
  return override || DEFAULT_GEMINI_MODEL;
}

/** The models tried, in order. The env override always goes first. */
export function geminiModelChain(env: Env = process.env): string[] {
  const chain = [geminiModel(env), GEMINI_SECOND_MODEL, GEMINI_FALLBACK_MODEL];
  return chain.filter((model, i) => chain.indexOf(model) === i);
}

/**
 * Build the generateContent body. Gemini keeps the system prompt in its own
 * field and calls assistant turns "model", so the history is mapped, not just
 * passed through: the same system prompt, history and conversation context
 * reach Gemini as reach the gateway.
 */
export function geminiRequestBody(
  opts: GeminiCallOpts,
): Record<string, unknown> {
  const system = opts.messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n")
    .trim();
  const contents = opts.messages
    .filter((m) => m.role !== "system")
    .map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));
  return {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents: contents.length ? contents : [{ role: "user", parts: [{ text: "" }] }],
    generationConfig: {
      ...(opts.temperature !== undefined
        ? { temperature: opts.temperature }
        : {}),
      maxOutputTokens: opts.maxTokens,
    },
  };
}

/** Join every text part of the first candidate; reasoning parts may be split. */
function candidateText(body: unknown): string {
  const candidates = (
    body as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    } | null
  )?.candidates;
  const parts = candidates?.[0]?.content?.parts ?? [];
  return parts
    .map((p) => p.text ?? "")
    .join("")
    .trim();
}

/** A short reason from a failed response, without dumping the whole body. */
function apiErrorDetail(body: string): string {
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: string; status?: string };
    };
    if (parsed.error?.status === "RESOURCE_EXHAUSTED") return "";
    if (parsed.error?.message) return parsed.error.message.slice(0, 200);
  } catch {
    // Not JSON — fall through to the raw text.
  }
  return body.slice(0, 200);
}

/** Statuses that mean "the model is busy, another may answer". */
export function isBusyStatus(status: number): boolean {
  return (
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  );
}

/** One Gemini attempt against one model. Never throws. */
async function attemptModel(
  model: string,
  opts: GeminiCallOpts,
  key: string,
  fetchImpl: typeof fetch,
): Promise<Attempt> {
  // Every attempt counts against the shared build cap, retries included.
  const remaining =
    opts.budget?.deadline === undefined
      ? Infinity
      : opts.budget.deadline - Date.now();
  if (remaining <= 1500) {
    return { ok: false, busy: false, error: BUILD_TIME_LIMIT_MESSAGE };
  }
  if (opts.budget) {
    if (opts.budget.calls >= opts.budget.max) {
      return { ok: false, busy: true, error: GEMINI_RATE_LIMITED_MESSAGE };
    }
    opts.budget.calls += 1;
  }

  const url = `${GEMINI_API}/${
    encodeURIComponent(model)
  }:generateContent?key=${encodeURIComponent(key)}`;

  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(geminiRequestBody(opts)),
      signal: AbortSignal.timeout(
        Math.max(1000, Math.min(120_000, remaining)),
      ),
    });
  } catch (err) {
    return {
      ok: false,
      busy: false,
      error: `Could not reach the Gemini API: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }

  if (!res.ok) {
    const raw = await res.text().catch(() => "");
    const detail = apiErrorDetail(raw);
    if (isBusyStatus(res.status)) {
      return { ok: false, busy: true, error: GEMINI_RATE_LIMITED_MESSAGE };
    }
    if (
      res.status === 404 ||
      (res.status === 400 && /no longer available|not found/i.test(detail))
    ) {
      return { ok: false, busy: false, skip: true, error: detail };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        busy: false,
        error: `The Gemini API key was rejected (HTTP ${res.status}). Check GEMINI_API_KEY on the deployment.${detail ? ` ${detail}` : ""}`,
      };
    }
    return {
      ok: false,
      busy: false,
      error: `The Gemini API failed (HTTP ${res.status}).${detail ? ` ${detail}` : ""}`,
    };
  }

  const body = (await res.json().catch(() => null)) as unknown;
  const text = candidateText(body);
  if (!text)
    return {
      ok: false,
      busy: false,
      error: "Gemini returned an empty response.",
    };
  return { ok: true, text };
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One Gemini call, walking the free-tier model chain. A busy model gets a
 * short backoff and another try, then the chain moves on. Only when every
 * model fails does the caller get the plain rate-limit message.
 */
export async function callGemini(
  opts: GeminiCallOpts,
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
  sleep: (ms: number) => Promise<void> = defaultSleep,
): Promise<GeminiResult> {
  const key = (env.GEMINI_API_KEY ?? "").trim();
  if (!key) return { ok: false, error: AI_NOT_CONFIGURED };

  let last: Attempt = {
    ok: false,
    busy: true,
    error: GEMINI_RATE_LIMITED_MESSAGE,
  };
  for (const model of geminiModelChain(env)) {
    // A first try, then one retry after each backoff: about 2s, then 4s.
    for (let attempt = 0; attempt <= GEMINI_BACKOFF_MS.length; attempt++) {
      if (opts.budget && opts.budget.calls >= opts.budget.max) {
        return { ok: false, error: GEMINI_RATE_LIMITED_MESSAGE };
      }
      if (
        opts.budget?.deadline !== undefined &&
        opts.budget.deadline - Date.now() <= 1500
      ) {
        return { ok: false, error: BUILD_TIME_LIMIT_MESSAGE };
      }
      last = await attemptModel(model, opts, key, fetchImpl);
      if (last.ok) return { ok: true, text: last.text };
      // A retired model id will never answer: do not spend retries on it.
      if (last.skip) break;
      if (!last.busy) return { ok: false, error: last.error };
      const wait = GEMINI_BACKOFF_MS[attempt];
      if (wait === undefined) break;
      if (
        opts.budget?.deadline !== undefined &&
        opts.budget.deadline - Date.now() <= wait + 1500
      ) {
        return { ok: false, error: BUILD_TIME_LIMIT_MESSAGE };
      }
      await sleep(wait);
    }
  }

  return { ok: false, error: GEMINI_RATE_LIMITED_MESSAGE };
}
