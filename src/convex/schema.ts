import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { Infer, v } from "convex/values";

export const ROLES = {
  ADMIN: "admin",
  USER: "user",
  MEMBER: "member",
} as const;

export const roleValidator = v.union(
  v.literal(ROLES.ADMIN),
  v.literal(ROLES.USER),
  v.literal(ROLES.MEMBER),
);
export type Role = Infer<typeof roleValidator>;

const schema = defineSchema(
  {
    ...authTables,

    users: defineTable({
      name: v.optional(v.string()),
      image: v.optional(v.string()),
      email: v.optional(v.string()),
      emailVerificationTime: v.optional(v.number()),
      isAnonymous: v.optional(v.boolean()),
      role: v.optional(roleValidator),
    }).index("email", ["email"]),

    chats: defineTable({
      userId: v.id("users"),
      title: v.string(),
      skill: v.optional(v.string()),
      // Live progress of the AI agent working on this chat ("plan", "build",
      // "review", "repair"). Set by the reply action, cleared when it finishes.
      stage: v.optional(v.string()),
    }).index("by_user", ["userId"]),

    messages: defineTable({
      chatId: v.id("chats"),
      userId: v.id("users"),
      role: v.string(),
      content: v.string(),
      skill: v.optional(v.string()),
      error: v.optional(v.boolean()),
      artifactId: v.optional(v.id("artifacts")),
      // Set when this reply shipped a multi-file project instead of a
      // single-file artifact.
      projectId: v.optional(v.id("projects")),
    })
      .index("by_chat", ["chatId"])
      .index("by_user", ["userId"]),

    // Skills the AI learned for a user (created via web research).
    customSkills: defineTable({
      userId: v.id("users"),
      name: v.string(),
      tagline: v.string(),
      systemPrompt: v.string(),
      sources: v.optional(v.array(v.string())),
      emoji: v.optional(v.string()),
    }).index("by_user", ["userId"]),

    // Single-file HTML tools the AI builds for the user.
    artifacts: defineTable({
      userId: v.id("users"),
      chatId: v.id("chats"),
      title: v.string(),
      description: v.optional(v.string()),
      html: v.string(),
      version: v.number(),
      parentId: v.optional(v.id("artifacts")),
      // Public share link: set only when the owner explicitly publishes the
      // artifact. `/a/<shareId>` serves the HTML to anyone with the link.
      shareId: v.optional(v.string()),
      // The test file the Builder wrote for itself, plus the result of running
      // it, so the user can read exactly what Forje verified.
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
      // Step-by-step summary of the autonomous build (plan/build/test/fix).
      report: v.optional(v.string()),
    }).index("by_chat", ["chatId"])
      .index("by_user", ["userId"])
      .index("by_share", ["shareId"]),

    // Multi-file projects: an app split into real files (index.html, app.js,
    // styles.css, tests.js) with a live backend. This is the difference
    // between a single-page mockup and software you can keep working on.
    projects: defineTable({
      userId: v.id("users"),
      chatId: v.id("chats"),
      title: v.string(),
      description: v.optional(v.string()),
      /** Stable namespace for this app's data in the appData table. */
      appKey: v.string(),
      files: v.array(
        v.object({
          path: v.string(),
          language: v.string(),
          content: v.string(),
        }),
      ),
      version: v.number(),
      parentId: v.optional(v.id("projects")),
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
      shareId: v.optional(v.string()),
    })
      .index("by_chat", ["chatId"])
      .index("by_user", ["userId"])
      .index("by_app", ["userId", "appKey"])
      .index("by_share", ["shareId"]),

    // The REAL backend for generated apps: JSON records persisted per user, so
    // data a customer enters survives reloads, devices and share links. The
    // artifact's data client talks to it through the Forje app (postMessage
    // bridge) — never fetch, so the sandbox stays offline-safe.
    appData: defineTable({
      userId: v.id("users"),
      appKey: v.string(),
      collection: v.string(),
      recordId: v.string(),
      value: v.any(),
      updatedAt: v.number(),
    })
      .index("by_collection", ["userId", "appKey", "collection"])
      .index("by_record", ["userId", "appKey", "collection", "recordId"]),

    // Client / project memory: durable facts about this user and their business
    // (brand, tone, domain, preferences) that every future build and answer
    // uses, so Forje stops asking the same questions twice.
    memories: defineTable({
      userId: v.id("users"),
      kind: v.string(),
      content: v.string(),
      source: v.optional(v.string()),
      updatedAt: v.number(),
    }).index("by_user", ["userId"]),
  },
  {
    schemaValidation: false,
  },
);

export default schema;
