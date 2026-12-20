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

/** One measured WCAG contrast result, kept for the visual report preview. */
export interface ContrastFinding {
  /** Text color as written in the document (hex, rgb() or a named color). */
  foreground: string;
  /** Surface the text sits on, after inheritance. */
  background: string;
  ratio: number;
  /** WCAG AA minimum for this text: 4.5 normal, 3 large. */
  threshold: number;
  /** True for large text (>=24px, or >=18.67px bold). */
  large: boolean;
  /** True when the background came from a parent element. */
  inherited: boolean;
}

export interface ArtifactIssue {
  code: string;
  severity: ArtifactSeverity;
  message: string;
  /** Present on low-contrast issues so the report can draw a swatch. */
  contrast?: ContrastFinding;
}

/** XML namespace URLs are inert identifiers, not network requests. */
const SVG_XMLNS_RE = /(xmlns(?::[\w-]+)?\s*=\s*["'])(?:https?:)?\/\/[^"']*/gi;

/** Remove inert xmlns values so external-request checks don't false-positive. */
function stripInertUrls(html: string): string {
  return html.replace(SVG_XMLNS_RE, '$1"');
}

/** Every inline <script> block with its attributes, in document order. */
function inlineScripts(html: string): Array<{ attrs: string; body: string }> {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map(
    (m) => ({
      attrs: m[1] ?? "",
      body: m[2] ?? "",
    }),
  );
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
        err instanceof Error
          ? err.message
          : "could not be parsed as JavaScript";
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
    [
      /\bimport\s*\(\s*["'](?:https?:)?\/\//,
      "dynamic import of a remote module",
    ],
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
    add(
      "no-css",
      "warning",
      "There is no CSS at all — the artifact will look raw.",
    );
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
  if (
    /lorem ipsum|dolor sit amet|your (?:text|content) here|\bTODO\b/i.test(html)
  ) {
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

  // Accessibility audit: contrast, labels, and keyboard use.
  issues.push(...auditAccessibility(html));

  return issues;
}

const NAMED_COLORS: Record<string, [number, number, number]> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  red: [255, 0, 0],
  green: [0, 128, 0],
  blue: [0, 0, 255],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
};

/** Parse a CSS color string into RGB. Returns null when unsupported. */
function parseColor(value: string): [number, number, number] | null {
  const v = value.trim().toLowerCase();
  if (NAMED_COLORS[v]) return NAMED_COLORS[v];
  const hex = v.match(/^#([0-9a-f]{3,8})$/);
  if (hex) {
    const h = hex[1];
    if (h.length === 3) {
      return [
        parseInt(h[0] + h[0], 16),
        parseInt(h[1] + h[1], 16),
        parseInt(h[2] + h[2], 16),
      ];
    }
    if (h.length === 6 || h.length === 8) {
      return [
        parseInt(h.slice(0, 2), 16),
        parseInt(h.slice(2, 4), 16),
        parseInt(h.slice(4, 6), 16),
      ];
    }
  }
  const rgb = v.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }
  return null;
}

/** WCAG relative luminance. */
function luminance([r, g, b]: [number, number, number]): number {
  const conv = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * conv(r) + 0.7152 * conv(g) + 0.0722 * conv(b);
}

/** WCAG contrast ratio between two colors. */
function contrastRatio(
  a: [number, number, number],
  b: [number, number, number],
): number {
  const la = luminance(a);
  const lb = luminance(b);
  const light = Math.max(la, lb);
  const dark = Math.min(la, lb);
  return (light + 0.05) / (dark + 0.05);
}

/** Read one CSS property from a declaration block. */
function getCssProperty(body: string, name: RegExp): string | null {
  const m = body.match(
    new RegExp(`(?:^|;)\\s*${name.source}\\s*:\\s*([^;]+)`, "i"),
  );
  return m?.[1]?.trim() ?? null;
}

interface CssRule {
  selector: string;
  body: string;
  order: number;
}

interface TagInfo {
  tag: string;
  id: string | null;
  classes: Set<string>;
  style: string;
}

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

/** Read the tag name, id, classes and inline style from one opening tag. */
function tagInfo(tag: string): TagInfo {
  return {
    tag: /^<\s*([a-zA-Z][\w-]*)/.exec(tag)?.[1]?.toLowerCase() ?? "",
    id: /\bid\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1] ?? null,
    classes: new Set(
      (/\bclass\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? "")
        .split(/\s+/)
        .filter(Boolean),
    ),
    style: /\bstyle\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? "",
  };
}

/**
 * Match one simple selector (tag, .class, #id, or a compound of them) against
 * a tag. Returns a CSS-style specificity tuple, or null when it does not match.
 * Pseudo states, attribute selectors and combinators are skipped because they
 * cannot be resolved safely from static HTML.
 */
function selectorScore(
  rawSelector: string,
  info: TagInfo,
): [number, number, number] | null {
  let selector = rawSelector.trim();
  if (!selector) return null;
  if (selector === ":root") selector = "html";
  if (/[:[\]>+~,\s]/.test(selector)) return null;
  if (selector === "*") return [0, 0, 0];

  let rest = selector;
  let tag: string | null = null;
  const tagMatch = rest.match(/^([a-zA-Z][\w-]*|\*)/);
  if (tagMatch) {
    tag = tagMatch[1]!.toLowerCase();
    rest = rest.slice(tagMatch[0].length);
  }
  const ids = [...rest.matchAll(/#([\w-]+)/g)].map((m) => m[1]!);
  const classes = [...rest.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!);
  rest = rest.replace(/#[\w-]+|\.[\w-]+/g, "");
  if (rest) return null;

  if (tag && tag !== "*" && tag !== info.tag) return null;
  if (ids.length && (ids.length > 1 || ids[0] !== info.id)) return null;
  if (classes.some((name) => !info.classes.has(name))) return null;
  return [ids.length, classes.length, tag && tag !== "*" ? 1 : 0];
}

function compareSpecificity(
  a: [number, number, number],
  b: [number, number, number],
): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return 0;
}

/** Background declared for a tag by the CSS rules that match it. */
function backgroundFromRules(info: TagInfo, rules: CssRule[]): string | null {
  let best: {
    score: [number, number, number];
    order: number;
    bg: string;
  } | null = null;
  for (const rule of rules) {
    const bg = getCssProperty(rule.body, /background(?:-color)?/);
    if (!bg) continue;
    for (const selector of rule.selector.split(",")) {
      const score = selectorScore(selector, info);
      if (!score) continue;
      if (
        !best ||
        compareSpecificity(score, best.score) > 0 ||
        (compareSpecificity(score, best.score) === 0 &&
          rule.order >= best.order)
      ) {
        best = { score, order: rule.order, bg };
      }
    }
  }
  return best?.bg ?? null;
}

/**
 * Every tag in the document that matches a simple selector, in document order.
 * One class can sit on surfaces of different colors, so every match needs its
 * own background resolution — checking only the first would miss the dark card.
 */
function findSelectorTargets(
  html: string,
  selector: string,
): Array<{ index: number; info: TagInfo }> {
  const targets: Array<{ index: number; info: TagInfo }> = [];
  for (const match of html.matchAll(/<[a-zA-Z][\w-]*\b[^>]*>/g)) {
    const info = tagInfo(match[0]);
    if (selectorScore(selector, info)) {
      targets.push({ index: match.index ?? 0, info });
    }
  }
  return targets;
}

/**
 * Background declared on the element itself: inline style first, then rules.
 * Transparent/none count as no background so the parent shows through.
 */
function ownBackground(info: TagInfo, rules: CssRule[]): string | null {
  const value =
    getCssProperty(info.style, /background(?:-color)?/) ??
    backgroundFromRules(info, rules);
  return value && !/^(?:transparent|none)$/i.test(value) ? value : null;
}

/**
 * Nearest ancestor background for an element at the given index. Inline styles
 * win over matching class/tag rules; an element without its own background
 * inherits its parent's resolved background.
 */
function ancestorBackground(
  html: string,
  targetIndex: number,
  rules: CssRule[],
): string | null {
  const tagRe = /<\/?[a-zA-Z][\w-]*\b[^>]*>/g;
  const stack: (string | null)[] = [];
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) && match.index < targetIndex) {
    const tag = match[0];
    if (tag.startsWith("</")) {
      stack.pop();
      continue;
    }
    if (/\/$/.test(tag.trim())) continue;
    const info = tagInfo(tag);
    if (VOID_TAGS.has(info.tag)) continue;
    const own = ownBackground(info, rules);
    const parent = stack.length ? stack[stack.length - 1] : null;
    stack.push(own ?? parent);
  }
  return stack.length ? stack[stack.length - 1] : null;
}

/** Hash the whole artifact so one repair round reuses its contrast result. */
function artifactHash(html: string): string {
  let hash = 2166136261;
  for (let i = 0; i < html.length; i++) {
    hash ^= html.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${html.length}:${(hash >>> 0).toString(36)}`;
}

const CONTRAST_CACHE_LIMIT = 24;
const contrastCache = new Map<string, ArtifactIssue[]>();

/** Clear cached contrast findings (tests and long-lived worker isolation). */
export function clearContrastCache(): void {
  contrastCache.clear();
}

/** Number of cached artifact hashes (used by tests). */
export function contrastCacheSize(): number {
  return contrastCache.size;
}

function cloneIssues(issues: ArtifactIssue[]): ArtifactIssue[] {
  return issues.map((issue) => ({ ...issue }));
}

/**
 * Automated accessibility checks for a generated artifact: form control labels,
 * keyboard operability, focus outlines, and obvious contrast problems.
 * Returns the same issue shape as the main audit so callers can merge them.
 */
export function auditAccessibility(html: string): ArtifactIssue[] {
  const issues: ArtifactIssue[] = [];
  const add = (
    code: string,
    severity: ArtifactSeverity,
    message: string,
    contrast?: ContrastFinding,
  ): void => {
    issues.push({ code, severity, message, ...(contrast ? { contrast } : {}) });
  };
  if (!html || html.trim().length === 0) return issues;

  // Labels: every visible form control needs a label or aria-label.
  const controls = html.match(/<(input|select|textarea)\b[^>]*>/gi) ?? [];
  let unlabeled = 0;
  for (const tag of controls) {
    if (/\btype\s*=\s*["']hidden["']/i.test(tag)) continue;
    const hasAria = /aria-label\s*=|aria-labelledby\s*=|title\s*=/i.test(tag);
    const idMatch = /\bid\s*=\s*["']([^"']+)["']/i.exec(tag);
    const id = idMatch?.[1];
    const hasLabelFor = id
      ? new RegExp(`<label\\b[^>]*\\bfor\\s*=\\s*["']${id}["']`, "i").test(html)
      : false;
    if (!hasAria && !hasLabelFor) unlabeled++;
  }
  if (unlabeled > 0) {
    add(
      "missing-label",
      "warning",
      "Form controls need a visible <label> or aria-label so screen readers and keyboard users know what they are.",
    );
  }

  // Keyboard use: clickable non-native elements must be focusable and operable.
  if (
    /<(div|span)\b[^>]*\bonclick\s*=/i.test(html) &&
    !/tabindex\s*=|role\s*=\s*["']button["']|onkey(down|up|press)\s*=/i.test(
      html,
    )
  ) {
    add(
      "mouse-only-control",
      "warning",
      'Clickable <div>/<span> elements need tabindex, role="button" and a keyboard handler to be usable without a mouse.',
    );
  }

  // Focus outlines must not be removed without a replacement.
  if (/outline\s*:\s*(?:none|0)(?:\s|;|!|$)/i.test(html)) {
    add(
      "no-focus-outline",
      "warning",
      "Do not remove focus outlines (outline: none/0) — keyboard users need a visible focus indicator.",
    );
  }

  // Contrast: real WCAG contrast ratio between text and background colors.
  // The result is cached by artifact hash: a repair round that re-audits an
  // unchanged document does not parse or recalculate the same CSS again.
  const cacheKey = artifactHash(html);
  const cachedContrast = contrastCache.get(cacheKey);
  if (cachedContrast) {
    issues.push(...cloneIssues(cachedContrast));
    return issues;
  }
  const contrastStart = issues.length;

  // CSS rules are parsed with their selectors so a text color without its own
  // background can fall back to the page background (inherited background).
  const cssRules: CssRule[] = [...html.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(
    (m, order) => ({
      selector: (m[1] ?? "").trim(),
      body: m[2] ?? "",
      order,
    }),
  );
  const getProp = getCssProperty;
  const parseSizePx = (value: string | null): number | null => {
    if (!value) return null;
    const m = value.trim().match(/^([\d.]+)\s*(px|pt|rem|em)?$/i);
    if (!m) return null;
    const n = parseFloat(m[1]);
    const unit = (m[2] ?? "px").toLowerCase();
    if (unit === "pt") return n * (4 / 3);
    if (unit === "rem" || unit === "em") return n * 16;
    return n;
  };
  const fontWeightNumber = (value: string | null): number => {
    if (!value) return 400;
    const v = value.trim().toLowerCase();
    if (v === "bold") return 700;
    if (v === "normal") return 400;
    const n = parseInt(v, 10);
    return Number.isNaN(n) ? 400 : n;
  };
  const isLargeText = (
    fontSize: string | null,
    fontWeight: string | null,
  ): boolean => {
    const px = parseSizePx(fontSize);
    if (px === null) return false;
    const weight = fontWeightNumber(fontWeight);
    if (px >= 24) return true; // 18pt or larger
    if (px >= 18.67 && weight >= 700) return true; // 14pt bold or larger
    return false;
  };
  // Page background: prefer html/body/*/:root, else the first background found.
  let pageBg: string | null = null;
  for (const rule of cssRules) {
    if (/(^|[\s,])(html|body|\*|:root)\b/i.test(rule.selector)) {
      const bg = getProp(rule.body, /background(?:-color)?/);
      if (bg) {
        pageBg = bg;
        break;
      }
    }
  }
  if (!pageBg) {
    for (const rule of cssRules) {
      const bg = getProp(rule.body, /background(?:-color)?/);
      if (bg) {
        pageBg = bg;
        break;
      }
    }
  }
  if (!pageBg) pageBg = "#ffffff";

  // Many elements share one failing class. Report each distinct problem once,
  // not once per element, but keep findings whose effective background differs.
  const reportedContrast = new Set<string>();
  const checkPair = (
    fg: string | null,
    bg: string | null,
    large: boolean,
    inherited: boolean,
  ): void => {
    if (!fg) return;
    const effectiveBg = bg ?? pageBg;
    if (!effectiveBg) return;
    const f = parseColor(fg);
    const b = parseColor(effectiveBg);
    if (!f || !b) return;
    const ratio = contrastRatio(f, b);
    const threshold = large ? 3 : 4.5;
    if (ratio >= threshold) return;
    const message = `Text/background contrast ratio is ${ratio.toFixed(2)}:1${inherited ? ` against an inherited background (${effectiveBg})` : ""}, below the WCAG AA minimum of ${threshold}:1${large ? " for large text" : ""}.`;
    if (reportedContrast.has(message)) return;
    reportedContrast.add(message);
    add("low-contrast", "warning", message, {
      foreground: fg,
      background: effectiveBg,
      ratio,
      threshold,
      large,
      inherited,
    });
  };
  for (const rule of cssRules) {
    const color = getProp(rule.body, /(?<!background-)(?<!-)color/);
    const bg = getProp(rule.body, /background(?:-color)?/);
    const fontSize = getProp(rule.body, /font-size/);
    const fontWeight = getProp(rule.body, /font-weight/);
    const large = isLargeText(fontSize, fontWeight);
    if (!color) continue;
    // A class rule can set text color while a parent class sets the surface.
    // Resolve the real ancestor background for EVERY matching element, since
    // the same class can appear on light and dark surfaces in one document.
    let tested = false;
    if (!bg) {
      for (const selector of rule.selector.split(",")) {
        for (const target of findSelectorTargets(html, selector)) {
          // The element's own surface (inline or another class) beats its
          // parent's, otherwise a highlighted row inside a dark card reads as
          // a false positive.
          const own = ownBackground(target.info, cssRules);
          const effective =
            own ?? ancestorBackground(html, target.index, cssRules);
          checkPair(color, effective, large, !own && effective !== null);
          tested = true;
        }
      }
    }
    if (!tested) checkPair(color, bg, large, false);
  }
  // Inline styles: walk up the DOM to inherit a background when the element
  // has a text color but no background of its own. Runs even when a CSS rule
  // already failed, so an inline-only failure is never hidden.
  for (const tag of html.matchAll(
    /<[^>]*style\s*=\s*["']([^"']*)["'][^>]*>/gi,
  )) {
    const body = tag[1] ?? "";
    const color = getProp(body, /(?<!background-)(?<!-)color/);
    const fontSize = getProp(body, /font-size/);
    const fontWeight = getProp(body, /font-weight/);
    const large = isLargeText(fontSize, fontWeight);
    const info = tagInfo(tag[0]);
    const own = ownBackground(info, cssRules);
    const effective = own ?? ancestorBackground(html, tag.index ?? 0, cssRules);
    checkPair(color, effective, large, !own && effective !== null);
  }

  const contrast = issues.slice(contrastStart);
  if (contrastCache.size >= CONTRAST_CACHE_LIMIT) {
    const oldest = contrastCache.keys().next().value;
    if (oldest) contrastCache.delete(oldest);
  }
  contrastCache.set(cacheKey, cloneIssues(contrast));

  return issues;
}

/**
 * Measured contrast results, de-duplicated like the findings themselves, for
 * the visual preview in the report tab.
 */
export function contrastFindings(issues: ArtifactIssue[]): ContrastFinding[] {
  const seen = new Set<string>();
  const findings: ContrastFinding[] = [];
  for (const issue of issues) {
    if (issue.code !== "low-contrast" || !issue.contrast) continue;
    const f = issue.contrast;
    const key = `${f.foreground}|${f.background}|${f.ratio}|${f.threshold}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push(f);
  }
  return findings;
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
 * Contrast findings for the critic prompt. The critic used to see only the
 * file, so inherited-background and large-text results reached the repair
 * call but never the review call. These facts are deterministic and belong in
 * both places.
 */
export function formatCriticContrastAudit(issues: ArtifactIssue[]): string {
  const contrast = issues.filter((issue) => issue.code === "low-contrast");
  if (!contrast.length) return "";
  return `\nDeterministic contrast audit results (computed from the document's CSS and inherited parent backgrounds, not guesses):\n${contrast
    .map((issue) => `- ${issue.message}`)
    .join(
      "\n",
    )}\nCheck that every result still applies. Pay special attention to text whose surface comes from a parent class (inherited background) and to large text, which uses the 3:1 threshold.\n`;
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
  const bullets = lines.filter(
    (l) => /^[-*•]\s*/.test(l) && /^[-*•]\s+\S/.test(l),
  );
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
    if (
      firstLine.length > 25 &&
      !/^(?:summary|note|verdict)\b/i.test(firstLine)
    ) {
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
