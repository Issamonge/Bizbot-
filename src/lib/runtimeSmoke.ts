/**
 * Runtime smoke test: actually RUN the artifact's JavaScript before shipping it.
 *
 * The audit in artifactAudit.ts reads the file — regexes, tag counts, syntax.
 * That cannot see the failure that matters most: code that parses fine and
 * then throws the moment it loads or the moment a user clicks something. A
 * button wired to `null.addEventListener` passes every static check and ships a
 * dead page.
 *
 * So this module builds a tiny DOM shim, executes the artifact's inline
 * scripts inside it, then fires real events (click, submit, input, change) at
 * the controls that the HTML actually declares. Anything thrown is captured
 * and reported as a blocker the repair loop can act on.
 *
 * `createSandbox()` exposes that shim so the Builder can also execute the test
 * file the agent writes for itself (see artifactTests.ts) against exactly the
 * same environment it ships in.
 *
 * No dependencies, no browser, no network — safe to run in a Convex action and
 * safe to unit-test in Bun.
 */

export interface RuntimeIssue {
  code: string;
  severity: "blocker" | "warning";
  message: string;
}

export interface SmokeResult {
  /** False when execution was skipped (guard or size cap). */
  executed: boolean;
  skipReason: string | null;
  /** Every thrown error, de-duplicated and capped (load + interaction). */
  errors: string[];
  /** Errors thrown while the page was loading. */
  loadErrors: string[];
  /** Errors thrown by a control when it was clicked/submitted/changed. */
  interactionErrors: string[];
  /** How many event handlers were exercised (whether or not they threw). */
  dispatched: number;
  /** How many controls the HTML declares. */
  controls: number;
  /** Visible <body> text characters after boot — 0 means nothing rendered. */
  bodyChars: number;
  /** Data regions (lists/grids/tables) that were still empty after boot. */
  emptyRegions: string[];
  /** True when the page draws on a <canvas> (visuals are not DOM text). */
  canvas: boolean;
}

/** A control the artifact markup declares, in document order. */
export interface Control {
  tag: string;
  id: string;
  index: number;
  /** The control's raw attribute string, so values/flags survive. */
  attrs: string;
  /** Text the markup puts inside the control (its initial label). */
  inner: string;
}

type Handler = (event: unknown) => unknown;

/** Scripts that can hang the action are never executed. */
const INFINITE_LOOP_RE = /while\s*\(\s*(?:true|1)\s*\)|for\s*\(\s*;\s*;\s*\)/i;

/** Largest script we are willing to execute. */
const MAX_SCRIPT_CHARS = 400_000;
/** Cap on captured errors so one bad artifact cannot flood the report. */
const MAX_ERRORS = 8;

/** Every control the artifact's markup declares, in document order. */
function findControls(html: string): Control[] {
  const controls: Control[] = [];
  const src = stripScriptBodies(html);
  const re = /<(button|input|select|textarea|form)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  let m: RegExpExecArray | null;
  let index = 0;
  while ((m = re.exec(src))) {
    const attrs = m[2] ?? "";
    const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? "";
    controls.push({
      tag: (m[1] ?? "").toLowerCase(),
      id,
      index: index++,
      attrs,
      inner: innerTextFor(src, attrs),
    });
  }
  return controls;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The document with <script>/<style> bodies blanked. Their source is code, not
 * markup: HTML strings that live inside JS template literals (rows built as
 * `\`<button onclick="removeItem(${i})">\``) must never be scanned as real
 * controls or elements — a phantom control compiled with a raw `${i}` handler
 * reports a SyntaxError for markup the page does not have.
 */
function stripScriptBodies(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
}

/**
 * The text the markup puts inside an element. A browser parses it into
 * `textContent`, and a self-written test that asserts on what a control
 * rendered would fail against an empty shim — a false positive that sends the
 * repair loop chasing a bug the app does not have.
 */
function innerTextFor(html: string, attrs: string): string {
  const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
  if (!id) return "";
  const re = new RegExp(
    `<([a-z][\\w-]*)\\b[^>]*\\bid\\s*=\\s*["']${escapeRegExp(id)}["'][^>]*>([\\s\\S]*?)</\\1>`,
    "i",
  );
  const inner = re.exec(html)?.[2] ?? "";
  return inner
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Top-level function/const names, so inline handlers like onclick="add()" resolve. */
function declaredNames(source: string): string[] {
  const names = new Set<string>();
  const patterns = [
    /(?:^|\n)\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g,
    /(?:^|\n)\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g,
    /(?:^|\n)\s*(?:const|let|var)\s*\{([^}]*)\}\s*=/g,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(source))) {
      const group = m[1] ?? "";
      if (group.includes(",")) {
        for (const part of group.split(",")) {
          const name = part.split(":")[0]?.trim().replace(/^\.{3}/, "");
          if (name && /^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
        }
      } else if (/^[A-Za-z_$][\w$]*$/.test(group)) {
        names.add(group);
      }
    }
  }
  return [...names];
}

export function errorText(err: unknown): string {
  if (err instanceof Error) {
    return `${err.name}: ${err.message}`;
  }
  return String(err);
}

/**
 * A 2D rendering context good enough for generated chart/drawing tools to
 * actually RUN. Every standard method is a safe no-op; measureText returns
 * plausible widths so label-layout code does not NaN.
 *
 * Canvas apps used to throw `TypeError: ctx.clearRect is not a function` the
 * moment they drew a chart — a harness gap, not a model bug — so every repair
 * round of a trading/chart tool failed identically and the loop could never
 * converge on a clean build.
 */
