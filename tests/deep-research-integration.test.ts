import { describe, expect, test } from "bun:test";
import schema from "../src/convex/schema";
import { api } from "../src/convex/_generated/api";
import { convexTest } from "convex-test";
import { readFileSync } from "node:fs";

try {
  const envContent = readFileSync(".env.local", "utf8");
  const match = envContent.match(/FREEAI_API_KEY='([^']+)'/);
  if (match) process.env.FREEAI_API_KEY = match[1];
} catch {
  // ignore missing file
}

const hasKey = !!process.env.FREEAI_API_KEY;

const modules: Record<string, () => Promise<unknown>> = {};
const glob = new Bun.Glob("**/*.ts");
for (const rel of glob.scanSync({ cwd: "src/convex", onlyFiles: true })) {
  modules[`../src/convex/${rel}`] = () => import(`../src/convex/${rel}`);
}

describe("deep research integration", () => {
  const run = hasKey ? test : test.skip;
  run("deep research on AI agents produces answer with citations and research notes", async () => {
    const t = convexTest(schema, modules);
    const asUser = t.withIdentity({ name: "test-user", email: "test@example.com" });

    const chatId = await asUser.mutation(api.chats.create, { title: "test deep research" });
    await asUser.mutation(api.chats.appendUserMessage, {
      chatId,
      content: "deep research on AI agents",
    });

    await asUser.action(api.ai.reply, { chatId });

    const messages = await asUser.query(api.chats.listMessages, { chatId });
    expect(messages.length).toBeGreaterThan(1);
    const assistant = messages.filter((m: { role: string }) => m.role === "assistant").pop();
    expect(assistant).toBeDefined();
    // Answer should include a research notes section with source citations
    expect(assistant.content).toContain("Research notes");
    expect(/\[\d+\]/.test(assistant.content)).toBe(true);
  }, 60_000);
});
