import { describe, expect, test } from "bun:test";
import {
  createSandbox,
  describeRender,
  inlineHandlersFor,
  smokeIssues,
  smokeTestHtml,
} from "../src/lib/runtimeSmoke";

interface MockElement {
  dispatchEvent: (event: Event) => boolean;
  click: () => void;
  validity: { stepMismatch: boolean; valid: boolean };
}

function doc(head: string, body: string, script = ""): string {
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    "<title>t</title>",
    head,
    "</head>",
    `<body>${body}${script ? `\n<script>${script}\n</script>` : ""}</body>`,
    "</html>",
  ].join("\n");
}

describe("smokeTestHtml", () => {
  test("passes a healthy artifact and reports that handlers ran", () => {
    const html = doc(
      "<style>body{color:#fff}</style>",
      `<h1 id="total">0</h1><button id="add">Add</button><input id="qty"><form id="f"></form>`,
      [
        "let total = 0;",
        "const el = document.getElementById('total');",
        "const qty = document.getElementById('qty');",
        "document.getElementById('add').addEventListener('click', function(){",
        "  total += Number(qty.value || 1);",
        "  el.textContent = String(total);",
        "});",
        "document.getElementById('f').addEventListener('submit', function(e){ e.preventDefault(); });",
        "qty.addEventListener('input', function(){ total = 1; });",
      ].join("\n"),
    );
    const result = smokeTestHtml(html);
    expect(result.executed).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.controls).toBe(3);
    expect(result.dispatched).toBeGreaterThanOrEqual(3);
    expect(smokeIssues(result)).toEqual([]);
  });

  test("catches a crash while the page loads", () => {
    const html = doc(
      "",
      `<div id="app"></div><button id="b">Go</button>`,
      [
        "const app = document.getElementById('app');",
        "let missing = null;",
        "missing.render();",
      ].join("\n"),
    );
    const result = smokeTestHtml(html);
    expect(result.executed).toBe(true);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.errors[0]).toMatch(/TypeError|Cannot read/);
    expect(result.loadErrors.length).toBeGreaterThan(0);
    const issues = smokeIssues(result);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe("blocker");
    expect(issues[0]!.message).toMatch(/headless DOM/);
    expect(issues[0]!.message).toMatch(/while the page was loading/);
  });

  test("catches a control that only throws when it is used", () => {
    const html = doc(
      "",
      `<button id="save">Save</button>`,
      [
        "document.getElementById('save').addEventListener('click', function(){",
        "  const data = null;",
        "  data.items.forEach(function(){});",
        "});",
      ].join("\n"),
    );
    const result = smokeTestHtml(html);
    // The load itself is clean...
    expect(result.loadErrors).toEqual([]);
    // ...but clicking the button is not.
    expect(result.interactionErrors.length).toBe(1);
    expect(result.dispatched).toBe(1);
    const issues = smokeIssues(result);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe("blocker");
    expect(issues[0]!.message).toMatch(/when its controls were used/);
  });

  test("runs inline onclick handlers declared in the markup", () => {
    const html = doc(
      "",
      `<button id="b" onclick="boom()">Go</button>`,
      ["function boom(){", "  undefinedThing.call();", "}"].join("\n"),
    );
    const result = smokeTestHtml(html);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  test("does not execute a script that could hang the action", () => {
    const html = doc("", `<button id="b">x</button>`, "while(true){}");
    const result = smokeTestHtml(html);
    expect(result.executed).toBe(false);
    expect(result.skipReason).toMatch(/infinite loop/);
    expect(smokeIssues(result)).toEqual([]);
  });

  test("ignores module scripts and artifacts with no script", () => {
    expect(smokeTestHtml(doc("", "<div>x</div>")).executed).toBe(false);
    expect(
      smokeTestHtml(
        doc("", `<script type="module">import x from "./y.js"; x();</script>`),
      ).executed,
    ).toBe(false);
  });

  test("de-duplicates and caps repeated errors", () => {
    const html = doc("", `<button id="b">x</button>`, "const a = null; a.x;");
    const result = smokeTestHtml(html);
    expect(result.errors).toHaveLength(1);
  });

  test("tolerates artifacts that use APIs the shim does not implement", () => {
    const html = doc(
      "",
      `<div id="box"></div><button id="b">Go</button>`,
      [
        "const box = document.getElementById('box');",
        "box.animate([{opacity:0}], {duration:200});",
        "box.scrollIntoView({behavior:'smooth'});",
        "new IntersectionObserver(function(){}).observe(box);",
        "document.getElementById('b').addEventListener('click', function(){",
        "  document.getElementById('box').classList.add('done');",
        "});",
      ].join("\n"),
    );
    const result = smokeTestHtml(html);
    expect(result.executed).toBe(true);
    expect(result.errors).toEqual([]);
  });
});

