/**
 * The Builder writes tests for its own build — and Forje runs them.
 *
 * `smokeTestHtml` proves the artifact does not crash. It cannot prove the app
 * actually *works*: an add-button that renders nothing, a total that never
 * changes, a filter that returns the full list. Those failures are silent, and
 * they are what users notice first.
 *
 * So the builder emits a second file, `tests.js`, written against a tiny
 * `test()/expect()/assert()` harness. This module executes that file inside the
 * same headless DOM sandbox the artifact ships in, with the artifact's scripts
 * already loaded, so `test("adding a task increments the count", ...)` really
 * clicks the button and asserts on what the page rendered.
 *
 * Failing tests are blockers and feed straight back into the repair loop.
 */

import {
  createSandbox,
  errorText,
  type RuntimeIssue,
  type Sandbox,
} from "./runtimeSmoke";

export interface TestCaseResult {
  name: string;
  ok: boolean;
  /** Failure message (truncated). Absent when the test passed. */
  error?: string;
}

export interface TestRunResult {
  /** False when the tests could not be executed at all. */
  ran: boolean;
  skipReason: string | null;
  cases: TestCaseResult[];
  passed: number;
  failed: number;
}

/** Never let a self-written test hang the action. */
const TEST_TIMEOUT_MS = 3_000;
/** A sane upper bound on how many tests one artifact may ship. */
const MAX_TESTS = 40;
/** Truncate a failure so the repair prompt stays readable. */
const MAX_ERROR_CHARS = 220;

/**
 * Pull the test file out of model output: strip fences, drop any prose before
 * the first real test call. Returns "" when there is nothing that looks like
 * a test file, which the caller treats as "no tests written".
 */
export function parseTestFile(raw: string): string {
  if (!raw) return "";
  let text = raw;
  const fenced = text.match(/```(?:js|javascript)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) text = fenced[1];
  const start = text.search(/\b(?:test|it|describe)\s*\(|^\s*(?:const|let|var|function)\s/m);
  if (start < 0) return "";
  text = text.slice(start);
  // Everything from a "==="-style section marker after the tests is prose.
  text = text.split(/^={3,}\s*FILE/m)[0] ?? text;
  return text.trim();
}

/** How many `test(`/`it(` calls a test file declares (for reporting only). */
export function countDeclaredTests(code: string): number {
  return (code.match(/\b(?:test|it)\s*\(\s*["'`]/g) ?? []).length;
}

function emptyRun(skipReason: string): TestRunResult {
  return { ran: false, skipReason, cases: [], passed: 0, failed: 0 };
}

function withTimeout(promise: Promise<unknown>): Promise<unknown> {
  return Promise.race([
    promise,
    new Promise((_resolve, reject) =>
      setTimeout(
        () => reject(new Error(`test did not finish within ${TEST_TIMEOUT_MS}ms`)),
        TEST_TIMEOUT_MS,
      ),
    ),
  ]);
}

/** Install `test`, `expect` and `assert` into the sandbox and return the cases. */
function installHarness(sandbox: Sandbox): Array<{ name: string; fn: unknown }> {
  const cases: Array<{ name: string; fn: unknown }> = [];

  const register = (name: string, fn: unknown): void => {
    if (typeof name !== "string" || !name.trim()) return;
    if (typeof fn !== "function") return;
    if (cases.length >= MAX_TESTS) return;
    cases.push({ name: name.slice(0, 120), fn });
  };

  const fail = (message: string): never => {
    throw new Error(message);
  };

  const show = (value: unknown): string => {
    if (typeof value === "string") return JSON.stringify(value);
    if (value instanceof Error) return value.message;
    try {
      const json = JSON.stringify(value);
      return json === undefined ? String(value) : json.slice(0, 160);
    } catch {
      return String(value);
    }
  };

  const deepEqual = (a: unknown, b: unknown): boolean => {
    if (a === b) return true;
    if (typeof a !== typeof b) return false;
    if (a === null || b === null || typeof a !== "object") return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const ak = Object.keys(ao);
    const bk = Object.keys(bo);
    if (ak.length !== bk.length) return false;
    return ak.every((k) => deepEqual(ao[k], bo[k]));
  };

  const expect = (actual: unknown) => {
    const matchers: Record<string, (expected: unknown) => boolean> = {
      toBe: (e) => Object.is(actual, e),
      toEqual: (e) => deepEqual(actual, e),
      toBeTruthy: () => !!actual,
      toBeFalsy: () => !actual,
      toBeNull: () => actual === null,
      toBeDefined: () => actual !== undefined,
      toBeUndefined: () => actual === undefined,
      toContain: (e) =>
        typeof actual === "string"
          ? actual.includes(String(e))
          : Array.isArray(actual)
            ? actual.some((x) => deepEqual(x, e))
            : false,
      toHaveLength: (e) => {
        const len = (actual as { length?: number } | null)?.length;
        return typeof len === "number" && len === Number(e);
      },
      toBeGreaterThan: (e) => typeof actual === "number" && actual > Number(e),
      toBeGreaterThanOrEqual: (e) =>
        typeof actual === "number" && actual >= Number(e),
      toBeLessThan: (e) => typeof actual === "number" && actual < Number(e),
      toBeLessThanOrEqual: (e) => typeof actual === "number" && actual <= Number(e),
      toMatch: (e) =>
        typeof actual === "string" &&
        (e instanceof RegExp ? e : new RegExp(String(e))).test(actual),
    };
    const api: Record<string, unknown> = {};
    for (const [name, matcher] of Object.entries(matchers)) {
      api[name] = (expected: unknown): void => {
        if (!matcher(expected)) {
          fail(`expected ${show(actual)} ${name} ${show(expected)}`);
        }
      };
    }
    return api;
  };

  const assertFn = (condition: unknown, message?: string): void => {
    if (!condition) fail(message || "assertion failed");
  };

  sandbox.scope.test = register;
  sandbox.scope.it = register;
  sandbox.scope.expect = expect;
  sandbox.scope.assert = assertFn;
  return cases;
}