export function makeCanvas2DContext(): Record<string, unknown> {
  const noop = (): undefined => undefined;
  const gradient = () => ({ addColorStop: noop });
  return {
    // state
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 10,
    lineDashOffset: 0,
    font: "10px sans-serif",
    textAlign: "start",
    textBaseline: "alphabetic",
    direction: "inherit",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "low",
    shadowBlur: 0,
    shadowColor: "rgba(0,0,0,0)",
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    filter: "none",
    // rects & paths
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    arcTo: noop,
    ellipse: noop,
    rect: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    roundRect: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    isPointInPath: () => false,
    isPointInStroke: () => false,
    // transforms & state
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    transform: noop,
    setTransform: noop,
    resetTransform: noop,
    setLineDash: noop,
    getLineDash: () => [],
    // text — measured so positioning code that centres labels stays finite
    fillText: noop,
    strokeText: noop,
    measureText: (text: unknown) => ({ width: String(text ?? "").length * 6 }),
    // images & pixels
    drawImage: noop,
    createImageData: (w: unknown, h: unknown) => ({
      data: new Uint8ClampedArray(
        Math.max(1, Number(w) || 1) * Math.max(1, Number(h) || 1) * 4,
      ),
      width: Math.max(1, Number(w) || 1),
      height: Math.max(1, Number(h) || 1),
    }),
    getImageData: (x: unknown, y: unknown, w: unknown, h: unknown) => ({
      data: new Uint8ClampedArray(
        Math.max(1, Number(w) || 1) * Math.max(1, Number(h) || 1) * 4,
      ),
      width: Math.max(1, Number(w) || 1),
      height: Math.max(1, Number(h) || 1),
    }),
    putImageData: noop,
    createLinearGradient: gradient,
    createRadialGradient: gradient,
    createConicGradient: gradient,
    createPattern: () => ({ setTransform: noop }),
  };
}

