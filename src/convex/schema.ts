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

/** Result of one quality test for a learned skill. */
export const skillTestValidator = v.object({
  name: v.string(),
  ok: v.boolean(),
  error: v.optional(v.string()),
  detail: v.optional(v.string()),
});

/** One tool call inside a run trace step. */
export const traceCallValidator = v.object({
  tool: v.string(),
  input: v.string(),
  output: v.string(),
  ok: v.boolean(),
  durationMs: v.number(),
});

/** One step of an acting run, shown as a timeline under the reply. */
export const traceStepValidator = v.object({
  step: v.number(),
  kind: v.union(
    v.literal("tool"),
    v.literal("parallel"),
    v.literal("final"),
    v.literal("error"),
  ),
  label: v.string(),
  detail: v.optional(v.string()),
  status: v.union(v.literal("ok"), v.literal("error")),
  startedAt: v.number(),
  durationMs: v.number(),
  calls: v.optional(v.array(traceCallValidator)),
});

/** Job states for the resumable acting runner. */
export const jobStatusValidator = v.union(
  v.literal("queued"),
  v.literal("running"),
  v.literal("done"),
  v.literal("failed"),
  v.literal("cancelled"),
);

/** One measured contrast result, drawn as a swatch in the report tab. */
export const contrastFindingValidator = v.object({
  foreground: v.string(),
  background: v.string(),
  ratio: v.number(),
  threshold: v.number(),
  large: v.boolean(),
  inherited: v.boolean(),
});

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
      // Step timeline of an acting run (tools called, inputs, results).
      trace: v.optional(v.array(traceStepValidator)),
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
      version: v.optional(v.number()),
      updatedAt: v.optional(v.number()),
      testReport: v.optional(v.array(skillTestValidator)),
    }).index("by_user", ["userId"]),

    // Earlier versions of a learned skill, kept for history and restore.
    customSkillVersions: defineTable({
      userId: v.id("users"),
      skillId: v.id("customSkills"),
      version: v.number(),
      name: v.string(),
      tagline: v.string(),
      systemPrompt: v.string(),
      emoji: v.optional(v.string()),
      sources: v.optional(v.array(v.string())),
      testReport: v.array(skillTestValidator),
      note: v.optional(v.string()),
      createdAt: v.number(),
    })
      .index("by_skill", ["skillId"])
      .index("by_user", ["userId"]),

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
      // Measured low-contrast pairs, for the visual preview in the report tab.
      contrast: v.optional(v.array(contrastFindingValidator)),
      // The model that actually answered for the shipped build: "light" for
      // the cheap model, "strong" for any other gateway model, "unknown" when
      // the provider did not name it (Gemini, direct keys). Used to tune the
      // escalation thresholds from real builds, so never guessed.
      modelTier: v.optional(v.string()),
    })
      .index("by_chat", ["chatId"])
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
      contrast: v.optional(v.array(contrastFindingValidator)),
      /** Same meaning as on artifacts: the model that answered, never a guess. */
      modelTier: v.optional(v.string()),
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

    // Custom backend functions a project defines (queries/mutations) beyond
    // the generic data client. Stored per (userId, appKey) and executed by
    // the appfunctions module on the owner's behalf.
    appFunctions: defineTable({
      userId: v.id("users"),
      appKey: v.string(),
      name: v.string(),
      kind: v.string(),
      code: v.string(),
      updatedAt: v.number(),
    })
      .index("by_app", ["userId", "appKey"])
      .index("by_name", ["userId", "appKey", "name"]),

    // Cached build plans, keyed by a normalized request hash, so similar
    // requests reuse a plan instead of regenerating it.
    planCache: defineTable({
      key: v.string(),
      plan: v.string(),
      createdAt: v.number(),
    })
      .index("by_key", ["key"])
      .index("by_createdAt", ["createdAt"]),

    // Runtime errors reported by shipped apps back to the builder.
    runtimeErrors: defineTable({
      userId: v.optional(v.id("users")),
      artifactId: v.optional(v.id("artifacts")),
      projectId: v.optional(v.id("projects")),
      shareId: v.optional(v.string()),
      appKey: v.optional(v.string()),
      message: v.string(),
      stack: v.optional(v.string()),
      url: v.optional(v.string()),
      reportedAt: v.number(),
    })
      .index("by_artifact", ["artifactId"])
      .index("by_project", ["projectId"])
      .index("by_app", ["appKey"]),

    // Uploaded assets (images etc.) for a user or project. Stored as base64
    // data URLs so generated apps can embed them offline.
    assets: defineTable({
      userId: v.id("users"),
      projectId: v.optional(v.id("projects")),
      appKey: v.optional(v.string()),
      name: v.string(),
      contentType: v.string(),
      size: v.number(),
      // base64 data URL (data:<mime>;base64,...) so it can be embedded offline.
      dataUrl: v.string(),
      createdAt: v.number(),
    })
      .index("by_user", ["userId"])
      .index("by_project", ["projectId"]),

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

    // Files saved by the acting agent (separate from memories so file data
    // does not leak into memory searches or the memory brief).
    files: defineTable({
      userId: v.id("users"),
      path: v.string(),
      content: v.string(),
      updatedAt: v.number(),
    }).index("by_user", ["userId"]).index("by_user_path", ["userId", "path"]),

    // Recurring routines. A Convex scheduled function calls `schedules.fire`
    // at nextRunAt; fire queues a job and schedules the next run.
    schedules: defineTable({
      userId: v.id("users"),
      chatId: v.id("chats"),
      name: v.string(),
      description: v.string(),
      prompt: v.string(),
      intervalMs: v.number(),
      enabled: v.boolean(),
      nextRunAt: v.number(),
      lastRunAt: v.optional(v.number()),
      scheduledId: v.optional(v.id("_scheduled_functions")),
      createdAt: v.number(),
    })
      .index("by_user", ["userId"])
      .index("by_user_name", ["userId", "name"])
      .index("by_enabled", ["enabled"]),

    // Resumable acting jobs. Each job keeps its progress after every slice, so
    // a later scheduled run can continue from the first unfinished step.
    jobs: defineTable({
      userId: v.id("users"),
      chatId: v.id("chats"),
      scheduleId: v.optional(v.id("schedules")),
      goal: v.string(),
      status: jobStatusValidator,
      step: v.number(),
      maxSteps: v.number(),
      callsUsed: v.number(),
      observations: v.array(v.string()),
      trace: v.array(traceStepValidator),
      result: v.optional(v.string()),
      error: v.optional(v.string()),
      createdAt: v.number(),
      updatedAt: v.number(),
    })
      .index("by_user", ["userId"])
      .index("by_status", ["status"])
      .index("by_chat", ["chatId"]),
  },
  {
    schemaValidation: false,
  },
);

export default schema;
