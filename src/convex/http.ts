import { httpRouter, httpActionGeneric } from "convex/server";
import { auth } from "./auth";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { fileForRequest, contentKind, distAssets } from "./distFiles";
import { bundleProject } from "../lib/projectFiles";
import { withErrorReporter } from "../lib/errorReporter";

/**
 * Forje is served by its own backend: this router hosts the SPA (built by
 * Vite into `dist/`, embedded into the function bundle at codegen time —
 * see scripts/embed-dist.mjs) at the Convex deployment's public HTTPS
 * endpoints. SPA and API share one origin; no separate static host needed.
 *
 * Public URLs:
 *   https://opulent-ermine-467.eu-west-1.convex.site/   (HTTP serving domain)
 *   https://opulent-ermine-467.eu-west-1.convex.cloud/  (also routed here)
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
    const html = withErrorReporter(shared.html, { shareId });
    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=0, must-revalidate",
        "X-Robots-Tag": "noindex",
        "Content-Security-Policy":
          "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'none'",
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
    const bundled = shared ? bundleProject(shared.files, shared.appKey) : null;
    if (!shared || !bundled) {
      return new Response("This link is no longer available.", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    const html = withErrorReporter(bundled, { shareId, appKey: shared.appKey });
    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=0, must-revalidate",
        "X-Robots-Tag": "noindex",
        "Content-Security-Policy":
          "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'none'",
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
    // Share links are path-based (`/a/<id>`, `/p/<id>`) and already work on
    // any host Convex serves, including one registered custom domain.
    return serveEmbedded(new URL(request.url).pathname);
  }),
});

// Runtime error reporting from shipped apps (shared pages / custom domains).
http.route({
  path: "/errors",
  method: "POST",
  handler: httpActionGeneric(async (ctx, request) => {
    try {
      const body = await request.json();
      if (!body || typeof body !== "object") {
        return new Response("bad request", { status: 400 });
      }
      const b = body as Record<string, unknown>;
      await ctx.runMutation(api.errors.report, {
        artifactId:
          typeof b.artifactId === "string"
            ? (b.artifactId as Id<"artifacts">)
            : undefined,
        projectId:
          typeof b.projectId === "string"
            ? (b.projectId as Id<"projects">)
            : undefined,
        shareId: typeof b.shareId === "string" ? b.shareId : undefined,
        appKey: typeof b.appKey === "string" ? b.appKey : undefined,
        message: typeof b.message === "string" ? b.message : "Unknown error",
        stack: typeof b.stack === "string" ? b.stack : undefined,
        url: typeof b.url === "string" ? b.url : undefined,
      });
    } catch {
      // ignore malformed reports
    }
    return new Response(null, { status: 204 });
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
