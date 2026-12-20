import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./_generated/server";

/**
 * What Forje remembers about this user — their name, business, brand, clients
 * and working preferences. Read on every request, written only from things the
 * user actually said. Owner-scoped like everything else: nobody else can see
 * or change these facts.
 */

const KINDS = ["identity", "business", "brand", "client", "preference"] as const;
const MAX_FACTS = 40;

/** Memories, newest first. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    const rows = await ctx.db
      .query("memories")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    return rows
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_FACTS);
  },
});

/** Memory list for a scheduled job, which has a user id but no auth identity. */
export const listForUser = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const rows = await ctx.db
      .query("memories")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    return rows
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_FACTS);
  },
});

/** Save a memory for a scheduled job with an explicit user id. */
export const rememberForUser = internalMutation({
  args: {
    userId: v.id("users"),
    kind: v.string(),
    content: v.string(),
    source: v.optional(v.string()),
  },
  handler: async (ctx, { userId, kind, content, source }) => {
    const clean = content.replace(/\s+/g, " ").trim().slice(0, 160);
    if (clean.length < 3) return null;
    const safeKind = (KINDS as readonly string[]).includes(kind)
      ? kind
      : "preference";
    const needle = clean.toLowerCase();
    const existing = await ctx.db
      .query("memories")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    if (existing.some((m) => m.content.toLowerCase() === needle)) return null;
    if (existing.length >= MAX_FACTS) {
      const oldest = existing.reduce((a, b) => (a.updatedAt < b.updatedAt ? a : b));
      await ctx.db.delete(oldest._id);
    }
    return await ctx.db.insert("memories", {
      userId,
      kind: safeKind,
      content: clean,
      source: source?.slice(0, 120),
      updatedAt: Date.now(),
    });
  },
});

/** Store one remembered fact (no-op when it is already known). */
export const remember = mutation({
  args: {
    kind: v.string(),
    content: v.string(),
    source: v.optional(v.string()),
  },
  handler: async (ctx, { kind, content, source }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    const clean = content.replace(/\s+/g, " ").trim().slice(0, 160);
    if (clean.length < 3) return null;
    const safeKind = (KINDS as readonly string[]).includes(kind)
      ? kind
      : "preference";
    // Loose de-duplication: "Bloom Bakery" should not be stored twice.
    const needle = clean.toLowerCase();
    const existing = await ctx.db
      .query("memories")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    if (existing.some((m) => m.content.toLowerCase() === needle)) return null;
    if (existing.length >= MAX_FACTS) {
      const oldest = existing.reduce((a, b) => (a.updatedAt < b.updatedAt ? a : b));
      await ctx.db.delete(oldest._id);
    }

    return await ctx.db.insert("memories", {
      userId,
      kind: safeKind,
      content: clean,
      source: source?.slice(0, 120),
      updatedAt: Date.now(),
    });
  },
});

/** Forget one fact. */
export const forget = mutation({
  args: { memoryId: v.id("memories") },
  handler: async (ctx, { memoryId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const memory = await ctx.db.get(memoryId);
    if (!memory || memory.userId !== userId) return { deleted: false };
    await ctx.db.delete(memoryId);
    return { deleted: true };
  },
});

/** Forget everything — the "start fresh" control in the memory panel. */
export const clear = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const rows = await ctx.db
      .query("memories")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    for (const row of rows) await ctx.db.delete(row._id);
    return { deleted: rows.length };
  },
});