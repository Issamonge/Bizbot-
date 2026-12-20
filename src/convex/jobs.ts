import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { traceStepValidator } from "./schema";

/**
 * Resumable acting jobs. A job holds the goal, the step count, the
 * observations and the run trace. The runner saves progress after each slice
 * of work, so the next scheduled run continues from the first unfinished step.
 */

/** Read one job by id (internal: called by the runner action). */
export const get = internalQuery({
  args: { jobId: v.id("jobs") },
  handler: async (ctx, { jobId }) => {
    return await ctx.db.get(jobId);
  },
});

/** Save progress after a slice and mark the job running. */
export const saveProgress = internalMutation({
  args: {
    jobId: v.id("jobs"),
    step: v.number(),
    callsUsed: v.number(),
    observations: v.array(v.string()),
    trace: v.array(traceStepValidator),
  },
  handler: async (ctx, { jobId, step, callsUsed, observations, trace }) => {
    const job = await ctx.db.get(jobId);
    if (!job) return null;
    await ctx.db.patch(jobId, {
      status: "running",
      step,
      callsUsed,
      observations: observations.slice(-30),
      trace: trace.slice(-20),
      updatedAt: Date.now(),
    });
    return jobId;
  },
});

/**
 * Mark a job done or failed and post its reply into the chat, with the run
 * trace attached so the user sees every step in the timeline.
 */
export const finishJob = internalMutation({
  args: {
    jobId: v.id("jobs"),
    status: v.union(v.literal("done"), v.literal("failed")),
    result: v.string(),
    error: v.optional(v.string()),
    step: v.number(),
    callsUsed: v.number(),
    observations: v.array(v.string()),
    trace: v.array(traceStepValidator),
  },
  handler: async (
    ctx,
    { jobId, status, result, error, step, callsUsed, observations, trace },
  ) => {
    const job = await ctx.db.get(jobId);
    if (!job) return null;
    // Only post the reply on the first finish, so a retried finish never
    // duplicates the message.
    const alreadyFinished = job.status === "done" || job.status === "failed";
    await ctx.db.patch(jobId, {
      status,
      result,
      error,
      step,
      callsUsed,
      observations: observations.slice(-30),
      trace: trace.slice(-20),
      updatedAt: Date.now(),
    });
    if (alreadyFinished) return { messageId: null };

    const content =
      status === "failed" && !result.trim().startsWith("⚠️")
        ? `⚠️ ${result}`
        : result;
    const messageId = await ctx.db.insert("messages", {
      chatId: job.chatId,
      userId: job.userId,
      role: "assistant",
      content,
      skill: "act",
      error: status === "failed",
      trace,
    });

    // Give an untitled chat a useful name, like a normal reply does.
    const chat = await ctx.db.get(job.chatId);
    if (chat && chat.title === "New chat") {
      const title = job.goal.replace(/\s+/g, " ").trim().slice(0, 60);
      if (title) await ctx.db.patch(job.chatId, { title });
    }
    return { messageId };
  },
});
