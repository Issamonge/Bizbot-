import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";

/**
 * The real backend for every app Forje builds.
 *
 * A generated artifact used to be a sealed HTML file: everything lived in the
 * browser, so a customer typing their data into a "CRM" lost it on the next
 * device. These functions give every built app a persistent, per-user JSON
 * store. The artifact never calls them directly — its data client talks to the
 * Forje app window over a postMessage bridge, which runs the authenticated
 * mutations on the user's behalf.
 *
 * Every record is scoped to (userId, appKey, collection), so two apps can never
 * read each other's data and one user can never read another's.
 */

/** Names are used in storage keys, so keep them short and boring. */
const NAME_RE = /^[a-zA-Z0-9_-]{1,48}$/;
/** Guard rails so a runaway artifact cannot fill the deployment. */
const MAX_RECORDS_PER_COLLECTION = 2_000;
const MAX_RECORD_CHARS = 60_000;

function assertName(kind: string, value: string): string {
  if (!NAME_RE.test(value)) {
    throw new Error(`Invalid ${kind}: use letters, numbers, dashes or underscores.`);
  }
  return value;
}

function assertSize(recordId: string, value: unknown): string {
  let chars = 0;
  try {
    chars = JSON.stringify(value ?? null).length;
  } catch {
    throw new Error("That record is not valid JSON and cannot be stored.");
  }
  if (chars > MAX_RECORD_CHARS) {
    throw new Error(
      "That record is too large to store — keep it under 60KB of text.",
    );
  }
  return recordId;
}

/** Every record in one collection of one app, oldest first. */
export const list = query({
  args: { appKey: v.string(), collection: v.string() },
  handler: async (ctx, { appKey, collection }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    assertName("app", appKey);
    assertName("collection", collection);

    const rows = await ctx.db
      .query("appData")
      .withIndex("by_collection", (q) =>
        q.eq("userId", userId).eq("appKey", appKey).eq("collection", collection),
      )
      .collect();
    return rows.map((row) => {
      const value: unknown = row.value;
      const body =
        value && typeof value === "object" && !Array.isArray(value)
          ? (value as Record<string, unknown>)
          : { value };
      return { ...body, id: row.recordId, recordId: row.recordId };
    });
  },
});

/** Insert or replace one record (upsert by its id). */
export const put = mutation({
  args: {
    appKey: v.string(),
    collection: v.string(),
    recordId: v.string(),
    value: v.any(),
  },
  handler: async (ctx, { appKey, collection, recordId, value }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    assertName("app", appKey);
    assertName("collection", collection);
    const id = assertSize(recordId, value).slice(0, 120);

    const existing = await ctx.db
      .query("appData")
      .withIndex("by_record", (q) =>
        q
          .eq("userId", userId)
          .eq("appKey", appKey)
          .eq("collection", collection)
          .eq("recordId", id),
      )
      .unique();

    if (existing) {
      await ctx.db.patch(existing._id, { value, updatedAt: Date.now() });
      return id;
    }

    const count = await ctx.db
      .query("appData")
      .withIndex("by_collection", (q) =>
        q.eq("userId", userId).eq("appKey", appKey).eq("collection", collection),
      )
      .collect();
    if (count.length >= MAX_RECORDS_PER_COLLECTION) {
      throw new Error("This collection is full — delete some records first.");
    }

    await ctx.db.insert("appData", {
      userId,
      appKey,
      collection,
      recordId: id,
      value,
      updatedAt: Date.now(),
    });
    return id;
  },
});

/** Delete one record. */
export const remove = mutation({
  args: {
    appKey: v.string(),
    collection: v.string(),
    recordId: v.string(),
  },
  handler: async (ctx, { appKey, collection, recordId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    assertName("app", appKey);
    assertName("collection", collection);

    const existing = await ctx.db
      .query("appData")
      .withIndex("by_record", (q) =>
        q
          .eq("userId", userId)
          .eq("appKey", appKey)
          .eq("collection", collection)
          .eq("recordId", recordId),
      )
      .unique();
    if (existing) await ctx.db.delete(existing._id);
    return { deleted: existing !== null };
  },
});

/** Empty one collection (the app's "reset demo data" button). */
export const clear = mutation({
  args: { appKey: v.string(), collection: v.string() },
  handler: async (ctx, { appKey, collection }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    assertName("app", appKey);
    assertName("collection", collection);

    const rows = await ctx.db
      .query("appData")
      .withIndex("by_collection", (q) =>
        q.eq("userId", userId).eq("appKey", appKey).eq("collection", collection),
      )
      .collect();
    for (const row of rows) await ctx.db.delete(row._id);
    return { removed: rows.length };
  },
});

/** How many records an app holds, so the panel can show "12 saved records". */
export const counts = query({
  args: { appKey: v.string() },
  handler: async (ctx, { appKey }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    assertName("app", appKey);
    const rows = await ctx.db
      .query("appData")
      .withIndex("by_collection", (q) => q.eq("userId", userId).eq("appKey", appKey))
      .collect();
    const totals = new Map<string, number>();
    for (const row of rows) {
      totals.set(row.collection, (totals.get(row.collection) ?? 0) + 1);
    }
    return [...totals.entries()].map(([collection, count]) => ({
      collection,
      count,
    }));
  },
});