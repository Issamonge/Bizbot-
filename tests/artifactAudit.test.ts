import { describe, expect, test } from "bun:test";
import {
  auditAccessibility,
  auditArtifactHtml,
  checkScriptSyntax,
  clearContrastCache,
  contrastCacheSize,
  contrastFindings,
  countSeededRecords,
  formatAuditReport,
  formatCriticContrastAudit,
  hasBlockingIssues,
  parseCriticReport,
} from "../src/lib/artifactAudit";

/** A realistic, sandbox-legal artifact used as the "clean" baseline. */
function goodArtifact(): string {
  const rows = Array.from(
    { length: 10 },
    (_, i) =>
      `{ name: "Item ${i + 1}", price: ${10 + i}, category: "Tools", rating: ${3 + (i % 2)}, stock: ${5 + i} }`,
  ).join(",\n  ");
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>Gadget Store</title>",
    "<style>",
    "body{background:#0b0b0f;color:#e8e8ea;font-family:system-ui,sans-serif;margin:0;padding:32px}",
    ".grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:18px}",
    ".card{background:#17171d;border:1px solid #26262e;border-radius:14px;padding:16px}",
    "button{background:#f97316;border:0;color:#111;border-radius:10px;padding:10px 16px;cursor:pointer}",
    "input{background:#101016;border:1px solid #2b2b34;color:inherit;border-radius:10px;padding:10px}",
    "</style>",
    "</head>",
    "<body>",
    "<header><h1>Gadget Store</h1><p>Hand-picked tools, shipped in 48 hours.</p></header>",
    '<nav><a href="#catalog">Catalog</a> <a href="#about">About</a> <a href="#join">Join</a></nav>',
    '<section id="catalog"><input id="q" aria-label="Search gadgets" placeholder="Search gadgets"><button id="go">Search</button>',
    '<div id="list" class="grid"></div></section>',
    '<section id="about"><h2>Why us</h2><p>Every gadget is tested in-house for 30 days.</p></section>',
    '<form id="signup"><input id="email" type="email" required aria-label="Email address" placeholder="you@shop.com">',
    '<button type="submit">Get early access</button><p id="err" role="alert"></p></form>',
    "<script>",
    "const products = [",
    `  ${rows}`,
    "];",
    "function render(items){",
    '  const el = document.getElementById("list");',
    '  el.innerHTML = items.length ? items.map(p => `<div class="card"><h3>${p.name}</h3><p>$${p.price}</p></div>`).join("") : "<p>No matches</p>";',
    "}",
    'document.getElementById("go").addEventListener("click", () => {',
    '  const term = document.getElementById("q").value.toLowerCase();',
    "  render(products.filter(p => p.name.toLowerCase().includes(term)));",
    "});",
    'document.getElementById("signup").addEventListener("submit", (e) => {',
    "  e.preventDefault();",
    '  const email = document.getElementById("email");',
    '  const err = document.getElementById("err");',
    "  if (!email.value.includes('@')) { err.textContent = 'Enter a valid email'; return; }",
    "  err.textContent = '';",
    '  document.getElementById("signup").innerHTML = "<p>You are on the list.</p>";',
    "});",
    "render(products);",
    "</script>",
    "</body>",
    "</html>",
  ].join("\n");
}

