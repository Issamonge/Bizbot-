import { describe, expect, test } from "bun:test";
import {
  countDeclaredTests,
  domHooks,
  domHooksPrompt,
  formatTestReport,
  isMissingElementFailure,
  parseTestFile,
  runArtifactTests,
  testIssues,
} from "../src/lib/artifactTests";

/** A tiny but realistic app: a counter the tests can actually drive. */
function app(): string {
  return [
    "<!DOCTYPE html>",
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>Counter</title><style>body{color:#111}</style></head>",
    "<body>",
    '<h1 id="total">0</h1>',
    '<input id="qty" value="0">',
    '<button id="add">Add</button>',
    "<script>",
    "let total = 0;",
    "const out = document.getElementById('total');",
    "const qty = document.getElementById('qty');",
    "function add(){ total += Number(qty.value || 0); out.textContent = String(total); }",
    "document.getElementById('add').addEventListener('click', add);",
    "window.total = function(){ return total; };",
    "</script>",
    "</body></html>",
  ].join("\n");
}

describe("parseTestFile", () => {
  test("unwraps a fenced block and drops leading prose", () => {
    const raw =
      'Sure! Here are the tests:\n\n```js\ntest("a", function () {});\n```\n\nHope that helps.';
    expect(parseTestFile(raw)).toBe('test("a", function () {});');
  });

  test("returns empty when the model wrote no tests", () => {
    expect(parseTestFile("I could not write tests for this one.")).toBe("");
    expect(parseTestFile("")).toBe("");
  });

  test("keeps a bare file with no fence", () => {
    const raw = 'test("x", function(){ assert(1 === 1); });';
    expect(parseTestFile(raw)).toBe(raw);
  });

  test("counts declared tests", () => {
    expect(
      countDeclaredTests(
        'test("a", function(){});\nit("b", function(){});\ntest("not a real one", function(){});',
      ),
    ).toBe(3);
  });
});

describe("runArtifactTests", () => {
  test("runs a passing suite against the real app", async () => {
    const run = await runArtifactTests(
      app(),
      [
        'test("the counter starts at zero", function () {',
        '  expect(document.getElementById("total").textContent).toBe("0");',
        "});",
        'test("adding the qty updates the total", function () {',
        '  document.getElementById("qty").value = "4";',
        '  document.getElementById("add").click();',
        '  expect(document.getElementById("total").textContent).toBe("4");',
        "});",
      ].join("\n"),
    );
    expect(run.ran).toBe(true);
    expect(run.failed).toBe(0);
    expect(run.passed).toBe(2);
    expect(testIssues(run)).toEqual([]);
  });

  test("each test runs against a fresh page, so state never leaks between tests", async () => {
    // The real failure that motivated the fresh-page harness: one test applied
    // a filter, the next found no clickable row. Professional runners give
    // every test a fresh navigation — so does ours.
    const run = await runArtifactTests(
      app(),
      [
        'test("mutating state in one test", function () {',
        '  document.getElementById("qty").value = "7";',
        '  document.getElementById("add").click();',
        '  expect(window.total()).toBe(7);',
        "});",
        'test("the next test still sees the pristine app", function () {',
        '  expect(document.getElementById("total").textContent).toBe("0");',
        "});",
      ].join("\n"),
    );
    expect(run.ran).toBe(true);
    expect(run.failed).toBe(0);
    expect(run.passed).toBe(2);
  });

  test("awaits async tests and reports the real failure", async () => {
    const run = await runArtifactTests(
      app(),
      [
        'test("async work is awaited", async function () {',
        "  await Promise.resolve();",
        '  expect(window.total()).toBe(0);',
        "});",
        'test("this one is wrong on purpose", function () {',
        '  expect(document.getElementById("total").textContent).toBe("99");',
        "});",
      ].join("\n"),
    );
    expect(run.ran).toBe(true);
    expect(run.passed).toBe(1);
    expect(run.failed).toBe(1);
    const failure = run.cases.find((c) => !c.ok);
    expect(failure?.name).toBe("this one is wrong on purpose");
    expect(failure?.error).toMatch(/expected .* toBe/);
    const issues = testIssues(run);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe("blocker");
    expect(issues[0]!.message).toMatch(/FAILED/);
  });

  test("a test file that cannot run is one failing case, not a silent skip", async () => {
    const run = await runArtifactTests(app(), 'test("broken", function () { ??? });');
    expect(run.ran).toBe(true);
    expect(run.failed).toBe(1);
    expect(run.cases[0]!.error).toMatch(/test file could not be executed/);
    expect(testIssues(run)).toHaveLength(1);
  });

  test("matchers cover the cases a generated app needs", async () => {
    const run = await runArtifactTests(
      app(),
      [
        'test("matchers", function () {',
        '  expect([1, 2, 3]).toContain(2);',
        '  expect([1, 2, 3]).toHaveLength(3);',
        '  expect({ a: 1 }).toEqual({ a: 1 });',
        '  expect("hello world").toMatch(/world/);',
        "  expect(5).toBeGreaterThan(3);",
        "  expect(null).toBeNull();",
        '  assert(true, "must hold");',
        "});",
      ].join("\n"),
    );
    expect(run.failed).toBe(0);
  });

  test("a test file with no cases is reported as not runnable", async () => {
    const run = await runArtifactTests(app(), "// nothing here");
    expect(run.ran).toBe(false);
    expect(testIssues(run)).toEqual([]);
  });

  test("an app with no JavaScript cannot be tested", async () => {
    const run = await runArtifactTests(
      "<!DOCTYPE html><html><body>hi</body></html>",
      'test("x", function () {});',
    );
    expect(run.ran).toBe(false);
    expect(run.skipReason).toMatch(/no inline JavaScript/);
  });

  test("formatTestReport summarises the run for the repair prompt", async () => {
    const run = await runArtifactTests(
      app(),
      [
        'test("passes", function () { assert(true); });',
        'test("fails", function () { expect(1).toBe(2); });',
      ].join("\n"),
    );
    const report = formatTestReport(run);
    expect(report[0]).toContain("1/2 passing");
    expect(report.some((l) => l.includes("FAIL fails"))).toBe(true);
    expect(formatTestReport({ ran: false, skipReason: "no tests", cases: [], passed: 0, failed: 0 })).toEqual([
      "- tests could not be executed (no tests)",
    ]);
  });
});

// Regression suite for the failure mode that shipped builds with 0/7 tests
// passing: the suite was written from a TRUNCATED view of the file, guessed
// element ids that did not exist, and the repair loop — which can only rewrite
// the HTML — tried to bend the app to satisfy invented selectors.

describe("domHooks", () => {
  test("extracts the real ids, classes and functions a built app exposes", () => {
    const html = `
      <div id="invoice-list" class="card wide">
        <button id="add-btn" class="btn" onclick="addInvoice()">Add</button>
      </div>
      <script>
        function addInvoice() { return 1; }
        function setStatus(id, s) { return id + s; }
      </script>`;
    const hooks = domHooks(html);
    expect(hooks.ids).toContain("invoice-list");
    expect(hooks.ids).toContain("add-btn");
    expect(hooks.classes).toContain("card");
    expect(hooks.classes).toContain("btn");
    expect(hooks.functions).toEqual(["addInvoice", "setStatus"]);
  });

  test("deduplicates repeated hooks so the prompt stays compact", () => {
    const hooks = domHooks(`<i id="row" class="item"></i>`.repeat(3));
    expect(hooks.ids).toEqual(["row"]);
    expect(hooks.classes).toEqual(["item"]);
  });

  test("class lists are split into individual class names", () => {
    expect(domHooks(`<div class="a b  c"></div>`).classes).toEqual(["a", "b", "c"]);
  });
});

describe("domHooksPrompt", () => {
  test("lists real hooks and forbids inventing others", () => {
    const prompt = domHooksPrompt(
      `<div id="totals"></div><script>function pay() {}</script>`,
    );
    expect(prompt).toContain("totals");
    expect(prompt).toContain("pay");
    expect(prompt).toContain("ONLY reference these");
  });

  test("an app with no hooks yields an empty block, not garbage", () => {
    expect(domHooksPrompt("<p>hello</p>")).toBe("");
  });
});

describe("testIssues", () => {
  const run = (cases: Array<{ name: string; ok: boolean; error?: string }>) => ({
    ran: true,
    skipReason: null,
    cases,
    passed: cases.filter((c) => c.ok).length,
    failed: cases.filter((c) => !c.ok).length,
  });

  test("without the html, every failure is treated as a broken feature", () => {
    const issues = testIssues(
      run([{ name: "click", ok: false, error: "TypeError: Cannot read properties of null (reading 'click')" }]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe("test-failure");
    expect(issues[0]!.message).toContain("The feature does not work");
  });

  test("a null deref WITH the html is blamed on the test, not the app", () => {
    const issues = testIssues(
      run([{ name: "mark paid", ok: false, error: "TypeError: Cannot read properties of null (reading 'click')" }]),
      "<div id='list'></div>",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe("test-hallucination");
    expect(issues[0]!.message).toContain("do NOT add fake ids");
  });

  test("real failures and hallucinated selectors are reported separately", () => {
    const issues = testIssues(
      run([
        { name: "totals", ok: false, error: "expected 0 toBe 8" },
        { name: "mark paid", ok: false, error: "TypeError: Cannot read properties of null (reading 'click')" },
      ]),
      "<div id='totals'></div>",
    );
    expect(issues).toHaveLength(2);
    expect(issues[0]!.code).toBe("test-failure");
    expect(issues[0]!.message).toContain("The feature does not work");
    expect(issues[1]!.code).toBe("test-hallucination");
  });

  test("a green suite produces no issues at all", () => {
    expect(testIssues(run([{ name: "ok", ok: true }]), "<div/>")).toEqual([]);
  });
});

describe("isMissingElementFailure", () => {
  test("detects null and undefined dereferences", () => {
    expect(
      isMissingElementFailure({ name: "x", ok: false, error: "TypeError: Cannot read properties of null (reading 'click')" }),
    ).toBe(true);
    expect(
      isMissingElementFailure({ name: "x", ok: false, error: "TypeError: Cannot read properties of undefined (reading 'value')" }),
    ).toBe(true);
  });

  test("leaves genuine assertion failures classified as app bugs", () => {
    expect(
      isMissingElementFailure({ name: "x", ok: false, error: "expected 0 toBe 8" }),
    ).toBe(false);
    expect(isMissingElementFailure({ name: "x", ok: true })).toBe(false);
  });
});