/**
 * Serving helpers for the embedded prebuilt SPA.
 *
 * The actual file bodies live in `distFiles.generated.ts` (regenerated from
 * `dist/` by `bun scripts/embed-dist.mjs`); this module keeps the stable
 * request-matching and content-type logic out of the generated file.
 */

import { distAssets, distRoot } from "./distFiles.generated";

export { distAssets, distRoot };

/** Pick the embedded file a request path should serve (SPA-aware). */
export function fileForRequest(
  pathname: string,
): { name: string; body: string } | null {
  const path = pathname.split("?")[0].split("#")[0];

  if (
    path === "/" ||
    path === "/index.html" ||
    path === "/dashboard" ||
    path === "/dashboard/" ||
    path === "/auth" ||
    path === "/auth/"
  ) {
    return { name: "index.html", body: distRoot["index.html"] ?? "" };
  }

  if (path.startsWith("/assets/")) {
    const name = path.slice("/assets/".length);
    const body = distAssets[name];
    return body === undefined ? null : { name, body };
  }

  const rootName = path.replace(/^\//, "");
  if (rootName && distRoot[rootName] !== undefined) {
    return { name: rootName, body: distRoot[rootName] };
  }

  // SPA fallback: the client router renders unknown paths (incl. 404 page).
  return { name: "index.html", body: distRoot["index.html"] ?? "" };
}

/** Minimal content-type mapping for the embedded files. */
export function contentKind(name: string): string {
  if (name.endsWith(".html")) return "text/html; charset=utf-8";
  if (name.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (name.endsWith(".css")) return "text/css; charset=utf-8";
  if (name.endsWith(".svg")) return "image/svg+xml";
  if (name.endsWith(".webmanifest") || name.endsWith(".json"))
    return "application/json";
  return "application/octet-stream";
}
