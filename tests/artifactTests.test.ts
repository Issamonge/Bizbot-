import { describe, expect, test } from "bun:test";
import {
  countDeclaredTests,
  domHooks,
  domHooksPrompt,
  formatTestReport,
  isInventedHookFailure,
  isMissingElementFailure,
  isTestDefect,
  isTypeMismatchFailure,
  isWhitespaceMismatchFailure,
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

  test("an inline style the app sets is the style the test reads back", async () => {
    // The tip-calculator build failed a correct validation test for four repair
    // rounds because the sandbox dropped every `el.style.display = "block"`:
    // no repair could ever make the error message look visible.
    const html = app().replace(
      "</body></html>",
      [
        '<p id="error" style="display:none">Bad input</p>',
        "<script>",
        "document.getElementById('add').addEventListener('click', function(){",
        "  document.getElementById('error').style.display = 'block';",
        "});",
        "</script>",
        "</body></html>",
      ].join("\n"),
    );
    const run = await runArtifactTests(
      html,
      [
        'test("the error starts hidden", function () {',
        '  expect(document.getElementById("error").style.display).toBe("none");',
        "});",
        'test("the error becomes visible after the click", function () {',
        '  document.getElementById("add").click();',
        '  const el = document.getElementById("error");',
        '  assert(el.style.display === "block" || getComputedStyle(el).display === "block", "Error message should be visible");',
        "});",
      ].join("\n"),
    );
    expect(run.ran).toBe(true);
    expect(run.cases.filter((c) => !c.ok)).toEqual([]);
    expect(run.passed).toBe(2);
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
        "  expect(window.total()).toBe(7);",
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

  test("supports negated matchers with expect(...).not", async () => {
    const run = await runArtifactTests(
      app(),
      [
        'test("not toBe", function () {',
        '  expect(document.getElementById("total").textContent).not.toBe("9");',
        "});",
        'test("not toEqual fails when the values match", function () {',
        "  expect({ a: 1 }).not.toEqual({ a: 1 });",
        "});",
      ].join("\n"),
    );
    expect(run.ran).toBe(true);
    expect(run.passed).toBe(1);
    expect(run.failed).toBe(1);
    const failure = run.cases.find((c) => !c.ok);
    expect(failure?.name).toBe("not toEqual fails when the values match");
    expect(failure?.error).toMatch(/NOT toEqual/);
  });

  test("awaits async tests and reports the real failure", async () => {
    const run = await runArtifactTests(
      app(),
      [
        'test("async work is awaited", async function () {',
        "  await Promise.resolve();",
        "  expect(window.total()).toBe(0);",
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
    const run = await runArtifactTests(
      app(),
      'test("broken", function () { ??? });',
    );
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
        "  expect([1, 2, 3]).toContain(2);",
        "  expect([1, 2, 3]).toHaveLength(3);",
        "  expect({ a: 1 }).toEqual({ a: 1 });",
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
    expect(
      formatTestReport({
        ran: false,
        skipReason: "no tests",
        cases: [],
        passed: 0,
        failed: 0,
      }),
    ).toEqual(["- tests could not be executed (no tests)"]);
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
    expect(domHooks(`<div class="a b  c"></div>`).classes).toEqual([
      "a",
      "b",
      "c",
    ]);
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
  const run = (
    cases: Array<{ name: string; ok: boolean; error?: string }>,
  ) => ({
    ran: true,
    skipReason: null,
    cases,
    passed: cases.filter((c) => c.ok).length,
    failed: cases.filter((c) => !c.ok).length,
  });

  test("without the html, every failure is treated as a broken feature", () => {
    const issues = testIssues(
      run([
        {
          name: "click",
          ok: false,
          error: "TypeError: Cannot read properties of null (reading 'click')",
        },
      ]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe("test-failure");
    expect(issues[0]!.message).toContain("The feature does not work");
  });

  test("a null deref WITH the html is blamed on the test, not the app", () => {
    const issues = testIssues(
      run([
        {
          name: "mark paid",
          ok: false,
          error: "TypeError: Cannot read properties of null (reading 'click')",
        },
      ]),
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
        {
          name: "mark paid",
          ok: false,
          error: "TypeError: Cannot read properties of null (reading 'click')",
        },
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
      isMissingElementFailure({
        name: "x",
        ok: false,
        error: "TypeError: Cannot read properties of null (reading 'click')",
      }),
    ).toBe(true);
    expect(
      isMissingElementFailure({
        name: "x",
        ok: false,
        error:
          "TypeError: Cannot read properties of undefined (reading 'value')",
      }),
    ).toBe(true);
  });

  test("leaves genuine assertion failures classified as app bugs", () => {
    expect(
      isMissingElementFailure({
        name: "x",
        ok: false,
        error: "expected 0 toBe 8",
      }),
    ).toBe(false);
    expect(isMissingElementFailure({ name: "x", ok: true })).toBe(false);
  });
});

describe("isTypeMismatchFailure", () => {
  test("a value compared with a quoted copy of itself is a TEST defect", () => {
    expect(
      isTypeMismatchFailure({
        name: "x",
        ok: false,
        error: 'expected 450000 toBe "450000"',
      }),
    ).toBe(true);
    expect(
      isTypeMismatchFailure({
        name: "x",
        ok: false,
        error: 'expected 3 NOT toBe "3"',
      }),
    ).toBe(true);
    expect(
      isTypeMismatchFailure({
        name: "x",
        ok: false,
        error: 'expected 4.5 toEqual "4.5"',
      }),
    ).toBe(true);
    // The harness can prefix the message or append a thrown error.
    expect(
      isTypeMismatchFailure({
        name: "x",
        ok: false,
        error: 'Error: expected 300000 toBe "300000" | app threw',
      }),
    ).toBe(true);
  });

  test("a different value is a real app bug, not a type mismatch", () => {
    expect(
      isTypeMismatchFailure({
        name: "x",
        ok: false,
        error: "expected 0 toBe 8",
      }),
    ).toBe(false);
    expect(
      isTypeMismatchFailure({
        name: "x",
        ok: false,
        error: 'expected "abc" toBe "abd"',
      }),
    ).toBe(false);
    expect(
      isTypeMismatchFailure({
        name: "x",
        ok: false,
        error: "expected 0 toBeGreaterThan 0",
      }),
    ).toBe(false);
    expect(isTypeMismatchFailure({ name: "x", ok: true })).toBe(false);
  });
});

describe("isWhitespaceMismatchFailure", () => {
  test("text that differs only by DOM whitespace is a TEST defect", () => {
    expect(
      isWhitespaceMismatchFailure({
        name: "x",
        ok: false,
        error:
          'expected "\\n          \\n            Alex\\n            ×\\n          \\n    " toContain "Alex ×"',
      }),
    ).toBe(true);
    expect(
      isWhitespaceMismatchFailure({
        name: "x",
        ok: false,
        error: 'expected "  Ann   paid  " toBe "Ann paid"',
      }),
    ).toBe(true);
  });

  test("a real value mismatch stays an app bug", () => {
    expect(
      isWhitespaceMismatchFailure({
        name: "x",
        ok: false,
        error: 'expected "Bob" toContain "Alex"',
      }),
    ).toBe(false);
    expect(
      isWhitespaceMismatchFailure({
        name: "x",
        ok: false,
        error: "expected 4 toBe 5",
      }),
    ).toBe(false);
  });
});

describe("isTestDefect", () => {
  test("a null deref through a real hook is an APP defect when the suite is known", () => {
    const suite = [
      'test("adds a person", function () {',
      '  expect(document.getElementById("people").children.length).toBe(3);',
      "});",
    ].join("\n");
    expect(
      isTestDefect(
        {
          name: "adds a person",
          ok: false,
          error: "TypeError: Cannot read properties of null (reading 'people')",
        },
        '<div id="people"></div>',
        suite,
      ),
    ).toBe(false);
  });

  test("a storage key the app never uses is a TEST defect", () => {
    const suite = [
      'test("persists", function () {',
      '  const raw = JSON.parse(localStorage.getItem("guessedKey"));',
      '  expect(raw.people.length).toBeGreaterThan(0);',
      "});",
    ].join("\n");
    expect(
      isTestDefect(
        {
          name: "persists",
          ok: false,
          error: "TypeError: Cannot read properties of null (reading 'people')",
        },
        '<script>localStorage.setItem("splitflow_state", "{}");</script>',
        suite,
      ),
    ).toBe(true);
  });

  test("covers an invented hook and a type mismatch", () => {
    expect(
      isTestDefect({
        name: "x",
        ok: false,
        error: "TypeError: Cannot read properties of null (reading 'click')",
      }),
    ).toBe(true);
    expect(
      isTestDefect({
        name: "x",
        ok: false,
        error: 'expected 450000 toBe "450000"',
      }),
    ).toBe(true);
  });

  test("leaves a failing feature assertion for the app to fix", () => {
    expect(
      isTestDefect({ name: "x", ok: false, error: "expected 0 toBe 12" }),
    ).toBe(false);
    expect(isTestDefect({ name: "x", ok: true })).toBe(false);
  });

  test("a type mismatch is blamed on the test, not the app", () => {
    const issues = testIssues(
      {
        ran: true,
        skipReason: null,
        cases: [
          {
            name: "storage",
            ok: false,
            error: 'expected 450000 toBe "450000"',
          },
        ],
        passed: 0,
        failed: 1,
      },
      "<div id='loanAmount'></div>",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe("test-hallucination");
    expect(issues[0]!.message).toContain("do NOT add fake ids");
  });
});
describe("isInventedHookFailure", () => {
  const suite = [
    'test("invalid loan amount shows inline error", function () {',
    '  const group = document.getElementById("loanGroup");',
    '  assert(group.classList.contains("invalid"), "Group loan should have invalid class");',
    "});",
  ].join("\n");
  const appWithout = "<div id='loanGroup'><span id='loanError'></span></div>";
  const appWith =
    '<div id="loanGroup"><span id="loanError"></span><script>loanGroup.classList.add("invalid");</script></div>';
  const failing = {
    name: "invalid loan amount shows inline error",
    ok: false,
    error: "Group loan should have invalid class",
  };

  test("a class the app never mentions is the test's fault", () => {
    expect(isInventedHookFailure(failing, appWithout, suite)).toBe(true);
    expect(isTestDefect(failing, appWithout, suite)).toBe(true);
  });

  test("a class the app really sets stays an app defect", () => {
    expect(isInventedHookFailure(failing, appWith, suite)).toBe(false);
    expect(isTestDefect(failing, appWith, suite)).toBe(false);
  });

  test("the whole suite is blamed on the test, not the app", () => {
    const issues = testIssues(
      {
        ran: true,
        skipReason: null,
        cases: [failing],
        passed: 0,
        failed: 1,
      },
      appWithout,
      suite,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe("test-hallucination");
  });

  test("a real failing behaviour with real hooks is left alone", () => {
    const real = [
      'test("total starts at zero", function () {',
      '  expect(document.getElementById("total").textContent).toBe("0");',
      "});",
    ].join("\n");
    const run = {
      ran: true,
      skipReason: null,
      cases: [
        { name: "total starts at zero", ok: false, error: 'expected "12" toBe "0"' },
      ],
      passed: 0,
      failed: 1,
    };
    expect(isInventedHookFailure(run.cases[0]!, "<p id='total'>12</p>", real)).toBe(
      false,
    );
    const issues = testIssues(run, "<p id='total'>12</p>", real);
    expect(issues[0]!.code).toBe("test-failure");
  });
});

describe("sandbox DOM fidelity", () => {
  // Tabs filtered through a delegated listener on the container, exactly how
  // generated apps wire filters and row actions.
  const delegated = `<!DOCTYPE html><html><head><title>Delegated</title></head><body>
  <div id="tabs"><button class="tab-btn" data-filter="all">All</button><button class="tab-btn" data-filter="pending">Pending</button></div>
  <div id="list"></div>
  <script>
    var rows = [{ id: 1 }, { id: 2 }];
    function render(filter) {
      document.getElementById("list").innerHTML = rows
        .filter(function (r) { return filter === "all" || r.id === 1; })
        .map(function (r) { return '<div class="invoice-row" data-id="' + r.id + '">Row</div>'; })
        .join("");
    }
    render("all");
    document.getElementById("tabs").addEventListener("click", function (e) {
      var btn = e.target.closest(".tab-btn");
      if (btn) render(btn.getAttribute("data-filter"));
    });
  </script></body></html>`;

  const suite = `test("attribute selector finds the tab", function () {
  expect(document.querySelector('[data-filter="pending"]') !== null).toBe(true);
});
test("a click bubbles to the delegated listener", function () {
  document.querySelector('[data-filter="pending"]').click();
  expect(document.querySelectorAll(".invoice-row").length).toBe(1);
});`;

  test("attribute selectors and delegated clicks work like a browser", async () => {
    const r = await runArtifactTests(delegated, suite);
    expect(r.passed).toBe(2);
    expect(r.failed).toBe(0);
  });
});

describe("sandbox scoped selectors", () => {
  const table = `<!DOCTYPE html><html><head><title>Table</title></head><body>
  <table><tbody id="body"></tbody></table>
  <script>
    document.getElementById("body").innerHTML =
      '<tr class="row" data-id="1"><td>INV-1</td></tr>' +
      '<tr class="row" data-id="2"><td>INV-2</td></tr>';
  </script></body></html>`;

  const suite = `test("descendant and child combinators count rows", function () {
  expect(document.querySelectorAll("#body tr").length).toBe(2);
  expect(document.querySelectorAll("#body .row").length).toBe(2);
  expect(document.querySelectorAll("tbody > tr").length).toBe(2);
});
test("an element-scoped query counts its own rows", function () {
  expect(document.getElementById("body").querySelectorAll("tr.row").length).toBe(2);
});
test("innerHTML returns the rendered markup", function () {
  expect(document.getElementById("body").innerHTML).toContain("INV-1");
});`;

  test("scoped selectors and innerHTML match a real DOM", async () => {
    const r = await runArtifactTests(table, suite);
    expect(r.failed).toBe(0);
    expect(r.passed).toBe(3);
  });
});

describe("sandbox SubmitEvent", () => {
  // Generated tests fire form submits with `new SubmitEvent(...)`, so the
  // sandbox must supply that class and hand the handler the same event.
  const form = `<!DOCTYPE html><html><head><title>Form</title></head><body>
  <form id="f"><input id="name" value="Ada"><button type="submit">Add</button></form>
  <p id="out">none</p>
  <script>
    document.getElementById("f").addEventListener("submit", function (e) {
      e.preventDefault();
      document.getElementById("out").textContent = "sent " + document.getElementById("name").value;
    });
  </script></body></html>`;

  const suite = `test("SubmitEvent exists and carries its init", function () {
  var ev = new SubmitEvent("submit", { cancelable: true, bubbles: true });
  expect(ev.type).toBe("submit");
  expect(ev.cancelable).toBe(true);
  expect(ev.bubbles).toBe(true);
});
test("a dispatched SubmitEvent reaches the form listener", function () {
  var ev = new SubmitEvent("submit", { cancelable: true, bubbles: true });
  document.getElementById("f").dispatchEvent(ev);
  expect(document.getElementById("out").textContent).toBe("sent Ada");
  expect(ev.defaultPrevented).toBe(true);
});`;

  test("new SubmitEvent works and its defaultPrevented is set", async () => {
    const r = await runArtifactTests(form, suite);
    expect(r.failed).toBe(0);
    expect(r.passed).toBe(2);
  });
});
