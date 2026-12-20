import { describe, expect, test } from "bun:test";

import {
  budgetBlockedMessage,
  budgetRetryAfter,
  BUILD_MODEL,
  LIGHT_MODEL,
  MODEL_CHAIN,
  tierForModel,
} from "../src/lib/gateway";

// Captured verbatim from the live gateway while the daily budget was spent.
const REAL_OUTAGE =
  'status 429 · {"error":{"message":"Rate limit exceeded: the gateway-wide daily LLM spend budget is exhausted. Retry after 81188s.","ty';

describe("the model chain", () => {
  test("every id is a real, non-empty gateway model", () => {
    expect(MODEL_CHAIN.length).toBeGreaterThan(0);
    for (const id of MODEL_CHAIN) {
      expect(id).toMatch(/^[a-z0-9._-]+\/[a-z0-9._-]+$/i);
      expect(id).not.toContain(" ");
    }
  });

  test("has no duplicate ids, so the chain never wastes a call on a repeat", () => {
    expect(new Set(MODEL_CHAIN).size).toBe(MODEL_CHAIN.length);
  });

  test("leads with a strong model, keeping only cheap models as a last resort", () => {
    // The first id is what every un-preferred call uses, so a weak model there
    // is what makes builds ship with defects.
    expect(MODEL_CHAIN[0]).toBe(BUILD_MODEL);
    expect(MODEL_CHAIN[0]).not.toMatch(/flash|nano|mini|small/i);
  });

  test("the build and light models are always reachable in the chain", () => {
    // completeModel() walks MODEL_CHAIN after its preferred id, so a preferred
    // model missing from the chain would leave nothing to fall back to.
    expect(MODEL_CHAIN).toContain(BUILD_MODEL);
    expect(MODEL_CHAIN).toContain(LIGHT_MODEL);
  });

  test("never sends a build to a model flagged as policy-blocked on this key", () => {
    expect(MODEL_CHAIN.join(" ")).not.toContain("openai/");
  });
});

describe("tierForModel", () => {
  test("reads the tier from the model that answered", () => {
    expect(tierForModel(BUILD_MODEL)).toBe("strong");
    expect(tierForModel(LIGHT_MODEL)).toBe("light");
  });

  test("treats any other gateway model as the strong tier", () => {
    for (const id of MODEL_CHAIN) {
      expect(tierForModel(id)).toBe(id === LIGHT_MODEL ? "light" : "strong");
    }
  });

  test("says unknown when no provider named its model", () => {
    // The Gemini and direct-key paths never report a model id. Labelling
    // those builds light or strong would be a guess, not a measurement.
    expect(tierForModel(undefined)).toBe("unknown");
    expect(tierForModel("")).toBe("unknown");
  });
});

describe("budgetRetryAfter", () => {
  test("reads the reset time out of the real 429 body", () => {
    expect(budgetRetryAfter(REAL_OUTAGE)).toBe(81188);
  });

  test("stays quiet for ordinary failures so the chain keeps trying", () => {
    // A normal model error must NOT stop the walk: another model may work.
    expect(budgetRetryAfter("status 500 · internal server error")).toBeNull();
    expect(budgetRetryAfter("model is overloaded, try again")).toBeNull();
    expect(budgetRetryAfter("")).toBeNull();
  });

  test("is not fooled by a rate limit that is NOT a spend exhaustion", () => {
    // A per-model throttle is worth retrying elsewhere; a spent budget is not.
    const throttle =
      "Rate limit exceeded: too many requests per minute. Retry after 3s.";
    expect(budgetRetryAfter(throttle)).toBeNull();
  });

  test("still detects exhaustion when the gateway omits the reset hint", () => {
    expect(
      budgetRetryAfter("the gateway-wide daily LLM spend budget is exhausted."),
    ).toBe(0);
  });

  test("matches regardless of the gateway's capitalisation", () => {
    expect(
      budgetRetryAfter("Daily LLM Spend Budget Is Exhausted. Retry after 60s."),
    ).toBe(60);
  });
});

describe("budgetBlockedMessage", () => {
  test("names the real wait instead of a vague retry hint", () => {
    const message = budgetBlockedMessage(80860);
    expect(message).toContain("23 hours");
    // The old copy told users to "try again in a few minutes" while the real
    // reset was 23 hours away — the single most misleading thing it could say.
    expect(message).not.toMatch(/a few minutes|shortly|in a minute/i);
  });

  test("rounds the wait UP so nobody arrives before the reset", () => {
    expect(budgetBlockedMessage(3601)).toContain("2 hours");
    expect(budgetBlockedMessage(3600)).toContain("1 hour");
  });

  test("uses the singular for exactly one hour", () => {
    expect(budgetBlockedMessage(3600)).toContain("1 hour ");
    expect(budgetBlockedMessage(3600)).not.toContain("1 hours");
  });

  test("never promises less time than the gateway actually asked for", () => {
    for (const seconds of [1, 61, 3599, 3601, 81188, 86400]) {
      const message = budgetBlockedMessage(seconds);
      const hours = Number(message.match(/about (\d+) hour/)?.[1] ?? "0");
      expect(hours * 3600).toBeGreaterThanOrEqual(seconds);
    }
  });

  test("falls back to midnight when there is no reset hint at all", () => {
    const message = budgetBlockedMessage(0);
    expect(message).toContain("midnight");
    expect(message).not.toContain("NaN");
  });

  test("never leaks a raw gateway error or NaN into the user-facing copy", () => {
    for (const seconds of [0, 45, 3600, 81188]) {
      const message = budgetBlockedMessage(seconds);
      expect(message).not.toMatch(/NaN|undefined|429|\{|\}/);
    }
  });

  test("says the wait applies to building, which is what the user wanted", () => {
    expect(budgetBlockedMessage(81188)).toContain("nothing can be built");
  });
});
