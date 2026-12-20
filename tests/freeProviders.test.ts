import { beforeEach, describe, expect, test } from "bun:test";

import {
  callDirectFallback,
  configuredProviders,
  DIRECT_KEYS_HINT,
  DIRECT_PROVIDERS,
  keysFor,
  resetDirectState,
  type DirectProvider,
} from "../src/lib/freeProviders";

const gemini: DirectProvider = {
  id: "gemini",
  label: "Google AI Studio",
  baseUrl: "https://example.test/v1/",
  keyEnv: "GEMINI_API_KEY",
  buildModel: "gemini-3.8-flash",
  lightModel: "gemini-3.8-flash",
};

const groq: DirectProvider = {
  id: "groq",
  label: "Groq",
  baseUrl: "https://groq.test/openai/v1",
  keyEnv: "GROQ_API_KEY",
  buildModel: "openai/gpt-oss-120b",
  lightModel: "openai/gpt-oss-20b",
};

const cloudflare: DirectProvider = {
  id: "cloudflare",
  label: "Cloudflare Workers AI",
  baseUrl: "https://api.cloudflare.test/accounts/%ACCOUNT_ID%/ai/v1",
  keyEnv: "CLOUDFLARE_API_TOKEN",
  extraEnv: "CLOUDFLARE_ACCOUNT_ID",
  buildModel: "@cf/openai/gpt-oss-120b",
  lightModel: "@cf/meta/llama-3.2-1b-instruct",
};

function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

function status(code: number, body = "{}"): Response {
  return new Response(body, { status: code });
}

const msg = [{ role: "user" as const, content: "hi" }];

beforeEach(() => {
  resetDirectState();
});

describe("key pools", () => {
  test("splits, trims and dedupes a comma-separated pool", () => {
    const env = { GEMINI_API_KEY: " a ,b, a ,,c " };
    expect(keysFor(env, gemini)).toEqual(["a", "b", "c"]);
  });

  test("a provider needing an extra env var is unconfigured without it", () => {
    const env = { CLOUDFLARE_API_TOKEN: "tok" };
    expect(keysFor(env, cloudflare)).toEqual([]);
    expect(keysFor({ ...env, CLOUDFLARE_ACCOUNT_ID: "acc" }, cloudflare)).toEqual([
      "tok",
    ]);
  });

  test("configuredProviders lists only providers with keys, in priority order", () => {
    const env = { GROQ_API_KEY: "g1", GEMINI_API_KEY: "m1" };
    expect(configuredProviders(env).map((p) => p.id)).toEqual(["gemini", "groq"]);
  });
});

