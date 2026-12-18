import { describe, expect, test } from "bun:test";
import {
  bundleProject,
  entryFile,
  formatProjectIssues,
  hasProjectBlockers,
  isProjectRequest,
  languageForPath,
  missingReferences,
  parseProjectFiles,
  projectIssues,
  projectTitle,
  testFile,
  type ProjectFile,
} from "../src/lib/projectFiles";
import { buildDataClient } from "../src/lib/dataBridge";
import {
  auditArtifactHtml,
  hasBlockingIssues,
} from "../src/lib/artifactAudit";
import { runArtifactTests } from "../src/lib/artifactTests";

const APP_KEY = "bloom-bakery-42";

function html(body: string, extraHead = ""): string {
  return [
    "<!DOCTYPE html>",
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>Bloom Tasks</title>",
    extraHead,
    "</head>",
    `<body>${body}</body></html>`,
  ].join("\n");
}

/** A complete, well-formed project: markup + behaviour + tests + data client. */
function goodProject(): ProjectFile[] {
  return parseProjectFiles(
    [
      "Here is the project:",
      "",
      "=== FILE: index.html ===",
      "```html",
      html(
        [
          '<h1 id="heading">Bloom Tasks</h1>',
          '<ul id="list"><li>Seed one</li></ul>',
          '<input id="new" value=""><button id="add">Add</button>',
          '<span id="count">1</span>',
          '<link rel="stylesheet" href="styles.css">',
          '<script src="app.js"></script>',
        ].join("\n"),
      ),
      "```",
      "=== FILE: styles.css ===",
      "```css",
      "body { font-family: system-ui; }",
      "```",
      "=== FILE: app.js ===",
      "```js",
      buildDataClient(APP_KEY),
      'document.getElementById("heading").textContent = "Bloom Tasks";',
      'document.getElementById("add").addEventListener("click", function () {',
      '  const input = document.getElementById("new");',
      '  if (!input.value) return;',
      '  DB.save("tasks", { id: String(Date.now()), title: input.value });',
      '  document.getElementById("count").textContent = "2";',
      "  input.value = \"\";",
      "});",
      "```",
      "=== FILE: tests.js ===",
      "```js",
      'test("the heading renders", function () {',
      '  expect(document.getElementById("heading").textContent).toBe("Bloom Tasks");',
      "});",
      'test("adding a task persists it", async function () {',
      '  document.getElementById("new").value = "Call the bakery";',
      '  document.getElementById("add").click();',
      '  expect(document.getElementById("count").textContent).toBe("2");',
      '  const rows = await DB.list("tasks");',
      '  expect(rows.length).toBe(1);',
      '  expect(rows[0].title).toBe("Call the bakery");',
      "});",
      "```",
      "=== END ===",
    ].join("\n"),
  );
}

describe("parseProjectFiles", () => {
  test("parses the builder's file sections", () => {
    const files = goodProject();
    expect(files.map((f) => f.path)).toEqual([
      "index.html",
      "styles.css",
      "app.js",
      "tests.js",
    ]);
    expect(entryFile(files)?.path).toBe("index.html");
    expect(testFile(files)?.path).toBe("tests.js");
    expect(languageForPath("styles.css")).toBe("css");
    expect(languageForPath("notes.md")).toBe("markdown");
  });

  test("tolerates prose, a missing END marker and ./ prefixes", () => {
    const files = parseProjectFiles(
      'Sure!\n\n=== FILE: ./index.html ===\n```html\n<html></html>\n```\n\n=== FILE: app.js ===\n```js\nvar a = 1;\n```',
    );
    expect(files).toHaveLength(2);
    expect(files[0]!.content).toBe("<html></html>");
    expect(files[1]!.content).toBe("var a = 1;");
  });

  test("drops empty sections and unsafe paths", () => {
    const files = parseProjectFiles(
      [
        "=== FILE: index.html ===",
        "```html",
        "<html></html>",
        "```",
        "=== FILE: empty.js ===",
        "```js",
        "```",
        "=== FILE: ../escape.js ===",
        "```js",
        "var bad = 1;",
        "```",
      ].join("\n"),
    );
    expect(files.map((f) => f.path)).toEqual(["index.html"]);
  });

  test("returns nothing for prose-only output", () => {
    expect(parseProjectFiles("I cannot build that.")).toEqual([]);
  });
});

