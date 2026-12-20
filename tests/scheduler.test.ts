import { describe, expect, test } from "bun:test";
import { convexTest, type TestConvexForDataModel } from "convex-test";
import type { DataModel } from "../src/convex/_generated/dataModel";
import { api, internal } from "../src/convex/_generated/api";
import schema from "../src/convex/schema";

type TestConvex = TestConvexForDataModel<DataModel>;

const modules: Record<string, () => Promise<unknown>> = {};
const appGlob = new Bun.Glob("**/*.ts");
for (const rel of appGlob.scanSync({ cwd: "src/convex", onlyFiles: true })) {
  modules[`../src/convex/${rel}`] = () => import(`../src/convex/${rel}`);
}

async function setup() {
  const t: TestConvex = convexTest(schema, modules);
  const userId = await t.run(async (ctx) => await ctx.db.insert("users", { name: "Alice" }));
  const asUser = t.withIdentity({ subject: userId });
  const chatId = await asUser.mutation(api.chats.create, { title: "New chat" });
  return { t, userId, asUser, chatId };
}

describe("scheduler", () => {
  test("creates a routine with a real Convex scheduled timer", async () => {
    const { t, asUser, chatId } = await setup();
    const created = await asUser.mutation(api.schedules.create, {
      chatId,
      name: "daily-report",
      description: "summarize sales",
      prompt: "summarize sales",
      intervalMs: 86_400_000,
    });
    expect(created.name).toBe("daily-report");
    expect(created.nextRunAt).toBeGreaterThan(Date.now());

    const rows = await asUser.query(api.schedules.list, {});
    expect(rows.length).toBe(1);
    expect(rows[0]!.intervalMs).toBe(86_400_000);
    expect(rows[0]!.enabled).toBe(true);
    expect(rows[0]!.scheduledId).toBeDefined();

    const timers = await t.run(async (ctx) => {
      return await ctx.db.system.query("_scheduled_functions").collect();
    });
    expect(timers.length).toBe(1);
    expect(timers[0]!.state.kind).toBe("pending");
  });

  test("fire queues a resumable job and schedules the next run", async () => {
    const { t, asUser, chatId } = await setup();
    const created = await asUser.mutation(api.schedules.create, {
      chatId,
      name: "hourly-check",
      description: "check the news",
      prompt: "check the news",
      intervalMs: 3_600_000,
    });
    const first = await t.mutation(internal.schedules.fire, {
      scheduleId: created.scheduleId,
    });
    expect(first).not.toBeNull();
    expect(first!.nextRunAt).toBeGreaterThan(created.nextRunAt);

    const jobs = await t.run(async (ctx) => await ctx.db.query("jobs").collect());
    expect(jobs.length).toBe(1);
    expect(jobs[0]!.status).toBe("queued");
    expect(jobs[0]!.goal).toBe("check the news");
    expect(jobs[0]!.step).toBe(0);

    const schedule = (await asUser.query(api.schedules.list, {}))[0]!;
    expect(schedule.lastRunAt).toBeDefined();
    expect(schedule.scheduledId).toBeDefined();
  });

  test("a disabled routine does not fire", async () => {
    const { t, asUser, chatId } = await setup();
    const created = await asUser.mutation(api.schedules.create, {
      chatId,
      name: "paused",
      description: "do nothing",
      prompt: "do nothing",
      intervalMs: 86_400_000,
    });
    await asUser.mutation(api.schedules.setEnabled, {
      scheduleId: created.scheduleId,
      enabled: false,
    });
    const fired = await t.mutation(internal.schedules.fire, {
      scheduleId: created.scheduleId,
    });
    expect(fired).toBeNull();
    const jobs = await t.run(async (ctx) => await ctx.db.query("jobs").collect());
    expect(jobs.length).toBe(0);
  });

  test("job progress is saved and finish posts the reply once with a trace", async () => {
    const { t, asUser, chatId } = await setup();
    const created = await asUser.mutation(api.schedules.create, {
      chatId,
      name: "report",
      description: "make a report",
      prompt: "make a report",
      intervalMs: 86_400_000,
    });
    const fired = await t.mutation(internal.schedules.fire, {
      scheduleId: created.scheduleId,
    });
    const jobId = fired!.jobId;

    const trace = [
      {
        step: 1,
        kind: "parallel" as const,
        label: "Parallel: web_search + web_search",
        status: "ok" as const,
        startedAt: Date.now(),
        durationMs: 120,
        calls: [
          {
            tool: "web_search",
            input: "sales",
            output: "results",
            ok: true,
            durationMs: 100,
          },
        ],
      },
    ];
    await t.mutation(internal.jobs.saveProgress, {
      jobId,
      step: 1,
      callsUsed: 1,
      observations: ["Step 1 web_search(sales) -> results"],
      trace,
    });
    let job = await t.run(async (ctx) => await ctx.db.get(jobId));
    expect(job!.status).toBe("running");
    expect(job!.step).toBe(1);
    expect(job!.trace.length).toBe(1);

    await t.mutation(internal.jobs.finishJob, {
      jobId,
      status: "done",
      result: "Report ready",
      step: 2,
      callsUsed: 2,
      observations: ["done"],
      trace,
    });
    // A second finish must not duplicate the message.
    await t.mutation(internal.jobs.finishJob, {
      jobId,
      status: "done",
      result: "Report ready",
      step: 2,
      callsUsed: 2,
      observations: ["done"],
      trace,
    });

    job = await t.run(async (ctx) => await ctx.db.get(jobId));
    expect(job!.status).toBe("done");
    expect(job!.result).toBe("Report ready");

    const messages = await asUser.query(api.chats.listMessages, { chatId });
    const replies = messages.filter((m) => m.role === "assistant");
    expect(replies.length).toBe(1);
    expect(replies[0]!.content).toBe("Report ready");
    expect(replies[0]!.trace?.length).toBe(1);

    const chat = await asUser.query(api.chats.get, { chatId });
    expect(chat!.title).toBe("make a report");
  });

  test("removing a routine deletes it and cancels its timer", async () => {
    const { t, asUser, chatId } = await setup();
    const created = await asUser.mutation(api.schedules.create, {
      chatId,
      name: "temp",
      description: "temp",
      prompt: "temp",
      intervalMs: 86_400_000,
    });
    const removed = await asUser.mutation(api.schedules.remove, {
      scheduleId: created.scheduleId,
    });
    expect(removed.deleted).toBe(true);
    expect((await asUser.query(api.schedules.list, {})).length).toBe(0);
    const timers = await t.run(async (ctx) => {
      return await ctx.db.system.query("_scheduled_functions").collect();
    });
    expect(timers.every((timer) => timer.state.kind === "canceled")).toBe(true);
  });
});
