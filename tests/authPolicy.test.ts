import { describe, expect, test } from "bun:test";
import {
  isValidEmail,
  normalizeEmail,
  validatePassword,
} from "../src/lib/passwordPolicy";

describe("password policy", () => {
  test("accepts a strong password", () => {
    expect(validatePassword("Coffee123")).toBeNull();
    expect(validatePassword("a1b2c3d4")).toBeNull();
  });

  test("rejects short passwords", () => {
    expect(validatePassword("Ab1")).toContain("at least 8");
    expect(validatePassword("")).toContain("at least 8");
  });

  test("requires a letter and a number", () => {
    expect(validatePassword("abcdefgh")).toContain("letter and one number");
    expect(validatePassword("12345678")).toContain("letter and one number");
  });

  test("rejects very long passwords", () => {
    expect(validatePassword("a1".repeat(100))).toContain("128");
  });
});

describe("email normalization", () => {
  test("trims and lowercases the email", () => {
    expect(normalizeEmail("  User@Gmail.COM ")).toBe("user@gmail.com");
  });

  test("checks a valid email shape", () => {
    expect(isValidEmail("user@gmail.com")).toBe(true);
    expect(isValidEmail("  user@gmail.com ")).toBe(true);
    expect(isValidEmail("not-an-email")).toBe(false);
    expect(isValidEmail("user@")).toBe(false);
    expect(isValidEmail("")).toBe(false);
  });
});