describe("auditArtifactHtml", () => {
  test("the clean baseline is big enough to clear the size check", () => {
    expect(goodArtifact().length).toBeGreaterThan(2500);
  });

  test("a complete, seeded, offline-safe artifact has no blockers", () => {
    const blockers = auditArtifactHtml(goodArtifact()).filter(
      (i) => i.severity === "blocker",
    );
    expect(blockers).toEqual([]);
  });

  test("a well-built artifact reports no warnings either", () => {
    expect(auditArtifactHtml(goodArtifact())).toEqual([]);
  });

  test("flags a truncated document", () => {
    const html = goodArtifact().replace(/<\/body>\s*<\/html>\s*$/, "");
    expect(auditArtifactHtml(html).map((i) => i.code)).toContain(
      "unclosed-html",
    );
  });

  test("flags an unclosed script block", () => {
    const html = goodArtifact().replace(/<\/script>\s*<\/body>/, "</body>");
    expect(auditArtifactHtml(html).map((i) => i.code)).toContain(
      "unclosed-script",
    );
  });

  test("flags remote resources but not inline SVG namespaces", () => {
    const withCdn = goodArtifact().replace(
      "<title>",
      '<link rel="stylesheet" href="https://cdn.tailwindcss.com">\n<title>',
    );
    expect(auditArtifactHtml(withCdn).map((i) => i.code)).toContain(
      "external-resource",
    );

    const withSvg = goodArtifact().replace(
      "<header>",
      '<header><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>',
    );
    expect(auditArtifactHtml(withSvg).map((i) => i.code)).not.toContain(
      "external-resource",
    );
  });

  test("flags external scripts and network calls", () => {
    const external = goodArtifact().replace(
      "<script>",
      '<script src="https://cdn.example.com/react.js">',
    );
    expect(auditArtifactHtml(external).map((i) => i.code)).toContain(
      "external-script",
    );

    const fetching = goodArtifact().replace(
      "render(products);",
      'fetch("https://api.example.com/products");',
    );
    expect(auditArtifactHtml(fetching).map((i) => i.code)).toContain(
      "network-call",
    );
  });

  test("flags interactive controls with no JavaScript", () => {
    const html = goodArtifact().replace(/<script>[\s\S]*?<\/script>/, "");
    expect(auditArtifactHtml(html).map((i) => i.code)).toContain("no-script");
  });

  test("warns when the artifact opens empty", () => {
    const empty = goodArtifact().replace(
      /const products = \[[\s\S]*?\];/,
      "const products = [];",
    );
    const warn = auditArtifactHtml(empty).find(
      (i) => i.code === "no-seed-data",
    );
    expect(warn?.severity).toBe("warning");
  });

  test("warns on placeholder copy, blocking dialogs, and missing head tags", () => {
    const rough = [
      "<!DOCTYPE html>",
      "<html>",
      "<head></head>",
      "<body>",
      "<h1>My Site</h1>",
      "<p>Lorem ipsum dolor sit amet</p>",
      '<button id="a">Go</button>',
      '<script>alert("hi"); const data = [];</script>',
      "</body>",
      "</html>",
    ].join("\n");
    const codes = auditArtifactHtml(rough).map((i) => i.code);
    expect(codes).toContain("no-title");
    expect(codes).toContain("no-viewport");
    expect(codes).toContain("no-css");
    expect(codes).toContain("placeholder-text");
    expect(codes).toContain("blocking-dialog");
    expect(codes).toContain("too-small");
  });

  test("blocks a trading tool that gambles with Math.random()", () => {
    // A "scalper bot" whose prices/signals come from Math.random() is a slot
    // machine, not a trading tool — it must be rejected before it ships.
    const gambler = goodArtifact()
      .replace("Gadget Store", "Scalper Trading Bot")
      .replace(
        "render(products);",
        [
          "const candles = [];",
          "for (let i = 0; i < 30; i++) candles.push(60000 + Math.random() * 9000);",
          "function signal(){ return Math.random() > 0.5 ? 'BUY' : 'SELL'; }",
          "console.log(signal(), candles);",
          "render(products);",
        ].join("\n"),
      );
    const issue = auditArtifactHtml(gambler).find(
      (i) => i.code === "gambling-logic",
    );
    expect(issue?.severity).toBe("blocker");
  });

  test("a game of chance may use Math.random()", () => {
    // Dice/poker/slots: randomness IS the feature, so it is not gambling ware.
    const dice = goodArtifact()
      .replace("Gadget Store", "Dice Game")
      .replace(
        "render(products);",
        "const roll = Math.floor(Math.random() * 6) + 1; console.log(roll); render(products);",
      );
    expect(auditArtifactHtml(dice).map((i) => i.code)).not.toContain(
      "gambling-logic",
    );
  });

  test("a non-trading tool with Math.random() gets a warning, not a block", () => {
    const loose = goodArtifact().replace(
      "render(products);",
      "const wobble = Math.random() * 4; console.log(wobble); render(products);",
    );
    const issue = auditArtifactHtml(loose).find(
      (i) => i.code === "non-deterministic",
    );
    expect(issue?.severity).toBe("warning");
    expect(auditArtifactHtml(loose).map((i) => i.code)).not.toContain(
      "gambling-logic",
    );
  });

  test("a fixed-seed trading engine is clean", () => {
    // The taught pattern: deterministic demo series + real indicator math.
    const engine = goodArtifact()
      .replace("Gadget Store", "Scalper Trading Bot")
      .replace(
        "render(products);",
        [
          "function rng(seed){ let s = seed >>> 0; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; }",
          "const rand = rng(42);",
          "const candles = [];",
          "let price = 64000;",
          "for (let i = 0; i < 60; i++) { price += (rand() - 0.5) * 300; candles.push(price); }",
          "function sma(period, i){ let sum = 0; for (let k = i - period + 1; k <= i; k++) sum += candles[k]; return sum / period; }",
          "function signal(i){ return sma(9, i) > sma(21, i) ? 'BUY' : 'SELL'; }",
          "console.log(signal(59), sma(9, 59).toFixed(2));",
          "render(products);",
        ].join("\n"),
      );
    const codes = auditArtifactHtml(engine).map((i) => i.code);
    expect(codes).not.toContain("gambling-logic");
    expect(codes).not.toContain("non-deterministic");
  });

  test("an empty document is a single blocker", () => {
    const issues = auditArtifactHtml("");
    expect(issues.length).toBe(1);
    expect(issues[0]!.severity).toBe("blocker");
  });
});

