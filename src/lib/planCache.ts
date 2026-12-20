/** Normalize a build request into a stable cache key. */
export function normalizePlanKey(
  toolSpec: string,
  project: boolean,
  guidance: string | null,
): string {
  const spec = toolSpec.trim().toLowerCase().replace(/\s+/g, " ");
  const g = (guidance ?? "").trim().toLowerCase().replace(/\s+/g, " ").slice(0, 200);
  return `${project ? "p" : "a"}:${spec}:${g}`;
}

/** Hash a string into a short stable key (djb2). */
export function hashPlanKey(key: string): string {
  let h = 5381;
  for (let i = 0; i < key.length; i++) {
    h = (h * 33 + key.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}
