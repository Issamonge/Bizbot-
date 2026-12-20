import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { traceStepValidator } from "./schema";

/** List the signed-in user's chats, newest first. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];

    return await ctx.db
      .query("chats")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .take(100);
  },
});

/** Get a single chat if the signed-in user owns it. */
export const get = query({
  args: { chatId: v.id("chats") },
  handler: async (ctx, { chatId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;

    const chat = await ctx.db.get(chatId);
    if (!chat || chat.userId !== userId) return null;
    return chat;
  },
});

/** Get all messages in a chat, oldest first. */
export const listMessages = query({
  args: { chatId: v.id("chats") },
  handler: async (ctx, { chatId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];

    const chat = await ctx.db.get(chatId);
    if (!chat || chat.userId !== userId) return [];

    return await ctx.db
      .query("messages")
      .withIndex("by_chat", (q) => q.eq("chatId", chatId))
      .order("asc")
      .collect();
  },
});

/** Create a new chat. */
export const create = mutation({
  args: {
    title: v.string(),
    skill: v.optional(v.string()),
  },
  handler: async (ctx, { title, skill }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    return await ctx.db.insert("chats", { userId, title, skill });
  },
});

/** Set the active skill on a chat. */
export const setSkill = mutation({
  args: { chatId: v.id("chats"), skill: v.string() },
  handler: async (ctx, { chatId, skill }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    const chat = await ctx.db.get(chatId);
    if (!chat || chat.userId !== userId) throw new Error("Chat not found");

    await ctx.db.patch(chatId, { skill });
  },
});

/**
 * Publish what the AI agent is currently doing (planning, building, reviewing,
 * repairing) so the chat can show live progress instead of a blank spinner.
 * Called internally by the AI action; omitting `stage` clears it.
 */
export const setStage = mutation({
  args: { chatId: v.id("chats"), stage: v.optional(v.string()) },
  handler: async (ctx, { chatId, stage }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    const chat = await ctx.db.get(chatId);
    if (!chat || chat.userId !== userId) throw new Error("Chat not found");

    await ctx.db.patch(chatId, { stage });
  },
});

/** Rename a chat. */
export const rename = mutation({
  args: { chatId: v.id("chats"), title: v.string() },
  handler: async (ctx, { chatId, title }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    const chat = await ctx.db.get(chatId);
    if (!chat || chat.userId !== userId) throw new Error("Chat not found");

    await ctx.db.patch(chatId, { title });
  },
});

/** Delete a chat and all of its messages. */
export const remove = mutation({
  args: { chatId: v.id("chats") },
  handler: async (ctx, { chatId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    const chat = await ctx.db.get(chatId);
    if (!chat || chat.userId !== userId) throw new Error("Chat not found");

    const msgs = await ctx.db
      .query("messages")
      .withIndex("by_chat", (q) => q.eq("chatId", chatId))
      .collect();
    for (const m of msgs) {
      await ctx.db.delete(m._id);
    }
    await ctx.db.delete(chatId);
  },
});

/** Append a user message and return its id (used before calling the AI). */
export const appendUserMessage = mutation({
  args: {
    chatId: v.id("chats"),
    content: v.string(),
    skill: v.optional(v.string()),
  },
  handler: async (ctx, { chatId, content, skill }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    const chat = await ctx.db.get(chatId);
    if (!chat || chat.userId !== userId) throw new Error("Chat not found");

    return await ctx.db.insert("messages", {
      chatId,
      userId,
      role: "user",
      content,
      skill,
    });
  },
});

/** Store the assistant's reply (or an error notice). */
export const appendAssistantMessage = mutation({
  args: {
    chatId: v.id("chats"),
    content: v.string(),
    skill: v.optional(v.string()),
    error: v.optional(v.boolean()),
    artifactId: v.optional(v.id("artifacts")),
    projectId: v.optional(v.id("projects")),
    trace: v.optional(v.array(traceStepValidator)),
  },
  handler: async (
    ctx,
    { chatId, content, skill, error, artifactId, projectId, trace },
  ) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    const chat = await ctx.db.get(chatId);
    if (!chat || chat.userId !== userId) throw new Error("Chat not found");

    return await ctx.db.insert("messages", {
      chatId,
      userId,
      role: "assistant",
      content,
      skill,
      error,
      artifactId,
      projectId,
      trace,
    });
  },
});

/**
 * After an exchange, give untitled chats a short title derived from the
 * first user message. Called internally by the AI action.
 */
export const maybeSetTitle = mutation({
  args: {
    chatId: v.id("chats"),
    title: v.string(),
  },
  handler: async (ctx, { chatId, title }) => {
    const chat = await ctx.db.get(chatId);
    if (!chat) return;
    if (chat.title !== "New chat") return;
    const trimmed = title.trim().slice(0, 60);
    if (!trimmed) return;
    await ctx.db.patch(chatId, { title: trimmed });
  },
});