describe("countSeededRecords", () => {
  test("counts object-literal demo records", () => {
    expect(countSeededRecords(goodArtifact())).toBeGreaterThanOrEqual(8);
  });

  test("returns 0 for an artifact with no scripts", () => {
    expect(countSeededRecords("<!DOCTYPE html><html></html>")).toBe(0);
  });
});

describe("hasBlockingIssues / formatAuditReport", () => {
  test("separates blockers from warnings", () => {
    const emptyish = goodArtifact().replace(
      /const products = \[[\s\S]*?\];/,
      "const products = [];",
    );
    expect(hasBlockingIssues(auditArtifactHtml(emptyish))).toBe(false);
    expect(hasBlockingIssues(auditArtifactHtml("nope"))).toBe(true);
  });

  test("renders a checklist the coder model can act on", () => {
    const lines = formatAuditReport(auditArtifactHtml("<!DOCTYPE html><p>x"));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines[0]!.startsWith("- [")).toBe(true);
  });
});

describe("parseCriticReport", () => {
  test("treats a PASS verdict as no issues", () => {
    expect(parseCriticReport("PASS")).toEqual([]);
    expect(
      parseCriticReport("OK — the artifact is complete and usable."),
    ).toEqual([]);
  });

  test("extracts bullet issues and strips labels", () => {
    const raw = [
      "Here is what I found:",
      "- [blocker] The pricing table has no rows",
      "- Issue 2: search box is wired to nothing",
      "- * Lorem ipsum left in the footer",
      "No praise.",
    ].join("\n");
    const issues = parseCriticReport(raw);
    expect(issues.length).toBe(3);
    expect(issues[0]).toBe("The pricing table has no rows");
    expect(issues[1]!.startsWith("search box")).toBe(true);
    expect(issues[2]).toBe("Lorem ipsum left in the footer");
  });

  test("drops empty bullets and caps the list at 8 items", () => {
    const raw = Array.from(
      { length: 12 },
      (_, i) => `- missing section number ${i + 1}`,
    ).join("\n");
    expect(parseCriticReport(raw).length).toBe(8);
  });

  test("a prose complaint with no bullets still counts as one issue", () => {
    const issues = parseCriticReport(
      "The add-to-cart button never updates the cart total anywhere in the file.",
    );
    expect(issues.length).toBe(1);
  });

  test("ignores empty and summary-only output", () => {
    expect(parseCriticReport("")).toEqual([]);
    expect(parseCriticReport("Summary: looks fine to me overall")).toEqual([]);
  });
});