/**
 * Load the artifact into a sandbox, run `testsCode` against it, and execute
 * every test it declared. Never throws — a broken harness degrades to a skip.
 */
export async function runArtifactTests(
  html: string,
  testsCode: string,
): Promise<TestRunResult> {
  const code = testsCode.trim();
  if (!code) return emptyRun("no tests were written");

  const { sandbox: probe, skipReason } = createSandbox(html);
  if (!probe) return emptyRun(skipReason ?? "artifact could not be executed");

  // Install the harness BEFORE the app runs, so a test registered from the
  // app's own load path is captured instead of throwing.
  const cases: Array<{ name: string; fn: unknown }> = installHarness(probe);

  // Load the app so its functions and DOM wiring exist for the tests.
  try {
    for (const source of probe.scripts) probe.runSource(source);
  } catch (err) {
    return emptyRun(`the app itself crashed while loading: ${errorText(err)}`);
  }

  // Boot the app the way a browser does. Artifacts wire their entire init
  // (render, totals, event listeners) on DOMContentLoaded, so without this
  // dispatch the app never boots and every test fails against a dead DOM.
  const bootErrors = probe.fireDocumentReady();
  if (bootErrors.length) {
    return emptyRun(`the app crashed while starting up: ${bootErrors.join(" | ")}`);
  }

  try {
    probe.runSource(code);
  } catch (err) {
    // The test file itself is broken: report it as one failing case so the
    // repair loop sees it instead of silently shipping untested code.
    return {
      ran: true,
      skipReason: null,
      cases: [
        {
          name: "tests.js runs",
          ok: false,
          error: `the test file could not be executed — ${errorText(err)}`,
        },
      ],
      passed: 0,
      failed: 1,
    };
  }

  if (!cases.length) return emptyRun("no test cases were declared");

  // EVERY test runs against a FRESH load of the app — the same thing a fresh
  // page navigation gives a test in a real browser. Sharing one page for the
  // whole suite let tests leak state into each other (a filter left on by one
  // test made the next test's button vanish), which reports working features
  // as failures. Order dependence is a defect of the suite; a fresh page per
  // test removes the entire class of it.
  const results: TestCaseResult[] = [];
  for (let i = 0; i < cases.length; i++) {
    const declared = cases[i]!;
    let sandbox: Sandbox = probe;
    let fn: unknown = declared.fn;
    if (i > 0) {
      // Fresh sandbox per test: harness, app scripts, declarations — in that
      // order, exactly as the discovery load above.
      try {
        const fresh = createSandbox(html);
        if (!fresh.sandbox) {
          results.push({
            name: declared.name,
            ok: false,
            error: fresh.skipReason ?? "the app could not be reloaded for this test",
          });
          continue;
        }
        sandbox = fresh.sandbox;
        const freshCases = installHarness(sandbox);
        for (const source of sandbox.scripts) sandbox.runSource(source);
        // Boot this fresh instance too, or the test drives an un-initialised app.
        const freshBoot = sandbox.fireDocumentReady();
        if (freshBoot.length) {
          results.push({
            name: declared.name,
            ok: false,
            error: `the app crashed while starting up: ${freshBoot.join(" | ")}`,
          });
          continue;
        }
        sandbox.runSource(code);
        fn = freshCases[i]?.fn;
        if (typeof fn !== "function") {
          results.push({
            name: declared.name,
            ok: false,
            error: "the app could not be reloaded consistently for this test",
          });
          continue;
        }
      } catch (err) {
        results.push({
          name: declared.name,
          ok: false,
          error: `the app crashed while reloading for this test: ${errorText(err)}`.slice(
            0,
            MAX_ERROR_CHARS,
          ),
        });
        continue;
      }
    }

    try {
      const outcome = (fn as () => unknown)();
      if (outcome && typeof (outcome as Promise<unknown>).then === "function") {
        await withTimeout(outcome as Promise<unknown>);
      }
      // An error thrown by a handler the test drove (el.click() and friends)
      // is a real failure even when the assertions after it did not run.
      const thrown = sandbox.drainInteractionErrors();
      if (thrown.length) {
        results.push({
          name: declared.name,
          ok: false,
          error: `the app threw while the test ran: ${thrown.join(" | ")}`.slice(
            0,
            MAX_ERROR_CHARS,
          ),
        });
      } else {
        results.push({ name: declared.name, ok: true });
      }
    } catch (err) {
      // The assertion that failed is often a symptom: the handler it drove
      // threw first. Report both, or the repair loop chases the wrong bug.
      const thrown = sandbox.drainInteractionErrors();
      results.push({
        name: declared.name,
        ok: false,
        error: [errorText(err), ...thrown].join(" | ").slice(0, MAX_ERROR_CHARS),
      });
    }
  }

  const passed = results.filter((r) => r.ok).length;
  return {
    ran: true,
    skipReason: null,
    cases: results,
    passed,
    failed: results.length - passed,
  };
}

