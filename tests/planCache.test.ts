import { describe, expect, test } from "bun:test";
import { hashPlanKey, normalizePlanKey } from "../src/lib/planCache";

describe("normalizePlanKey", () => {
  test("normalizes whitespace and case", () => {
    expect(normalizePlanKey("  Hello   World ", false, null)).toBe("a:hello world:");
  });
  test("marks project builds with p prefix", () => {
    expect(normalizePlanKey("spec", true, "g")).toBe("p:spec:g");
  });
  test("truncates guidance to 200 chars", () => {
    const long = "a".repeat(300);
    expect(normalizePlanKey("s", false, long).split(":")[2].length).toBe(200);
  });
});

describe("hashPlanKey", () => {
  test("is deterministic", () => {
    expect(hashPlanKey("abc")).toBe(hashPlanKey("abc"));
  });
  test("differs for different input", () => {
    expect(hashPlanKey("abc")).not.toBe(hashPlanKey("abd"));
  });
});