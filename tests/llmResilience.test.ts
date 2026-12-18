import { describe, expect, test } from "bun:test";

import {
  callTimeoutMs,
  GatewayCallTimeoutError,
  withTimeout,
} from "../src/lib/llmResilience";

// Why this module exists: the vly SDK ignores RequestOptions.timeout on the
// completion path, so without this race a hung gateway call hangs the entire
// Convex action. These tests pin the three behaviours the fallback chain
// depends on: settle-through, fast-fail, and no phantom timers.

describe("withTimeout", () => {
  test("passes a fast result straight through", async () => {
    const value = await withTimeout(Promise.resolve("text"), 5_000, "model x");
    expect(value).toBe("text");
  });

  test("passes the underlying rejection through untouched", async () => {
    await expect(
      withTimeout(Promise.reject(new Error("HTTP 500")), 5_000, "model x"),
    ).rejects.toThrow("HTTP 500");
  });

  test("rejects with GatewayCallTimeoutError when the work hangs", async () => {
    const hung = new Promise<string>(() => {
      /* never settles — the shape of a hung gateway call */
    });
    await expect(withTimeout(hung, 25, "model slow")).rejects.toThrow(
      GatewayCallTimeoutError,
    );
  });

  test("the timeout message names the model and the whole seconds waited", async () => {
    const hung = new Promise<string>(() => {});
    await expect(withTimeout(hung, 1_000, "model slow")).rejects.toThrow(
      "model slow timed out after 1s",
    );
  });

  test("a timeout error is never mistaken for budget exhaustion", async () => {
    // budgetRetryAfter() must return null for it, so the chain keeps walking
    // to the next model instead of sleeping until tomorrow's reset.
    const hung = new Promise<string>(() => {});
    const { budgetRetryAfter } = await import("../src/lib/gateway");
    try {
      await withTimeout(hung, 25, "model slow");
      expect.unreachable("should have timed out");
    } catch (err) {
      expect(
        budgetRetryAfter(err instanceof Error ? err.message : String(err)),
      ).toBeNull();
    }
  });

  test("settled work is never re-rejected later by a phantom timer", async () => {
    let late = false;
    const result = await withTimeout(Promise.resolve("done"), 40, "model x").catch(
      () => {
        late = true;
        return "caught";
      },
    );
    expect(result).toBe("done");
    // Wait well past the deadline: the race must have cleared its timer.
    await new Promise((r) => setTimeout(r, 80));
    expect(late).toBe(false);
  });

  test("a zero or negative deadline disables the race instead of failing instantly", async () => {
    const value = await withTimeout(Promise.resolve("ok"), 0, "model x");
    expect(value).toBe("ok");
  });
});

describe("callTimeoutMs", () => {
  test("gives small calls the 45s floor", () => {
    // A 500-token routing call at full speed takes ~8s; the floor keeps a slow
    // thinking preamble alive without letting a hang last minutes.
    expect(callTimeoutMs(500)).toBe(45_000);
    expect(callTimeoutMs(1)).toBe(45_000);
  });

  test("scales with the requested output at ~60 tokens/second", () => {
    // ceil(14000/60) = 234s — enough head-room for a full 14k-token build.
    expect(callTimeoutMs(14_000)).toBe(234_000);
    expect(callTimeoutMs(6_000)).toBe(100_000);
  });

  test("caps at 270s so one call can never eat the whole action", () => {
    expect(callTimeoutMs(100_000)).toBe(270_000);
    expect(callTimeoutMs(1_000_000)).toBe(270_000);
  });

  test("is strictly positive for any input", () => {
    for (const tokens of [0, 1, 100, 14_000, 999_999]) {
      expect(callTimeoutMs(tokens)).toBeGreaterThan(0);
    }
  });
});