/** Inline script bodies, ignoring module/importmap scripts. */
function inlineScriptSources(html: string): string[] {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter((m) => !/\btype\s*=\s*["'](?:module|importmap)["']/i.test(m[1] ?? ""))
    .map((m) => m[2] ?? "")
    .filter((s) => s.trim().length > 0);
}

/**
 * A ready-to-use headless DOM. `createSandbox` builds it; callers run the
 * artifact's scripts with `runSource` and then drive its controls with
 * `fire`/`invokeInline`.
 */
export interface Sandbox {
  /** Globals injected into every executed source (document, window, ...). */
  scope: Record<string, unknown>;
  /** localStorage backing store, so persistence can be asserted on. */
  storage: Record<string, string>;
  /** The artifact's inline script bodies. */
  scripts: string[];
  /** Top-level names declared across those scripts (inline handler args). */
  uniqueNames: string[];
  elementsById: Map<string, unknown>;
  /** The element for the control at `index` in document order. */
  controlAt(index: number): unknown;
  controls: Control[];
  /** Compiled+run one source in the sandbox. Throws what the source throws. */
  runSource(source: string): void;
  /** Inline handler expression per control index (onclick="add()"). */
  inlineHandlers: Map<number, string>;
  /** Fire `type` on an element's registered listeners; returns error texts. */
  fire(element: object, type: string): string[];
  /** Run an inline handler expression such as `add()`, as a function body. */
  invokeInline(expression: string, event?: unknown): void;
  /** Errors thrown by handlers fired through the DOM (e.g. el.click()). */
  drainInteractionErrors(): string[];
  /**
   * Fire the document-level listeners registered via
   * document.addEventListener (e.g. `DOMContentLoaded`), then the window's,
   * exactly as a browser does once the document has parsed. Returns errors
   * thrown so a `DOMContentLoaded` handler that throws is reported as a real
   * load error instead of passing silently. Artifacts wire their entire init
   * on this event, so skipping it means the app never boots and every test
   * fails against an un-initialised DOM.
   */
   fireDocumentReady(): string[];
  /** What <body> actually renders once booted: its visible text. */
  renderedText(): string;
  /** True when the page draws on a <canvas> (its visuals are not DOM text). */
  hasCanvas(): boolean;
  /** Data regions (list/grid/table containers) still empty after boot. */
  emptyRegions(): string[];
  /** Events that should be fired at a control of this tag. */
  eventsFor(tag: string): string[];
  /** Total handlers exercised so far. */
  dispatched(): number;
  /** Reset the handler counter (each phase reports its own work). */
  resetDispatched(): void;
}

export interface SandboxResult {
  sandbox: Sandbox | null;
  skipReason: string | null;
}

/**
 * Build the DOM shim for `html`. Returns `sandbox: null` with a reason when
 * the artifact cannot be executed safely (module-only scripts, oversized or
 * potentially non-terminating code). Never throws.
 */
export function createSandbox(html: string): SandboxResult {
  const scripts = inlineScriptSources(html);
  if (!scripts.length) {
    return { sandbox: null, skipReason: "artifact has no inline JavaScript" };
  }
  if (scripts.some((s) => s.length > MAX_SCRIPT_CHARS)) {
    return {
      sandbox: null,
      skipReason: "script too large to execute safely",
    };
  }
  if (scripts.some((s) => INFINITE_LOOP_RE.test(s))) {
    return {
      sandbox: null,
      skipReason: "script contains a possible infinite loop, so it was not executed",
    };
  }

  // ---- DOM shim -----------------------------------------------------------
  const handlersByElement = new Map<object, Record<string, Handler[]>>();
  const elementsById = new Map<string, unknown>();
  // Every element ever created, so document.querySelectorAll can find nodes
  // that were rendered at runtime (createElement + innerHTML + appendChild).
  // A hard-coded [] there is why an app's `document.querySelectorAll(
  // '.pay-btn').forEach(...)` listener never bound and clicks did nothing.
  const allElements: Array<Record<string, unknown>> = [];

  // Re-rendering via innerHTML replaces the subtree: the old nodes must leave
  // the registry or document.querySelectorAll keeps returning stale ones.
  const forget = (node: Record<string, unknown>): void => {
    const idx = allElements.indexOf(node);
    if (idx >= 0) allElements.splice(idx, 1);
    for (const c of (node.children ?? []) as Record<string, unknown>[]) forget(c);
  };

  const makeEvent = (type: string, target: unknown): Record<string, unknown> => ({
    type,
    target,
    currentTarget: target,
    preventDefault: () => {},
    stopPropagation: () => {},
    bubbles: true,
  });

  // Tokenise a compound selector (`.pay-btn:not(.paid)`, `.a.b`, `#id`,
  // `tag`) and match every token against one element. Generated apps and
  // their self-written tests rely on compound and `:not()` selectors, so a
  // shim that only understands a bare `.class` reads working markup as
  // non-matching and reports the app as broken. Module scope so both the
  // element-level traversal and the document-level registry share one matcher.
  function matchesSel(el: Record<string, unknown>, sel: string): boolean {
    const classes = new Set(
      String(el.className ?? "").split(/\s+/).filter(Boolean),
    );
    const id = String(el.id ?? "");
    const tag = String(el.tagName ?? "").toLowerCase();

    const tokens = sel.match(/(:not\([^)]*\))|([.#]?[\w-]+)/g) ?? [];
    for (const token of tokens) {
      if (token.startsWith(":not(")) {
        // Negation: the inner selector must NOT match this element.
        const inner = token.slice(5, -1);
        if (matchesSel(el, inner)) return false;
      } else if (token.startsWith(".")) {
        if (!classes.has(token.slice(1))) return false;
      } else if (token.startsWith("#")) {
        if (id !== token.slice(1)) return false;
      } else if (tag !== token.toLowerCase()) {
        return false;
      }
    }
    return tokens.length > 0;
  }

  function makeElement(tag: string, attrs = "", innerText = ""): unknown {
    const children: unknown[] = [];
    const handlers: Record<string, Handler[]> = {};
    const store = { handlers, children };

    // Attributes and initial content come from the markup, so a control that
    // starts as <input value="3"> really holds "3" during the run.
    const attrMap: Record<string, string> = {};
    const attrRe = /([a-zA-Z_:][-\w:.]*)\s*=\s*["']([^"']*)["']/g;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(attrs))) {
      attrMap[am[1]?.toLowerCase() ?? ""] = am[2] ?? "";
    }
    const attr = (name: string): string => attrMap[name] ?? "";
    // `data-*` attributes surface as `el.dataset` camelCased in a real DOM.
    // Apps and their self-written tests read `e.target.dataset.id` to find
    // which record a clicked row refers to; without it, id is undefined, the
    // record lookup finds nothing, and every row interaction silently no-ops.
    const dataset: Record<string, string> = {};
    for (const [k, v] of Object.entries(attrMap)) {
      if (!k.startsWith("data-")) continue;
      const camel = k
        .slice(5)
        .replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
      dataset[camel] = v;
    }
    // Boolean attributes (<button disabled>) carry no value, so they are not in
    // attrMap — check the markup itself, ignoring anything inside a value.
    const bareAttrs = attrs.replace(/"[^"]*"|'[^']*'/g, "");
    const hasAttr = (name: string): boolean =>
      name in attrMap || new RegExp(`(?:^|\\s)${name}(?:\\s|=|$)`, "i").test(bareAttrs);

    // A queryable DOM tree. An element rendered via createElement + innerHTML
    // + appendChild must be findable by the traversal tests legitimately use
    // (querySelectorAll(".card"), .closest(), .children). Without a real
    // parent/child tree every selector returns empty and a working app reads
    // as broken.
    let parentNode: Record<string, unknown> | null = null;
    // Memoised 2D context for canvas elements (created on first getContext).
    let ctx2d: Record<string, unknown> | null = null;

    // Set the inner markup by parsing it into child elements, the way a
    // browser does. Assigning innerHTML is how the app renders each card.
    function parseInner(markup: string): void {
      // A re-render replaces the subtree: drop the old nodes from the registry
      // so document-level queries reflect the current DOM, not every past one.
      for (const old of children as Record<string, unknown>[]) forget(old);
      children.length = 0;
      const tagRe = /<([a-z][\w-]*)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
      let m: RegExpExecArray | null;
      while ((m = tagRe.exec(markup))) {
        const child = makeElement(m[1] ?? "div", m[2] ?? "", m[3] ?? "") as Record<
          string,
          unknown
        >;
        // Link the parent so `.closest()` can walk up from a descendant.
        // Without this every rendered subtree is orphaned and closest()
        // returns null, which is what made a working app's tests fail.
        child.parentElement = proxy;
        child.parentNode = proxy;
        children.push(child);
      }
    }

    // Depth-first walk over this element and its parsed descendants.
    function walk(): Record<string, unknown>[] {
      const out: Record<string, unknown>[] = [base];
      for (const c of children as Record<string, unknown>[]) {
        out.push(...((c as unknown as { walk?: () => Record<string, unknown>[] }).walk?.() ?? [c]));
      }
      return out;
    }

    function queryAll(sel: string): Record<string, unknown>[] {
      // querySelector searches DESCENDANTS only, never the element itself.
      // Flatten the raw children arrays: calling walk() on a child goes through
      // the proxy, which has no such method and answers with a throwaway
      // element, so every query silently returned nothing.
      const found: Record<string, unknown>[] = [];
      const collect = (node: Record<string, unknown>): void => {
        for (const c of (node.children ?? []) as Record<string, unknown>[]) {
          if (matchesSel(c, sel)) found.push(c);
          collect(c);
        }
      };
      collect(base);
      return found;
    }

    const base: Record<string, unknown> = {
      // Canvas is a first-class tool surface (charts, trading bots, games).
      // Without a 2D context every canvas app threw on load and no repair
      // round could converge — the harness, not the model, was broken.
      ...(tag === "canvas"
        ? {
            width: Number(attr("width")) || 300,
            height: Number(attr("height")) || 150,
            getContext: (type?: string): unknown => {
              const kind = String(type ?? "2d").toLowerCase();
              // Only 2D is simulated; anything else reports unsupported the
              // way a browser without GPU access would.
              if (!kind.includes("2d")) return null;
              ctx2d ??= { ...makeCanvas2DContext(), canvas: proxy };
              return ctx2d;
            },
            toDataURL: () => "data:image/png;base64,",
            toBlob: () => {},
          }
        : {}),
      tagName: tag.toUpperCase(),
      nodeName: tag.toUpperCase(),
      nodeType: 1,
      id: attr("id"),
      className: attr("class"),
      type: attr("type") || (tag === "button" ? "submit" : ""),
      name: attr("name"),
      value: attr("value"),
      placeholder: attr("placeholder"),
      title: attr("title"),
      alt: attr("alt"),
      src: attr("src"),
      href: attr("href"),
      lang: attr("lang"),
      role: attr("role"),
      min: attr("min"),
      max: attr("max"),
      step: attr("step"),
      pattern: attr("pattern"),
      tabIndex: 0,
      disabled: hasAttr("disabled"),
      readOnly: hasAttr("readonly"),
      required: hasAttr("required"),
      hidden: hasAttr("hidden"),
      checked: hasAttr("checked"),
      selected: hasAttr("selected"),
      dataset,
      style: new Proxy({} as Record<string, string>, {
        set: () => true,
        get: () => "",
      }),
      classList: {
        add: (...cs: string[]) => {
          const set = new Set(String(attr("class") || "").split(/\s+/).filter(Boolean));
          for (const c of cs) set.add(String(c));
          attrMap["class"] = [...set].join(" ");
          base.className = attrMap["class"];
        },
        remove: (...cs: string[]) => {
          const set = new Set(String(attr("class") || "").split(/\s+/).filter(Boolean));
          for (const c of cs) set.delete(String(c));
          attrMap["class"] = [...set].join(" ");
          base.className = attrMap["class"];
        },
        toggle: (c: string) => {
          const set = new Set(String(attr("class") || "").split(/\s+/).filter(Boolean));
          const name = String(c);
          let now: boolean;
          if (set.has(name)) { set.delete(name); now = false; } else { set.add(name); now = true; }
          attrMap["class"] = [...set].join(" ");
          base.className = attrMap["class"];
          return now;
        },
        contains: (c: string) =>
          String(attr("class") || "").split(/\s+/).filter(Boolean).includes(String(c)),
      },
      children,
      childNodes: children,
      childElementCount: 0,
      offsetWidth: 320,
      offsetHeight: 40,
      scrollTop: 0,
      scrollLeft: 0,
      scrollHeight: 400,
      scrollWidth: 320,
      getBoundingClientRect: () => ({
        top: 0,
        left: 0,
        right: 320,
        bottom: 40,
        width: 320,
        height: 40,
      }),
      getAttribute: (name: string) => attrMap[String(name).toLowerCase()] ?? null,
      setAttribute: (name: string, value: string) => {
        attrMap[String(name).toLowerCase()] = String(value);
      },
      removeAttribute: (name: string) => {
        delete attrMap[String(name).toLowerCase()];
      },
      hasAttribute: (name: string) => String(name).toLowerCase() in attrMap,
      appendChild: (c: unknown) => {
        (c as Record<string, unknown>).parentElement = proxy;
        (c as Record<string, unknown>).parentNode = proxy;
        children.push(c);
        return c;
      },
      append: () => {},
      prepend: () => {},
      remove: () => {},
      replaceWith: () => {},
      removeChild: () => {},
      insertAdjacentHTML: () => {},
      insertAdjacentText: () => {},
      contains: (o: unknown) => walk().includes(o as Record<string, unknown>),
      matches: (sel: string) => matchesSel(base, String(sel)),
      closest: (sel: string) => {
        // Walk up the ancestor chain, matching each node — the real DOM
        // behaviour `btn.closest(".invoice-card")` relies on.
        let node: Record<string, unknown> | null = base;
        while (node) {
          if (matchesSel(node, String(sel))) return node;
          node = (node.parentElement as Record<string, unknown> | null) ?? null;
        }
        return null;
      },
      querySelector: (sel: string) => queryAll(String(sel))[0] ?? null,
      querySelectorAll: (sel: string) => {
        const list = queryAll(String(sel));
        // Tests call .forEach on the result; a real NodeList has it.
        (list as unknown as { forEach?: unknown }).forEach = Array.prototype.forEach;
        return list;
      },
      getElementsByTagName: (t: string) => queryAll(String(t)),
      cloneNode: () => makeElement(tag, attrs, innerText),
      focus: () => {},
      blur: () => {},
      select: () => {},
      scrollIntoView: () => {},
      setPointerCapture: () => {},
      releasePointerCapture: () => {},
      addEventListener: (type: string, fn: Handler) => {
        (handlers[type] ??= []).push(fn);
      },
      removeEventListener: () => {},
      dispatchEvent: (event: unknown) => {
        const evt = event as { type?: string };
        // A real Event's `target` is a getter-only property, so we cannot
        // assign it. Instead hand the handlers a proxy that answers `target`
        // and `currentTarget` with this element — which is what a browser
        // does when the event is dispatched here. Tests legitimately write
        // `el.dispatchEvent(new Event("change"))` then read e.target.value.
        const bound = new Proxy(evt as object, {
          get(_t, prop) {
            if (prop === "target" || prop === "currentTarget") return proxy;
            const v = (evt as Record<string | symbol, unknown>)[prop];
            return typeof v === "function" ? (v as Function).bind(evt) : v;
          },
        });
        runHandlers(store, String(evt?.type ?? ""), bound);
      },
      click: () => {
        // Real DOM: click() dispatches an event whose target is this element.
        runHandlers(store, "click", makeEvent("click", proxy));
      },
      submit: () => {
        runHandlers(store, "submit", makeEvent("submit", proxy));
      },
      reset: () => {
        runHandlers(store, "reset", makeEvent("reset", proxy));
      },
    };
    // innerHTML is a getter/setter: assigning it (how the app renders each
    // card) must parse the markup into real child elements so that later
    // .children / querySelectorAll(".card") / textContent all work.
    let textValue = innerText;
    Object.defineProperty(base, "innerHTML", {
      get: () => textValue,
      set: (v: string) => {
        parseInner(String(v));
        textValue = String(v)
          // Script/style source is never visible text in a browser.
          .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
          .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
          .replace(/<[^>]*>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      },
      enumerable: true,
      configurable: true,
    });
    Object.defineProperty(base, "textContent", {
      get: () => textValue,
      set: (v: string) => {
        for (const old of children as Record<string, unknown>[]) forget(old);
        children.length = 0;
        textValue = String(v);
      },
      enumerable: true,
      configurable: true,
    });
    base.innerText = innerText;

    const proxy = new Proxy(base, {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        // Unknown API: hand back a chainable no-op so vendor-ish code such as
        // el.animate() or el.play() does not crash the run.
        return (...args: unknown[]): unknown => {
          const [first] = args;
        if (prop === "querySelector" || prop === "closest") return null;
        if (prop === "querySelectorAll" || prop === "getElementsByTagName") {
          return [];
        }
        // A plain no-op, never a fake element. A factory here would mint a
        // placeholder node the moment anything reads an unknown property off
        // an element — JSON.stringify, which probes .toJSON, was enough to
        // pollute a result set with fake `TOJSON` nodes and make a real
        // NodeList read as longer than it is.
        return () => undefined;
        };
      },
      set(target, prop, value) {
        if (prop === "className") {
          // Keep attrMap in sync so classList.contains reflects
          // el.className = "invoice-card" set by the renderer.
          attrMap["class"] = String(value);
        }
        if (prop in target && Object.getOwnPropertyDescriptor(target, prop)?.set) {
          (target as Record<string, unknown>)[prop as string] = value;
          return true;
        }
        target[prop as string] = value;
        return true;
      },
    });

    handlersByElement.set(proxy as object, handlers);
    const id = attr("id");
    if (id) elementsById.set(id, proxy);
    allElements.push(proxy as Record<string, unknown>);

    // An element built from markup (parseInner passes the inner markup as
    // `innerText`) must PARSE that markup into a real subtree, not just hold it
    // as text. Without this a rendered `.invoice-card` never contains its
    // `.pay-btn`, so a query inside the card finds nothing and a listener the
    // app binds through it never fires.
    // <script>/<style>/<textarea> content is TEXT in a real browser, never
    // markup — parsing a script's source would mint fake elements out of the
    // HTML strings that live inside JS string literals.
    if (
      !["script", "style", "textarea"].includes(tag) &&
      /<[a-z][\w-]*\b/i.test(innerText)
    )
      parseInner(innerText);

    return proxy;
  }

  /** Run every listener registered for `type`, collecting what they throw. */
  function runHandlers(
    store: { handlers: Record<string, Handler[]> },
    type: string,
    evt?: unknown,
  ): string[] {
    const thrown: string[] = [];
    for (const fn of store.handlers[type] ?? []) {
      dispatched++;
      try {
        fn(evt ?? makeEvent(type, null));
      } catch (err) {
        const text = errorText(err);
        thrown.push(text);
        interactionErrors.push(text);
      }
    }
    return thrown;
  }

  const controls = findControls(html);
  let dispatched = 0;
  const interactionErrors: string[] = [];
  // Document-level listeners (DOMContentLoaded, etc.) registered by the app.
  const documentHandlers: Record<string, Handler[]> = {};
  // Window-level listeners, fired after the document event like a browser.
  const windowHandlers: Record<string, Handler[]> = {};

  // Support the single class / id / tag selectors the traversal tests and
  // apps actually use, against the registry of every element created.
  function queryRegistry(sel: string): Array<Record<string, unknown>> {
    // Document-level queries go through the same compound/`:not()` matcher
    // element-level queries use, so a selector a test or the app writes at
    // the top level resolves identically.
    return allElements.filter((el) => matchesSel(el, sel));
  }

  // A browser parses the document's <body> markup into a real tree before any
  // script runs. The shim used to hand scripts an EMPTY body, so verification
  // could not see what the page actually renders — a tool full of empty
  // containers looked fine from the harness's point of view. Parse the body
  // markup for real; the id-registration loop below then skips ids this tree
  // already registered.
  const bodyElement = makeElement("body") as Record<string, unknown>;
  const bodyMarkup = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? "";
  if (bodyMarkup.trim()) bodyElement.innerHTML = bodyMarkup;

  const documentShim: Record<string, unknown> = {
    readyState: "complete",
    title: /<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? "Artifact",
    body: bodyElement,
    documentElement: makeElement("html"),
    head: makeElement("head"),
    createElement: (tag: string) => makeElement(tag),
    createTextNode: (t: string) => ({ nodeValue: t }),
    createDocumentFragment: () => makeElement("fragment"),
    getElementById: (id: string) => elementsById.get(id) ?? null,
    querySelector: (sel: string) => queryRegistry(String(sel))[0] ?? null,
    querySelectorAll: (sel: string) => {
      const list = queryRegistry(String(sel));
      // A NodeList supports .forEach; apps rely on it to bind listeners.
      (list as unknown as { forEach?: unknown }).forEach = Array.prototype.forEach;
      return list;
    },
    getElementsByClassName: (c: string) => queryRegistry(`.${c}`),
    getElementsByTagName: (t: string) => queryRegistry(t),
    execCommand: () => false,
    // Registered here (not a no-op) so an app that boots on DOMContentLoaded
    // actually boots in the harness, the same way it does in a browser.
    addEventListener: (type: string, fn: Handler) => {
      (documentHandlers[type] ??= []).push(fn);
    },
    removeEventListener: () => {},
  };

  // ---- What the page actually RENDERS ------------------------------------
  // Visible text of a subtree. Script/style markup is never visible in a
  // browser, so it must not count as content here either.
  function textOf(node: Record<string, unknown>): string {
    const tag = String(node.tagName ?? "").toLowerCase();
    if (["script", "style", "title", "meta", "link", "head", "noscript", "template"].includes(tag)) {
      return "";
    }
    let out = String(node.textContent ?? node.innerText ?? "")
      // Script/style source inside a container's raw text is never visible.
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ");
    for (const c of (node.children ?? []) as Record<string, unknown>[]) {
      out += ` ${textOf(c)}`;
    }
    return out.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  }

  // Containers a user expects to SEE populated: lists, grids, tables and
  // similar data regions. A shipped tool whose region is empty after boot is
  // exactly the "empty thing" a user opens and finds broken.
  const REGION_RE =
    /(?:^|[\s_-])(?:lists?|grids?|tables?|tbody|cards?|items?|rows?|results?|feeds?|galler(?:y|ies)|boards?|entries|products?|stats|activity|logs?|timeline|invoices?|orders?|tasks?|notes?|transactions?|accounts?|events?|posts?|messages?|comments?|members?)(?:$|[\s_-])/i;
  // Regions that legitimately start empty because the USER fills them
  // (search results, modals, toasts, dropdown suggestions, preview panes that
  // render on demand) are not defects.
  const INTERACTIVE_RE =
    /(?:^|[\s_-])(?:search|filter|modal|toast|notif|suggest|autocomplete|dropdown|menu|empty|placeholder|loading|overlay|dialog|preview|prev)(?:$|[\s_-])/i;
  // Leaf/inline tags never carry a data region of their own.
  const LEAF_TAGS = new Set([
    "input", "button", "select", "textarea", "option", "optgroup", "img",
    "picture", "br", "hr", "svg", "path", "canvas", "video", "audio",
    "iframe", "embed", "object", "meta", "link", "script", "style",
    "source", "track", "area", "col", "wbr", "label", "a", "span", "i",
    "b", "strong", "em", "small", "time", "code", "pre", "abbr", "cite",
    "q", "sub", "sup", "u", "s", "meter", "progress",
  ]);

  const storage: Record<string, string> = {};
  const localStorageShim = {
    getItem: (k: string) => storage[k] ?? null,
    setItem: (k: string, v: string) => {
      storage[k] = String(v);
    },
    removeItem: (k: string) => {
      delete storage[k];
    },
    clear: () => {
      for (const k of Object.keys(storage)) delete storage[k];
    },
    key: () => null,
    length: 0,
  };

  const timers: Handler[] = [];
  const windowShim: Record<string, unknown> = {
    document: documentShim,
    localStorage: localStorageShim,
    sessionStorage: localStorageShim,
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    scrollTo: () => {},
    scrollY: 0,
    pageYOffset: 0,
    alert: () => {},
    confirm: () => true,
    prompt: () => null,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    requestAnimationFrame: (fn: Handler) => {
      timers.push(fn);
      return timers.length;
    },
    cancelAnimationFrame: () => {},
    // Timers are recorded, never executed: a delayed callback loop would hang
    // the action, and its body is already covered by the load + click runs.
    setTimeout: (fn: Handler) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    location: { href: "https://artifact.local/", pathname: "/", search: "" },
    history: { pushState: () => {}, replaceState: () => {}, back: () => {} },
    navigator: {
      userAgent: "forje-smoke",
      language: "en",
      languages: ["en"],
      clipboard: { writeText: async () => {}, readText: async () => "" },
      vibrate: () => {},
    },
    addEventListener: (type: string, fn: Handler) => {
      (windowHandlers[type] ??= []).push(fn);
    },
    removeEventListener: () => {},
    dispatchEvent: () => true,
    open: () => null,
    close: () => {},
    print: () => {},
  };
  (windowShim as Record<string, unknown>).self = windowShim;
  (windowShim as Record<string, unknown>).globalThis = windowShim;
  // The artifact is the top-level page in the harness, so any app code that
  // asks whether it is framed (to choose a real backend vs localStorage) takes
  // the same branch it would in a downloaded file.
  (windowShim as Record<string, unknown>).parent = windowShim;
  (windowShim as Record<string, unknown>).top = windowShim;

  const consoleShim = {
    log: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    table: () => {},
  };

  // Globals a real browser provides. Without these, a perfectly valid artifact
  // would be reported as broken for referencing an API the shim simply forgot,
  // which is a false positive we cannot ship on.
  Object.assign(windowShim, {
    console: consoleShim,
    Element: class {},
    HTMLElement: class {},
    // Chart/drawing tools construct Image() for sprites and icons. Artifacts
    // are offline-only, so a data: URL "loads" and anything else errors the
    // way a browser with a dead network would — never a missing global.
    Image: class {
      onload: (() => void) | null = null;
      onerror: ((err: unknown) => void) | null = null;
      width = 0;
      height = 0;
      naturalWidth = 0;
      naturalHeight = 0;
      complete = false;
      #src = "";
      get src(): string {
        return this.#src;
      }
      set src(value: string) {
        this.#src = String(value ?? "");
        queueMicrotask(() => {
          if (this.#src.startsWith("data:")) {
            this.complete = true;
            this.onload?.();
          } else {
            this.onerror?.(new Error(`Failed to load ${this.#src}`));
          }
        });
      }
      addEventListener(type: string, fn: () => void): void {
        if (type === "load") this.onload = fn;
        if (type === "error") this.onerror = fn as (err: unknown) => void;
      }
    },
    IntersectionObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
    PerformanceObserver: class {
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
    AbortController: class {
      signal: unknown = null;
      abort() {}
    },
    FormData: class {
      append() {}
      get() {
        return null;
      }
    },
    Blob: class {},
    URL: globalThis.URL,
    crypto: globalThis.crypto,
    Intl: globalThis.Intl,
    structuredClone: (v: unknown) => v,
    queueMicrotask: (fn: () => void) => {
      try {
        fn();
      } catch {
        // Microtask bodies are outside the scope of this smoke test.
      }
    },
    requestIdleCallback: () => 0,
    cancelIdleCallback: () => {},
    performance: globalThis.performance,
    Event: class {
      type: string;
      constructor(type: string = "") {
        this.type = type;
      }
    },
    CustomEvent: class {
      type: string;
      detail: unknown;
      constructor(type: string = "", detail: unknown = null) {
        this.type = type;
        this.detail = detail;
      }
    },
  });
  // In a browser `window` IS the global object. Making the sandbox scope that
  // same object is what lets `window.DB = DB` be visible as a bare `DB`
  // everywhere else — including later in the very same script.
  (windowShim as Record<string, unknown>).window = windowShim;
  const scope: Record<string, unknown> = windowShim;

  // Inline handlers (onclick="add()") are not registered via addEventListener,
  // so each control is also wired to the attribute value found in the markup.
  const inlineHandlers = new Map<number, string>();
  const inlineRe = /<(?:button|input|select|textarea|form)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  const markupOnly = stripScriptBodies(html);
  let idx = 0;
  let im: RegExpExecArray | null;
  while ((im = inlineRe.exec(markupOnly))) {
    const attrs = im[1] ?? "";
    const onAttr = /\bon(?:click|submit|input|change)\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(
      attrs,
    );
    const expr = onAttr?.[1] ?? onAttr?.[2];
    if (expr) inlineHandlers.set(idx, expr);
    idx++;
  }

  // Every element the markup gives an id must resolve through
  // getElementById, not just the controls — artifacts routinely render into a
  // <div id="list"> or <p id="total"> that no click handler touches.
  for (const m of markupOnly.matchAll(/<([a-z][\w-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const attrs = m[2] ?? "";
    const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? "";
    if (id && !elementsById.has(id)) {
      makeElement(m[1] ?? "div", attrs, innerTextFor(html, attrs));
    }
  }
  const controlElements = controls.map((c) =>
    c.id && elementsById.has(c.id)
      ? elementsById.get(c.id)
      : makeElement(c.tag, c.attrs, c.inner),
  );

  const names: string[] = [];
  for (const source of scripts) names.push(...declaredNames(source));
  const uniqueNames = [...new Set(names)];

  const eventsFor = (tag: string): string[] =>
    tag === "form"
      ? ["submit"]
      : tag === "input" || tag === "select" || tag === "textarea"
        ? ["input", "change"]
        : ["click"];

  const sandbox: Sandbox = {
    scope,
    storage,
    scripts,
    uniqueNames,
    elementsById,
    controls,
    inlineHandlers,
    controlAt: (index: number) => controlElements[index],
    eventsFor,
    dispatched: () => dispatched,
    resetDispatched: () => {
      dispatched = 0;
    },
    renderedText: () => textOf(bodyElement),
    hasCanvas: () => {
      const scan = (node: Record<string, unknown>): boolean => {
        if (String(node.tagName ?? "").toLowerCase() === "canvas") return true;
        for (const c of (node.children ?? []) as Record<string, unknown>[]) {
          if (scan(c)) return true;
        }
        return false;
      };
      return scan(bodyElement);
    },
    emptyRegions: () => {
      const found: string[] = [];
      const scan = (node: Record<string, unknown>): void => {
        for (const c of (node.children ?? []) as Record<string, unknown>[]) {
          const tag = String(c.tagName ?? "").toLowerCase();
          const id = String(c.id ?? "");
          const classes = String(c.className ?? "");
          const looksLikeRegion = REGION_RE.test(id) || REGION_RE.test(classes);
          const exempt = INTERACTIVE_RE.test(id) || INTERACTIVE_RE.test(classes);
          if (looksLikeRegion && !exempt && !LEAF_TAGS.has(tag) && textOf(c) === "") {
            found.push(id ? `#${id}` : `.${classes.trim().split(/\s+/)[0] ?? tag}`);
          }
          scan(c);
        }
      };
      scan(bodyElement);
      return [...new Set(found)];
    },
    runSource(source: string): void {
      // Run the source with the sandbox object as its global scope (via
      // `with`), which is what a browser does: bare identifiers resolve against
      // the global object, and anything the script puts on `window` is a real
      // global afterwards. Top-level declarations are exported back onto the
      // same object so later scripts (and inline handlers) can reach them.
      // Object.assign MUTATES the caller's object — the old `__exports={...}`
      // re-assigned the parameter instead, so the export loop saw an empty
      // object and every app function (addItem, save, render…) stayed
      // unreachable from inline handlers and self-written tests.
      const exporter = uniqueNames.length
        ? `;Object.assign(__exports,{${uniqueNames
            .map((n) => `${n}:typeof ${n}==="undefined"?undefined:${n}`)
            .join(",")}});`
        : "";
      const factory = new Function(
        "__scope__",
        "__exports",
        `with (__scope__) {\n${source}\n${exporter}\n}`,
      );
      const exports: Record<string, unknown> = {};
      factory(scope, exports);
      for (const [k, v] of Object.entries(exports)) {
        // Never overwrite a name the script itself put on window. A browser
        // keeps lexical bindings (let/const) in a separate namespace from
        // window properties, so `let total = 0` and `window.total = fn` both
        // survive; this shim has one namespace, so the script's own explicit
        // window assignment wins and the exported value fills the gaps.
        if (v !== undefined && !(k in scope)) scope[k] = v;
      }
    },
    drainInteractionErrors(): string[] {
      return interactionErrors.splice(0, interactionErrors.length);
    },
    fireDocumentReady(): string[] {
      const thrown: string[] = [];
      // A browser fires DOMContentLoaded once the document is parsed, then
      // load. Apps boot on the former, so run it before the tests drive the
      // controls; run window "load" after for completeness.
      for (const type of ["DOMContentLoaded", "load"]) {
        for (const fn of documentHandlers[type] ?? []) {
          try {
            fn(makeEvent(type, documentShim));
          } catch (err) {
            thrown.push(errorText(err));
          }
        }
        for (const fn of windowHandlers[type] ?? []) {
          try {
            fn(makeEvent(type, windowShim));
          } catch (err) {
            thrown.push(errorText(err));
          }
        }
      }
      return thrown;
    },
    fire(element: object, type: string): string[] {
      const handlers = handlersByElement.get(element) ?? {};
      const thrown: string[] = [];
      for (const fn of handlers[type] ?? []) {
        dispatched++;
        try {
          fn(makeEvent(type, element));
        } catch (err) {
          const text = errorText(err);
          thrown.push(text);
          interactionErrors.push(text);
        }
      }
      return thrown;
    },
    invokeInline(expression: string, event?: unknown): void {
      dispatched++;
      try {
        // Browsers compile an inline handler as a function BODY, so
        // `onclick="a();b()"` (statements) is legal, and `window`, `document`
        // and `event` all resolve. The old `return (expr)` form rejected
        // compound statements — a SyntaxError on perfectly valid markup — and
        // stripped window/document from the scope, sending the repair loop
        // chasing errors the page does not have.
        const inlineScope: Record<string, unknown> = {
          ...scope,
          event: event ?? makeEvent("click", null),
        };
        const paramNames = Object.keys(inlineScope).filter((n) =>
          /^[A-Za-z_$][\w$]*$/.test(n),
        );
        const invoke = new Function(...paramNames, expression);
        invoke(...paramNames.map((n) => inlineScope[n]));
      } catch (err) {
        // Recorded via the shared error channel by smokeTestHtml.
        throw err instanceof Error ? err : new Error(String(err));
      }
    },
  };

  return { sandbox, skipReason: null };
}

/**
 * Execute an artifact's inline scripts in a DOM shim and fire events at its
 * controls. Never throws: a broken harness degrades to "skipped", never to a
 * broken build.
 */
export function smokeTestHtml(html: string): SmokeResult {
  const result: SmokeResult = {
    executed: false,
    skipReason: null,
    errors: [],
    loadErrors: [],
    interactionErrors: [],
    dispatched: 0,
    controls: 0,
    bodyChars: 0,
    emptyRegions: [],
    canvas: false,
  };

  const { sandbox, skipReason } = createSandbox(html);
  if (!sandbox) {
    result.skipReason = skipReason;
    return result;
  }
  result.controls = sandbox.controls.length;

  result.executed = true;
  try {
    for (const source of sandbox.scripts) {
      try {
        sandbox.runSource(source);
      } catch (err) {
        result.loadErrors.push(errorText(err));
        return finish();
      }
    }
  } catch {
    // Harness failure: never let verification break a build.
    result.executed = false;
    result.skipReason = "smoke harness could not execute the artifact";
    return result;
  }

  // Boot the app the way a browser does: fire DOMContentLoaded (and load) so a
  // script that wires its init on DOMContentLoaded actually runs it. Without
  // this, an app that only boots on that event looks dead and every control
  // test fails against an un-initialised DOM.
  result.loadErrors.push(...sandbox.fireDocumentReady());
  if (result.loadErrors.length) return finish();

  // Record what the page ACTUALLY renders once booted — before interactions
  // change it — so "empty on open" is a verifiable failure instead of a blind
  // spot. The harness used to see an empty body, so a tool whose data regions
  // stayed empty passed review.
  result.bodyChars = sandbox.renderedText().length;
  result.emptyRegions = sandbox.emptyRegions();
  result.canvas = sandbox.hasCanvas();

  // ---- fire events -------------------------------------------------------
  for (const [index, control] of sandbox.controls.entries()) {
    const element = sandbox.controlAt(index) as object;
    const inline = sandbox.inlineHandlers.get(index);
    for (const event of sandbox.eventsFor(control.tag)) {
      result.interactionErrors.push(...sandbox.fire(element, event));
      if (event === "click" && inline) {
        try {
          sandbox.invokeInline(inline, {
            type: "click",
            target: element,
            currentTarget: element,
            preventDefault: () => {},
            stopPropagation: () => {},
            bubbles: true,
          });
        } catch (err) {
          result.interactionErrors.push(errorText(err));
        }
      }
    }
  }
  result.dispatched = sandbox.dispatched();

  return finish();

  function finish(): SmokeResult {
    result.loadErrors = [...new Set(result.loadErrors)].slice(0, MAX_ERRORS);
    result.interactionErrors = [
      ...new Set(result.interactionErrors),
    ].slice(0, MAX_ERRORS);
    result.errors = [
      ...new Set([...result.loadErrors, ...result.interactionErrors]),
    ].slice(0, MAX_ERRORS);
    if (result.executed && !result.errors.length) result.skipReason = null;
    return result;
  }
}

/** Inline handler expressions per control index (onclick="add()"). */
export function inlineHandlersFor(html: string): Map<number, string> {
  const handlers = new Map<number, string>();
  const src = stripScriptBodies(html);
  const inlineRe = /<(?:button|input|select|textarea|form)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  let index = 0;
  let m: RegExpExecArray | null;
  while ((m = inlineRe.exec(src))) {
    const attrs = m[1] ?? "";
    const onAttr = /\bon(?:click|submit|input|change)\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(
      attrs,
    );
    const expr = onAttr?.[1] ?? onAttr?.[2];
    if (expr) handlers.set(index, expr);
    index++;
  }
  return handlers;
}

/**
 * One-line snapshot of what the artifact RENDERS when booted. Handed to the
 * repair and critic prompts so the model sees its build the way a user does —
 * visible text, runtime errors and still-empty data regions — instead of
 * guessing from the source alone.
 */
export function describeRender(result: SmokeResult): string {
  if (!result.executed) {
    return `NOT RUNNABLE in the headless DOM (${result.skipReason ?? "skipped"}) — its behaviour cannot be verified.`;
  }
  return `Rendered ${result.bodyChars} chars of visible text${
    result.canvas ? " (plus canvas drawing)" : ""
  }; ${result.controls} control(s); runtime errors: ${
    result.errors.length ? result.errors.join(" | ") : "none"
  }; data regions still EMPTY: ${
    result.emptyRegions.length ? result.emptyRegions.join(", ") : "none"
  }.`;
}

/**
 * Turn a smoke result into review issues. Errors are blockers: the page either
 * crashes on load or a control throws when used, which is exactly the failure
 * the repair loop can fix.
 */
export function smokeIssues(result: SmokeResult): RuntimeIssue[] {
  if (!result.executed) return [];
  if (result.errors.length) {
    const where = result.loadErrors.length
      ? "while the page was loading"
      : "when its controls were used";
    return [
      {
        code: "runtime-error",
        severity: "blocker",
        message: `Running the artifact in a headless DOM threw ${result.errors.length} error(s) ${where}, so the app is broken for a real user: ${result.errors
          .map((e) => e.slice(0, 140))
          .join(" | ")}. Fix the cause — do not wrap it in try/catch and do not remove the feature.`,
      },
    ];
  }

  // A run with no errors can still ship EMPTY things — the failure users
  // actually meet inside a built tool. Judge what the page renders, not only
  // what its code does: a page with no visible text, or a data region that is
  // still empty after boot, fails the build.
  const findings: RuntimeIssue[] = [];
  // A canvas-drawn UI (chart, game) has no DOM text by design — only judge
  // emptiness on text pages.
  if (result.bodyChars === 0 && !result.canvas) {
    findings.push({
      code: "empty-page",
      severity: "blocker",
      message:
        "After boot the page renders no visible text at all — the user opens an empty screen. Fill the page with its real content and seeded demo data.",
    });
  }
  if (result.emptyRegions.length) {
    findings.push({
      code: "empty-regions",
      severity: "blocker",
      message: `${result.emptyRegions.join(
        ", ",
      )} rendered empty after the page loaded. A full tool shows its data immediately: seed these regions with realistic demo rows on load, or render a friendly in-page empty-state message inside them — never leave a container the user sees blank.`,
    });
  }
  return findings;
}