/**
 * Self-review helpers for the Builder agent.
 *
 * The builder no longer ships its first draft blindly: after generating an
 * artifact it audits the HTML (deterministic checks that never need an LLM),
 * asks a critic model whether the result actually matches the request, and
 * then repairs its own output. Everything in this module is pure so it can be
 * unit-tested without touching the gateway.
 */

export type ArtifactSeverity = "blocker" | "warning";

export interface ArtifactIssue {
  code: string;
  severity: ArtifactSeverity;
  message: string;
}

/** XML namespace URLs are inert identifiers, not network requests. */
const SVG_XMLNS_RE = /(xmlns(?::[\w-]+)?\s*=\s*["'])(?:https?:)?\/\/[^"']*/gi;

/** Remove inert xmlns values so external-request checks don't false-positive. */
function stripInertUrls(html: string): string {
  return html.replace(SVG_XMLNS_RE, '$1"');
}

/** Every inline <script> block with its attributes, in document order. */
function inlineScripts(html: string): Array<{ attrs: string; body: string }> {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map((m) => ({
    attrs: m[1] ?? "",
    body: m[2] ?? "",
  }));
}

function scriptBlocks(html: string): string {
  return inlineScripts(html)
    .map((s) => s.body)
    .join("\n");
}

/**
 * Parse errors that a browser tolerates but `new Function` rejects (top-level
 * return, top-level await, ES module syntax). They are not dead builds, so
 * they must not block a ship.
 */
const BENIGN_SYNTAX_RE =
  /illegal return|return not allowed|await is only valid|await is not defined|'import' and 'export'|cannot use 'import' statement|unexpected token 'export'|unexpected token 'import'/i;

/**
 * Compile every inline script with the JS engine. A generated artifact whose
 * JavaScript does not parse renders as a dead page: every button, form and
 * chat handler silently does nothing. This is the one build failure that no
 * regex audit can see, and it is the most common one after a token-cap
 * truncation, so it is checked before shipping.
 */
export function checkScriptSyntax(html: string): ArtifactIssue | null {
  const scripts = inlineScripts(html);
  for (const [index, script] of scripts.entries()) {
    const body = script.body;
    if (!body.trim()) continue;
    // Module scripts have their own grammar (import/export, top-level await)
    // that Function() cannot represent; their remote imports are already
    // blocked by the network checks, so skip them rather than false-positive.
    if (/\btype\s*=\s*["']module["']/i.test(script.attrs)) continue;
    try {
      // Compiling without calling: syntax only, no side effects.
      new Function(body);
    } catch (err) {
      const detail =
        err instanceof Error ? err.message : "could not be parsed as JavaScript";
      if (BENIGN_SYNTAX_RE.test(detail)) continue;
      return {
        code: "js-syntax-error",
        severity: "blocker",
        message: `Inline script #${index + 1} has a JavaScript syntax error (${detail.slice(0, 160)}) — the page would load dead. Rewrite it so every script parses.`,
      };
    }
  }
  return null;
}

/**
 * Heuristic count of seeded demo records inside the artifact's inline scripts.
 * Data literals look like `{ name: "…" }` / `price: 12` or arrays of strings or
 * numbers. Handlers rarely produce many of these, so a near-zero count means
 * "the artifact opens empty" — the #1 complaint about generated tools.
 */
export function countSeededRecords(html: string): number {
  const js = scriptBlocks(html);
  if (!js) return 0;
  const fieldHits =
    js.match(
      /[{,]\s*(?:id|name|title|label|price|amount|qty|quantity|date|status|category|rating|stock|email|phone|address|tag)\s*:/gi,
    ) ?? [];
  const stringItems = js.match(/["'][^"'\n]{3,}["']\s*,\s*["']/g) ?? [];
  const numberItems = js.match(/\[\s*-?\d+(?:\.\d+)?\s*(?:,|\])/g) ?? [];
  return Math.max(fieldHits.length, stringItems.length, numberItems.length);
}

/**
 * Deterministic pre-ship audit of a generated artifact. Blockers are hard
 * sandbox/contract violations (the file would be broken or offline-hostile);
 * warnings are quality gaps worth surfacing to the critic/repair pass.
 */
export function auditArtifactHtml(html: string): ArtifactIssue[] {
  const issues: ArtifactIssue[] = [];
  const add = (
    code: string,
    severity: ArtifactSeverity,
    message: string,
  ): void => {
    issues.push({ code, severity, message });
  };
  if (!html || html.trim().length === 0) {
    add("empty", "blocker", "The artifact is empty.");
    return issues;
  }

  if (!/<!DOCTYPE\s+html/i.test(html)) {
    add("no-doctype", "blocker", "The file must start with <!DOCTYPE html>.");
  }
  if (!/<html[\s>]/i.test(html)) {
    add("no-html-root", "blocker", "There is no <html> root element.");
  }
  if (!/<\/html>\s*$/i.test(html.trim())) {
    add(
      "unclosed-html",
      "blocker",
      "The document ends before </html> — the file is cut off.",
    );
  }

  const openScripts = (html.match(/<script\b/gi) ?? []).length;
  const closedScripts = (html.match(/<\/script>/gi) ?? []).length;
  if (openScripts > closedScripts) {
    add(
      "unclosed-script",
      "blocker",
      "A <script> block is never closed — the file is truncated.",
    );
  }

  const scrubbed = stripInertUrls(html);
  if (/<script[^>]+\bsrc\s*=/i.test(html)) {
    add(
      "external-script",
      "blocker",
      "Scripts must be inline — remove every src= attribute on <script>.",
    );
  }
  if (/(?:src|href)\s*=\s*["'](?:https?:)?\/\//i.test(scrubbed)) {
    add(
      "external-resource",
      "blocker",
      "No external requests are allowed — remove remote src/href URLs (no CDNs, no image URLs).",
    );
  }
  if (/@import\s+(?:url\()?[\s"']?(?:https?:)?\/\//i.test(scrubbed)) {
    add(
      "external-css-import",
      "blocker",
      "Remove the remote @import — CSS must be inline.",
    );
  }
  if (/url\(\s*["']?(?:https?:)?\/\//i.test(scrubbed)) {
    add(
      "external-css-url",
      "blocker",
      "Remove remote url(...) references from the CSS.",
    );
  }

  const js = scriptBlocks(html);
  const networkApis: Array<[RegExp, string]> = [
    [/\bfetch\s*\(/, "fetch("],
    [/XMLHttpRequest/, "XMLHttpRequest"],
    [/\bnew\s+WebSocket\b/, "WebSocket"],
    [/navigator\.sendBeacon/, "navigator.sendBeacon"],
    [/\bimport\s*\(\s*["'](?:https?:)?\/\//, "dynamic import of a remote module"],
  ];
  for (const [re, label] of networkApis) {
    if (re.test(js)) {
      add(
        "network-call",
        "blocker",
        `Remove ${label} — artifacts run fully offline with seeded local data.`,
      );
      break;
    }
  }

  // Gambling software: a finance/trading/simulation tool whose results come
  // from Math.random() is a slot machine, not a product. Games of chance are
  // the one category where randomness IS the feature.
  const chanceGame =
    /\b(dice|poker|blackjack|slot\w*|lottery|casino|roulette|jackpot|luck\w*|shuffle|deck|coin flip|heads or tails|wheel|spin)\b/i;
  // Only strong market signals count — generic words like "stock" (inventory
  // stock) or "chart" would misfire on ordinary stores and dashboards.
  const tradingSim =
    /\b(scalp\w*|trading|trader|forex|crypto\w*|bitcoin|ethereum|candle\w*|backtest\w*|portfolio|pnl|win\s*rate|take\s*[- ]?profit|stop\s*[- ]?loss|\brsi\b|\bmacd\b|moving\s+average|equity\s*curve|order\s*book|position\s*size)\b/i;
  if (/\bMath\.random\s*\(/.test(js)) {
    if (tradingSim.test(html) && !chanceGame.test(html)) {
      add(
        "gambling-logic",
        "blocker",
        "Math.random() drives prices/signals/results — that is a slot machine, not a trading tool. Generate the demo series with a FIXED seed (or a hardcoded array) and compute every signal with real indicator math (SMA/EMA crossover, RSI thresholds, take-profit/stop-loss levels). Same input must always produce the same output, and simulated data must be labelled in the UI.",
      );
    } else if (!chanceGame.test(html)) {
      add(
        "non-deterministic",
        "warning",
        "Math.random() makes user-visible values unpredictable on every load, so no test can predict them. Use a fixed-seed generator for demo variety and compute every visible result with a real rule.",
      );
    }
  }

  if (/\b(?:alert|confirm|prompt)\s*\(/.test(js)) {
    add(
      "blocking-dialog",
      "warning",
      "Replace alert()/prompt()/confirm() with inline UI feedback.",
    );
  }

  const hasControls =
    /<(?:button|input|select|textarea|form)\b/i.test(html) ||
    /onclick\s*=/i.test(html);
  if (hasControls && openScripts === 0) {
    add(
      "no-script",
      "blocker",
      "There are interactive controls but no JavaScript — they do nothing.",
    );
  }

  if (!/<title\b[^>]*>[^<]+<\/title>/i.test(html)) {
    add("no-title", "warning", "Add a <title> in <head>.");
  }
  if (!/name=["']viewport["']/i.test(html)) {
    add(
      "no-viewport",
      "warning",
      'Add <meta name="viewport" content="width=device-width, initial-scale=1">.',
    );
  }
  if (!/<style\b/i.test(html) && !/\bstyle\s*=/i.test(html)) {
    add("no-css", "warning", "There is no CSS at all — the artifact will look raw.");
  }
  const syntax = checkScriptSyntax(html);
  if (syntax) add(syntax.code, syntax.severity, syntax.message);

  if (countSeededRecords(html) < 3) {
    add(
      "no-seed-data",
      "warning",
      "Seed realistic demo data (at least 5-8 example records) so the artifact is never empty on open.",
    );
  }
  if (/lorem ipsum|dolor sit amet|your (?:text|content) here|\bTODO\b/i.test(html)) {
    add(
      "placeholder-text",
      "warning",
      "Remove placeholder/lorem text and use real brand copy.",
    );
  }
  if (html.length < 2500) {
    add(
      "too-small",
      "warning",
      "The artifact is very small — build out the full experience, not a stub.",
    );
  }

  return issues;
}

/** True when at least one issue would ship a broken/offline-illegal artifact. */
export function hasBlockingIssues(issues: ArtifactIssue[]): boolean {
  return issues.some((i) => i.severity === "blocker");
}

/** Render issues as a compact repair checklist for the coder model. */
export function formatAuditReport(issues: ArtifactIssue[]): string[] {
  return issues.map((i) => `- [${i.severity}] ${i.message}`);
}

/**
 * Parse a critic model's report into a list of concrete problems.
 * "PASS"/"OK"-style verdicts, praise, and summary lines yield an empty list.
 */
export function parseCriticReport(raw: string): string[] {
  if (!raw) return [];
  const lines = raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const bullets = lines.filter((l) => /^[-*•]\s*/.test(l) && /^[-*•]\s+\S/.test(l));
  const firstLine = lines[0] ?? "";

  if (!bullets.length) {
    if (
      /^(?:\[?(?:pass|ok|approved)\]?\b)|no (?:critical )?issues|looks (?:good|complete)/i.test(
        firstLine,
      )
    ) {
      return [];
    }
    // No bullets and no clear verdict: treat a substantive complaint as one issue.
    if (firstLine.length > 25 && !/^(?:summary|note|verdict)\b/i.test(firstLine)) {
      return [firstLine.replace(/^[^a-zA-Z]*/, "").slice(0, 300)];
    }
    return [];
  }

  const issues: string[] = [];
  for (const line of bullets) {
    // Strip one or more stacked bullet markers ("- ", "* ", "• ").
    let text = line.replace(/^(?:[-*•]\s*)+/, "").trim();
    text = text.replace(/^\[(?:blocker|warning|critical|minor)\]\s*/i, "");
    text = text.replace(/^(?:issue|problem|fix)\s*\d*\s*[:.)-]\s*/i, "").trim();
    if (!text || text.length < 8) continue;
    if (/^(?:none|n\/a|nothing|ok|pass|no issues?)\.?$/i.test(text)) continue;
    issues.push(text.slice(0, 300));
  }
  return issues.slice(0, 8);
}