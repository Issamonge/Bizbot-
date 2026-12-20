import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";

/** Save (upsert) a file for the acting agent. */
export const save = mutation({
  args: { path: v.string(), content: v.string() },
  handler: async (ctx, { path, content }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const cleanPath = path.trim().slice(0, 200);
    const cleanContent = content.slice(0, 50_000);
    const existing = await ctx.db
      .query("files")
      .withIndex("by_user_path", (q) =>
        q.eq("userId", userId).eq("path", cleanPath),
      )
      .first();
    if (existing) {
      await ctx.db.patch(existing._id, {
        content: cleanContent,
        updatedAt: Date.now(),
      });
      return existing._id;
    }
    return await ctx.db.insert("files", {
      userId,
      path: cleanPath,
      content: cleanContent,
      updatedAt: Date.now(),
    });
  },
});

/** Read a file by path. */
export const read = query({
  args: { path: v.string() },
  handler: async (ctx, { path }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const row = await ctx.db
      .query("files")
      .withIndex("by_user_path", (q) =>
        q.eq("userId", userId).eq("path", path.trim()),
      )
      .first();
    return row ? { path: row.path, content: row.content } : null;
  },
});

/** List all files for the user. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    return await ctx.db
      .query("files")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
  },
});