/**
 * The UI hooks a generated app actually exposes: element ids, class names and
 * top-level functions. The test suite used to be written from a TRUNCATED view
 * of the file, so it guessed ids like "markPaid" that the app never had —
 * every such test died with `Cannot read properties of null`, the repair loop
 * then tried to bend the app to satisfy invented selectors, and the build
 * shipped with a failing suite. Handing the test author (and the repairer) the
 * real hooks kills that failure mode at the source.
 */
export function domHooks(html: string): {
  ids: string[];
  classes: string[];
  functions: string[];
} {
  const collect = (re: RegExp): string[] => [
    ...new Set([...html.matchAll(re)].map((m) => m[1]!)),
  ];
  return {
    ids: collect(/\bid="([^"\n]{1,60})"/g).slice(0, 80),
    classes: collect(/\bclass="([^"\n]{1,120})"/g)
      .flatMap((c) => c.split(/\s+/))
      .filter(Boolean)
      .filter((c, i, all) => all.indexOf(c) === i)
      .slice(0, 60),
    functions: collect(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g).slice(0, 50),
  };
}

/** A compact prompt block listing the app's real hooks, for the test author. */
export function domHooksPrompt(html: string): string {
  const { ids, classes, functions } = domHooks(html);
  if (!ids.length && !functions.length) return "";
  return (
    `The app's REAL hooks (extracted from the file). Your tests may ONLY reference these — any other id/class/function does not exist:\n` +
    `Element ids: ${ids.join(", ") || "(none)"}\n` +
    `Functions: ${functions.join(", ") || "(none)"}\n` +
    (classes.length ? `Classes: ${classes.join(", ")}\n` : "") +
    "Prefer driving the UI by clicking/typing through THESE hooks over calling internal functions."
  );
}

/**
 * A failure where the test dereferenced an element that does not exist. This
 * is a TEST defect, not an app defect: the app cannot be "repaired" into
 * having an id the test invented, so the repair prompt must be told to fix
 * the suite instead of bending the app.
 */
