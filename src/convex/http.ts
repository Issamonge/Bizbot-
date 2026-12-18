import { httpRouter, httpActionGeneric } from "convex/server";
import { auth } from "./auth";
import { api } from "./_generated/api";
import { fileForRequest, contentKind, distAssets } from "./distFiles";
import { bundleProject } from "../lib/projectFiles";

/**
 * Forje is served by its own backend: this router hosts the SPA (built by
 * Vite into `dist/`, embedded into the function bundle at codegen time —
 * see scripts/embed-dist.mjs) at the Convex deployment's public HTTPS
 * endpoints. SPA and API share one origin; no separate static host needed.
 *
 * Public URLs:
 *   https://industrious-basilisk-603.convex.site/   (HTTP serving domain)
 *   https://industrious-basilisk-603.convex.cloud/  (also routed here)
 *
 * Auth's HTTP routes (/.well-known/*) are exact paths, so they coexist with
 * the "/" prefix catch-all below — Convex resolves exact routes first.
 */

export const http = httpRouter();

// Register auth metadata routes (exact paths).
auth.addHttpRoutes(http);

// Public share link for a built artifact: /a/<shareId> serves the single-file
// HTML straight from the backend, so the owner can send a working URL to a
// client instead of screenshots. Registered BEFORE the "/" catch-all: Convex
// matches prefix routes in registration order, so a later route would never be
// reached. Only artifacts the owner explicitly published resolve here, and
// unpublishing kills the link immediately.
http.route({
  pathPrefix: "/a/",
  method: "GET",
  handler: httpActionGeneric(async (ctx, request) => {
    const shareId = new URL(request.url).pathname.split("/")[2] ?? "";
    if (!/^[a-z0-9]{10}$/.test(shareId)) {
      return new Response("Not found", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    const shared = await ctx.runQuery(api.artifacts.getShared, { shareId });
    if (!shared) {
      return new Response("This link is no longer available.", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    return new Response(shared.html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=0, must-revalidate",
        "X-Robots-Tag": "noindex",
        "Content-Security-Policy":
          "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; form-action 'none'",
      },
    });
  }),
});

/**
 * Public share link for a multi-file project: `/p/<shareId>` bundles the
 * project's files into one offline document and serves it, so a client gets a
 * working app from a link. On a shared page the app's data client falls back to
 * this browser's storage (it has no Forje host window to talk to); inside
 * Forje the same app persists to the owner's account.
 *
 * Registered before the "/" catch-all for the same routing-order reason as /a/.
 */
http.route({
  pathPrefix: "/p/",
  method: "GET",
  handler: httpActionGeneric(async (ctx, request) => {
    const shareId = new URL(request.url).pathname.split("/")[2] ?? "";
    if (!/^[a-z0-9]{10}$/.test(shareId)) {
      return new Response("Not found", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    const shared = await ctx.runQuery(api.projects.getShared, { shareId });
    const html = shared ? bundleProject(shared.files, shared.appKey) : null;
    if (!shared || !html) {
      return new Response("This link is no longer available.", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=0, must-revalidate",
        "X-Robots-Tag": "noindex",
        "Content-Security-Policy":
          "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; form-action 'none'",
      },
    });
  }),
});

const serveEmbedded = (pathname: string): Response => {
  const file = fileForRequest(pathname);
  if (!file) {
    return new Response("Not found", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  const headers: Record<string, string> = {
    "Content-Type": contentKind(file.name),
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
  };
  // Hashed build assets never change; everything else revalidates quickly.
  headers["Cache-Control"] =
    distAssets[file.name] !== undefined
      ? "public, max-age=31536000, immutable"
      : "public, max-age=0, must-revalidate";
  return new Response(file.body, { status: 200, headers });
};

http.route({
  pathPrefix: "/",
  method: "GET",
  handler: httpActionGeneric(async (_ctx, request) => {
    return serveEmbedded(new URL(request.url).pathname);
  }),
});

// Small JSON health/at-a-glance endpoint (exact route, beats the catch-all).
http.route({
  path: "/healthz",
  method: "GET",
  handler: httpActionGeneric(async () => {
    return Response.json({
      ok: true,
      app: "Forje",
      assets: Object.keys(distAssets).length,
    });
  }),
});

export default http;