describe("checkScriptSyntax", () => {
  const doc = (js: string, attrs = ""): string =>
    [
      "<!DOCTYPE html>",
      '<html lang="en">',
      "<head>",
      '<meta charset="utf-8">',
      "<title>t</title>",
      "</head>",
      "<body>",
      `<script${attrs}>${js}</script>`,
      "</body>",
      "</html>",
    ].join("\n");

  test("passes valid JavaScript", () => {
    expect(
      checkScriptSyntax(doc("const a = 1; function f(){ return a + 1 }")),
    ).toBeNull();
  });

  test("catches a truncated script as a blocking issue", () => {
    const issue = checkScriptSyntax(
      doc("function add(a,b){ return a + b; const x = {"),
    );
    expect(issue).not.toBeNull();
    expect(issue!.severity).toBe("blocker");
    expect(issue!.code).toBe("js-syntax-error");
    expect(issue!.message).toMatch(/JavaScript syntax error/);
  });

  test("an unbalanced brace from a cut-off build is a blocker in the audit", () => {
    const issues = auditArtifactHtml(doc("const list = [1,2,"));
    expect(issues.some((i) => i.code === "js-syntax-error")).toBe(true);
    expect(hasBlockingIssues(issues)).toBe(true);
  });

  test("skips module scripts, whose grammar Function() cannot represent", () => {
    expect(
      checkScriptSyntax(
        doc("import x from './y.js'; export default x;", ' type="module"'),
      ),
    ).toBeNull();
  });

  test("empty scripts are not a syntax error", () => {
    expect(checkScriptSyntax(doc("   "))).toBeNull();
    expect(checkScriptSyntax("<!DOCTYPE html><html></html>")).toBeNull();
  });
});