describe("bundleProject", () => {
  test("inlines referenced CSS and JS into one offline document", () => {
    const bundle = bundleProject(goodProject());
    expect(bundle).not.toBeNull();
    expect(bundle).toContain("font-family: system-ui");
    expect(bundle).toContain('document.getElementById("heading")');
    expect(bundle).not.toMatch(/<link\b[^>]*href=/i);
    expect(bundle).not.toMatch(/<script\b[^>]*\bsrc=/i);
    expect(bundle!.trimEnd().endsWith("</html>")).toBe(true);
  });

  test("appends a script the markup forgot to reference", () => {
    const files = parseProjectFiles(
      [
        "=== FILE: index.html ===",
        "```html",
        html('<div id="box"></div>'),
        "```",
        "=== FILE: app.js ===",
        "```js",
        'document.getElementById("box").textContent = "wired";',
        "```",
      ].join("\n"),
    );
    const bundle = bundleProject(files) ?? "";
    expect(bundle).toContain('document.getElementById("box").textContent = "wired";');
  });

  test("reports references the project never provides", () => {
    const files = parseProjectFiles(
      [
        "=== FILE: index.html ===",
        "```html",
        html('<div id="box"></div><script src="missing.js"></script>'),
        "```",
      ].join("\n"),
    );
    expect(missingReferences(files)).toEqual(["missing.js"]);
  });

  test("is null when there is no HTML entry", () => {
    expect(bundleProject(parseProjectFiles("=== FILE: app.js ===\n```js\nvar a=1;\n```"))).toBeNull();
  });
});

describe("projectIssues", () => {
  test("a complete project with a backend has no blockers", () => {
    const issues = projectIssues(goodProject());
    expect(hasProjectBlockers(issues)).toBe(false);
  });

  test("a truncated index.html is a blocker", () => {
    const files = parseProjectFiles(
      [
        "=== FILE: index.html ===",
        "```html",
        "<!DOCTYPE html><html><body><div id='a'>x",
        "```",
        "=== FILE: app.js ===",
        "```js",
        "var a = 1;",
        "```",
      ].join("\n"),
    );
    const issues = projectIssues(files);
    expect(hasProjectBlockers(issues)).toBe(true);
    expect(formatProjectIssues(issues).join("\n")).toMatch(/cut off/);
  });

  test("a JavaScript file that does not parse is a blocker", () => {
    const files = parseProjectFiles(
      [
        "=== FILE: index.html ===",
        "```html",
        html('<div id="a"></div>'),
        "```",
        "=== FILE: app.js ===",
        "```js",
        "function broken( {",
        "```",
      ].join("\n"),
    );
    const issues = projectIssues(files);
    expect(hasProjectBlockers(issues)).toBe(true);
    expect(formatProjectIssues(issues).join("\n")).toMatch(/app\.js/);
  });

  test("JavaScript pointing at an element the markup lacks is a blocker", () => {
    const files = parseProjectFiles(
      [
        "=== FILE: index.html ===",
        "```html",
        html('<div id="present"></div>'),
        "```",
        "=== FILE: app.js ===",
        "```js",
        'document.getElementById("ghost").addEventListener("click", function () {});',
        "```",
      ].join("\n"),
    );
    const issues = projectIssues(files);
    expect(hasProjectBlockers(issues)).toBe(true);
    expect(formatProjectIssues(issues).join("\n")).toMatch(/ghost/);
  });

  test("a project with no files is a blocker, not a crash", () => {
    const issues = projectIssues([]);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe("no-files");
  });

  test("an app that never persists through the data client is warned about", () => {
    const files = parseProjectFiles(
      [
        "=== FILE: index.html ===",
        "```html",
        html('<div id="present">hi</div>'),
        "```",
        "=== FILE: app.js ===",
        "```js",
        'document.getElementById("present").textContent = "static";',
        "```",
      ].join("\n"),
    );
    const issues = projectIssues(files);
    expect(issues.some((i) => i.code === "no-backend")).toBe(true);
    expect(hasProjectBlockers(issues)).toBe(false);
  });
});

describe("projectTitle", () => {
  test("uses the document title, then the first heading", () => {
    expect(projectTitle(goodProject())).toBe("Bloom Tasks");
    expect(
      projectTitle([
        { path: "index.html", language: "html", content: "<h1>Client Portal</h1>" },
      ]),
    ).toBe("Client Portal");
  });
});

