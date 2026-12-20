/**
 * A saved build, replayed: /tmp/hab1.html was a habit tracker the builder
 * shipped with 2 of its 6 self-written tests passing. All four failures were
 * gaps in the hand-made DOM (`firstElementChild.querySelector`), not defects
 * of the app. This test pins the fix: the same app and the same tests run on
 * the real DOM, and all six now pass.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runArtifactTests } from "../src/lib/artifactTests";
import { setRealDomEnabled } from "../src/lib/runtimeSmoke";

const fixtures = join(import.meta.dir, "fixtures");
const html = readFileSync(join(fixtures, "habitTracker.html"), "utf8");
const tests = readFileSync(join(fixtures, "habitTrackerTests.js"), "utf8");

const DOM_DRIVEN = [
  "user can add a new habit with name and weekly goal via form",
  "clicking a day toggle updates its state and progress",
  "user can delete any habit",
];

describe("saved habit-tracker build (real DOM)", () => {
  test("all six saved habit-tracker tests pass", async () => {
    const run = await runArtifactTests(html, tests);
    expect(run.ran).toBe(true);
    expect(run.cases.length).toBe(6);
    for (const name of DOM_DRIVEN) {
      const c = run.cases.find((x) => x.name === name);
      expect(c?.ok).toBe(true);
    }
    expect(run.failed).toBe(0);
    expect(run.passed).toBe(6);
  });

  test("the app boots and renders its seeded habits", async () => {
    const run = await runArtifactTests(html, tests);
    const seeded = run.cases.find((x) =>
      x.name.startsWith("on fresh load"),
    );
    expect(seeded?.ok).toBe(true);
  });
});

describe("fallback shim", () => {
  test("still boots the app and reports every test case", async () => {
    setRealDomEnabled(false);
    try {
      const run = await runArtifactTests(html, tests);
      expect(run.ran).toBe(true);
      expect(run.cases.length).toBe(6);
    } finally {
      setRealDomEnabled(true);
    }
  });
});
