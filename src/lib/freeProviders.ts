/**
 * Direct free-tier LLM fallback.
 *
 * The shared gateway in front of Forje enforces ONE daily spend budget; when
 * it is exhausted, every model behind it fails identically and the user is
 * told to come back hours later. This module routes around that: each call
 * can go straight to a provider's own OpenAI-compatible endpoint, using API
 * keys the user pastes into the project's Keys tab.
 *
 * Every provider accepts a POOL of keys (comma-separated env var), rotated
 * round-robin: free tiers are rate-limited per key, so more keys = more
 * headroom, and one exhausted or revoked key never darkens the engine — the
 * next key (then the next provider) takes over.
 *
 * Model ids below are point-in-time (Oct 2026) free-catalog ids. A dead id
 * fails fast and the rotation moves on, so catalog drift degrades availability
 * instead of breaking the engine; each can be overridden per provider with
 * <PROVIDER>_BUILD_MODEL / <PROVIDER>_LIGHT_MODEL env vars.
 */

export interface DirectProvider {
  /** Short id, also the env-var prefix (e.g. GROQ_API_KEY). */
  id: string;
  label: string;
  /** OpenAI-compatible base URL; %ACCOUNT_ID% is substituted from env. */
  baseUrl: string;
  /** Env var holding one or more keys, comma-separated. */
  keyEnv: string;
  /** Extra env var that must ALSO be set (e.g. a Cloudflare account id). */
  extraEnv?: string;
  buildModel: string;
  lightModel: string;
  /** Optional reasoning effort sent to reasoning models (e.g. "low"). */
  reasoningEffort?: string;
}

/**
 * Priority order: most capable free output first (Gemini flash), then the
 * highest daily request allowance (Groq 1000 req/day), then breadth
 * (OpenRouter aggregates many upstreams), then the small monthly allowances.
 */
export const DIRECT_PROVIDERS: DirectProvider[] = [
  {
    id: "freeai",
    label: "FreeAI",
    baseUrl: "https://www.freeai.com/api/v1",
    keyEnv: "FREEAI_API_KEY",
    // The auto/* ids route to the slow nemotron reasoning model, which spends
    // the whole output budget on hidden reasoning and truncates repairs. This
    // concrete model finishes a full-file repair in about half the time.
    buildModel: "cheaperinference/beam-contributor",
    lightModel: "cheaperinference/beam-contributor",
    reasoningEffort: "low",
  },
  {
    id: "gemini",
    label: "Google AI Studio",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    keyEnv: "GEMINI_API_KEY",
    buildModel: "gemini-3.8-flash",
    lightModel: "gemini-3.8-flash",
  },
  {
    id: "groq",
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    keyEnv: "GROQ_API_KEY",
    buildModel: "openai/gpt-oss-120b",
    lightModel: "openai/gpt-oss-20b",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    keyEnv: "OPENROUTER_API_KEY",
    buildModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    lightModel: "nvidia/nemotron-3.5-lightning:free",
  },
  {
    id: "mistral",
    label: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    keyEnv: "MISTRAL_API_KEY",
    buildModel: "codestral-2508",
    lightModel: "mistral-small-2603",
  },
  {
    id: "sambanova",
    label: "SambaNova",
    baseUrl: "https://api.sambanova.ai/v1",
    keyEnv: "SAMBANOVA_API_KEY",
    buildModel: "gpt-oss-120b",
    lightModel: "Meta-Llama-3.3-70B-Instruct",
  },
  {
    id: "cloudflare",
    label: "Cloudflare Workers AI",
    baseUrl: "https://api.cloudflare.com/client/v4/accounts/%ACCOUNT_ID%/ai/v1",
    keyEnv: "CLOUDFLARE_API_TOKEN",
    extraEnv: "CLOUDFLARE_ACCOUNT_ID",
    buildModel: "@cf/openai/gpt-oss-120b",
    lightModel: "@cf/meta/llama-3.2-1b-instruct",
  },
  {
    // Official Z.ai pricing lists GLM-4.7-Flash at zero token price; account
    // limits are not published, so it sits last as a bonus lane.
    id: "zai",
    label: "Z.ai",
    baseUrl: "https://api.z.ai/api/paas/v4",
    keyEnv: "ZAI_API_KEY",
    buildModel: "glm-4.7-flash",
    lightModel: "glm-4.7-flash",
  },
];

/**
 * Appended to the budget-blocked message when nothing can fall back, so the
 * user is told how to keep the engine running instead of just when to return.
 */
