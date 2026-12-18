import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";

/**
 * Multi-file projects. A project is the real thing the Builder produces when a
 * request needs persistence, several files, or something a developer could keep
 * working on: index.html + app.js + styles.css + tests.js, with a live backend
 * bound to `appKey`.
 */

/** List a chat's projects, newest first. */
export const listByChat = query({
  args: { chatId: v.id("chats") },
  handler: async (ctx, { chatId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    const chat = await ctx.db.get(chatId);
    if (!chat || chat.userId !== userId) return [];
    return await ctx.db
      .query("projects")
      .withIndex("by_chat", (q) => q.eq("chatId", chatId))
      .order("desc")
      .take(50);
  },
});

/** Read one project the signed-in user owns. */
export const get = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const project = await ctx.db.get(projectId);
    if (!project || project.userId !== userId) return null;
    return project;
  },
});

/** Public read of a published project (share links). */
export const getShared = query({
  args: { shareId: v.string() },
  handler: async (ctx, { shareId }) => {
    const project = await ctx.db
      .query("projects")
      .withIndex("by_share", (q) => q.eq("shareId", shareId))
      .unique();
    if (!project) return null;
    return {
      title: project.title,
      description: project.description ?? null,
      version: project.version,
      appKey: project.appKey,
      files: project.files,
    };
  },
});

const projectFileValidator = v.object({
  path: v.string(),
  language: v.string(),
  content: v.string(),
});

const testCaseValidator = v.object({
  name: v.string(),
  ok: v.boolean(),
  error: v.optional(v.string()),
});

/** Short, URL-safe, non-sequential id for a public share link. */
function newShareId(): string {
  const alphabet = "abcdefghijkmnopqrstuvwxyz23456789";
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

/** Create project v1, or the next version of an existing one. */
export const create = mutation({
  args: {
    chatId: v.id("chats"),
    title: v.string(),
    description: v.optional(v.string()),
    appKey: v.string(),
    files: v.array(projectFileValidator),
    parentId: v.optional(v.id("projects")),
    testReport: v.optional(v.array(testCaseValidator)),
    report: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const chat = await ctx.db.get(args.chatId);
    if (!chat || chat.userId !== userId) throw new Error("Chat not found");
    if (!args.files.length) throw new Error("A project needs at least one file");

    let version = 1;
    if (args.parentId) {
      const parent = await ctx.db.get(args.parentId);
      if (parent && parent.userId === userId) version = parent.version + 1;
    }

    return await ctx.db.insert("projects", {
      userId,
      chatId: args.chatId,
      title: args.title.slice(0, 60),
      description: args.description?.slice(0, 400),
      appKey: args.appKey.slice(0, 48),
      files: args.files,
      version,
      parentId: args.parentId,
      testReport: args.testReport,
      report: args.report,
    });
  },
});

/** Record the result of the agent running its own tests against the project. */
export const saveReport = mutation({
  args: {
    projectId: v.id("projects"),
    testReport: v.optional(v.array(testCaseValidator)),
    report: v.optional(v.string()),
  },
  handler: async (ctx, { projectId, testReport, report }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const project = await ctx.db.get(projectId);
    if (!project || project.userId !== userId) {
      throw new Error("Project not found");
    }
    await ctx.db.patch(projectId, { testReport, report });
  },
});

/** Publish to a public link (`/p/<shareId>`). Idempotent, owner-only. */
export const publish = mutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const project = await ctx.db.get(projectId);
    if (!project || project.userId !== userId) {
      throw new Error("Project not found");
    }
    if (project.shareId) return { shareId: project.shareId };
    const shareId = newShareId();
    await ctx.db.patch(projectId, { shareId });
    return { shareId };
  },
});

/** Unpublish: the link stops resolving immediately. */
export const unpublish = mutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const project = await ctx.db.get(projectId);
    if (!project || project.userId !== userId) {
      throw new Error("Project not found");
    }
    await ctx.db.patch(projectId, { shareId: undefined });
    return { shareId: null };
  },
});