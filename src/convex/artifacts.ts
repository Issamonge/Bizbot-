import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { contrastFindingValidator } from "./schema";

/** List artifacts for a chat, newest first. */
export const listByChat = query({
  args: { chatId: v.id("chats") },
  handler: async (ctx, { chatId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];

    const chat = await ctx.db.get(chatId);
    if (!chat || chat.userId !== userId) return [];

    return await ctx.db
      .query("artifacts")
      .withIndex("by_chat", (q) => q.eq("chatId", chatId))
      .order("desc")
      .take(50);
  },
});

/**
 * Public read of a published artifact. Deliberately unauthenticated: this is
 * what makes a share link work for a client or a buyer. It only ever returns
 * artifacts the owner explicitly published (shareId is unset otherwise), and
 * never returns anything else from the owner's account.
 */
export const getShared = query({
  args: { shareId: v.string() },
  handler: async (ctx, { shareId }) => {
    const artifact = await ctx.db
      .query("artifacts")
      .withIndex("by_share", (q) => q.eq("shareId", shareId))
      .unique();
    if (!artifact) return null;
    return {
      _id: artifact._id,
      title: artifact.title,
      description: artifact.description ?? null,
      version: artifact.version,
      html: artifact.html,
      shareId: artifact.shareId,
    };
  },
});

/** Short, URL-safe, non-sequential id for a public share link. */
function newShareId(): string {
  const alphabet = "abcdefghijkmnopqrstuvwxyz23456789";
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

/**
 * Publish an artifact to a public, unguessable link (`/a/<shareId>`). Opt-in
 * and owner-only: the owner's build stays private until they press Share.
 * Calling it again returns the same id, so re-sharing is idempotent.
 */
export const publish = mutation({
  args: { artifactId: v.id("artifacts") },
  handler: async (ctx, { artifactId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    const artifact = await ctx.db.get(artifactId);
    if (!artifact || artifact.userId !== userId) {
      throw new Error("Artifact not found");
    }
    if (artifact.shareId) return { shareId: artifact.shareId };

    const shareId = newShareId();
    await ctx.db.patch(artifactId, { shareId });
    return { shareId };
  },
});

/** Unpublish an artifact; its share link stops resolving immediately. */
export const unpublish = mutation({
  args: { artifactId: v.id("artifacts") },
  handler: async (ctx, { artifactId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    const artifact = await ctx.db.get(artifactId);
    if (!artifact || artifact.userId !== userId) {
      throw new Error("Artifact not found");
    }
    await ctx.db.patch(artifactId, { shareId: undefined });
    return { shareId: null };
  },
});

/** Create a new artifact or a new version of an existing one. */
export const create = mutation({
  args: {
    chatId: v.id("chats"),
    title: v.string(),
    description: v.optional(v.string()),
    html: v.string(),
    parentId: v.optional(v.id("artifacts")),
    tests: v.optional(v.string()),
    testReport: v.optional(
      v.array(
        v.object({
          name: v.string(),
          ok: v.boolean(),
          error: v.optional(v.string()),
        }),
      ),
    ),
    report: v.optional(v.string()),
    contrast: v.optional(v.array(contrastFindingValidator)),
    modelTier: v.optional(v.string()),
  },
  handler: async (
    ctx,
    {
      chatId,
      title,
      description,
      html,
      parentId,
      tests,
      testReport,
      report,
      contrast,
      modelTier,
    },
  ) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    const chat = await ctx.db.get(chatId);
    if (!chat || chat.userId !== userId) throw new Error("Chat not found");

    let version = 1;
    if (parentId) {
      const parent = await ctx.db.get(parentId);
      if (parent && parent.userId === userId) {
        version = parent.version + 1;
      }
    }

    return await ctx.db.insert("artifacts", {
      userId,
      chatId,
      title,
      description,
      html,
      version,
      parentId,
      tests,
      testReport,
      report,
      contrast,
      modelTier,
    });
  },
});
