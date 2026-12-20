"use node";

import { action } from "./_generated/server";
import { v } from "convex/values";
import { runSandboxedCode } from "../lib/codeSandbox";

export const run = action({
  args: {
    code: v.string(),
    language: v.optional(v.string()),
    timeoutMs: v.optional(v.number()),
    stdin: v.optional(v.string()),
  },
  handler: async (_ctx, args) => {
    const res = await runSandboxedCode({
      code: args.code,
      language: (args.language as "javascript" | "python" | "typescript" | undefined) ?? "javascript",
      timeoutMs: args.timeoutMs,
      stdin: args.stdin,
    });
    return res;
  },
});
