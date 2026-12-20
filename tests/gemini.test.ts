import { describe, expect, test } from "bun:test";

import {
  AI_NOT_CONFIGURED,
  callGemini,
  DEFAULT_GEMINI_MODEL,
  GEMINI_BACKOFF_MS,
  GEMINI_FALLBACK_MODEL,
  GEMINI_RATE_LIMITED_MESSAGE,
  GEMINI_SECOND_MODEL,
  geminiRequestBody,
  selectAiProvider,
} from "../src/lib/gemini";

function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

function status(code: number, body = "{}"): Response {
  return new Response(body, { status: code });
}

const messages = [
  { role: "system" as const, content: "You are Forje." },
  { role: "user" as const, content: "Build a tip calculator." },
  { role: "assistant" as const, content: "Working on it." },
];

describe("selectAiProvider", () => {
  test("uses the vly gateway when its key is set, even with a Gemini key", () => {
    expect(
      selectAiProvider({
        VLY_INTEGRATION_KEY: "sk_live",
        GEMINI_API_KEY: "g-key",
      }),
    ).toBe("vly");
  });

  test("falls back to Gemini when only GEMINI_API_KEY is set", () => {
    expect(selectAiProvider({ GEMINI_API_KEY: " g-key " })).toBe("gemini");
  });

  test("uses FreeAI when FREEAI_API_KEY is set, before Gemini", () => {
    expect(
      selectAiProvider({ GEMINI_API_KEY: "g-key", FREEAI_API_KEY: " f-key " }),
    ).toBe("freeai");
  });

  test("is unconfigured when neither key is set (blank keys do not count)", () => {
    expect(selectAiProvider({})).toBe("none");
    expect(selectAiProvider({ GEMINI_API_KEY: "   " })).toBe("none");
    expect(AI_NOT_CONFIGURED).toContain("GEMINI_API_KEY");
  });
});

describe("geminiRequestBody", () => {
  test("moves the system prompt into systemInstruction and maps assistant to model", () => {
    const body = geminiRequestBody({ messages, temperature: 0.3, maxTokens: 800 });
    expect(body.systemInstruction).toEqual({
      parts: [{ text: "You are Forje." }],
    });
    expect(body.contents).toEqual([
      { role: "user", parts: [{ text: "Build a tip calculator." }] },
      { role: "model", parts: [{ text: "Working on it." }] },
    ]);
    expect(body.generationConfig).toEqual({
      temperature: 0.3,
      maxOutputTokens: 800,
    });
  });

  test("omits systemInstruction and temperature when they are not given", () => {
    const body = geminiRequestBody({
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 50,
    });
    expect(body.systemInstruction).toBeUndefined();
    expect(body.generationConfig).toEqual({ maxOutputTokens: 50 });
  });
});

