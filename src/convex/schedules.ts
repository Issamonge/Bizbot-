import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

/**
 * Recurring routines ("schedules").
 *
 * A routine is stored in the `schedules` table. A real Convex scheduled
 * function calls `fire` at nextRunAt. `fire` queues a resumable job and
 * schedules the next run. The timer lives in Convex, not in a chat reply, so a
 * routine still runs after the browser closes.
 */

const MIN_INTERVAL_MS = 60_000;
const MAX_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;

function clampInterval(ms: number): number {
  if (!Number.isFinite(ms)) return 24 * 60 * 60 * 1000;
  return Math.max(MIN_INTERVAL_MS, Math.min(MAX_INTERVAL_MS, Math.round(ms)));
}

/** Insert or update a routine, then schedule its next fire. */
async function upsertSchedule(
  ctx: MutationCtx,
  args: {
    userId: Id<"users">;
    chatId: Id<"chats">;
    name: string;
    description: string;
    prompt: string;
    intervalMs: number;
  },
) {
  const now = Date.now();
  const intervalMs = clampInterval(args.intervalMs);
  const name = args.name.trim().slice(0, 60) || "routine";
  const description = args.description.trim().slice(0, 300) || name;
  const prompt = args.prompt.trim().slice(0, 500) || description;

  const existing = await ctx.db
    .query("schedules")
    .withIndex("by_user", (q) => q.eq("userId", args.userId))
    .collect();
  const match = existing.find(
    (s) => s.name.trim().toLowerCase() === name.toLowerCase(),
  );

  let scheduleId: Id<"schedules">;
  if (match) {
    if (match.scheduledId) {
      try {
        await ctx.scheduler.cancel(match.scheduledId);
      } catch {
        // The timer may have fired already.
      }
    }
    scheduleId = match._id;
    const nextRunAt = now + intervalMs;
    const scheduledId = await ctx.scheduler.runAt(
      nextRunAt,
      internal.schedules.fire,
      { scheduleId },
    );
    await ctx.db.patch(scheduleId, {
      chatId: args.chatId,
      description,
      prompt,
      intervalMs,
      enabled: true,
      nextRunAt,
      scheduledId,
    });
  } else {
    const nextRunAt = now + intervalMs;
    scheduleId = await ctx.db.insert("schedules", {
      userId: args.userId,
      chatId: args.chatId,
      name,
      description,
      prompt,
      intervalMs,
      enabled: true,
      nextRunAt,
      createdAt: now,
    });
    const scheduledId = await ctx.scheduler.runAt(
      nextRunAt,
      internal.schedules.fire,
      { scheduleId },
    );
    await ctx.db.patch(scheduleId, { scheduledId });
  }

  return { scheduleId, name, description, intervalMs, nextRunAt: now + intervalMs };
}

/** List the signed-in user's routines, newest first. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    const rows = await ctx.db
      .query("schedules")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  },
});

/** Create (or replace) a routine from a chat. Called by the acting agent. */
export const create = mutation({
  args: {
    chatId: v.id("chats"),
    name: v.string(),
    description: v.string(),
    prompt: v.string(),
    intervalMs: v.number(),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const chat = await ctx.db.get(args.chatId);
    if (!chat || chat.userId !== userId) throw new Error("Chat not found");
    return await upsertSchedule(ctx, { ...args, userId });
  },
});

/** Create a routine for a scheduled job (no auth identity, explicit user id). */
export const createForUser = internalMutation({
  args: {
    userId: v.id("users"),
    chatId: v.id("chats"),
    name: v.string(),
    description: v.string(),
    prompt: v.string(),
    intervalMs: v.number(),
  },
  handler: async (ctx, args) => {
    const chat = await ctx.db.get(args.chatId);
    if (!chat || chat.userId !== args.userId) {
      throw new Error("Chat not found");
    }
    return await upsertSchedule(ctx, args);
  },
});

/** Pause or resume a routine. Pausing cancels the pending Convex timer. */
export const setEnabled = mutation({
  args: { scheduleId: v.id("schedules"), enabled: v.boolean() },
  handler: async (ctx, { scheduleId, enabled }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const schedule = await ctx.db.get(scheduleId);
    if (!schedule || schedule.userId !== userId) {
      throw new Error("Schedule not found");
    }
    if (!enabled) {
      if (schedule.scheduledId) {
        try {
          await ctx.scheduler.cancel(schedule.scheduledId);
        } catch {
          // Already fired.
        }
      }
      await ctx.db.patch(scheduleId, { enabled: false, scheduledId: undefined });
      return { enabled: false, nextRunAt: null };
    }
    const nextRunAt =
      schedule.nextRunAt > Date.now()
        ? schedule.nextRunAt
        : Date.now() + schedule.intervalMs;
    const scheduledId = await ctx.scheduler.runAt(
      nextRunAt,
      internal.schedules.fire,
      { scheduleId },
    );
    await ctx.db.patch(scheduleId, { enabled: true, nextRunAt, scheduledId });
    return { enabled: true, nextRunAt };
  },
});

/** Delete a routine and cancel its pending Convex timer. */
export const remove = mutation({
  args: { scheduleId: v.id("schedules") },
  handler: async (ctx, { scheduleId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const schedule = await ctx.db.get(scheduleId);
    if (!schedule || schedule.userId !== userId) {
      throw new Error("Schedule not found");
    }
    if (schedule.scheduledId) {
      try {
        await ctx.scheduler.cancel(schedule.scheduledId);
      } catch {
        // Already fired.
      }
    }
    await ctx.db.delete(scheduleId);
    return { deleted: true };
  },
});

/**
 * Convex scheduled function: one routine is due. Queue a job for it and
 * schedule the following run. Safe to call again if a timer fires late.
 */
export const fire = internalMutation({
  args: { scheduleId: v.id("schedules") },
  handler: async (ctx, { scheduleId }) => {
    const schedule = await ctx.db.get(scheduleId);
    if (!schedule || !schedule.enabled) return null;

    const now = Date.now();
    const jobId = await ctx.db.insert("jobs", {
      userId: schedule.userId,
      chatId: schedule.chatId,
      scheduleId,
      goal: schedule.prompt,
      status: "queued",
      step: 0,
      maxSteps: 6,
      callsUsed: 0,
      observations: [],
      trace: [],
      createdAt: now,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.ai.runJob, { jobId });

    // Keep the cadence: the next fire is one interval after this one.
    let nextRunAt = schedule.nextRunAt + schedule.intervalMs;
    if (nextRunAt <= now) nextRunAt = now + schedule.intervalMs;
    const scheduledId = await ctx.scheduler.runAt(
      nextRunAt,
      internal.schedules.fire,
      { scheduleId },
    );
    await ctx.db.patch(scheduleId, {
      lastRunAt: now,
      nextRunAt,
      scheduledId,
    });
    return { jobId, nextRunAt };
  },
});
