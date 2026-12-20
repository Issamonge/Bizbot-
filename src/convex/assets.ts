import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import {
  ASSET_MAX_BYTES,
  ASSET_MAX_DATA_URL_LENGTH,
  isAssetDataUrl,
} from "../lib/assets";

/** List assets owned by the signed-in user, newest first. */
export const list = query({
  args: {
    projectId: v.optional(v.id("projects")),
  },
  handler: async (ctx, { projectId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    if (projectId) {
      const project = await ctx.db.get(projectId);
      if (!project || project.userId !== userId) return [];
      return await ctx.db
        .query("assets")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .order("desc")
        .take(100);
    }
    return await ctx.db
      .query("assets")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .take(100);
  },
});

/** Save an uploaded asset (as a data URL) for the signed-in user. */
export const save = mutation({
  args: {
    name: v.string(),
    contentType: v.string(),
    size: v.number(),
    dataUrl: v.string(),
    projectId: v.optional(v.id("projects")),
    appKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    if (args.projectId) {
      const project = await ctx.db.get(args.projectId);
      if (!project || project.userId !== userId) throw new Error("Project not found");
    }
    if (!isAssetDataUrl(args.dataUrl)) throw new Error("Invalid asset data");
    if (args.size > ASSET_MAX_BYTES) throw new Error("Asset too large (max 500KB)");
    if (args.dataUrl.length > ASSET_MAX_DATA_URL_LENGTH)
      throw new Error("Asset too large (max 700KB data URL)");
    return await ctx.db.insert("assets", {
      userId,
      projectId: args.projectId,
      appKey: args.appKey,
      name: args.name.slice(0, 120),
      contentType: args.contentType.slice(0, 80),
      size: args.size,
      dataUrl: args.dataUrl,
      createdAt: Date.now(),
    });
  },
});

/** Delete an asset the signed-in user owns. */
export const remove = mutation({
  args: { assetId: v.id("assets") },
  handler: async (ctx, { assetId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const asset = await ctx.db.get(assetId);
    if (!asset || asset.userId !== userId) throw new Error("Asset not found");
    await ctx.db.delete(assetId);
    return { ok: true };
  },
});
