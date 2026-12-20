import { describe, expect, test } from "bun:test";
import { parseProjectFunctions } from "../src/lib/projectFiles";

describe("parseProjectFunctions", () => {
  test("returns nothing for empty or non-string input", () => {
    expect(parseProjectFunctions("")).toEqual([]);
  });

  test("parses a single function", () => {
    const src = [
      "// @function double query",
      "async function double(ctx, args) {",
      "  return args.n * 2;",
      "}",
    ].join("\n");
    const fns = parseProjectFunctions(src);
    expect(fns).toHaveLength(1);
    expect(fns[0]).toEqual({ name: "double", kind: "query", code: "return args.n * 2;" });
  });

  test("parses several functions", () => {
    const src = [
      "// @function a query",
      "async function a(ctx, args) { return 1; }",
      "// @function b mutation",
      "async function b(ctx, args) { return 2; }",
    ].join("\n");
    const fns = parseProjectFunctions(src);
    expect(fns.map((f) => f.name)).toEqual(["a", "b"]);
    expect(fns[1].kind).toBe("mutation");
  });

  test("does not truncate when a body contains braces in strings", () => {
    const src = [
      "// @function echo query",
      "async function echo(ctx, args) {",
      '  const s = "a}b";',
      "  return s;",
      "}",
    ].join("\n");
    const fns = parseProjectFunctions(src);
    expect(fns).toHaveLength(1);
    expect(fns[0].code).toContain('const s = "a}b";');
    expect(fns[0].code).toContain("return s;");
  });

  test("skips a function with no closing brace", () => {
    const src = [
      "// @function broken query",
      "async function broken(ctx, args) {",
      "  return 1;",
    ].join("\n");
    expect(parseProjectFunctions(src)).toEqual([]);
  });

  test("ignores duplicate markers for the same name", () => {
    const src = [
      "// @function a query",
      "async function a(ctx, args) { return 1; }",
      "// @function a mutation",
      "async function a(ctx, args) { return 2; }",
    ].join("\n");
    const fns = parseProjectFunctions(src);
    expect(fns).toHaveLength(1);
    expect(fns[0].code).toBe("return 1;");
  });
});