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

// Load API key from .env.local if present.
try {
  const envContent = readFileSync(".env.local", "utf8");
  const match = envContent.match(/FREEAI_API_KEY='([^']+)'/);
  if (match) process.env.FREEAI_API_KEY = match[1];
} catch {
  // ignore missing file
}

const hasKey = !!process.env.FREEAI_API_KEY;

describe("runActingLoop integration", () => {
  const run = hasKey ? test : test.skip;
  run("automate: search the web for forje and summarize", async () => {
    const t = convexTest(schema, modules);
    const asUser = t.withIdentity({ name: "test-user", email: "test@example.com" });

    const chatId = await asUser.mutation(api.chats.create, { title: "test" });
    await asUser.mutation(api.chats.appendUserMessage, {
      chatId,
      content: "automate: search the web for forje and summarize",
    });

    const result = await asUser.action(api.ai.reply, { chatId });

    const messages = await asUser.query(api.chats.listMessages, { chatId });
    expect(messages.length).toBeGreaterThan(1);
    expect(result).toBeDefined();
  }, 220_000);
});