describe("callDirectFallback", () => {
  test("unconfigured is flagged so callers can show the plain gateway error", async () => {
    const r = await callDirectFallback({ messages: msg, maxTokens: 100 }, {}, fetch, []);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.unconfigured).toBe(true);
      expect(r.error).toContain("GEMINI_API_KEY");
      expect(DIRECT_KEYS_HINT.length).toBeGreaterThan(0);
    }
  });

  test("a healthy provider answers and is preferred on the next call", async () => {
    const env = { GEMINI_API_KEY: "k1" };
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(url);
      return ok({ choices: [{ message: { content: "  answer  " } }] });
    }) as unknown as typeof fetch;

    const r = await callDirectFallback(
      { messages: msg, maxTokens: 100 },
      env,
      fake,
      [gemini],
    );
    expect(r).toEqual({ ok: true, text: "answer", via: "Google AI Studio (gemini-3.8-flash)" });
    expect(calls[0]).toBe("https://example.test/v1/chat/completions");

    await callDirectFallback({ messages: msg, maxTokens: 100 }, env, fake, [gemini]);
    expect(calls.length).toBe(2);
  });

  test("a persistently rate-limited key rotates to the next key", async () => {
    const env = { GROQ_API_KEY: "k1,k2" };
    const seen: Array<string | null> = [];
    const fake = (async (_url: string, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get("Authorization");
      seen.push(auth);
      return auth === "Bearer k1" ? status(429) : ok({ choices: [{ message: { content: "second key wins" } }] });
    }) as unknown as typeof fetch;

    const r = await callDirectFallback(
      { messages: msg, maxTokens: 100 },
      env,
      fake,
      [groq],
      { retryDelayMs: 0 },
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.via).toContain("Groq");
    // k1 gets its retries (both models), then k2 answers on its first try.
    expect(seen[0]).toBe("Bearer k1");
    expect(seen.at(-1)).toBe("Bearer k2");
  });

  test("a TRANSIENT 429 is retried on the same key, not abandoned", async () => {
    // Live failure this guards: OpenRouter free models 429 on upstream
    // capacity for seconds at a time. With one key configured, "rotate to the
    // next key" meant "give up" — the fallback died on a solvable hiccup.
    const env = { GEMINI_API_KEY: "k1" };
    let calls = 0;
    const fake = (async () => {
      calls++;
      return calls === 1
        ? status(429)
        : ok({ choices: [{ message: { content: "recovered" } }] });
    }) as unknown as typeof fetch;

    const r = await callDirectFallback(
      { messages: msg, maxTokens: 100 },
      env,
      fake,
      [gemini],
      { retryDelayMs: 0 },
    );
    expect(r).toEqual({
      ok: true,
      text: "recovered",
      via: "Google AI Studio (gemini-3.8-flash)",
    });
    expect(calls).toBe(2);
  });

  test("an unknown model id falls through to the provider's other model", async () => {
    const env = { GROQ_API_KEY: "k1" };
    const models: string[] = [];
    const fake = (async (_url: string, init?: RequestInit) => {
      const model = String(JSON.parse(String(init?.body)).model);
      models.push(model);
      return model === "openai/gpt-oss-20b"
        ? status(404)
        : ok({ choices: [{ message: { content: "other model" } }] });
    }) as unknown as typeof fetch;

    const r = await callDirectFallback(
      { messages: msg, maxTokens: 100 },
      env,
      fake,
      [groq],
      { retryDelayMs: 0 },
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.via).toContain("openai/gpt-oss-120b");
  });

  test("a rejected key is evicted for good; a rate-limited key is not", async () => {
    const env = { GROQ_API_KEY: "dead,live" };
    const seen: string[] = [];
    const fake = (async (_url: string, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get("Authorization") ?? "";
      seen.push(auth);
      if (auth === "Bearer dead") return status(401);
      return ok({ choices: [{ message: { content: "ok" } }] });
    }) as unknown as typeof fetch;

    await callDirectFallback({ messages: msg, maxTokens: 100 }, env, fake, [groq]);
    seen.length = 0;
    await callDirectFallback({ messages: msg, maxTokens: 100 }, env, fake, [groq]);
    // The dead key must not be retried on the second call.
    expect(seen).toEqual(["Bearer live"]);
  });

  test("a provider-level failure moves on to the next provider", async () => {
    const env = { GEMINI_API_KEY: "m1", GROQ_API_KEY: "g1" };
    const fake = (async (url: string) => {
      if (url.startsWith("https://example.test")) return status(500, "boom");
      return ok({ choices: [{ message: { content: "groq answers" } }] });
    }) as unknown as typeof fetch;

    const r = await callDirectFallback(
      { messages: msg, maxTokens: 100 },
      env,
      fake,
      [gemini, groq],
      { retryDelayMs: 0 },
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.via).toContain("Groq");
  });

  test("big calls use the build model, small calls the light model", async () => {
    const env = { GROQ_API_KEY: "g1" };
    const models: string[] = [];
    const fake = (async (_url: string, init?: RequestInit) => {
      models.push(String(JSON.parse(String(init?.body)).model));
      return ok({ choices: [{ message: { content: "x" } }] });
    }) as unknown as typeof fetch;

    await callDirectFallback({ messages: msg, maxTokens: 200 }, env, fake, [groq]);
    await callDirectFallback({ messages: msg, maxTokens: 4000 }, env, fake, [groq]);
    expect(models).toEqual(["openai/gpt-oss-20b", "openai/gpt-oss-120b"]);
  });

  test("FreeAI uses the fast build model and asks for low reasoning effort", async () => {
    const freeai = DIRECT_PROVIDERS.find((p) => p.id === "freeai")!;
    expect(freeai.buildModel).toBe("cheaperinference/beam-contributor");
    expect(freeai.lightModel).toBe("cheaperinference/beam-contributor");
    expect(freeai.reasoningEffort).toBe("low");
    let sent: Record<string, unknown> = {};
    const fake = (async (_url: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return ok({ choices: [{ message: { content: "x" } }] });
    }) as unknown as typeof fetch;
    await callDirectFallback(
      { messages: msg, maxTokens: 5000 },
      { FREEAI_API_KEY: "k1" },
      fake,
      [freeai],
    );
    expect(sent.model).toBe("cheaperinference/beam-contributor");
    expect(sent.reasoning_effort).toBe("low");
  });

  test("env overrides can retarget a provider's models", async () => {
    const env = {
      GROQ_API_KEY: "g1",
      GROQ_LIGHT_MODEL: "qwen/qwen3.8-27b",
    };
    const models: string[] = [];
    const fake = (async (_url: string, init?: RequestInit) => {
      models.push(String(JSON.parse(String(init?.body)).model));
      return ok({ choices: [{ message: { content: "x" } }] });
    }) as unknown as typeof fetch;

    await callDirectFallback({ messages: msg, maxTokens: 100 }, env, fake, [groq]);
    expect(models).toEqual(["qwen/qwen3.8-27b"]);
  });

  test("the %ACCOUNT_ID% placeholder is substituted from env", async () => {
    const env = {
      CLOUDFLARE_API_TOKEN: "tok",
      CLOUDFLARE_ACCOUNT_ID: "acct123",
    };
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      return ok({ choices: [{ message: { content: "cf" } }] });
    }) as unknown as typeof fetch;

    await callDirectFallback({ messages: msg, maxTokens: 100 }, env, fake, [cloudflare]);
    expect(urls[0]).toBe(
      "https://api.cloudflare.test/accounts/acct123/ai/v1/chat/completions",
    );
  });

  test("never throws — network errors come back as a failure result", async () => {
    const env = { GEMINI_API_KEY: "k1" };
    const fake = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const r = await callDirectFallback({ messages: msg, maxTokens: 100 }, env, fake, [gemini]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("fetch failed");
  });

  test("temperature and max_tokens are forwarded", async () => {
    const env = { GEMINI_API_KEY: "k1" };
    let body: Record<string, unknown> = {};
    const fake = (async (_url: string, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return ok({ choices: [{ message: { content: "x" } }] });
    }) as unknown as typeof fetch;

    await callDirectFallback(
      { messages: msg, maxTokens: 500, temperature: 0.3 },
      env,
      fake,
      [gemini],
    );
    expect(body.temperature).toBe(0.3);
    expect(body.max_tokens).toBe(500);
    expect(body.messages).toEqual(msg);
  });

  test("does not start a call after the deadline has passed", async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return ok({ choices: [{ message: { content: "late" } }] });
    }) as unknown as typeof fetch;
    const r = await callDirectFallback(
      { messages: msg, maxTokens: 100 },
      { GEMINI_API_KEY: "k1" },
      fake,
      [gemini],
      { deadlineMs: Date.now() - 1000 },
    );
    expect(r.ok).toBe(false);
    expect(calls).toBe(0);
  });

  test("aborts a slow call at the deadline and does not retry", async () => {
    let calls = 0;
    const slow = (async (_url: string, init?: RequestInit) => {
      calls++;
      await new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("aborted")),
        );
      });
      return ok({ choices: [{ message: { content: "never" } }] });
    }) as unknown as typeof fetch;
    const r = await callDirectFallback(
      { messages: msg, maxTokens: 100 },
      { GEMINI_API_KEY: "k1" },
      slow,
      [gemini],
      { deadlineMs: Date.now() + 1800 },
    );
    expect(r.ok).toBe(false);
    expect(calls).toBe(1);
  });
});