export function isMissingElementFailure(c: TestCaseResult): boolean {
  const error = c.error ?? "";
  return /of null \(reading/.test(error) || /undefined \(reading/.test(error);
}

/**
 * Failing self-written tests are blockers. When `html` is supplied the
 * failures are split by cause: a null-deref means the TEST targeted a hook
 * that does not exist (fix the suite), anything else means the feature
 * provably does not work (fix the app, never the test).
 */
export function testIssues(run: TestRunResult, html?: string): RuntimeIssue[] {
  if (!run.ran || !run.failed) return [];
  const failed = run.cases.filter((c) => !c.ok);
  const missing = html ? failed.filter(isMissingElementFailure) : [];
  const broken = missing.length ? failed.filter((c) => !isMissingElementFailure(c)) : failed;
  const issues: RuntimeIssue[] = [];
  if (broken.length) {
    const failures = broken
      .slice(0, 6)
      .map((c) => `${c.name}${c.error ? ` — ${c.error}` : ""}`);
    issues.push({
      code: "test-failure",
      severity: "blocker",
      message: `${broken.length} of the ${run.cases.length} tests the agent wrote for this app FAILED when executed: ${failures.join(
        " | ",
      )}. The feature does not work — fix the cause, do not delete or weaken the test.`,
    });
  }
  if (missing.length) {
    const failures = missing.slice(0, 6).map((c) => c.name);
    issues.push({
      code: "test-hallucination",
      severity: "blocker",
      message: `${missing.length} test(s) reference UI elements that do NOT exist in the app (${failures.join(
        " | ",
      )}) — they dereferenced null. These TESTS are wrong, not the app. Rewrite the tests to use only the app's real hooks; do NOT add fake ids or bend working code to satisfy an invented selector.`,
    });
  }
  return issues;
}

/** Compact test summary for the repair prompt. */
export function formatTestReport(run: TestRunResult): string[] {
  if (!run.ran) {
    return run.skipReason
      ? [`- tests could not be executed (${run.skipReason})`]
      : [];
  }
  const lines = [
    `- self-written tests: ${run.passed}/${run.cases.length} passing`,
  ];
  for (const c of run.cases.filter((x) => !x.ok).slice(0, 6)) {
    lines.push(`  - FAIL ${c.name}${c.error ? `: ${c.error}` : ""}`);
  }
  return lines;
}

/**
 * The contract handed to the Builder: what the test file must look like and
 * which harness it may use. Kept short — it is appended to every build prompt.
 */
export const TEST_CONTRACT = `ALSO WRITE TESTS FOR YOUR OWN BUILD. After the app, output a second section exactly like this:

=== FILE: tests.js ===
\`\`\`js
test("adding an item updates the count", async function () {
  document.getElementById("qty").value = "3";
  document.getElementById("add").click();
  expect(document.getElementById("total").textContent).toBe("3");
});
\`\`\`
=== END ===

RULES for tests.js:
- Use only these globals: test(name, fn) (or it), expect(x).toBe/toEqual/toContain/toBeTruthy/toBeGreaterThan/toHaveLength, assert(cond, "why").
- The app's script has ALREADY run when your tests execute. Drive the real UI with document.getElementById("id").click() / .value / .textContent, or call the app's own top-level functions.
- EVERY TEST RUNS AGAINST A FRESH LOAD OF THE APP (like a new browser tab): nothing one test changes persists into the next. Set up everything a test needs inside that test — including creating the record it then asserts on.
- NEVER invent a selector. Use only the ids/classes/functions from the REAL HOOKS list below. To count rows/cards, query inside the container id you were given (e.g. document.getElementById("invoiceList").children.length) or the exact row class from the hooks list.
- Assert BEHAVIOUR, not styling internals: never compare an exact style.display value ("block", "flex", ""). Check classList changes, textContent, counts, or that an element became visible via classList/style truthiness.
- Compute expected numbers (sums, counts, totals) from the SEEDED DATA actually shown in the file — re-read the seed records and add them up yourself. Do not guess.
- NEVER hard-code how a number is formatted (thousands separators, currency symbols, decimals). The app controls that, not you. Assert on the value by parsing it out of the DOM (e.g. parseFloat(el.textContent.replace(/[^0-9.\\-]/g, ""))) or by comparing the number the app computed, so a formatting choice the app makes can never fail a correct test.
- Tests may be async and must await anything that returns a promise.
- Write 4-8 tests that would FAIL if a feature were broken: adding/editing/deleting a record, filtering or search, totals and counts, validation of bad input, and persistence (localStorage) after a reload of the same state.
- ALWAYS include one "full on load" test: on a fresh load (before any click), the primary list/grid/table container must already hold its seeded demo rows (children.length > 0). A tool that opens with an empty container is a failed build.
- If the app computes results (finance, trading, simulation, scoring): one test must prove DETERMINISM — run the compute path twice on the same input and assert identical output. If the numbers change between runs, the app is gambling instead of computing and the test must FAIL.
- Never assert on things the app does not do, and never write a test that passes without doing anything.`;

export { MAX_TESTS };