describe("storage, as the preview supplies it", () => {
  // The preview panel puts a working in-memory store in its iframe, so storage
  // works there. The checker installs the same store from the same source: an
  // app that reads localStorage at load must pass here as it passes there.
  test("a plain read at load does not fail the build", () => {
    const html = doc(
      "",
      `<ul id="invoiceRows"></ul>`,
      [
        "const saved = JSON.parse(localStorage.getItem('invoices') || '[]');",
        "const rows = saved.length ? saved : ['INV-1', 'INV-2'];",
        "document.getElementById('invoiceRows').innerHTML = rows.map(function(r){ return '<li>' + r + '</li>'; }).join('');",
      ].join("\n"),
    );
    const result = smokeTestHtml(html);
    expect(result.errors).toEqual([]);
    expect(result.emptyRegions).toEqual([]);
    expect(smokeIssues(result)).toEqual([]);
  });

  test("a save, a read back and a separate session store all behave", () => {
    const { sandbox } = createSandbox(
      doc(
        "",
        `<p id="out">x</p>`,
        [
          "localStorage.setItem('k', 'v1');",
          "sessionStorage.setItem('k', 'v2');",
          "window.__local = localStorage.getItem('k');",
          "window.__session = sessionStorage.getItem('k');",
          "window.__length = localStorage.length;",
          "localStorage.removeItem('k');",
          "window.__afterRemove = localStorage.getItem('k');",
        ].join("\n"),
      ),
    );
    sandbox!.runSource(sandbox!.scripts[0]!);
    const scope = sandbox!.scope as Record<string, unknown>;
    expect(scope.__local).toBe("v1");
    expect(scope.__session).toBe("v2");
    expect(scope.__length).toBe(1);
    expect(scope.__afterRemove).toBeNull();
  });
});