describe("isProjectRequest", () => {
  test("true for requests that need persistence", () => {
    for (const text of [
      "build me a CRM where I can save my clients",
      "I need an app with a database for my invoices",
      "make a task tracker that keeps my data between sessions",
      "build a web app for my studio",
      "I want to keep track of my customers",
      "build an admin panel for my orders",
    ]) {
      expect(isProjectRequest(text)).toBe(true);
    }
  });

  test("false for plain tools, sites and questions", () => {
    for (const text of [
      "build me a tip calculator",
      "make a landing page for my bakery",
      "build a chatbot for my bakery",
      "what is a database?",
      "how do databases work",
      "",
    ]) {
      expect(isProjectRequest(text)).toBe(false);
    }
  });
});

describe("the agent's own tests run against the bundle", () => {
  test("the project's tests.js passes against the bundled app", async () => {
    const files = goodProject();
    const bundle = bundleProject(files, APP_KEY) ?? "";
    const tests = testFile(files)?.content ?? "";
    const run = await runArtifactTests(bundle, tests);
    expect(run.ran).toBe(true);
    expect(run.cases.map((c) => c.name)).toHaveLength(2);
    expect(run.failed).toBe(0);
  });

  test("a real bug in app.js makes the project's tests fail", async () => {
    const files = goodProject().map((f) =>
      f.path === "app.js"
        ? {
            ...f,
            // The button forgets to save — exactly the silent break the tests
            // exist to catch.
            content: f.content.replace(
              '  DB.save("tasks", { id: String(Date.now()), title: input.value });\n',
              "",
            ),
          }
        : f,
    );
    const bundle = bundleProject(files, APP_KEY) ?? "";
    const run = await runArtifactTests(bundle, testFile(files)?.content ?? "");
    expect(run.failed).toBe(1);
    expect(run.cases.find((c) => !c.ok)?.error).toMatch(/toBe|expected/);
  });
});

describe("Forje injects the data client (the app never depends on the model)", () => {
  /** A project whose app.js just calls DB.* — no client snippet in the source. */
  function projectWithoutClient(): ProjectFile[] {
    return parseProjectFiles(
      [
        "=== FILE: index.html ===",
        "```html",
        html(
          [
            '<h1 id="heading">Bloom Tasks</h1>',
            '<input id="new" value=""><button id="add">Add</button>',
            '<span id="count">0</span>',
            '<script src="app.js"></script>',
          ].join("\n"),
        ),
        "```",
        "=== FILE: app.js ===",
        "```js",
        'document.getElementById("add").addEventListener("click", function () {',
        '  const input = document.getElementById("new");',
        "  if (!input.value) return;",
        '  DB.save("tasks", { id: String(Date.now()), title: input.value });',
        '  document.getElementById("count").textContent = "1";',
        "});",
        "```",
        "=== FILE: tests.js ===",
        "```js",
        'test("adding a task persists it", async function () {',
        '  document.getElementById("new").value = "Call the bakery";',
        '  document.getElementById("add").click();',
        '  expect(document.getElementById("count").textContent).toBe("1");',
        '  const rows = await DB.list("tasks");',
        '  expect(rows).toHaveLength(1);',
        '  expect(rows[0].title).toBe("Call the bakery");',
        '  expect(DB.app).toBe("' + APP_KEY + '");',
        "});",
        "```",
        "=== END ===",
      ].join("\n"),
    );
  }

  test("the bundled app has a working DB even though the source has no client", async () => {
    const files = projectWithoutClient();
    expect(files.find((f) => f.path === "app.js")!.content).not.toContain(
      "forje.db.",
    );

    const bundle = bundleProject(files, APP_KEY) ?? "";
    expect(bundle).toContain(`var APP = "${APP_KEY}"`);
    // The client must be defined BEFORE the app's first script.
    expect(bundle.indexOf(`var APP = "${APP_KEY}"`)).toBeLessThan(
      bundle.indexOf('document.getElementById("add")'),
    );

    const run = await runArtifactTests(bundle, testFile(files)?.content ?? "");
    expect(run.ran).toBe(true);
    expect(run.failed).toBe(0);
  });

  test("without an app key nothing is injected, so DB stays undefined", async () => {
    const files = projectWithoutClient();
    const bundle = bundleProject(files) ?? "";
    expect(bundle).not.toContain("forje.db.");
    const run = await runArtifactTests(bundle, testFile(files)?.content ?? "");
    expect(run.failed).toBe(1);
    expect(run.cases[0]!.error).toMatch(/DB is not defined/);
  });

  test("the injected client passes the offline audit", () => {
    const bundle = bundleProject(projectWithoutClient(), APP_KEY) ?? "";
    expect(hasBlockingIssues(projectIssues(projectWithoutClient()))).toBe(false);
    expect(auditArtifactHtml(bundle).filter((i) => i.severity === "blocker")).toEqual(
      [],
    );
  });
});