"use node";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { action } from "./_generated/server";
import { compileStoredFunction, runStoredFunction } from "../lib/storedFunction";

export const save = action({
  args: {
    appKey: v.string(),
    name: v.string(),
    kind: v.string(),
    code: v.string(),
  },
  handler: async (ctx, { appKey, name, kind, code }) => {
    // Reject malformed bodies before they reach storage.
    compileStoredFunction(code);
    return await ctx.runMutation("appfunctions:saveValidated" as any, {
      appKey,
      name,
      kind,
      code,
    });
  },
});

export const run = action({
  args: {
    appKey: v.string(),
    name: v.string(),
    args: v.any(),
  },
  handler: async (ctx, { appKey, name, args }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const fn = await ctx.runQuery("appfunctions:getByName" as any, { appKey, name });
    if (!fn) throw new Error(`Unknown function: ${name}`);
    const scoped = {
      list: async (collection: string) =>
        ctx.runQuery("appdata:list" as any, { appKey, collection }),
      get: async (collection: string, recordId: string) => {
        const rows = await ctx.runQuery("appdata:list" as any, { appKey, collection });
        return (
          rows.find((r: any) => r.id === recordId || r.recordId === recordId) ?? null
        );
      },
      put: async (collection: string, record: any) => {
        if (!record || !record.id) throw new Error("A saved record needs an id");
        const id = String(record.id).slice(0, 120);
        await ctx.runMutation("appdata:put" as any, {
          appKey,
          collection,
          recordId: id,
          value: record,
        });
        return id;
      },
      remove: async (collection: string, recordId: string) =>
        ctx.runMutation("appdata:remove" as any, { appKey, collection, recordId }),
      clear: async (collection: string) =>
        ctx.runMutation("appdata:clear" as any, { appKey, collection }),
    };
    return await runStoredFunction(fn.code, scoped, args);
  },
});