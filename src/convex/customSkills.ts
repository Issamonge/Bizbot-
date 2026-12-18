import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";

/** List the signed-in user's learned (custom) skills. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];

    return await ctx.db
      .query("customSkills")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .take(200);
  },
});

/** Create a learned skill (called by the AI action after web research). */
export const create = mutation({
  args: {
    name: v.string(),
    tagline: v.string(),
    systemPrompt: v.string(),
    emoji: v.optional(v.string()),
    sources: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { name, tagline, systemPrompt, emoji, sources }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    // Avoid duplicates: reuse an existing skill with the same lowercase name.
    const existing = await ctx.db
      .query("customSkills")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const match = existing.find(
      (s) => s.name.trim().toLowerCase() === name.trim().toLowerCase(),
    );
    if (match) {
      await ctx.db.patch(match._id, { tagline, systemPrompt, emoji, sources });
      return match._id;
    }

    return await ctx.db.insert("customSkills", {
      userId,
      name,
      tagline,
      systemPrompt,
      emoji,
      sources,
    });
  },
});

/** Delete a learned skill. */
export const remove = mutation({
  args: { id: v.id("customSkills") },
  handler: async (ctx, { id }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    const skill = await ctx.db.get(id);
    if (!skill || skill.userId !== userId) throw new Error("Skill not found");

    await ctx.db.delete(id);
  },
});
