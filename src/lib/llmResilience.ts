/**
 * Hang protection for LLM calls.
 *
 * The vly SDK's `completion()` accepts a `RequestOptions.timeout` but ignores
 * it on the AI path (the parameter is literally named `_options`; `generateText`
 * runs with no AbortSignal). A single hung gateway call therefore used to hang
 * the entire Convex action until the platform killed it minutes later — the
 * user saw a build that never returned instead of a fast failure and a
 * fallback model. Racing every call against a deadline restores the one
 * property the model fallback chain assumes: that a broken model FAILS, so the
 * next one can be tried.
 */

/** Thrown when a call exceeds its deadline; never matches budget-exhaustion. */
export class GatewayCallTimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} timed out after ${Math.round(ms / 1000)}s`);
    this.name = "GatewayCallTimeoutError";
  }
}

/**
 * Reject with `GatewayCallTimeoutError` if `work` has not settled in `ms`.
 * The timer is cleared when the work settles, so a normal call leaves no
 * dangling timer behind.
 */
export function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  if (!(ms > 0)) return work;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new GatewayCallTimeoutError(label, ms)), ms);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

/**
 * Deadline for one completion call, scaled to how much it is asked to
 * generate. Measured gateway throughput is roughly 50-70 tokens/second, so
 * `maxTokens / 60` allows a full-speed generation to finish with head-room
 * while still cutting a true hang in under five minutes. Small calls get a
 * 45s floor — a slow "thinking" preamble on a routing call must not be killed
 * while a real generation is allowed minutes.
 */
export function callTimeoutMs(maxTokens: number): number {
  const scaled = Math.ceil(maxTokens / 60) * 1000;
  return Math.min(Math.max(scaled, 45_000), 270_000);
}