describe("auditAccessibility", () => {
  test("flags low contrast text", () => {
    const html =
      "<!DOCTYPE html><html><head><style>body{background:#ffffff;color:#cccccc}</style></head><body>x</body></html>";
    expect(auditAccessibility(html).map((i) => i.code)).toContain(
      "low-contrast",
    );
  });

  test("checks text on an inherited page background", () => {
    const html =
      '<!DOCTYPE html><html><head><style>body{background:#ffffff}.muted{color:#cccccc}</style></head><body><p class="muted">x</p></body></html>';
    expect(auditAccessibility(html).map((i) => i.code)).toContain(
      "low-contrast",
    );
  });

  test("allows large text at the 3:1 threshold", () => {
    const html =
      "<!DOCTYPE html><html><head><style>body{background:#ffffff}h1{color:#949494;font-size:24px}</style></head><body><h1>x</h1></body></html>";
    expect(auditAccessibility(html).map((i) => i.code)).not.toContain(
      "low-contrast",
    );
  });

  test("flags normal text below 4.5:1", () => {
    const html =
      "<!DOCTYPE html><html><head><style>body{background:#ffffff}p{color:#949494;font-size:16px}</style></head><body><p>x</p></body></html>";
    expect(auditAccessibility(html).map((i) => i.code)).toContain(
      "low-contrast",
    );
  });

  test("supports rgb colors", () => {
    const html =
      "<!DOCTYPE html><html><head><style>body{background:#ffffff;color:rgb(200,200,200)}</style></head><body>x</body></html>";
    expect(auditAccessibility(html).map((i) => i.code)).toContain(
      "low-contrast",
    );
  });

  test("supports hex colors", () => {
    const html =
      "<!DOCTYPE html><html><head><style>body{background:#ffffff;color:#cccccc}</style></head><body>x</body></html>";
    expect(auditAccessibility(html).map((i) => i.code)).toContain(
      "low-contrast",
    );
  });

  test("supports named colors", () => {
    const html =
      "<!DOCTYPE html><html><head><style>body{background:white;color:gray}</style></head><body>x</body></html>";
    expect(auditAccessibility(html).map((i) => i.code)).toContain(
      "low-contrast",
    );
  });

  test("passes good contrast without a warning", () => {
    const html =
      "<!DOCTYPE html><html><head><style>body{background:#ffffff;color:#000000}</style></head><body>x</body></html>";
    expect(auditAccessibility(html).map((i) => i.code)).not.toContain(
      "low-contrast",
    );
  });

  test("flags low contrast inline styles", () => {
    const html =
      '<!DOCTYPE html><html><body style="background:#ffffff;color:#cccccc">x</body></html>';
    expect(auditAccessibility(html).map((i) => i.code)).toContain(
      "low-contrast",
    );
  });

  test("walks inherited inline backgrounds", () => {
    const html =
      '<!DOCTYPE html><html><body><div style="background:#000000"><p style="color:#333333">x</p></div></body></html>';
    expect(auditAccessibility(html).map((i) => i.code)).toContain(
      "low-contrast",
    );
  });

  test("walks class-based inherited backgrounds", () => {
    const html = [
      "<!DOCTYPE html><html><head><style>",
      "body{background:#ffffff}",
      ".card{background:#000000}",
      ".muted{color:#333333}",
      '</style></head><body><div class="card"><p class="muted">x</p></div></body></html>',
    ].join("");
    const issue = auditAccessibility(html).find(
      (i) => i.code === "low-contrast",
    );
    expect(issue).toBeDefined();
    expect(issue?.message).toContain("inherited background");
  });

  test("checks every element that uses a class, not just the first", () => {
    // The first .muted sits on a white card and passes. The second sits on a
    // black card and fails. Checking only the first match hides the real bug.
    const html = [
      "<!DOCTYPE html><html><head><style>",
      "body{background:#ffffff}",
      ".surface{background:#ffffff}",
      ".card{background:#000000}",
      ".muted{color:#333333}",
      "</style></head><body>",
      '<div class="surface"><p class="muted">light</p></div>',
      '<div class="card"><p class="muted">dark</p></div>',
      "</body></html>",
    ].join("");
    const issues = auditAccessibility(html).filter(
      (i) => i.code === "low-contrast",
    );
    expect(issues.length).toBe(1);
    expect(issues[0]!.message).toContain("inherited background (#000000)");
  });

  test("uses the element's own class background over its parent's", () => {
    // A light highlighted row inside a dark card: the row's own rule wins.
    const html = [
      "<!DOCTYPE html><html><head><style>",
      "body{background:#000000}",
      ".card{background:#000000}",
      ".muted{color:#333333}",
      ".highlight{background:#ffffff}",
      "</style></head><body>",
      '<div class="card"><p class="muted highlight">x</p></div>',
      "</body></html>",
    ].join("");
    expect(auditAccessibility(html).map((i) => i.code)).not.toContain(
      "low-contrast",
    );
  });

  test("uses the 3:1 large-text threshold on an inherited class background", () => {
    const html = [
      "<!DOCTYPE html><html><head><style>",
      "body{background:#ffffff}",
      ".card{background:#000000}",
      ".big{color:#555555;font-size:24px}",
      '</style></head><body><div class="card"><p class="big">x</p></div></body></html>',
    ].join("");
    const issue = auditAccessibility(html).find(
      (i) => i.code === "low-contrast",
    );
    expect(issue).toBeDefined();
    expect(issue?.message).toContain("large text");
  });

  test("feeds inherited-background and large-text results to the critic prompt", () => {
    const html = [
      "<!DOCTYPE html><html><head><style>",
      ".card{background:#000000}",
      ".big{color:#555555;font-size:24px}",
      '</style></head><body><div class="card"><p class="big">x</p></div></body></html>',
    ].join("");
    const section = formatCriticContrastAudit(auditAccessibility(html));
    expect(section).toContain("computed from the document's CSS");
    expect(section).toContain("inherited background");
    expect(section).toContain("large text");
    expect(section).toContain("3:1 threshold");
  });

  test("exposes measured colors and ratios for the visual preview", () => {
    const html =
      "<!DOCTYPE html><html><head><style>body{background:#ffffff;color:#cccccc}</style></head><body>x</body></html>";
    const findings = contrastFindings(auditAccessibility(html));
    expect(findings.length).toBe(1);
    expect(findings[0]!.foreground).toBe("#cccccc");
    expect(findings[0]!.background).toBe("#ffffff");
    expect(findings[0]!.threshold).toBe(4.5);
    expect(findings[0]!.large).toBe(false);
    expect(findings[0]!.inherited).toBe(false);
    expect(findings[0]!.ratio).toBeGreaterThan(1);
    expect(findings[0]!.ratio).toBeLessThan(4.5);
  });

  test("caches contrast results by artifact hash", () => {
    clearContrastCache();
    const html =
      "<!DOCTYPE html><html><head><style>body{background:#ffffff;color:#cccccc}</style></head><body>x</body></html>";
    const first = auditAccessibility(html);
    expect(contrastCacheSize()).toBe(1);
    const second = auditAccessibility(html);
    expect(second).toEqual(first);
    expect(contrastCacheSize()).toBe(1);
    auditAccessibility(`${html}\n<!-- changed -->`);
    expect(contrastCacheSize()).toBe(2);
    clearContrastCache();
    expect(contrastCacheSize()).toBe(0);
  });
});
