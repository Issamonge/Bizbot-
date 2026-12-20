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
  run("fetch a url pauses then runs once on approval", async () => {
    const t = convexTest(schema, modules);
    const asUser = t.withIdentity({ name: "test-user", email: "test@example.com" });

    const chatId = await asUser.mutation(api.chats.create, { title: "test" });
    await asUser.mutation(api.chats.appendUserMessage, {
      chatId,
      content: "automate: fetch https://example.com and tell me the page title",
    });

    const result = (await asUser.action(api.ai.reply, { chatId })) as any;
    expect(result).toBeDefined();

    expect(result?.pendingApproval).toBeDefined();
    if (!result?.pendingApproval) return;

    const resume = (await asUser.action(api.ai.resumeActing, {
      chatId,
      approved: true,
      tool: result.pendingApproval.tool,
      input: result.pendingApproval.input,
      step: result.resumeState.step,
      callsUsed: result.resumeState.callsUsed,
      observations: result.resumeState.observations,
      trace: result.resumeState.trace,
    })) as any;

    const trace = (resume?.trace ?? result.resumeState.trace) as any[];
    const approvedTool = result.pendingApproval.tool;
    // Count actual tool executions of the approved tool across all trace steps.
    let executions = 0;
    let skippedDuplicates = 0;
    for (const s of trace) {
      for (const c of s?.calls ?? []) {
        if (c?.tool === approvedTool) {
          executions += 1;
          if (String(c?.output ?? "").includes("already ran this exact call")) {
            skippedDuplicates += 1;
          }
        }
      }
    }
    // The approved tool must have run exactly once.
    expect(executions).toBe(1);
    // No duplicate re-run should have been attempted.
    expect(skippedDuplicates).toBe(0);
  }, 220_000);
});