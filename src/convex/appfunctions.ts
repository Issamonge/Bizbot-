/* eslint-disable @typescript-eslint/no-explicit-any */
import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { runStoredFunction } from "../lib/storedFunction";

/** Names a function may use — same rules as a JS identifier. */
const NAME_RE = /^[A-Za-z_$][A-Za-z0-9_$]{0,47}$/;
type Kind = "query" | "mutation";

function assertName(value: string): string {
  if (!NAME_RE.test(value)) {
    throw new Error("Invalid function name: use a JavaScript identifier.");
  }
  return value;
}

function assertKind(value: string): Kind {
  if (value !== "query" && value !== "mutation") {
    throw new Error("Invalid function kind: use \"query\" or \"mutation\".");
  }
  return value as Kind;
}

/** List the custom functions an app has defined. */
export const list = query({
  args: { appKey: v.string() },
  handler: async (ctx, { appKey }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    const rows = await ctx.db
      .query("appFunctions")
      .withIndex("by_app", (q) => q.eq("userId", userId).eq("appKey", appKey))
      .collect();
    return rows.map((r) => ({ name: r.name, kind: r.kind, updatedAt: r.updatedAt }));
  },
});

/** Save (upsert) a custom function's source. Validation happens in the runner action. */
export const saveValidated = mutation({
  args: {
    appKey: v.string(),
    name: v.string(),
    kind: v.string(),
    code: v.string(),
  },
  handler: async (ctx, { appKey, name, kind, code }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    assertName(name);
    const k = assertKind(kind);
    if (code.length > 60_000) throw new Error("Function code is too large.");

    const existing = await ctx.db
      .query("appFunctions")
      .withIndex("by_name", (q) =>
        q.eq("userId", userId).eq("appKey", appKey).eq("name", name),
      )
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { kind: k, code, updatedAt: Date.now() });
      return name;
    }
    await ctx.db.insert("appFunctions", {
      userId,
      appKey,
      name,
      kind: k,
      code,
      updatedAt: Date.now(),
    });
    return name;
  },
});

/** Fetch one stored function's source (used by the runner action). */
export const getByName = query({
  args: { appKey: v.string(), name: v.string() },
  handler: async (ctx, { appKey, name }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const fn = await ctx.db
      .query("appFunctions")
      .withIndex("by_name", (q) =>
        q.eq("userId", userId).eq("appKey", appKey).eq("name", name),
      )
      .unique();
    if (!fn) return null;
    return { name: fn.name, kind: fn.kind, code: fn.code };
  },
});

/** Remove a custom function. */
export const remove = mutation({
  args: { appKey: v.string(), name: v.string() },
  handler: async (ctx, { appKey, name }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const existing = await ctx.db
      .query("appFunctions")
      .withIndex("by_name", (q) =>
        q.eq("userId", userId).eq("appKey", appKey).eq("name", name),
      )
      .unique();
    if (existing) await ctx.db.delete(existing._id);
    return { deleted: existing !== null };
  },
});



