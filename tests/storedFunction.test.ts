import { describe, expect, test } from "bun:test";
import {
  compileStoredFunction,
  MAX_FUNCTION_CODE,
  runStoredFunction,
} from "../src/lib/storedFunction";

describe("compileStoredFunction", () => {
  test("compiles a body that uses return and await", () => {
    const fn = compileStoredFunction("const x = await Promise.resolve(args.n); return x + 1;");
    expect(typeof fn).toBe("function");
  });

  test("rejects an empty body", () => {
    expect(() => compileStoredFunction("   ")).toThrow(/empty/i);
  });

  test("rejects a body that does not parse", () => {
    expect(() => compileStoredFunction("return {;")).toThrow(/does not parse/i);
  });

  test("rejects code larger than the limit", () => {
    const big = "x".repeat(MAX_FUNCTION_CODE + 1);
    expect(() => compileStoredFunction(big)).toThrow(/too large/i);
  });

  test("rejects non-string input", () => {
    expect(() => compileStoredFunction(42 as unknown as string)).toThrow(/string/i);
  });
});

describe("runStoredFunction", () => {
  test("runs the body and returns its value", async () => {
    const ctx = { list: async () => [{ id: "1", v: 2 }] };
    const result = await runStoredFunction(
      "const rows = await ctx.list(); return rows[0].v * 3;",
      ctx,
      {},
    );
    expect(result).toBe(6);
  });

  test("passes args through", async () => {
    const result = await runStoredFunction("return args.a + args.b;", {}, { a: 2, b: 3 });
    expect(result).toBe(5);
  });

  test("defaults missing args to an empty object", async () => {
    const result = await runStoredFunction("return Object.keys(args).length;", {}, undefined);
    expect(result).toBe(0);
  });

  test("turns undefined into null", async () => {
    const result = await runStoredFunction("return;", {}, {});
    expect(result).toBeNull();
  });

  test("converts a runtime throw into a readable error", async () => {
    await expect(runStoredFunction("throw new Error('boom');", {}, {})).rejects.toThrow(
      /Function failed: boom/,
    );
  });

  test("converts a syntax failure reported at run time", async () => {
    // compileStoredFunction is called inside runStoredFunction, so a bad body
    // surfaces as a parse error.
    await expect(runStoredFunction("return {;", {}, {})).rejects.toThrow(/does not parse/i);
  });
});