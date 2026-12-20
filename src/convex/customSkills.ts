import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { testSkillSpec, type SkillSpec } from "../lib/skillTests";

function specOf(skill: {
  name: string;
  tagline: string;
  systemPrompt: string;
  emoji?: string;
  sources?: string[];
}): SkillSpec {
  return {
    name: skill.name,
    tagline: skill.tagline,
    systemPrompt: skill.systemPrompt,
    emoji: skill.emoji,
    sources: skill.sources,
  };
}

/** Save the current state of a skill as one version row (no duplicates). */
async function archiveVersion(
  ctx: MutationCtx,
  userId: Id<"users">,
  skill: Doc<"customSkills">,
  note?: string,
): Promise<void> {
  const version = skill.version ?? 1;
  const existing = await ctx.db
    .query("customSkillVersions")
    .withIndex("by_skill", (q) => q.eq("skillId", skill._id))
    .collect();
  if (existing.some((row) => row.version === version)) return;
  const report = testSkillSpec(specOf(skill));
  await ctx.db.insert("customSkillVersions", {
    userId,
    skillId: skill._id,
    version,
    name: skill.name,
    tagline: skill.tagline,
    systemPrompt: skill.systemPrompt,
    emoji: skill.emoji,
    sources: skill.sources,
    testReport: report.results,
    note,
    createdAt: Date.now(),
  });
}

/** List the signed-in user's learned (custom) skills. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];

    return await ctx.db
      .query("customSkills")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .take(200);
  },
});

/** Read one learned skill owned by the signed-in user. */
export const get = query({
  args: { id: v.id("customSkills") },
  handler: async (ctx, { id }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const skill = await ctx.db.get(id);
    if (!skill || skill.userId !== userId) return null;
    return skill;
  },
});

/** Version history for one learned skill, newest first. */
export const versions = query({
  args: { skillId: v.id("customSkills") },
  handler: async (ctx, { skillId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    const skill = await ctx.db.get(skillId);
    if (!skill || skill.userId !== userId) return [];
    const rows = await ctx.db
      .query("customSkillVersions")
      .withIndex("by_skill", (q) => q.eq("skillId", skillId))
      .collect();
    return rows.sort((a, b) => b.version - a.version).slice(0, 50);
  },
});

/** Create a learned skill (called by the AI action after web research). */
export const create = mutation({
  args: {
    name: v.string(),
    tagline: v.string(),
    systemPrompt: v.string(),
    emoji: v.optional(v.string()),
    sources: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { name, tagline, systemPrompt, emoji, sources }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    const spec = specOf({ name, tagline, systemPrompt, emoji, sources });
    const report = testSkillSpec(spec);
    if (!report.passed) throw new Error(`Skill tests failed: ${report.summary}`);

    // Avoid duplicates: reuse an existing skill with the same lowercase name.
    const existing = await ctx.db
      .query("customSkills")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const match = existing.find(
      (s) => s.name.trim().toLowerCase() === name.trim().toLowerCase(),
    );
    if (match) {
      await archiveVersion(ctx, userId, match, "replaced by new research");
      const nextVersion = (match.version ?? 1) + 1;
      await ctx.db.patch(match._id, {
        tagline,
        systemPrompt,
        emoji,
        sources,
        version: nextVersion,
        updatedAt: Date.now(),
        testReport: report.results,
      });
      await ctx.db.insert("customSkillVersions", {
        userId,
        skillId: match._id,
        version: nextVersion,
        name,
        tagline,
        systemPrompt,
        emoji,
        sources,
        testReport: report.results,
        note: "updated from new research",
        createdAt: Date.now(),
      });
      return match._id;
    }

    const id = await ctx.db.insert("customSkills", {
      userId,
      name,
      tagline,
      systemPrompt,
      emoji,
      sources,
      version: 1,
      updatedAt: Date.now(),
      testReport: report.results,
    });
    await ctx.db.insert("customSkillVersions", {
      userId,
      skillId: id,
      version: 1,
      name,
      tagline,
      systemPrompt,
      emoji,
      sources,
      testReport: report.results,
      note: "created",
      createdAt: Date.now(),
    });
    return id;
  },
});

/** Save a tested improvement as the next version of a learned skill. */
export const saveImprovement = mutation({
  args: {
    id: v.id("customSkills"),
    name: v.string(),
    tagline: v.string(),
    systemPrompt: v.string(),
    emoji: v.optional(v.string()),
    note: v.optional(v.string()),
  },
  handler: async (ctx, { id, name, tagline, systemPrompt, emoji, note }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    const skill = await ctx.db.get(id);
    if (!skill || skill.userId !== userId) throw new Error("Skill not found");

    const previous = specOf(skill);
    const next = specOf({
      name,
      tagline,
      systemPrompt,
      emoji: emoji ?? skill.emoji,
      sources: skill.sources,
    });
    const report = testSkillSpec(next, previous);
    if (!report.passed) throw new Error(`Skill tests failed: ${report.summary}`);

    await archiveVersion(ctx, userId, skill, "previous version");
    const nextVersion = (skill.version ?? 1) + 1;
    await ctx.db.patch(id, {
      name: next.name,
      tagline: next.tagline,
      systemPrompt: next.systemPrompt,
      emoji: next.emoji,
      version: nextVersion,
      updatedAt: Date.now(),
      testReport: report.results,
    });
    await ctx.db.insert("customSkillVersions", {
      userId,
      skillId: id,
      version: nextVersion,
      name: next.name,
      tagline: next.tagline,
      systemPrompt: next.systemPrompt,
      emoji: next.emoji,
      sources: skill.sources,
      testReport: report.results,
      note: note?.slice(0, 200) ?? "improved",
      createdAt: Date.now(),
    });
    return { version: nextVersion, report };
  },
});

/** Delete a learned skill and its version history. */
export const remove = mutation({
  args: { id: v.id("customSkills") },
  handler: async (ctx, { id }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not signed in");

    const skill = await ctx.db.get(id);
    if (!skill || skill.userId !== userId) throw new Error("Skill not found");

    const history = await ctx.db
      .query("customSkillVersions")
      .withIndex("by_skill", (q) => q.eq("skillId", id))
      .collect();
    for (const row of history) await ctx.db.delete(row._id);
    await ctx.db.delete(id);
  },
});