describe("framed like the preview", () => {
  // The preview runs the app inside a sandboxed iframe, so an app that tests
  // `window.self === window.top` must get the same answer here as there.
  test("reports itself inside a frame, never at the top", () => {
    const { sandbox } = createSandbox(
      doc(
        "",
        `<p id="out">x</p>`,
        "window.__framed = window.self !== window.top && window.parent !== window;",
      ),
    );
    sandbox!.runSource(sandbox!.scripts[0]!);
    expect((sandbox!.scope as Record<string, unknown>).__framed).toBe(true);
  });

  test("answers a data-bridge request the way the host page does", async () => {
    const { sandbox } = createSandbox(
      doc(
        "",
        `<p id="out">x</p>`,
        [
          "window.__got = null;",
          "window.addEventListener('message', function (e) { window.__got = e.data; });",
        ].join("\n"),
      ),
    );
    sandbox!.runSource(sandbox!.scripts[0]!);
    const parent = (sandbox!.scope as Record<string, unknown>).parent as {
      postMessage: (message: unknown) => void;
    };
    parent.postMessage({
      channel: "forje:data",
      source: "forje-artifact",
      app: "demo-1",
      id: "demo-1-1",
      op: "list",
      collection: "tasks",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const got = (sandbox!.scope as Record<string, unknown>).__got as {
      ok: boolean;
      data: unknown;
    } | null;
    expect(got?.ok).toBe(true);
    expect(got?.data).toEqual([]);
  });
});

describe("createSandbox", () => {
  test("skips with a reason instead of throwing", () => {
    expect(createSandbox("<html><body>x</body></html>")).toEqual({
      sandbox: null,
      skipReason: "artifact has no inline JavaScript",
    });
    expect(createSandbox(doc("", "", "while(true){}")).skipReason).toMatch(
      /infinite loop/,
    );
  });

  test("seeds elements with their markup content and attributes", () => {
    const html = doc(
      "",
      `<h1 id="title">Bloom Tasks</h1><input id="qty" value="7" min="1"><button id="save" disabled>Save</button>`,
      "var noop = 1;",
    );
    const { sandbox } = createSandbox(html);
    expect(sandbox).not.toBeNull();
    const title = sandbox!.elementsById.get("title") as Record<string, unknown>;
    const qty = sandbox!.elementsById.get("qty") as Record<string, unknown>;
    const save = sandbox!.elementsById.get("save") as Record<string, unknown>;
    expect(title.textContent).toBe("Bloom Tasks");
    expect(qty.value).toBe("7");
    expect(qty.getAttribute("min")).toBe("1");
    expect(save.disabled).toBe(true);
    expect(sandbox!.controls).toHaveLength(2);
  });

  test("keeps the text an element holds beside its child", () => {
    // A status badge is a dot span plus the status word. The word comes after
    // a child element, and dropping it made a correct app's badge read as
    // empty, so its tests failed with `expected "" toContain "Paid"`.
    const html = doc(
      "",
      `<div id="list"></div>`,
      "document.getElementById('list').innerHTML = '<span class=\"badge\"><span class=\"dot\"></span>Paid</span>';\n",
    );
    const { sandbox } = createSandbox(html);
    for (const source of sandbox!.scripts) sandbox!.runSource(source);
    const list = sandbox!.elementsById.get("list") as Record<string, unknown>;
    const badge = (
      list.querySelector as (s: string) => Record<string, unknown>
    )(".badge");
    expect(badge.textContent).toBe("Paid");
    expect(String(list.innerHTML)).toContain("Paid");
    // The child is still there, not replaced by the text.
    expect(
      (badge.querySelector as (s: string) => unknown)(".dot"),
    ).not.toBeNull();
  });

  test("window IS the global object, as in a browser", () => {
    const html = doc(
      "",
      `<div id="out"></div>`,
      [
        "window.Api = { ping: function () { return 'pong'; } };",
        // Bare global lookup of something the script just put on window:
        "document.getElementById('out').textContent = Api.ping();",
      ].join("\n"),
    );
    const { sandbox } = createSandbox(html);
    for (const source of sandbox!.scripts) sandbox!.runSource(source);
    const out = sandbox!.elementsById.get("out") as Record<string, unknown>;
    expect(out.textContent).toBe("pong");
  });

  test("runs an inline onsubmit attribute when the submit event is dispatched", () => {
    // A self-written test often calls form.dispatchEvent(new Event("submit"))
    // or form.requestSubmit(). happy-dom never calls the inline attribute, so
    // the form did nothing and the test failed against a working app.
    const html = doc(
      "",
      '<form id="f" onsubmit="window.__saved=this.querySelector(\'#n\').value; return false"><input id="n" value="Ann"><button id="b">Add</button></form>',
      "var noop = 1;",
    );
    const { sandbox } = createSandbox(html);
    expect(sandbox).not.toBeNull();
    const docEl = sandbox!.scope.document as {
      getElementById: (id: string) => MockElement;
    };
    const form = docEl.getElementById("f");
    const event = new (sandbox!.scope.Event as new (
      t: string,
      i: unknown,
    ) => Event)("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(event);
    expect((sandbox!.scope as Record<string, unknown>).__saved).toBe("Ann");
    expect(event.defaultPrevented).toBe(true);
  });

  test("a decimal amount with a matching step is valid, so submit runs", () => {
    // happy-dom marked 15.00 invalid for min="0.01" step="0.01" and blocked
    // the submit, so a working expense form failed its own tests every round.
    const html = doc(
      "",
      '<form id="f" onsubmit="window.__added=event.target.querySelector(\'#amt\').value"><input id="amt" type="number" min="0.01" step="0.01" value="15.00"><button id="b" type="submit">Add</button></form>',
      "var noop = 1;",
    );
    const { sandbox } = createSandbox(html);
    expect(sandbox).not.toBeNull();
    const docEl = sandbox!.scope.document as {
      getElementById: (id: string) => MockElement;
    };
    const amount = docEl.getElementById("amt");
    expect(amount.validity.stepMismatch).toBe(false);
    expect(amount.validity.valid).toBe(true);
    docEl.getElementById("b").click();
    expect((sandbox!.scope as Record<string, unknown>).__added).toBe("15.00");
  });

  test("reports the handler error a click swallowed", () => {
    const html = doc(
      "",
      `<button id="b">Go</button>`,
      [
        "document.getElementById('b').addEventListener('click', function () {",
        "  const missing = null;",
        "  missing.ping();",
        "});",
      ].join("\n"),
    );
    const { sandbox } = createSandbox(html);
    for (const source of sandbox!.scripts) sandbox!.runSource(source);
    expect(sandbox!.drainInteractionErrors()).toEqual([]);
    // element.click() (what a self-written test calls) must not lose the error.
    (sandbox!.elementsById.get("b") as { click: () => void }).click();
    expect(sandbox!.drainInteractionErrors()[0]).toMatch(/TypeError/);
    expect(sandbox!.drainInteractionErrors()).toEqual([]);
  });

  test("top-level let stays a live global across scripts", () => {
    // A test file reading `state` after the app reassigned it must see the
    // current value, and its own assignment must reach the app's variable.
    const html = doc(
      "",
      `<div id="out"></div>`,
      "let state = { people: [] };\nwindow.load = function () { state = { people: ['Ann'] }; };",
    );
    const { sandbox } = createSandbox(html);
    expect(sandbox).not.toBeNull();
    for (const source of sandbox!.scripts) sandbox!.runSource(source);
    (sandbox!.scope as { load: () => void }).load();
    sandbox!.runSource(
      "window.__seen = state.people.length; state.people.push('Bob'); window.__after = state.people.length;",
    );
    const scope = sandbox!.scope as Record<string, unknown>;
    expect(scope.__seen).toBe(1);
    expect(scope.__after).toBe(2);
  });

  test("top-level declarations shadow window built-ins and one-line statements export too", () => {
    // `window.name` exists, so the old `in window` guard skipped a top-level
    // `let name`; the test then read the window's name instead of the app's.
    const html = doc(
      "",
      `<div id="out"></div>`,
      "let name = 'Bob'; let status = 'open';\nwindow.setName = function (v) { name = v; };",
    );
    const { sandbox } = createSandbox(html);
    for (const source of sandbox!.scripts) sandbox!.runSource(source);
    sandbox!.runSource(
      "window.__seen = name + '/' + status; setName('Sue'); window.__after = name;",
    );
    const scope = sandbox!.scope as Record<string, unknown>;
    expect(scope.__seen).toBe("Bob/open");
    expect(scope.__after).toBe("Sue");
    expect(scope.name).toBe("Sue");
  });

  test("a window property the script assigned itself is not replaced by a binding", () => {
    const html = doc(
      "",
      `<div id="out"></div>`,
      "window.total = function () { return 9; };\nlet total = 1;",
    );
    const { sandbox } = createSandbox(html);
    for (const source of sandbox!.scripts) sandbox!.runSource(source);
    expect((sandbox!.scope.total as () => number)()).toBe(9);
  });

  test("an inline handler runs once, in bubble phase only", () => {
    // Non-bubbling events never reach an ancestor's onclick in a browser.
    const html = doc(
      "",
      `<div id="p" onclick="window.__runs = (window.__runs || 0) + 1"><button id="c">x</button></div>`,
      "var noop = 1;",
    );
    const { sandbox } = createSandbox(html);
    const d = sandbox!.scope.document as {
      getElementById: (id: string) => MockElement;
    };
    const EventCtor = sandbox!.scope.Event as new (
      t: string,
      i: unknown,
    ) => Event;
    d
      .getElementById("c")
      .dispatchEvent(new EventCtor("click", { bubbles: false }));
    expect(sandbox!.scope.__runs).toBeUndefined();
    d
      .getElementById("c")
      .dispatchEvent(new EventCtor("click", { bubbles: true }));
    expect(sandbox!.scope.__runs).toBe(1);
  });

  test("stepMismatch uses the value attribute as step base when min is absent", () => {
    const html = doc(
      "",
      `<input id="a" type="number" step="0.01" value="0.005">`,
      "var noop = 1;",
    );
    const { sandbox } = createSandbox(html);
    const input = (
      sandbox!.scope.document as {
        getElementById: (id: string) => { validity: { stepMismatch: boolean } };
      }
    ).getElementById("a");
    expect(input.validity.stepMismatch).toBe(false);
  });

  test("inlineHandlersFor maps controls to their handler expression", () => {
    const html = doc(
      "",
      `<button id="a" onclick="one()">A</button><input id="b" oninput="two()">`,
      "function one(){} function two(){}",
    );
    expect([...inlineHandlersFor(html).entries()]).toEqual([
      [0, "one()"],
      [1, "two()"],
    ]);
  });

  test("re-rendering via innerHTML replaces the old subtree in document queries", () => {
    // The registry backing document.querySelectorAll used to be append-only, so
    // every re-render stacked new nodes on top of stale ones and a filtered
    // list read as longer than the DOM actually was.
    const html = doc(
      "",
      `<ul id="list"></ul>`,
      [
        "const list = document.getElementById('list');",
        'list.innerHTML = \'<li class="row">a</li><li class="row">b</li>\';',
        "list.innerHTML = '<li class=\"row\">only</li>';",
      ].join("\n"),
    );
    const { sandbox } = createSandbox(html);
    for (const source of sandbox!.scripts) sandbox!.runSource(source);
    const rows = (
      sandbox!.scope.document as Record<
        string,
        { querySelectorAll: (s: string) => unknown[] }
      >
    ).querySelectorAll(".row");
    expect(rows).toHaveLength(1);
  });

  test("builds a real <body> tree from the document markup", () => {
    // document.body used to be an empty shell: the page markup was never
    // parsed into it, so verification could not see what the user sees.
    const html = doc(
      "",
      `<h1 id="title">Ledger</h1><ul id="rows"><li class="row">Seed row</li></ul>`,
      "var noop = 1;",
    );
    const { sandbox } = createSandbox(html);
    expect(sandbox).not.toBeNull();
    const docEl = sandbox!.scope.document as Record<string, unknown>;
    const body = docEl.body as Record<string, unknown>;
    expect(
      (body.querySelectorAll as (s: string) => unknown[])(".row"),
    ).toHaveLength(1);
    expect(sandbox!.renderedText()).toContain("Seed row");
    expect(sandbox!.emptyRegions()).toEqual([]);
  });

  test("an element proxy never fabricates nodes for unknown properties", () => {
    // JSON.stringify probes .toJSON on every value it walks. The proxy's
    // fallback used to answer unknown props with a fake-element factory, so
    // serializing a NodeList polluted it with placeholder nodes.
    const html = doc("", `<div id="box">x</div>`, "void 0;");
    const { sandbox } = createSandbox(html);
    const docEl = sandbox!.scope.document as Record<string, unknown>;
    const list = (docEl.querySelectorAll as (s: string) => unknown[])("#box");
    // Must not throw, and must not turn the node into a fabricated placeholder.
    const text = JSON.stringify(list);
    expect(text).not.toContain("TOJSON");
    expect(list).toHaveLength(1);
  });
});

describe("empty-thing verification", () => {
  test("a data region still empty after boot is a blocker", () => {
    // The failure the user actually meets inside a built tool: the container
    // renders and the code runs, but nothing was ever put in it.
    const html = doc(
      "",
      `<h1>Invoice Dashboard</h1><ul id="invoice-list"></ul>`,
      "var noop = 1;",
    );
    const result = smokeTestHtml(html);
    expect(result.executed).toBe(true);
    expect(result.emptyRegions).toContain("#invoice-list");
    const issues = smokeIssues(result);
    const finding = issues.find((i) => i.code === "empty-regions");
    expect(finding).toBeDefined();
    expect(finding!.severity).toBe("blocker");
    expect(finding!.message).toMatch(/invoice-list/);
  });

  test("a page that renders no text at all is a blocker", () => {
    const html = doc("", `<div id="app"></div>`, "var noop = 1;");
    const result = smokeTestHtml(html);
    expect(result.bodyChars).toBe(0);
    const issues = smokeIssues(result);
    expect(
      issues.some((i) => i.code === "empty-page" && i.severity === "blocker"),
    ).toBe(true);
  });

  test("a fully seeded app has no emptiness findings", () => {
    const html = doc(
      "",
      `<h1>Task Board</h1><ul id="task-list"><li class="task">Write tests</li><li class="task">Ship it</li></ul><button id="add">Add</button>`,
      [
        "document.getElementById('add').addEventListener('click', function(){",
        "  var list = document.getElementById('task-list');",
        "  var li = document.createElement('li');",
        "  li.className = 'task';",
        "  li.textContent = 'New';",
        "  list.appendChild(li);",
        "});",
      ].join("\n"),
    );
    const result = smokeTestHtml(html);
    expect(result.executed).toBe(true);
    expect(result.bodyChars).toBeGreaterThan(10);
    expect(result.emptyRegions).toEqual([]);
    expect(smokeIssues(result)).toEqual([]);
  });

  test("describeRender shows what the user sees — for the repair prompt", () => {
    // A rebuild that never sees its own render repeats the same mistakes, so
    // the repair prompt is fed this snapshot of the booted page.
    const clean = smokeTestHtml(
      doc(
        "",
        `<h1>Board</h1><ul id="task-list"><li class="task">A</li></ul>`,
        "var noop = 1;",
      ),
    );
    const cleanView = describeRender(clean);
    expect(cleanView).toContain("visible text");
    expect(cleanView).toContain("still EMPTY: none");

    const broken = smokeTestHtml(
      doc("", `<h1>Board</h1><ul id="task-list"></ul>`, "var noop = 1;"),
    );
    expect(describeRender(broken)).toContain("#task-list");

    const notRunnable = smokeTestHtml(doc("", "<div>x</div>"));
    expect(describeRender(notRunnable)).toContain("NOT RUNNABLE");
  });

  test("regions the user fills by acting (search results) are not defects", () => {
    const html = doc(
      "",
      `<h1>Shop</h1><input id="q"><div id="search-results"></div>`,
      "var noop = 1;",
    );
    const result = smokeTestHtml(html);
    expect(result.emptyRegions).toEqual([]);
    expect(smokeIssues(result)).toEqual([]);
  });

  test("a canvas-drawn page is not falsely flagged as an empty page", () => {
    // A chart app draws its visuals on <canvas> — its DOM text can be sparse
    // by design, so emptiness must not be judged on text alone.
    const html = doc(
      "",
      `<h1>Chart</h1><canvas id="chart" width="400" height="200"></canvas>`,
      [
        "var cv = document.getElementById('chart');",
        "var ctx = cv.getContext('2d');",
        "ctx.clearRect(0, 0, 400, 200);",
        "ctx.fillRect(10, 10, 100, 50);",
      ].join("\n"),
    );
    const result = smokeTestHtml(html);
    expect(result.executed).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.canvas).toBe(true);
    expect(smokeIssues(result).some((i) => i.code === "empty-page")).toBe(
      false,
    );
    expect(describeRender(result)).toContain("plus canvas drawing");
  });
});

describe("canvas + animation APIs (chart/trading apps)", () => {
  test("getContext('2d') returns a full drawing context", () => {
    // The failure that blocked every scalper-bot rebuild: getContext returned
    // nothing, so ctx.clearRect threw on boot in every repair round.
    const html = doc(
      "",
      `<canvas id="chart"></canvas>`,
      [
        "var cv = document.getElementById('chart');",
        "var ctx = cv.getContext('2d');",
        "ctx.clearRect(0, 0, 10, 10);",
        "ctx.fillRect(0, 0, 5, 5);",
        "ctx.strokeRect(0, 0, 5, 5);",
        "ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(5, 5); ctx.stroke();",
        "ctx.fillText('hi', 2, 2);",
        "ctx.measureText('hi').width;",
        "var g = ctx.createLinearGradient(0, 0, 10, 0);",
        "g.addColorStop(0, '#000');",
        "ctx.fillStyle = g;",
        "var img = ctx.createImageData(2, 2);",
        "img.data.length;",
      ].join("\n"),
    );
    const result = smokeTestHtml(html);
    expect(result.executed).toBe(true);
    expect(result.errors).toEqual([]);
  });

  test("a requestAnimationFrame-driven chart loop runs without crashing", () => {
    const html = doc(
      "",
      `<canvas id="chart"></canvas><button id="start">Start</button>`,
      [
        "var cv = document.getElementById('chart');",
        "var ctx = cv.getContext('2d');",
        "var running = false;",
        "function frame(t){",
        "  if (!running) return;",
        "  ctx.clearRect(0, 0, 100, 100);",
        "  ctx.fillRect(0, 0, 10, 10);",
        "  requestAnimationFrame(frame);",
        "}",
        "document.getElementById('start').addEventListener('click', function(){",
        "  running = true;",
        "  requestAnimationFrame(frame);",
        "});",
      ].join("\n"),
    );
    const result = smokeTestHtml(html);
    expect(result.executed).toBe(true);
    expect(result.errors).toEqual([]);
    expect(smokeIssues(result)).toEqual([]);
  });

  test("counts data a timer paints after it is queued", () => {
    // A browser runs setTimeout before a user looks at the page. The harness
    // used to record the callback and never run it, so a table filled this way
    // counted as empty and the build was repaired for a page that works.
    const html = doc(
      "",
      `<h1>Invoices</h1><table><tbody id="invoiceRows"></tbody></table>`,
      [
        "setTimeout(function(){",
        "  document.getElementById('invoiceRows').innerHTML =",
        "    '<tr><td>INV-2026-001</td></tr><tr><td>INV-2026-002</td></tr>';",
        "}, 400);",
      ].join("\n"),
    );
    const result = smokeTestHtml(html);
    expect(result.executed).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.emptyRegions).toEqual([]);
    expect(result.bodyChars).toBeGreaterThan("INV-2026-001".length);
    expect(smokeIssues(result)).toEqual([]);
  });

  test("a timer loop is capped instead of hanging the run", () => {
    const html = doc(
      "",
      `<p id="ticks">0</p>`,
      [
        "var ticks = 0;",
        "function frame(){",
        "  ticks++;",
        "  document.getElementById('ticks').textContent = String(ticks);",
        "  setTimeout(frame, 16);",
        "}",
        "setTimeout(frame, 16);",
      ].join("\n"),
    );
    // Returning at all is the point: an uncapped drain would spin forever.
    const result = smokeTestHtml(html);
    expect(result.executed).toBe(true);
    expect(result.bodyChars).toBeGreaterThan(0);
    // The loop ran a bounded number of times, not forever.
    const { sandbox } = createSandbox(html);
    sandbox!.runSource(sandbox!.scripts[0]!);
    sandbox!.drainTimers();
    const ticks = Number(sandbox!.renderedText());
    expect(ticks).toBeGreaterThan(0);
    expect(ticks).toBeLessThanOrEqual(1000);
  });

  test("a cleared timer never runs", () => {
    const html = doc(
      "",
      `<p id="out">start</p>`,
      [
        "var id = setTimeout(function(){ document.getElementById('out').textContent = 'late'; }, 10);",
        "clearTimeout(id);",
      ].join("\n"),
    );
    const { sandbox } = createSandbox(html);
    sandbox!.runSource(sandbox!.scripts[0]!);
    expect(sandbox!.drainTimers()).toEqual([]);
    expect(sandbox!.renderedText()).not.toContain("late");
  });

  test("new Image() loads a data: URL instead of throwing", () => {
    // Chart tools draw sprites/icons via Image. A missing global would throw
    // on boot every round, exactly like the old canvas gap.
    const html = doc(
      "",
      `<canvas id="chart"></canvas>`,
      [
        "var ctx = document.getElementById('chart').getContext('2d');",
        "var img = new Image();",
        "img.onload = function(){ ctx.drawImage(img, 0, 0); };",
        "img.src = 'data:image/png;base64,iVBORw0KGgo=';",
      ].join("\n"),
    );
    const result = smokeTestHtml(html);
    expect(result.executed).toBe(true);
    expect(result.errors).toEqual([]);
  });

  test("a canvas-only trading dashboard renders clean with seeded data", () => {
    const html = doc(
      "<style>body{color:#0f0}</style>",
      [
        `<h1>BTC/USDT</h1>`,
        `<canvas id="price-chart" width="600" height="240"></canvas>`,
        `<table id="trades"><tbody>`,
        `<tr><td>Buy 0.05</td><td>64,120</td></tr>`,
        `<tr><td>Sell 0.05</td><td>64,180</td></tr>`,
        `</tbody></table>`,
        `<button id="run">Run bot</button>`,
      ].join(""),
      [
        "var cv = document.getElementById('price-chart');",
        "var ctx = cv.getContext('2d');",
        "function draw(){ ctx.clearRect(0, 0, 600, 240); ctx.strokeRect(0, 0, 600, 240); }",
        "draw();",
        "document.getElementById('run').addEventListener('click', draw);",
      ].join("\n"),
    );
    const result = smokeTestHtml(html);
    expect(result.errors).toEqual([]);
    expect(result.emptyRegions).toEqual([]);
    expect(smokeIssues(result)).toEqual([]);
  });

  test("input.value is always a string, as in a browser", () => {
    // `input.value = 300000` stores "300000" in a browser. Keeping the number
    // made a correct reset-defaults test fail on every round.
    const html = doc(
      "",
      `<input id="loan"><button id="reset">Reset</button>`,
      [
        "document.getElementById('reset').addEventListener('click', function(){",
        "  document.getElementById('loan').value = 300000;",
        "});",
      ].join("\n"),
    );
    const { sandbox } = createSandbox(html);
    if (!sandbox) throw new Error("sandbox did not build");
    for (const source of sandbox.scripts) sandbox.runSource(source);
    sandbox.fireDocumentReady();
    const input = sandbox.scope.document as {
      getElementById: (id: string) => { value: unknown; click: () => void };
    };
    const loan = input.getElementById("loan");
    input.getElementById("reset").click();
    expect(loan.value).toBe("300000");
  });

  test("an export button can build a Blob and a download URL", () => {
    // Every CSV/PNG export does `URL.createObjectURL(new Blob([...]))`. An
    // empty Blob stand-in made that throw "createObjectURL expects a Blob
    // object", so the builder repaired a working export and the report called
    // the build broken.
    const html = doc(
      "",
      `<table><tbody><tr><td>1</td></tr></tbody></table><button id="export">Export CSV</button>`,
      [
        "document.getElementById('export').addEventListener('click', function(){",
        "  var blob = new Blob(['month,payment\\n1,1200'], { type: 'text/csv' });",
        "  var url = URL.createObjectURL(blob);",
        "  var a = document.createElement('a');",
        "  a.href = url;",
        "  a.download = 'schedule.csv';",
        "  a.click();",
        "  URL.revokeObjectURL(url);",
        "});",
      ].join("\n"),
    );
    const result = smokeTestHtml(html);
    expect(result.executed).toBe(true);
    expect(result.errors).toEqual([]);
  });
});