export const DIRECT_KEYS_HINT =
  "To keep building around the clock, add free API keys in the project's Keys tab: FREEAI_API_KEY, GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, MISTRAL_API_KEY, SAMBANOVA_API_KEY (and optionally CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID, or ZAI_API_KEY). Each accepts several keys separated by commas — more keys means more headroom. Get them from your own free accounts at freeai.com, aistudio.google.com, console.groq.com, openrouter.ai, console.mistral.ai, sambanova.ai.";

type Env = Record<string, string | undefined>;

/** The key pool for one provider, trimmed and deduped; [] when unset. */
export function keysFor(env: Env, provider: DirectProvider): string[] {
  if (provider.extraEnv && !(env[provider.extraEnv] ?? "").trim()) return [];
  const seen = new Set<string>();
  for (const raw of (env[provider.keyEnv] ?? "").split(",")) {
    const key = raw.trim();
    if (key) seen.add(key);
  }
  return [...seen];
}

/** Providers that have at least one usable key, in priority order. */
export function configuredProviders(env: Env): DirectProvider[] {
  return DIRECT_PROVIDERS.filter((p) => keysFor(env, p).length > 0);
}

export interface DirectCallOpts {
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  temperature?: number;
  maxTokens: number;
}

export type DirectResult =
  | { ok: true; text: string; via: string }
  | { ok: false; error: string; unconfigured?: boolean };

// Rotation state for the lifetime of one action invocation. Keys that answer
// 401/403 are dead (revoked/wrong) and must not be retried every call; keys
// that answer 429 are merely busy and stay in the pool.
const deadKeys = new Set<string>();
const roundRobin: Record<string, number> = {};
/** The provider that worked most recently is tried first from then on. */
let preferredProviderId: string | null = null;

/** Test hook: forget rotation/memory state between cases. */
export function resetDirectState(): void {
  deadKeys.clear();
  for (const k of Object.keys(roundRobin)) delete roundRobin[k];
  preferredProviderId = null;
}

/** Small calls (routing, planning, critique) use the light model. */
function modelFor(provider: DirectProvider, opts: DirectCallOpts, env: Env): string {
  const prefix = provider.id.toUpperCase();
  const heavy = opts.maxTokens > 1200;
  const override = env[heavy ? `${prefix}_BUILD_MODEL` : `${prefix}_LIGHT_MODEL`];
  if (override?.trim()) return override.trim();
  return heavy ? provider.buildModel : provider.lightModel;
}

function baseUrlFor(provider: DirectProvider, env: Env): string {
  return provider.baseUrl.replace(
    "%ACCOUNT_ID%",
    (env[provider.extraEnv ?? ""] ?? "").trim(),
  );
}

function preferFirst(providers: DirectProvider[]): DirectProvider[] {
  if (!preferredProviderId) return providers;
  return [
    ...providers.filter((p) => p.id === preferredProviderId),
    ...providers.filter((p) => p.id !== preferredProviderId),
  ];
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

type Attempt =
  | { kind: "ok"; text: string }
  | { kind: "dead-key" }
  | { kind: "rate" }
  | { kind: "bad-model" }
  | { kind: "provider"; detail: string }
  | { kind: "network"; detail: string };

async function attemptCall(
  url: string,
  key: string,
  model: string,
  opts: DirectCallOpts,
  fetchImpl: typeof fetch,
  timeoutMs = 120_000,
  reasoningEffort?: string,
): Promise<Attempt> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        messages: opts.messages,
        ...(opts.temperature !== undefined
          ? { temperature: opts.temperature }
          : {}),
        max_tokens: opts.maxTokens,
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      }),
      signal: AbortSignal.timeout(
        Math.max(1000, Math.min(120_000, timeoutMs)),
      ),
    });
  } catch (err) {
    return {
      kind: "network",
      detail: err instanceof Error ? err.message : String(err),
    };
  }
  if (res.ok) {
    const body = (await res.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: string } }>;
    } | null;
    const text = (body?.choices?.[0]?.message?.content ?? "").trim();
    return text
      ? { kind: "ok", text }
      : { kind: "provider", detail: "empty response" };
  }
  if (res.status === 401 || res.status === 403) return { kind: "dead-key" };
  // Free tiers report provider-capacity exhaustion as 429/529 — the key is
  // fine and a retry (or another model) usually lands.
  if (res.status === 429 || res.status === 529) return { kind: "rate" };
  // Unknown/unsupported model id.
  if (res.status === 404 || res.status === 400) return { kind: "bad-model" };
  const detail = (await res.text().catch(() => "")).slice(0, 160);
  return { kind: "provider", detail: `status ${res.status} ${detail}` };
}

