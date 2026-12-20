/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { convexTest } from "convex-test";
import schema from "../src/convex/schema";
import { api } from "../src/convex/_generated/api";

const modules: Record<string, () => Promise<unknown>> = {};
const glob = new Bun.Glob("**/*.ts");
for (const rel of glob.scanSync({ cwd: "src/convex", onlyFiles: true })) {
  modules[`../src/convex/${rel}`] = () => import(`../src/convex/${rel}`);
}

try {
  const envContent = readFileSync(".env.local", "utf8");
  const match = envContent.match(/FREEAI_API_KEY='([^']+)'/);
  if (match) process.env.FREEAI_API_KEY = match[1];
} catch {
  // ignore
}

const hasKey = !!process.env.FREEAI_API_KEY;

describe("approved tool runs once", () => {
  const run = hasKey ? test : test.skip;
  run("an approved medium-risk tool executes exactly once on resume", async () => {
    const t = convexTest(schema, modules);
    const asUser = t.withIdentity({ name: "test-user", email: "test@example.com" });

    const chatId = await asUser.mutation(api.chats.create, { title: "test" });
    await asUser.mutation(api.chats.appendUserMessage, {
      chatId,
      content: "hello",
    });

    const approvedTool = "memory_save";
    const approvedInput = "preference: approved-once-test";

    const resume = (await asUser.action(api.ai.resumeActing, {
      chatId,
      approved: true,
      tool: approvedTool,
      input: approvedInput,
      step: 0,
      callsUsed: 0,
      observations: [],
      trace: [],
    })) as any;

    expect(resume).toBeDefined();
    expect(resume?.ok).toBe(true);

    const trace = (resume?.trace ?? []) as any[];
    let totalActual = 0;
    let skippedDuplicates = 0;
    for (const s of trace) {
      for (const c of s?.calls ?? []) {
        if (c?.tool === approvedTool && c?.input === approvedInput) {
          if (String(c?.output ?? "").includes("already ran this exact call")) {
            skippedDuplicates += 1;
          } else {
            totalActual += 1;
          }
        }
      }
    }

    // The approved tool runs exactly once: the pause-resume execution.
    expect(totalActual).toBe(1);
  }, 220_000);
});