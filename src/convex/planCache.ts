import { v } from "convex/values";
import { mutation, query } from "./_generated/server";

export const get = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const row = await ctx.db
      .query("planCache")
      .withIndex("by_key", (q) => q.eq("key", key))
      .first();
    return row?.plan ?? null;
  },
});

const MAX_ENTRIES = 500;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export const set = mutation({
  args: { key: v.string(), plan: v.string() },
  handler: async (ctx, { key, plan }) => {
    // Evict stale entries first.
    const cutoff = Date.now() - MAX_AGE_MS;
    const stale = await ctx.db
      .query("planCache")
      .withIndex("by_createdAt", (q) => q.lt("createdAt", cutoff))
      .take(200);
    for (const row of stale) await ctx.db.delete(row._id);

    const existing = await ctx.db
      .query("planCache")
      .withIndex("by_key", (q) => q.eq("key", key))
      .first();
    let id;
    if (existing) {
      await ctx.db.patch(existing._id, { plan, createdAt: Date.now() });
      id = existing._id;
    } else {
      id = await ctx.db.insert("planCache", {
        key,
        plan,
        createdAt: Date.now(),
      });
    }

    // Cap total size: drop oldest beyond MAX_ENTRIES.
    const all = await ctx.db.query("planCache").withIndex("by_createdAt").order("desc").take(MAX_ENTRIES + 1);
    if (all.length > MAX_ENTRIES) {
      const toDrop = all.slice(MAX_ENTRIES);
      for (const row of toDrop) await ctx.db.delete(row._id);
    }
    return id;
  },
});
