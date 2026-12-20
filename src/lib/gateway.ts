/**
 * The LLM gateway in front of Forje enforces ONE daily spend budget shared by
 * every model behind it. Two consequences the builder has to handle:
 *
 *  - when that budget is spent, every model fails identically, so walking the
 *    fallback chain only multiplies latency for an outcome already known; and
 *  - the message the user finally sees must name the REAL wait. A vague "try
 *    again in a minute" is actively harmful here, because the reset is hours
 *    away — it sends the user away thinking the product is broken.
 *
 * The model ids below are verified against the gateway's live /v1/models list.
 * A dead id costs a full round-trip on every call, so none may stay in the
 * chain.
 */

/**
 * Fallback order, best first. Every id here is MEASURED on the actual build
 * task by `ai:diagBuild` (a real HTML artifact request), not chosen by name:
 *
 *  - qwen3-coder — complete document in 4.4s, zero prose preamble. The only
 *    candidate that shipped a finished file both times it was asked.
 *  - qwen3-coder-next — responds and writes a lot of code, but ran into the
 *    output cap before closing the document; the continuation loop can finish
 *    it, so it stays as a fallback, never the lead.
 *  - qwen3.5-flash — reliable safety net; its "Thinking Process" preamble is
 *    stripped by the document extractor before use.
 *
 * The qwen3.8-max family (including -0902 and -prime) is DELIBERATELY absent:
 * they are thinking models whose reasoning tokens are billed against the same
 * output budget, and measured against a 1500-token artifact request they each
 * burned 20-45s and returned ZERO text. In this pipeline — many calls, long
 * code output — that is pure waste.
 */
export const MODEL_CHAIN = [
  "alibaba/qwen3-coder",
  "alibaba/qwen3-coder-next",
  "alibaba/qwen3.5-flash",
] as const;

/**
 * The model that writes the actual app. Chosen by measurement (see the chain
 * notes): it is the only model that returned a complete, closed HTML document
 * on the probe task, and it did so four times faster than the alternatives.
 */
export const BUILD_MODEL = "alibaba/qwen3-coder";

/** Cheap and fast, for the many small calls (planning, critique, routing). */
export const LIGHT_MODEL = "alibaba/qwen3.5-flash";

/**
 * Which class of model wrote the shipped file. "unknown" is a real answer:
 * only the gateway names its model, so a build the Gemini or direct-key path
 * answered has no honest tier, and a guess would poison the escalation data.
 */
export type ModelTier = "light" | "strong" | "unknown";

/**
 * The tier of the model that actually answered. The gateway chain can fall
 * past the preferred id, so the attempt number does not say which model wrote
 * the file.
 */
export function tierForModel(model: string | undefined): ModelTier {
  if (!model) return "unknown";
  return model === LIGHT_MODEL ? "light" : "strong";
}

/**
 * Seconds until the shared daily budget resets, or null when `detail` is not a
 * spend-exhaustion error (in which case the caller SHOULD keep walking the
 * chain, because another model may still work).
 *
 * Returns 0 when the budget is spent but no reset hint was supplied.
 */
export function budgetRetryAfter(detail: string): number | null {
  if (!/budget is exhausted/i.test(detail)) return null;
  const match = detail.match(/Retry after (\d+)s/);
  return match ? Number(match[1]) : 0;
}

/** A short, honest explanation of the wait — never a vague retry hint. */
export function budgetBlockedMessage(seconds: number): string {
  if (seconds <= 0) {
    return "The AI service's daily budget is used up for today. Try again after midnight.";
  }
  // Round UP: telling someone to come back in 22h 59m when the budget actually
  // resets in 22h 60m wastes another hour of their time.
  const hours = Math.ceil(seconds / 3600);
  return `The AI service's daily budget is used up for today, so nothing can be built right now. It comes back in about ${hours} hour${hours === 1 ? "" : "s"} — try again then.`;
}