/** Tries per (key, model) pair for retryable failures; 1.2s/2.4s backoff. */
const MAX_TRIES_PER_MODEL = 2;

/**
 * Try every configured provider/key until one answers. Free tiers 429 on
 * transient upstream capacity, so retryable failures get a short backoff and
 * then the provider's OTHER model, before moving to the next key and finally
 * the next provider. Auth failures (401/403) strike the key from the pool for
 * good; unknown model ids (400/404) fall through to the alternate model.
 * Never throws.
 */
export async function callDirectFallback(
  opts: DirectCallOpts,
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
  providers: DirectProvider[] = configuredProviders(env),
  options: { retryDelayMs?: number; deadlineMs?: number } = {},
): Promise<DirectResult> {
  const retryDelayMs = options.retryDelayMs ?? 1200;
  const deadlineMs = options.deadlineMs;
  /** Time left before the caller's hard deadline (Infinity when unset). */
  const msLeft = (): number =>
    deadlineMs === undefined ? Infinity : deadlineMs - Date.now();
  const TIME_REACHED = "the build time limit was reached";
  const live = preferFirst(providers);
  if (!live.length) {
    return {
      ok: false,
      unconfigured: true,
      error: `No direct fallback keys are configured, so there is nothing to fall back to. ${DIRECT_KEYS_HINT}`,
    };
  }

  const failures: string[] = [];
  for (const provider of live) {
    // Never start a provider whose first answer cannot land before the deadline.
    if (msLeft() <= 1500) {
      failures.push(`${provider.id}: ${TIME_REACHED}`);
      break;
    }
    const keys = keysFor(env, provider).filter((k) => !deadKeys.has(k));
    if (!keys.length) continue;
    const start = roundRobin[provider.id] ?? 0;
    const url = `${baseUrlFor(provider, env).replace(/\/$/, "")}/chat/completions`;
    // A capacity-blanket on one model often leaves the other model serving.
    const heavy = opts.maxTokens > 1200;
    const primary = modelFor(provider, opts, env);
    const alternate = modelFor(
      provider,
      { ...opts, maxTokens: heavy ? 100 : 4000 },
      env,
    );
    const models =
      alternate === primary ? [primary] : [primary, alternate];

    outer: for (let i = 0; i < keys.length; i++) {
      if (msLeft() <= 1500) {
        failures.push(`${provider.id}: ${TIME_REACHED}`);
        break;
      }
      const idx = (start + i) % keys.length;
      const key = keys[idx]!;
      for (const model of models) {
        for (let attempt = 0; attempt < MAX_TRIES_PER_MODEL; attempt++) {
          if (msLeft() <= 1500) {
            failures.push(`${provider.id}: ${TIME_REACHED}`);
            break outer;
          }
          const r = await attemptCall(
            url,
            key,
            model,
            opts,
            fetchImpl,
            msLeft(),
            provider.reasoningEffort,
          );
          if (r.kind === "ok") {
            roundRobin[provider.id] = (idx + 1) % keys.length;
            preferredProviderId = provider.id;
            return { ok: true, text: r.text, via: `${provider.label} (${model})` };
          }
          if (r.kind === "dead-key") {
            deadKeys.add(key);
            failures.push(`${provider.id}: key rejected`);
            continue outer; // this key is dead — next key of the same provider
          }
          if (r.kind === "bad-model") {
            failures.push(`${provider.id}: model ${model} rejected`);
            break; // try the provider's other model
          }
          if (r.kind === "network") {
            failures.push(
              msLeft() <= 1500
                ? `${provider.id}: ${TIME_REACHED}`
                : `${provider.id}: ${r.detail}`,
            );
            break outer; // the provider itself is unreachable
          }
          // rate / provider error → one short backoff, then next model.
          if (attempt + 1 < MAX_TRIES_PER_MODEL) {
            const wait = retryDelayMs * (attempt + 1);
            if (msLeft() <= wait + 1500) {
              failures.push(`${provider.id}: ${TIME_REACHED}`);
              break outer;
            }
            await sleep(wait);
            continue;
          }
          failures.push(
            r.kind === "rate"
              ? `${provider.id}: rate limited on ${model}`
              : `${provider.id}: ${r.detail}`,
          );
        }
      }
    }
    roundRobin[provider.id] = ((roundRobin[provider.id] ?? 0) + 1) % keys.length;
  }

  return {
    ok: false,
    error: failures.length
      ? `All direct fallback providers failed: ${failures.join(" | ").slice(0, 600)}`
      : TIME_REACHED,
  };
}
