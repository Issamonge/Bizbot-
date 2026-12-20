import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";

/** Report a runtime error from a shipped app. Public so shared apps can report. */
export const report = mutation({
  args: {
    artifactId: v.optional(v.id("artifacts")),
    projectId: v.optional(v.id("projects")),
    shareId: v.optional(v.string()),
    appKey: v.optional(v.string()),
    message: v.string(),
    stack: v.optional(v.string()),
    url: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    let resolvedUserId = userId ?? undefined;
    let artifactId = args.artifactId;
    let projectId = args.projectId;
    if (args.shareId && !artifactId && !projectId) {
      const a = await ctx.db
        .query("artifacts")
        .withIndex("by_share", (q) => q.eq("shareId", args.shareId!))
        .first();
      if (a) {
        artifactId = a._id;
        resolvedUserId = a.userId;
      } else {
        const p = await ctx.db
          .query("projects")
          .withIndex("by_share", (q) => q.eq("shareId", args.shareId!))
          .first();
        if (p) {
          projectId = p._id;
          resolvedUserId = p.userId;
        }
      }
    }
    if (artifactId) {
      const a = await ctx.db.get(artifactId);
      if (a) resolvedUserId = a.userId;
    } else if (projectId) {
      const p = await ctx.db.get(projectId);
      if (p) resolvedUserId = p.userId;
    }
    await ctx.db.insert("runtimeErrors", {
      userId: resolvedUserId,
      artifactId,
      projectId,
      shareId: args.shareId,
      appKey: args.appKey,
      message: args.message.slice(0, 2000),
      stack: args.stack ? args.stack.slice(0, 4000) : undefined,
      url: args.url ? args.url.slice(0, 500) : undefined,
      reportedAt: Date.now(),
    });
    return { ok: true };
  },
});

/** List runtime errors for an artifact (owner only). */
export const listByArtifact = query({
  args: { artifactId: v.id("artifacts") },
  handler: async (ctx, { artifactId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    const a = await ctx.db.get(artifactId);
    if (!a || a.userId !== userId) return [];
    return await ctx.db
      .query("runtimeErrors")
      .withIndex("by_artifact", (q) => q.eq("artifactId", artifactId))
      .order("desc")
      .take(50);
  },
});

/** List runtime errors for a project (owner only). */
export const listByProject = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    const p = await ctx.db.get(projectId);
    if (!p || p.userId !== userId) return [];
    return await ctx.db
      .query("runtimeErrors")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .order("desc")
      .take(50);
  },
});
