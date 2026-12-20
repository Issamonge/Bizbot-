import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { action, mutation, query } from "./_generated/server";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { contrastFindingValidator } from "./schema";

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
      _id: project._id,
      title: project.title,
      description: project.description ?? null,
      version: project.version,
      appKey: project.appKey,
      files: project.files,
      shareId: project.shareId,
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
    contrast: v.optional(v.array(contrastFindingValidator)),
    modelTier: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const chat = await ctx.db.get(args.chatId);
    if (!chat || chat.userId !== userId) throw new Error("Chat not found");
    if (!args.files.length)
      throw new Error("A project needs at least one file");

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
      contrast: args.contrast,
      modelTier: args.modelTier,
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

/** List every version of one app (same chat + appKey), newest first. */
export const listVersions = query({
  args: { chatId: v.id("chats"), appKey: v.string() },
  handler: async (ctx, { chatId, appKey }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    const chat = await ctx.db.get(chatId);
    if (!chat || chat.userId !== userId) return [];
    const rows = await ctx.db
      .query("projects")
      .withIndex("by_chat", (q) => q.eq("chatId", chatId))
      .order("desc")
      .take(50);
    return rows.filter((p) => p.appKey === appKey);
  },
});

/** Revert a project in place to an older version's files (bumps version). */
export const restoreVersion = mutation({
  args: { projectId: v.id("projects"), sourceProjectId: v.id("projects") },
  handler: async (ctx, { projectId, sourceProjectId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");
    const project = await ctx.db.get(projectId);
    const source = await ctx.db.get(sourceProjectId);
    if (!project || project.userId !== userId)
      throw new Error("Project not found");
    if (!source || source.userId !== userId)
      throw new Error("Source not found");
    if (source.appKey !== project.appKey) throw new Error("Different app");
    await ctx.db.patch(projectId, {
      title: source.title,
      description: source.description,
      files: source.files,
      testReport: source.testReport,
      report: source.report,
      contrast: source.contrast,
      modelTier: source.modelTier,
      version: project.version + 1,
      parentId: sourceProjectId,
    });
    return project.version + 1;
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
/** Languages we know how to import, keyed by file extension. */
const IMPORT_LANGUAGES: Record<string, string> = {
  html: "html",
  htm: "html",
  css: "css",
  js: "javascript",
  ts: "typescript",
  json: "json",
  md: "markdown",
  txt: "text",
};

/** Import a public GitHub repository as a new project. */
export const importFromGithub = action({
  args: { chatId: v.id("chats"), repoUrl: v.string() },
  handler: async (ctx, { chatId, repoUrl }): Promise<Id<"projects">> => {
    const m = repoUrl.match(/github\.com\/([^/]+)\/([^/\s?#]+)/i);
    if (!m) throw new Error("Not a GitHub URL");
    const owner = m[1];
    const repo = m[2].replace(/\.git$/, "");
    const repoRes = await fetch(
      `https://api.github.com/repos/${owner}/${repo}`,
    );
    if (!repoRes.ok) throw new Error("Repo not found");
    const repoJson = (await repoRes.json()) as { default_branch: string };
    const branch = repoJson.default_branch || "main";
    const treeRes = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/git/trees/${branch}?recursive=1`,
    );
    if (!treeRes.ok) throw new Error("Could not read repo tree");
    const treeJson = (await treeRes.json()) as {
      tree: Array<{ path: string; type: string; size?: number; url?: string }>;
    };
    const files: Array<{ path: string; language: string; content: string }> =
      [];
    for (const entry of treeJson.tree) {
      if (entry.type !== "blob") continue;
      if ((entry.size ?? 0) > 200_000) continue;
      const ext = entry.path.split(".").pop()?.toLowerCase() ?? "";
      const language = IMPORT_LANGUAGES[ext];
      if (!language) continue;
      const rawRes = await fetch(
        `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${entry.path}`,
      );
      if (!rawRes.ok) continue;
      const content = await rawRes.text();
      files.push({ path: entry.path, language, content });
      if (files.length >= 40) break;
    }
    if (!files.length) throw new Error("No importable files");
    const projectId = await ctx.runMutation(api.projects.create, {
      chatId,
      title: repo,
      description: `Imported from ${owner}/${repo}`,
      appKey: `${repo.slice(0, 10)}-${Math.random().toString(36).slice(2, 6)}`,
      files,
    });
    return projectId;
  },
});
