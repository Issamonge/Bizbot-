import { describe, expect, test } from "bun:test";
import {
  extractMemories,
  formatMemory,
  mergeMemories,
  MEMORY_LIMIT,
  MEMORY_BUILD_NOTE,
  normalizeMemory,
} from "../src/lib/memory";

function kinds(text: string): string[] {
  return extractMemories(text).map((f) => `${f.kind}|${f.content}`);
}

describe("extractMemories", () => {
  test("remembers who the user is and what their business is", () => {
    const facts = extractMemories(
      "Hi, my name is Sam and my business is Bloom Bakery in Manchester.",
    );
    const joined = facts.map((f) => `${f.kind}|${f.content}`).join(" ~ ");
    expect(joined).toMatch(/identity\|Sam/);
    expect(joined).toMatch(/business\|Bloom Bakery in Manchester/);
  });

  test("remembers the user's role, clients, brand and preferences", () => {
    const facts = kinds(
      "I'm a freelance photographer. My clients are wedding couples in the UK. Our brand should feel warm and premium. Always use British English.",
    );
    expect(facts.some((f) => f.startsWith("business|"))).toBe(true);
    expect(facts.some((f) => f.startsWith("client|wedding couples in the UK"))).toBe(
      true,
    );
    expect(facts.some((f) => f.startsWith("brand|warm and premium"))).toBe(true);
    expect(
      facts.some((f) => f.toLowerCase().includes("british english")),
    ).toBe(true);
  });

  test("remembers a contact email", () => {
    expect(kinds("Reach me at sam@bloombakery.co.uk")).toContain(
      "business|Contact email: sam@bloombakery.co.uk",
    );
  });

  test("extracts nothing from ordinary requests", () => {
    expect(extractMemories("Build me a tip calculator for my restaurant")).toEqual(
      [],
    );
    expect(extractMemories("")).toEqual([]);
  });

  test("keeps each fact once even when it is repeated", () => {
    const facts = extractMemories("My business is Bloom Bakery. My business is Bloom Bakery.");
    expect(facts).toHaveLength(1);
  });
});

describe("normalizeMemory", () => {
  test("collapses articles, punctuation and case", () => {
    expect(normalizeMemory("The Bloom Bakery!")).toBe("bloom bakery");
    expect(normalizeMemory("my clients")).toBe("clients");
  });
});

describe("mergeMemories", () => {
  test("skips a fact that is already known", () => {
    const existing = [{ kind: "business", content: "Bloom Bakery" }];
    const merged = mergeMemories(existing, [
      { kind: "business", content: "bloom bakery" },
      { kind: "identity", content: "Sam" },
    ]);
    expect(merged.add.map((f) => f.content)).toEqual(["Sam"]);
    expect(merged.kept).toHaveLength(1);
  });

  test("treats a longer restatement as the same fact", () => {
    const existing = [{ kind: "preference", content: "dark mode" }];
    const merged = mergeMemories(existing, [
      { kind: "preference", content: "dark mode for every app" },
    ]);
    expect(merged.add).toEqual([]);
  });

  test("drops the oldest facts once the cap is reached", () => {
    const existing = Array.from({ length: MEMORY_LIMIT }, (_, i) => ({
      kind: "preference",
      content: `old fact number ${i}`,
    }));
    const merged = mergeMemories(existing, [
      { kind: "identity", content: "Sam" },
    ]);
    expect(merged.kept).toHaveLength(MEMORY_LIMIT - 1);
    expect(merged.kept[0]!.content).toBe("old fact number 1");
  });
});

describe("formatMemory", () => {
  test("renders one line per kind", () => {
    const brief = formatMemory([
      { kind: "identity", content: "Sam" },
      { kind: "business", content: "Bloom Bakery" },
      { kind: "preference", content: "dark mode" },
      { kind: "preference", content: "British English" },
    ]);
    expect(brief).toContain("Name: Sam");
    expect(brief).toContain("Business: Bloom Bakery");
    expect(brief).toContain("Preferences: dark mode; British English");
    expect(brief).toContain("never say");
  });

  test("is empty when nothing is remembered", () => {
    expect(formatMemory([])).toBe("");
    expect(formatMemory([{ kind: "unknown", content: "x" }])).toBe("");
  });

  test("the build note tells the builder to use the remembered brand", () => {
    expect(MEMORY_BUILD_NOTE).toMatch(/real name, brand, colours/);
  });
});