describe("callGemini", () => {
  test("posts to generateContent with the key and returns the joined text", async () => {
    const urls: string[] = [];
    let sent: Record<string, unknown> = {};
    const fake = (async (url: string, init?: RequestInit) => {
      urls.push(url);
      sent = JSON.parse(String(init?.body));
      return ok({
        candidates: [
          { content: { parts: [{ text: "  Hello " }, { text: "there " }] } },
        ],
      });
    }) as unknown as typeof fetch;

    const r = await callGemini(
      { messages, maxTokens: 300 },
      { GEMINI_API_KEY: "g-key" },
      fake,
    );
    expect(r).toEqual({ ok: true, text: "Hello there" });
    expect(urls[0]).toBe(
      `https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_GEMINI_MODEL}:generateContent?key=g-key`,
    );
    expect(sent.generationConfig).toEqual({ maxOutputTokens: 300 });
  });

  test("a platform env override changes the model id", async () => {
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      return ok({ candidates: [{ content: { parts: [{ text: "x" }] } }] });
    }) as unknown as typeof fetch;

    await callGemini(
      { messages, maxTokens: 10 },
      { GEMINI_API_KEY: "g", GEMINI_MODEL: "gemini-2.5-pro" },
      fake,
    );
    expect(urls[0]).toContain("/models/gemini-2.5-pro:generateContent");
  });

  test("a rejected key and a rate limit produce readable errors", async () => {
    const reject = (async () =>
      status(403, JSON.stringify({ error: { message: "bad key" } }))) as unknown as typeof fetch;
    const r1 = await callGemini(
      { messages, maxTokens: 10 },
      { GEMINI_API_KEY: "g" },
      reject,
    );
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error).toContain("rejected");

    const limit = (async () => status(429, "")) as unknown as typeof fetch;
    const sleeps: number[] = [];
    const r2 = await callGemini(
      { messages, maxTokens: 10 },
      { GEMINI_API_KEY: "g" },
      limit,
      async (ms) => {
        sleeps.push(ms);
      },
    );
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error).toBe(GEMINI_RATE_LIMITED_MESSAGE);
    if (!r2.ok) expect(r2.error).not.toContain("{");
    // 3 models, each tried once then retried with a 2s and a 4s backoff.
    expect(sleeps).toEqual([
      GEMINI_BACKOFF_MS[0],
      GEMINI_BACKOFF_MS[1],
      GEMINI_BACKOFF_MS[0],
      GEMINI_BACKOFF_MS[1],
      GEMINI_BACKOFF_MS[0],
      GEMINI_BACKOFF_MS[1],
    ]);
  });

  test("never throws: network failures and empty replies come back as errors", async () => {
    const broken = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const r1 = await callGemini(
      { messages, maxTokens: 10 },
      { GEMINI_API_KEY: "g" },
      broken,
    );
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error).toContain("fetch failed");

    const empty = (async () => ok({ candidates: [] })) as unknown as typeof fetch;
    const r2 = await callGemini(
      { messages, maxTokens: 10 },
      { GEMINI_API_KEY: "g" },
      empty,
    );
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error).toContain("empty");
  });

  test("a 429 waits about two seconds and retries the same model once", async () => {
    let calls = 0;
    const firstLimited = (async () => {
      calls++;
      return calls === 1
        ? status(429, "")
        : ok({ candidates: [{ content: { parts: [{ text: "recovered" }] } }] });
    }) as unknown as typeof fetch;
    const sleeps: number[] = [];
    const r = await callGemini(
      { messages, maxTokens: 10 },
      { GEMINI_API_KEY: "g" },
      firstLimited,
      async (ms) => {
        sleeps.push(ms);
      },
    );
    expect(r).toEqual({ ok: true, text: "recovered" });
    expect(calls).toBe(2);
    expect(sleeps).toEqual([GEMINI_BACKOFF_MS[0]]);
  });

  test("walks the model chain when the bigger models are busy", async () => {
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      if (url.includes(GEMINI_FALLBACK_MODEL)) {
        return ok({ candidates: [{ content: { parts: [{ text: "lite answer" }] } }] });
      }
      // A busy model answers 503 as often as 429.
      return status(urls.length % 2 ? 429 : 503);
    }) as unknown as typeof fetch;
    const r = await callGemini(
      { messages, maxTokens: 10 },
      { GEMINI_API_KEY: "g" },
      fake,
      async () => {},
    );
    expect(r).toEqual({ ok: true, text: "lite answer" });
    // 3 tries per model (2s and 4s backoff), then the next model.
    expect(urls).toHaveLength(7);
    expect(urls[3]).toContain(`/models/${GEMINI_SECOND_MODEL}:generateContent`);
    expect(urls[6]).toContain(`/models/${GEMINI_FALLBACK_MODEL}:generateContent`);
  });

  test("skips a retired model id without spending retries on it", async () => {
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      if (url.includes(GEMINI_SECOND_MODEL)) {
        return status(404, JSON.stringify({ error: { message: "no longer available" } }));
      }
      return ok({ candidates: [{ content: { parts: [{ text: "fresh" }] } }] });
    }) as unknown as typeof fetch;
    const r = await callGemini(
      { messages, maxTokens: 10 },
      { GEMINI_API_KEY: "g" },
      fake,
      async () => {},
    );
    expect(r).toEqual({ ok: true, text: "fresh" });
    expect(urls).toHaveLength(1);
  });

  test("counts every attempt against the shared budget", async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return status(503);
    }) as unknown as typeof fetch;
    const budget = { calls: 0, max: 2 };
    const r = await callGemini(
      { messages, maxTokens: 10, budget },
      { GEMINI_API_KEY: "g" },
      fake,
      async () => {},
    );
    expect(r.ok).toBe(false);
    expect(calls).toBe(2);
    expect(budget.calls).toBe(2);
  });

  test("does not start a call after the build deadline has passed", async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return ok({ candidates: [{ content: { parts: [{ text: "late" }] } }] });
    }) as unknown as typeof fetch;
    const r = await callGemini(
      {
        messages,
        maxTokens: 10,
        budget: { calls: 0, max: 10, deadline: Date.now() - 1000 },
      },
      { GEMINI_API_KEY: "g" },
      fake,
    );
    expect(r.ok).toBe(false);
    expect(calls).toBe(0);
  });

  test("a missing key reports that the AI is not configured", async () => {
    const r = await callGemini({ messages, maxTokens: 10 }, {}, fetch);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe(AI_NOT_CONFIGURED);
  });
});
