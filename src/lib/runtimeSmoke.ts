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
 * No packages, no browser, no network — safe to run in a Convex action and
 * safe to unit-test in Bun.
 */

import { Window } from "happy-dom";
import { BRIDGE_CHANNEL, parseBridgeRequest } from "./dataBridge";
import { installSandboxStorage } from "./sandboxStorage";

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
/**
 * Cap on queued timer callbacks run once after boot. A page that paints its
 * first data in a setTimeout (a fake "loading" step, a chart's first frame)
 * must have that paint counted, but a callback that re-queues itself forever
 * must never hang the action.
 */
const MAX_TIMER_RUNS = 200;

/** Every control the artifact's markup declares, in document order. */
function findControls(html: string): Control[] {
  const controls: Control[] = [];
  const src = stripScriptBodies(html);
  const re =
    /<(button|input|select|textarea|form)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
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
    /(?:^|[;\n])\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g,
    /(?:^|[;\n])\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g,
    /(?:^|[;\n])\s*(?:const|let|var)\s*\{([^}]*)\}\s*=/g,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(source))) {
      const group = m[1] ?? "";
      if (group.includes(",")) {
        for (const part of group.split(",")) {
          const name = part
            .split(":")[0]
            ?.trim()
            .replace(/^\.{3}/, "");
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
function makeCanvas2DContext(): Record<string, unknown> {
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

/**
 * Containers a user expects to SEE populated: lists, grids, tables and similar
 * data regions. A shipped tool whose region is empty after boot is exactly the
 * "empty thing" a user opens and finds broken.
 */
const REGION_RE =
  /(?:^|[\s_-])(?:lists?|grids?|tables?|tbody|cards?|items?|rows?|results?|feeds?|galler(?:y|ies)|boards?|entries|products?|stats|activity|logs?|timeline|invoices?|orders?|tasks?|notes?|transactions?|accounts?|events?|posts?|messages?|comments?|members?)(?:$|[\s_-])/i;
/**
 * Regions that legitimately start empty because the USER fills them (search
 * results, modals, toasts, dropdown suggestions, preview panes that render on
 * demand) are not defects.
 */
const INTERACTIVE_RE =
  /(?:^|[\s_-])(?:search|filter|modal|toast|notif|suggest|autocomplete|dropdown|menu|empty|placeholder|loading|overlay|dialog|preview|prev)(?:$|[\s_-])/i;
/** Leaf/inline tags never carry a data region of their own. */
const LEAF_TAGS = new Set([
    "input",
    "button",
    "select",
    "textarea",
    "option",
    "optgroup",
    "img",
    "picture",
    "br",
    "hr",
    "svg",
    "path",
    "canvas",
    "video",
    "audio",
    "iframe",
    "embed",
    "object",
    "meta",
    "link",
    "script",
    "style",
    "source",
    "track",
    "area",
    "col",
    "wbr",
    "label",
    "a",
    "span",
    "i",
    "b",
    "strong",
    "em",
    "small",
    "time",
    "code",
    "pre",
    "abbr",
    "cite",
    "q",
    "sub",
    "sup",
    "u",
    "s",
    "meter",
    "progress",
  ]);

/** Inline script bodies, ignoring module/importmap scripts. */
function inlineScriptSources(html: string): string[] {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(
      (m) => !/\btype\s*=\s*["'](?:module|importmap)["']/i.test(m[1] ?? ""),
    )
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
  /** The artifact's inline script bodies. */
  scripts: string[];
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
   * Run the callbacks queued by setTimeout/requestAnimationFrame, in queue
   * order, until the queue is empty or MAX_TIMER_RUNS is reached. Returns the
   * errors they threw. Call it before reading the rendered text: an app that
   * paints its first data inside a timer has rendered nothing until now.
   */
  drainTimers(): string[];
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
 * The preview's host page, in memory: it accepts the panel's bridge requests
 * and answers each one. `deliver` hands the reply back the way a host does —
 * as a message event, never as a return value.
 */
function makeHostWindow(
  deliver: (reply: Record<string, unknown>) => void,
): Record<string, unknown> {
  const store: Record<string, Array<Record<string, unknown>>> = {};
  return {
    postMessage: (message: unknown) => {
      const req = parseBridgeRequest(message);
      if (!req) return;
      const rows = store[req.collection] ?? [];
      let ok = true;
      let data: unknown = null;
      let error: string | undefined;
      if (req.op === "list") {
        data = rows.slice();
      } else if (req.op === "put") {
        const saved = req.value as Record<string, unknown> | null;
        if (!saved || typeof saved !== "object") {
          ok = false;
          error = "a saved record must be an object";
        } else {
          store[req.collection] = [...rows.filter((r) => r.id !== saved.id), saved];
          data = saved;
        }
      } else if (req.op === "del") {
        store[req.collection] = rows.filter((r) => r.id !== req.recordId);
      } else {
        store[req.collection] = [];
        data = [];
      }
      deliver({
        channel: BRIDGE_CHANNEL,
        source: "forje-host",
        id: req.id,
        ok,
        data,
        error,
      });
    },
  };
}

/** Cap on errors captured from the real DOM, so one bad page cannot flood. */
const MAX_INTERACTION_ERRORS = 40;

let realDomEnabled = true;

/**
 * Turn the real DOM off, so the fallback shim is used. Exists so a test can
 * prove the fallback still boots and runs an app; nothing else should call it.
 */
export function setRealDomEnabled(enabled: boolean): void {
  realDomEnabled = enabled;
}

/** Build the event a control of `type` receives, as a browser would. */
function realEvent(win: Window, type: string): unknown {
  const init = { bubbles: true, cancelable: true };
  const w = win as unknown as Record<string, unknown>;
  if (type === "submit" && typeof w.SubmitEvent === "function") {
    return new (w.SubmitEvent as new (t: string, i: unknown) => unknown)(
      type,
      init,
    );
  }
  if (
    (type === "click" || type === "mousedown" || type === "mouseup") &&
    typeof w.MouseEvent === "function"
  ) {
    return new (w.MouseEvent as new (t: string, i: unknown) => unknown)(
      type,
      init,
    );
  }
  return new (w.Event as new (t: string, i: unknown) => unknown)(type, init);
}

/** Names whose live-binding getter/setter is currently resolving. */
const resolvingLive = new WeakMap<object, Set<string>>();
/** Helper the generated binding accessors call to bypass their own property. */
const LIVE_RESOLVE = "__resolveLiveValue";

/**
 * Resolve bare names through the real window first, then the JavaScript
 * globals. Without the fallback, `Number` and `JSON` (which the Window object
 * exposes as undefined) vanish inside `with (window)`.
 */
function windowScope(win: Window): Record<string, unknown> {
  const resolveLive = (name: string, fn: () => unknown): unknown => {
    let set = resolvingLive.get(win);
    if (!set) {
      set = new Set();
      resolvingLive.set(win, set);
    }
    set.add(name);
    try {
      return fn();
    } finally {
      set.delete(name);
    }
  };
  return new Proxy(win as unknown as Record<string, unknown>, {
    // Only names the window or JavaScript really has, so a missing global
    // (`DB.save()` with no client injected) still throws "DB is not defined".
    has: (target, prop) =>
      prop !== "event" &&
      (prop === LIVE_RESOLVE ||
        (!resolvingLive.get(win)?.has(String(prop)) &&
          (prop in target ||
            prop in (globalThis as unknown as Record<string, unknown>)))),
    get: (target, prop) => {
      if (prop === LIVE_RESOLVE) return resolveLive;
      const value = target[prop as string];
      if (value !== undefined) return value;
      return (globalThis as unknown as Record<string, unknown>)[prop as string];
    },
  });
}

/**
 * Run source with the real window as its global scope. `window.eval` is not
 * available on every runtime (Bun lacks it), so resolve bare names through
 * `with (window)` and copy the top-level declarations back onto the window,
 * which is what a browser's global object holds after a script runs.
 */
function runInWindowScope(
  win: Window,
  source: string,
  exported: string[],
  event?: unknown,
): void {
  // Snapshot what the window held before the script ran, so the exporter can
  // tell a built-in (`window.name`, `window.onload`) from a property the script
  // itself assigned (`window.total = function(){}`).
  const prior = new Map<string, { own: boolean; value: unknown }>();
  for (const n of exported) {
    try {
      prior.set(n, {
        own: Object.prototype.hasOwnProperty.call(win, n),
        value: (win as unknown as Record<string, unknown>)[n],
      });
    } catch {
      prior.set(n, { own: true, value: undefined });
    }
  }
  const canExport = (name: string): boolean => {
    const before = prior.get(name);
    let own = false;
    let value: unknown;
    try {
      own = Object.prototype.hasOwnProperty.call(win, name);
      value = (win as unknown as Record<string, unknown>)[name];
    } catch {
      return false;
    }
    // The script put a property on the window itself: keep its value.
    return !own || (!!before?.own && value === before.value);
  };

  // Expose top-level declarations on the window as LIVE bindings, the way a
  // browser's global lexical environment does: a test that reads `state`
  // after the app reassigned it must see the current value, and assigning to
  // it must reach the app's own variable. A snapshot copy went stale the
  // moment the app called loadState(). Names that collide with window
  // built-ins (`let name = ...`) are shadowed too, as a browser does.
  const exporter = exported.length
    ? `;${exported
        .map((n) => {
          const key = JSON.stringify(n);
          return `if(__canExportLive(${key})){try{Object.defineProperty(__scope__,${key},{configurable:true,enumerable:true,get(){try{return __resolveLiveValue(${key},()=>${n})}catch(__e){return undefined}},set(__v){try{__resolveLiveValue(${key},()=>{${n}=__v})}catch(__e){}}})}catch(__e){}}`;
        })
        .join("")}`
    : "";
  const fn = new Function(
    "__scope__",
    "event",
    "__canExportLive",
    `with (__scope__) {\n${source}\n${exporter}\n}`,
  );
  fn(windowScope(win), event ?? null, canExport);
}

/**
 * Build a sandbox on a REAL DOM (happy-dom), exposing the same interface as
 * the hand-made shim. Returns null when the library cannot serve this page,
 * so the caller falls back to the shim instead of failing the build.
 */
function createRealSandbox(html: string, scripts: string[]): Sandbox | null {
  let win: Window;
  try {
    win = new Window({ url: "http://localhost/" });
  } catch {
    return null;
  }
  const doc = win.document as unknown as Document;
  if (!doc || typeof doc.write !== "function") return null;

  const controls = findControls(html);
  const inlineHandlers = inlineHandlersFor(html);
  const interactionErrors: string[] = [];
  let dispatched = 0;

  // Markup only: the scripts are run by `runSource`, once, in our order — and
  // a timer the page queues must wait for drainTimers(), not fire off its own
  // clock.
  try {
    doc.write(html.replace(/<script\b([^>]*)>[\s\S]*?<\/script>/gi, ""));
    if (typeof doc.close === "function") doc.close();
  } catch {
    try {
      win.close();
    } catch {
      // Closing is best effort.
    }
    return null;
  }

  type QueuedTimer = {
    id: number;
    fn: () => void;
    cancelled: boolean;
    done: boolean;
    handle?: unknown;
  };
  const timers: QueuedTimer[] = [];
  const liveTimers = new Map<number, QueuedTimer>();
  let nextTimerId = 1;
  const runTimer = (timer: QueuedTimer): void => {
    if (timer.cancelled || timer.done) return;
    timer.done = true;
    liveTimers.delete(timer.id);
    try {
      timer.fn();
    } catch (err) {
      if (interactionErrors.length < MAX_INTERACTION_ERRORS) {
        interactionErrors.push(errorText(err));
      }
    }
  };
  // A real clock AND a drain queue: drainTimers() runs what the page queued
  // without waiting, while `await new Promise(r => setTimeout(r, 0))` inside a
  // test still fires on its own. Each callback runs at most once.
  const queue = (fn: unknown, ms: unknown = 0): number => {
    const id = nextTimerId++;
    const timer: QueuedTimer = {
      id,
      cancelled: false,
      done: false,
      fn: () => {
        if (typeof fn === "function") (fn as () => void)();
      },
    };
    timers.push(timer);
    liveTimers.set(id, timer);
    const handle = setTimeout(() => runTimer(timer), Number(ms) || 0);
    (handle as unknown as { unref?: () => void }).unref?.();
    timer.handle = handle;
    return id;
  };
  const cancel = (id: unknown): void => {
    const timer = liveTimers.get(Number(id));
    if (!timer) return;
    timer.cancelled = true;
    liveTimers.delete(timer.id);
    if (timer.handle !== undefined) {
      clearTimeout(timer.handle as ReturnType<typeof setTimeout>);
    }
  };
  const define = (name: string, value: unknown): void => {
    try {
      Object.defineProperty(win, name, {
        value,
        configurable: true,
        writable: true,
      });
    } catch {
      // A few window properties are not reconfigurable; the shim default stays.
    }
  };
  define("setTimeout", (fn: unknown, ms?: unknown) => queue(fn, ms));
  define("clearTimeout", cancel);
  define("setInterval", (fn: unknown, ms?: unknown) => queue(fn, ms));
  define("clearInterval", cancel);
  define("requestAnimationFrame", (fn: unknown) => queue(fn, 16));
  define("cancelAnimationFrame", cancel);
  define("queueMicrotask", (fn: unknown) => {
    try {
      if (typeof fn === "function") (fn as () => void)();
    } catch (err) {
      interactionErrors.push(errorText(err));
    }
  });
  // A browser dialog blocks the page; the harness answers it so a confirm()
  // before a reset does not fail with "confirm is not defined".
  define("alert", () => {});
  define("confirm", () => true);
  define("prompt", () => null);

  // A browser coerces `el.textContent = 0` to "0"; happy-dom stores the number
  // and renders nothing, so a working stat read back as "". Coerce like a
  // browser does.
  for (const protoName of ["Node", "Element"]) {
    const proto = (
      win as unknown as Record<string, { prototype?: object } | undefined>
    )[protoName]?.prototype;
    if (!proto) continue;
    const desc = Object.getOwnPropertyDescriptor(proto, "textContent");
    if (!desc?.set) continue;
    Object.defineProperty(proto, "textContent", {
      configurable: true,
      enumerable: desc.enumerable,
      get: desc.get,
      set(this: unknown, value: unknown) {
        desc.set!.call(
          this,
          value === null || value === undefined ? "" : String(value),
        );
      },
    });
  }

  // happy-dom computes stepMismatch as `value % step !== 0`, ignoring the step
  // base (min) and floating point. A browser treats 15.00 as valid for
  // min="0.01" step="0.01"; happy-dom marks it invalid, so clicking submit
  // fires no submit event and the app's own form handler never runs. Use the
  // HTML rule: (value - base) / step must be (near) a whole number.
  const validityProto = (
    win as unknown as { ValidityState?: { prototype: object } }
  ).ValidityState?.prototype;
  const stepDesc =
    validityProto && Object.getOwnPropertyDescriptor(validityProto, "stepMismatch");
  if (validityProto && stepDesc?.get) {
    Object.defineProperty(validityProto, "stepMismatch", {
      configurable: true,
      enumerable: stepDesc.enumerable,
      get(this: unknown) {
        const el = (
          this as {
            element?: {
              tagName?: string;
              type?: string;
              value?: string;
              getAttribute?: (name: string) => string | null;
            };
          }
        ).element;
        if (!el || String(el.tagName ?? "").toLowerCase() !== "input")
          return false;
        const type = String(el.type ?? "").toLowerCase();
        if (type !== "number" && type !== "range") return false;
        const raw = String(el.value ?? "");
        if (raw === "") return false;
        const stepAttr = el.getAttribute?.("step") ?? null;
        if (stepAttr !== null && stepAttr.toLowerCase() === "any") return false;
        let step = stepAttr === null ? 1 : Number(stepAttr);
        if (!Number.isFinite(step) || step <= 0) step = 1;
        // Step base: min, else the value attribute, else 0 (HTML spec).
        const readNumber = (name: string): number | null => {
          const attr = el.getAttribute?.(name) ?? null;
          if (attr === null || attr.trim() === "") return null;
          const num = Number(attr);
          return Number.isFinite(num) ? num : null;
        };
        const base = readNumber("min") ?? readNumber("value") ?? 0;
        const value = Number(raw);
        if (!Number.isFinite(value)) return false;
        const quotient = (value - base) / step;
        const tolerance = 1e-7 + Math.abs(quotient) * 1e-14;
        return Math.abs(quotient - Math.round(quotient)) > tolerance;
      },
    });
  }

  // A real canvas context needs the native `canvas` package, which the action
  // does not ship. Fall back to the drawing shim so a chart app RUNS; its
  // pixels are not asserted, only that it does not throw.
  const canvasProto = (
    win as unknown as {
      HTMLCanvasElement?: {
        prototype: {
          getContext?: (type: string, ...rest: unknown[]) => unknown;
        };
      };
    }
  ).HTMLCanvasElement?.prototype;
  if (canvasProto && typeof canvasProto.getContext === "function") {
    const realGetContext = canvasProto.getContext;
    canvasProto.getContext = function (
      this: unknown,
      type: string,
      ...rest: unknown[]
    ): unknown {
      const ctx = realGetContext.call(this, type, ...rest);
      if (ctx) return ctx;
      return String(type).toLowerCase() === "2d" ? makeCanvas2DContext() : null;
    };
  }

  // Framed, never top-level: the artifact runs inside the preview's iframe, so
  // `window.self !== window.top` must be true and the data bridge must answer.
  const hostWindow = makeHostWindow((reply) => {
    queueMicrotask(() => {
      try {
        const w = win as unknown as {
          MessageEvent: new (type: string, init: unknown) => unknown;
        };
        win.dispatchEvent(
          new w.MessageEvent("message", {
            data: reply,
            origin: "https://forje.local",
          }) as never,
        );
      } catch {
        const event = realEvent(win, "message") as { data?: unknown };
        event.data = reply;
        try {
          win.dispatchEvent(event as never);
        } catch {
          // A page that cannot receive messages is judged by its own run.
        }
      }
    });
  });
  define("parent", hostWindow);
  define("top", hostWindow);

  // A listener that throws does not throw out of dispatchEvent in a browser;
  // happy-dom reports it here, so capture it as a real interaction error.
  win.addEventListener("error", (event: unknown) => {
    const e = event as { error?: unknown; message?: unknown };
    const text = e?.error ? errorText(e.error) : String(e?.message ?? "script error");
    if (interactionErrors.length < MAX_INTERACTION_ERRORS) {
      interactionErrors.push(text);
    }
  });

  // Inline `onclick="removeExpense('x')"` and `onsubmit="save(event)"` run in
  // a browser when their event reaches the element. happy-dom parses the
  // attribute into an inert object and never calls it, so a delete button or a
  // form submit did nothing and a working app failed its own test. Run the
  // attribute when the event reaches the element, with `this` and `event` in
  // scope, and treat `return false` as preventDefault — as a browser does.
  const runInlineAttribute = (
    el: unknown,
    type: string,
    event: unknown,
  ): boolean => {
    const node = el as { getAttribute?: (name: string) => string | null };
    if (typeof node?.getAttribute !== "function") return false;
    const expression = node.getAttribute(`on${type}`);
    if (!expression) return false;
    dispatched++;
    const w = win as unknown as { event?: unknown };
    const previous = w.event;
    try {
      w.event = event;
      const handler = new Function(
        "__scope__",
        "event",
        `with (__scope__) {\n${expression}\n}`,
      );
      return handler.call(el, windowScope(win), event) === false;
    } catch (err) {
      if (interactionErrors.length < MAX_INTERACTION_ERRORS) {
        interactionErrors.push(errorText(err));
      }
      return false;
    } finally {
      w.event = previous;
    }
  };

  // Patch the one method every event goes through (click(), dispatchEvent(),
  // form requestSubmit()): happy-dom calls dispatchEvent once per node in the
  // event path, so run each element's inline handler once per event.
  let eventTargetProto = (
    win as unknown as {
      HTMLElement?: { prototype: object };
    }
  ).HTMLElement?.prototype;
  while (
    eventTargetProto &&
    !Object.getOwnPropertyDescriptor(eventTargetProto, "dispatchEvent") &&
    Object.getPrototypeOf(eventTargetProto)
  ) {
    eventTargetProto = Object.getPrototypeOf(eventTargetProto) as object;
  }
  const realDispatch = (
    eventTargetProto as { dispatchEvent?: (event: unknown) => boolean } | undefined
  )?.dispatchEvent;
  if (eventTargetProto && typeof realDispatch === "function") {
    const reached = new WeakMap<object, WeakSet<object>>();
    (
      eventTargetProto as { dispatchEvent: (event: unknown) => boolean }
    ).dispatchEvent = function (
      this: unknown,
      event: unknown,
    ): boolean {
      const ev = event as {
        type?: string;
        preventDefault?: () => void;
      } | null;
      const phase = (event as { eventPhase?: number } | null)?.eventPhase;
      // Inline attributes are bubble-phase listeners. happy-dom enters this
      // method once per node in the path; run only at target/bubble, where the
      // event already carries the right `target` and `currentTarget`.
      if (
        ev &&
        typeof ev.type === "string" &&
        this &&
        typeof this === "object" &&
        (phase === 2 || phase === 3)
      ) {
        let seen = reached.get(ev as object);
        if (!seen) {
          seen = new WeakSet();
          reached.set(ev as object, seen);
        }
        if (!seen.has(this)) {
          seen.add(this);
          if (runInlineAttribute(this, ev.type, event)) ev.preventDefault?.();
        }
      }
      return realDispatch.call(this, event);
    };
  }

  const elementsById = new Map<string, unknown>();
  const markupOnly = stripScriptBodies(html);
  for (const m of markupOnly.matchAll(
    /<([a-z][\w-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi,
  )) {
    const attrs = m[2] ?? "";
    const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? "";
    if (id && !elementsById.has(id)) {
      const el = doc.getElementById(id);
      if (el) elementsById.set(id, el);
    }
  }

  const controlElements = Array.from(
    doc.querySelectorAll("button, input, select, textarea, form"),
  );

  const visibleBodyText = (): string => {
    const body = doc.body as unknown as { cloneNode?: unknown } | null;
    if (!body || typeof body.cloneNode !== "function") return "";
    const copy = (body as unknown as { cloneNode: (deep: boolean) => unknown }).cloneNode(true) as {
      querySelectorAll?: (sel: string) => ArrayLike<{ remove: () => void }>;
      textContent?: string | null;
    };
    for (const el of Array.from(
      copy.querySelectorAll?.("script, style, title, noscript, template") ?? [],
    )) {
      el.remove();
    }
    return String(copy.textContent ?? "")
      .replace(/\s+/g, " ")
      .trim();
  };

  const sandbox: Sandbox = {
    scope: win as unknown as Record<string, unknown>,
    scripts,
    elementsById,
    controls,
    inlineHandlers,
    controlAt: (index: number) => controlElements[index] ?? null,
    eventsFor: (tag: string) =>
      tag === "form"
        ? ["submit"]
        : tag === "input" || tag === "select" || tag === "textarea"
          ? ["input", "change"]
          : ["click"],
    dispatched: () => dispatched,
    resetDispatched: () => {
      dispatched = 0;
    },
    renderedText: visibleBodyText,
    hasCanvas: () => doc.querySelector("canvas") !== null,
    emptyRegions: () => {
      const found: string[] = [];
      for (const node of Array.from(doc.body?.querySelectorAll("*") ?? [])) {
        const el = node as unknown as {
          id?: string;
          className?: unknown;
          tagName?: string;
          textContent?: string | null;
        };
        const tag = String(el.tagName ?? "").toLowerCase();
        const id = String(el.id ?? "");
        const classes =
          typeof el.className === "string" ? el.className.trim() : "";
        if (!(REGION_RE.test(id) || REGION_RE.test(classes))) continue;
        if (INTERACTIVE_RE.test(id) || INTERACTIVE_RE.test(classes)) continue;
        if (LEAF_TAGS.has(tag)) continue;
        if (String(el.textContent ?? "").trim() !== "") continue;
        found.push(id ? `#${id}` : `.${classes.split(/\s+/)[0] ?? tag}`);
      }
      return [...new Set(found)];
    },
    runSource(source: string): void {
      runInWindowScope(win, source, declaredNames(source));
    },
    drainInteractionErrors(): string[] {
      return interactionErrors.splice(0, interactionErrors.length);
    },
    drainTimers(): string[] {
      const thrown: string[] = [];
      let budget = MAX_TIMER_RUNS;
      // Each queued callback runs once; a self-requeueing page stops at the
      // budget instead of hanging the action. An interval runs one tick, the
      // same as the fallback shim, so a page cannot fast-forward its clock.
      while (timers.length && budget-- > 0) {
        const timer = timers.shift()!;
        if (timer.cancelled || timer.done) continue;
        const before = interactionErrors.length;
        runTimer(timer);
        for (const text of interactionErrors.slice(before)) thrown.push(text);
      }
      for (const timer of liveTimers.values()) {
        if (timer.handle !== undefined) {
          clearTimeout(timer.handle as ReturnType<typeof setTimeout>);
        }
        timer.cancelled = true;
      }
      liveTimers.clear();
      timers.length = 0;
      return thrown;
    },
    fireDocumentReady(): string[] {
      const before = interactionErrors.length;
      const thrown: string[] = [];
      try {
        const dispatch = doc as unknown as {
          dispatchEvent: (event: unknown) => boolean;
        };
        dispatch.dispatchEvent(
          new (win as unknown as { Event: new (t: string, i?: unknown) => unknown })
            .Event("DOMContentLoaded", { bubbles: true }),
        );
      } catch (err) {
        thrown.push(errorText(err));
      }
      try {
        (win as unknown as { dispatchEvent: (e: unknown) => boolean }).dispatchEvent(
          realEvent(win, "load"),
        );
      } catch (err) {
        thrown.push(errorText(err));
      }
      for (const text of interactionErrors.splice(before)) {
        if (!thrown.includes(text)) thrown.push(text);
      }
      return thrown;
    },
    fire(element: object, type: string): string[] {
      const el = element as unknown as {
        dispatchEvent?: (event: unknown) => boolean;
      } | null;
      if (!el || typeof el.dispatchEvent !== "function") return [];
      dispatched++;
      const before = interactionErrors.length;
      const thrown: string[] = [];
      const event = realEvent(win, type);
      try {
        el.dispatchEvent(event);
      } catch (err) {
        thrown.push(errorText(err));
      }
      for (const text of interactionErrors.splice(before)) {
        if (!thrown.includes(text)) thrown.push(text);
      }
      for (const text of thrown) {
        if (!interactionErrors.includes(text)) interactionErrors.push(text);
      }
      return thrown;
    },
    invokeInline(): void {
      // The inline attribute is already wired as a listener, so dispatching the
      // event ran it. Running it again here would double every click.
    },
  };

  return sandbox;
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
      skipReason:
        "script contains a possible infinite loop, so it was not executed",
    };
  }

  // A real DOM first. Only when it cannot serve this page do we use the
  // hand-made shim, which loses more fidelity with every new spec.
  if (realDomEnabled) {
    try {
      const real = createRealSandbox(html, scripts);
      if (real) return { sandbox: real, skipReason: null };
    } catch {
      // Fall through to the shim.
    }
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
    for (const c of (node.children ?? []) as Record<string, unknown>[])
      forget(c);
  };

  const makeEvent = (
    type: string,
    target: unknown,
  ): Record<string, unknown> => ({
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
  /**
   * Split `a b, c > d` into its groups of compound parts, each part carrying
   * the combinator that links it to the part before it. Real selector engines
   * resolve these right-to-left against the ancestor chain; the old matcher
   * only knew single compounds, so `#invoiceTableBody tr` matched NOTHING and
   * every test that counted rows through a scoped selector failed on a
   * perfectly rendered table.
   */
  function selectorGroups(
    sel: string,
  ): Array<Array<{ combinator: string; compound: string }>> {
    const groups: Array<Array<{ combinator: string; compound: string }>> = [];
    let parts: Array<{ combinator: string; compound: string }> = [];
    let buf = "";
    let pending: string | null = null;
    let depth = 0;
    let quote = "";
    const flush = (): void => {
      const compound = buf.trim();
      buf = "";
      if (compound) parts.push({ combinator: pending ?? " ", compound });
      pending = null;
    };
    for (const ch of sel) {
      if (quote) {
        buf += ch;
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        buf += ch;
        continue;
      }
      if (ch === "[" || ch === "(") depth++;
      if (ch === "]" || ch === ")") depth = Math.max(0, depth - 1);
      if (depth === 0 && /[\s>+~,]/.test(ch)) {
        flush();
        if (ch === ",") {
          if (parts.length) groups.push(parts);
          parts = [];
        } else if (ch === ">") {
          pending = ">";
        }
        continue;
      }
      buf += ch;
    }
    flush();
    if (parts.length) groups.push(parts);
    return groups;
  }

  function parentOf(
    el: Record<string, unknown>,
  ): Record<string, unknown> | null {
    // An unset property answers through the proxy with a no-op function, so a
    // plain truthiness test would walk a function forever.
    const p = el.parentElement as unknown;
    return p && typeof p === "object" ? (p as Record<string, unknown>) : null;
  }

  function matchesFrom(
    el: Record<string, unknown> | null,
    parts: Array<{ combinator: string; compound: string }>,
    i: number,
  ): boolean {
    if (!el || i < 0) return false;
    if (!matchesCompound(el, parts[i]!.compound)) return false;
    if (i === 0) return true;
    if (parts[i]!.combinator === ">") {
      return matchesFrom(parentOf(el), parts, i - 1);
    }
    let p = parentOf(el);
    let guard = 0;
    while (p && guard++ < 200) {
      if (matchesFrom(p, parts, i - 1)) return true;
      p = parentOf(p);
    }
    return false;
  }

  function matchesSel(el: Record<string, unknown>, sel: string): boolean {
    const groups = selectorGroups(String(sel));
    if (!groups.length) return false;
    return groups.some((parts) => matchesFrom(el, parts, parts.length - 1));
  }

  function matchesCompound(el: Record<string, unknown>, sel: string): boolean {
    const classes = new Set(
      String(el.className ?? "")
        .split(/\s+/)
        .filter(Boolean),
    );
    const id = String(el.id ?? "");
    const tag = String(el.tagName ?? "").toLowerCase();

    // Attribute selectors ([data-filter="Pending"], [disabled]) are how most
    // generated apps and their tests name a filter tab or a row. Without this
    // branch every such query returned null, so a working app's test failed
    // with "Cannot read properties of null" and no repair could ever fix it.
    const attrOf = (name: string): string | null => {
      const read = (el as { getAttribute?: (n: string) => string | null })
        .getAttribute;
      return typeof read === "function" ? read.call(el, name) : null;
    };

    const tokens = sel.match(/:not\([^()]*\)|\[[^\]]*\]|[.#]?[\w-]+/g) ?? [];
    for (const token of tokens) {
      if (token.startsWith(":not(")) {
        // Negation: the inner selector must NOT match this element.
        const inner = token.slice(5, -1);
        if (matchesSel(el, inner)) return false;
      } else if (token.startsWith("[")) {
        const spec = token.slice(1, -1).trim();
        const m = spec.match(
          /^([\w-]+)\s*(?:([~^$*|]?=)\s*"([^"]*)"|([~^$*|]?=)\s*'([^']*)'|([~^$*|]?=)\s*([^\s\]]*))?$/,
        );
        if (!m) return false;
        const name = m[1]!;
        const op = m[2] ?? m[4] ?? m[6];
        const want = m[3] ?? m[5] ?? m[7];
        const have = attrOf(name);
        if (have === null) return false;
        if (op === undefined) continue;
        if (op === "=" && have !== want) return false;
        if (op === "~=" && !have.split(/\s+/).includes(String(want)))
          return false;
        if (op === "^=" && !have.startsWith(String(want))) return false;
        if (op === "$=" && !have.endsWith(String(want))) return false;
        if (op === "*=" && !have.includes(String(want))) return false;
        if (op === "|=" && have !== want && !have.startsWith(`${want}-`))
          return false;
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

    // Attributes and initial content come from the markup, so a control that
    // starts as <input value="3"> really holds "3" during the run.
    const attrMap: Record<string, string> = {};
    // Quote each side separately: `onclick="markPaid('INV-1')"` has single
    // quotes inside a double-quoted value. The old pattern stopped at the
    // first quote of either kind and truncated the handler to `markPaid(`,
    // so every row button threw a SyntaxError and no action ever ran.
    const attrRe = /([a-zA-Z_:][-\w:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(attrs))) {
      attrMap[am[1]?.toLowerCase() ?? ""] = am[2] ?? am[3] ?? "";
    }
    const attr = (name: string): string => attrMap[name] ?? "";
    // Inline handlers are real behaviour: `onclick="markPaid('1')"` must run
    // when the element is clicked, exactly as the browser does.
    const inline: Record<string, string> = {
      click: attr("onclick"),
      submit: attr("onsubmit"),
      input: attr("oninput"),
      change: attr("onchange"),
    };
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
      name in attrMap ||
      new RegExp(`(?:^|\\s)${name}(?:\\s|=|$)`, "i").test(bareAttrs);

    // A queryable DOM tree. An element rendered via createElement + innerHTML
    // + appendChild must be findable by the traversal tests legitimately use
    // (querySelectorAll(".card"), .closest(), .children). Without a real
    // parent/child tree every selector returns empty and a working app reads
    // as broken.
    // Memoised 2D context for canvas elements (created on first getContext).
    let ctx2d: Record<string, unknown> | null = null;

    // Set the inner markup by parsing it into child elements, the way a
    // browser does. Assigning innerHTML is how the app renders each card.
    // A small, writable CSSStyleDeclaration: the property the app sets is the
    // property it (and its tests) read back, and the change lands on the
    // element's style attribute, exactly like a browser.
    function makeInlineStyle(
      initial: string,
      onChange: (cssText: string) => void,
    ): Record<string, string> {
      const values: Record<string, string> = {};
      const camel = (name: string) =>
        name.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
      const kebab = (name: string) =>
        name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
      const serialise = () =>
        Object.entries(values)
          .map(([k, v]) => `${kebab(k)}: ${v}`)
          .join("; ");
      const sync = () => onChange(serialise());
      const set = (name: string, value: unknown) => {
        values[camel(String(name))] = String(value);
        sync();
      };
      for (const decl of String(initial).split(";")) {
        const at = decl.indexOf(":");
        if (at < 0) continue;
        const name = decl.slice(0, at).trim();
        if (name) values[camel(name)] = decl.slice(at + 1).trim();
      }
      return new Proxy(values, {
        get(target, key) {
          if (key === "setProperty")
            return (n: string, v: unknown) => set(n, v);
          if (key === "removeProperty")
            return (n: string) => {
              const k = camel(String(n));
              const old = target[k] ?? "";
              delete target[k];
              sync();
              return old;
            };
          if (key === "getPropertyValue")
            return (n: string) => target[camel(String(n))] ?? "";
          if (key === "cssText") return serialise();
          if (key === "length") return Object.keys(target).length;
          if (typeof key === "string") return target[key] ?? "";
          return undefined;
        },
        set(target, key, value) {
          if (typeof key === "string") {
            target[key] = String(value);
            sync();
          }
          return true;
        },
      });
    }

    function parseInner(markup: string): void {
      // A re-render replaces the subtree: drop the old nodes from the registry
      // so document-level queries reflect the current DOM, not every past one.
      for (const old of children as Record<string, unknown>[]) forget(old);
      children.length = 0;
      // The new markup supplies its own text; any old direct text is gone.
      ownTextValue = "";

      // NESTED parse, with a real parent chain. The old pairing regex matched
      // a tag to its first same-name close, so nesting collapsed into
      // siblings, containers lost their children and `#filterTabs` never held
      // its tabs. Clicks then never bubbled to a delegated listener, and a
      // working app's tests failed with "Cannot read properties of null".
      const VOID = new Set([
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
      const RAW = new Set(["script", "style", "textarea"]);
      const stack: Array<Record<string, unknown>> = [
        proxy as unknown as Record<string, unknown>,
      ];
      const textOfFrame = new Map<Record<string, unknown>, string>();
      const tagRe =
        /<(\/?)([a-z][\w-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/gi;
      let last = 0;
      let m: RegExpExecArray | null;
      const parent = (): Record<string, unknown> => stack[stack.length - 1]!;
      // Text that belongs to a frame directly, not to a child of it. A node
      // that also has children must still keep this text: in a browser
      // `<span class="badge"><span class="dot"></span> Paid</span>` shows
      // "Paid", but assigning textContent here would delete the children.
      const setOwnText = (node: Record<string, unknown>): void => {
        const text = (textOfFrame.get(node) ?? "").trim();
        if (text) node.__ownText = text;
      };
      while ((m = tagRe.exec(markup))) {
        const before = markup.slice(last, m.index);
        if (before)
          textOfFrame.set(
            parent(),
            `${textOfFrame.get(parent()) ?? ""}${before}`,
          );
        last = tagRe.lastIndex;
        const closing = m[1] === "/";
        const tag = (m[2] ?? "div").toLowerCase();
        const attrs = m[3] ?? "";
        if (closing) {
          for (let i = stack.length - 1; i > 0; i--) {
            if (String(stack[i]!.tagName ?? "").toLowerCase() === tag) {
              const done = stack.splice(i);
              for (const node of done) setOwnText(node);
              break;
            }
          }
          continue;
        }
        const child = makeElement(tag, attrs, "") as Record<string, unknown>;
        const append = parent().appendChild as
          | ((node: unknown) => unknown)
          | undefined;
        if (append) append.call(parent(), child);
        else {
          child.parentElement = parent();
          child.parentNode = parent();
        }
        if (RAW.has(tag)) {
          // Script/style source is text, never markup: parsing it would mint
          // fake elements from HTML strings inside JS literals.
          const close = new RegExp(`</${tag}\\s*>`, "i");
          const rest = markup.slice(last);
          const at = rest.search(close);
          const raw = at >= 0 ? rest.slice(0, at) : rest;
          (child as { textContent?: string }).textContent = raw;
          last =
            at >= 0
              ? last + at + rest.slice(at).match(close)![0].length
              : markup.length;
          tagRe.lastIndex = last;
          continue;
        }
        if (!VOID.has(tag) && !m[4]) stack.push(child);
      }
      const tail = markup.slice(last);
      if (tail)
        textOfFrame.set(parent(), `${textOfFrame.get(parent()) ?? ""}${tail}`);
      for (const node of stack) setOwnText(node);
    }

    // Depth-first walk over this element and its parsed descendants.
    function walk(): Record<string, unknown>[] {
      const out: Record<string, unknown>[] = [base];
      for (const c of children as Record<string, unknown>[]) {
        out.push(
          ...((
            c as unknown as { walk?: () => Record<string, unknown>[] }
          ).walk?.() ?? [c]),
        );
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
      // Inline styles are real DOM state: `el.style.display = "block"` is how
      // most generated apps show an inline error, and a test reads the value
      // back after the click. The old proxy accepted every write and answered
      // "" forever, so a correct app's error message could never count as
      // visible and its test failed no matter how many repair rounds ran.
      style: makeInlineStyle(attr("style"), (cssText) => {
        attrMap.style = cssText;
      }),
      classList: {
        add: (...cs: string[]) => {
          const set = new Set(
            String(attr("class") || "")
              .split(/\s+/)
              .filter(Boolean),
          );
          for (const c of cs) set.add(String(c));
          attrMap["class"] = [...set].join(" ");
          base.className = attrMap["class"];
        },
        remove: (...cs: string[]) => {
          const set = new Set(
            String(attr("class") || "")
              .split(/\s+/)
              .filter(Boolean),
          );
          for (const c of cs) set.delete(String(c));
          attrMap["class"] = [...set].join(" ");
          base.className = attrMap["class"];
        },
        toggle: (c: string) => {
          const set = new Set(
            String(attr("class") || "")
              .split(/\s+/)
              .filter(Boolean),
          );
          const name = String(c);
          let now: boolean;
          if (set.has(name)) {
            set.delete(name);
            now = false;
          } else {
            set.add(name);
            now = true;
          }
          attrMap["class"] = [...set].join(" ");
          base.className = attrMap["class"];
          return now;
        },
        contains: (c: string) =>
          String(attr("class") || "")
            .split(/\s+/)
            .filter(Boolean)
            .includes(String(c)),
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
      getAttribute: (name: string) =>
        attrMap[String(name).toLowerCase()] ?? null,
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
        (list as unknown as { forEach?: unknown }).forEach =
          Array.prototype.forEach;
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
            return typeof v === "function"
              ? (v as (...args: unknown[]) => unknown).bind(evt)
              : v;
          },
        });
        const type = String(evt?.type ?? "");
        fireBubbling(proxy as unknown as Record<string, unknown>, type, bound);
        if (inline[type]) {
          try {
            runInlineCode(inline[type], bound);
          } catch (err) {
            interactionErrors.push(errorText(err));
          }
        }
      },
      click: () => {
        // Real DOM: the event bubbles to delegated listeners on ancestors —
        // `#filterTabs` and `#invoiceTableBody` listen this way. Firing only
        // this element left every delegated app click doing nothing.
        const evt = makeEvent("click", proxy);
        fireBubbling(proxy as unknown as Record<string, unknown>, "click", evt);
        // Inline `onclick="markPaid('x')"` is how most generated row buttons
        // act. runHandlers never sees it, so a test click on such a button
        // silently did nothing and the repair loop chased a phantom app bug.
        if (inline.click) {
          try {
            runInlineCode(inline.click, evt);
          } catch (err) {
            interactionErrors.push(errorText(err));
          }
        }
      },
      submit: () => {
        fireBubbling(
          proxy as unknown as Record<string, unknown>,
          "submit",
          makeEvent("submit", proxy),
        );
      },
      reset: () => {
        fireBubbling(
          proxy as unknown as Record<string, unknown>,
          "reset",
          makeEvent("reset", proxy),
        );
      },
    };
    // In a browser `input.value` is ALWAYS a string: `input.value = 300000`
    // stores "300000", and a test that reads `.value` sees a string. The shim
    // kept the number, so `expect(input.value).toBe("300000")` failed against
    // a correct app, the app was rewritten to satisfy it, the rewrite never
    // took, and the build burned every repair round without converging.
    let valueState = attr("value");
    Object.defineProperty(base, "value", {
      get: () => valueState,
      set: (v: unknown) => {
        valueState = v === null || v === undefined ? "" : String(v);
      },
      enumerable: true,
      configurable: true,
    });
    // innerHTML is a getter/setter: assigning it (how the app renders each
    // card) must parse the markup into real child elements so that later
    // .children / querySelectorAll(".card") / textContent all work.
    let textValue = innerText;
    // The element's own text: the text nodes directly inside it, separate from
    // its children's text. Kept apart so textContent can report both.
    let ownTextValue = "";
    const VOID_HTML = new Set([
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
    // Reading innerHTML is how a test checks what the app RENDERED into a
    // container (`expect(tbody.innerHTML).toContain('INV-')`). It used to
    // return the plain text, so every markup assertion read as empty.
    function innerMarkup(): string {
      const kids = children as Record<string, unknown>[];
      const own = ownTextValue;
      if (!kids.length) return textValue || own;
      const body = kids
        .map((c) => {
          const m = (c as { __markup?: unknown }).__markup;
          return typeof m === "function"
            ? String((m as () => string)())
            : String(c.textContent ?? "");
        })
        .join("");
      return own ? `${own} ${body}` : body;
    }
    function ownMarkup(): string {
      const attrs = Object.entries(attrMap)
        .map(([k, v]) => ` ${k}="${String(v).replace(/"/g, "&quot;")}"`)
        .join("");
      const open = `<${tag}${attrs}>`;
      if (VOID_HTML.has(tag)) return open;
      return `${open}${innerMarkup()}</${tag}>`;
    }
    Object.defineProperty(base, "__ownText", {
      get: () => ownTextValue,
      set: (v: string) => {
        ownTextValue = String(v);
      },
      enumerable: false,
      configurable: true,
    });
    Object.defineProperty(base, "__markup", {
      value: ownMarkup,
      enumerable: false,
      configurable: true,
    });
    Object.defineProperty(base, "innerHTML", {
      get: () => innerMarkup(),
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
      // A browser's textContent includes every descendant. Tests legitimately
      // assert `tbody.textContent` contains the invoice number; returning only
      // the node's own text made a correctly rendered table read as empty.
      get: () => {
        const kidText = (children as Record<string, unknown>[])
          .filter(
            (c) =>
              !["script", "style"].includes(
                String(c.tagName ?? "").toLowerCase(),
              ),
          )
          .map((c) => String(c.textContent ?? ""))
          .join(" ");
        // The element's own text comes first: a badge holds a dot child AND
        // the status word, and dropping the word made the badge read as empty
        // while the app was correct. textValue is the whole markup's text as
        // one blob, so it is only a fallback when nothing was parsed.
        const own = ownTextValue;
        if (own && kidText) return `${own} ${kidText}`;
        if (kidText) return kidText;
        return own || textValue;
      },
      set: (v: string) => {
        for (const old of children as Record<string, unknown>[]) forget(old);
        children.length = 0;
        // Assigning textContent replaces everything inside, own text included.
        ownTextValue = "";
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
        return (): unknown => {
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
        if (
          prop in target &&
          Object.getOwnPropertyDescriptor(target, prop)?.set
        ) {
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

  /** Compile and run one inline handler expression (`onclick="add()"`). */
  function runInlineCode(expression: string, event?: unknown): void {
    dispatched++;
    // Browsers compile an inline handler as a function BODY, so
    // `onclick="a();b()"` is legal and `window`/`document`/`event` resolve.
    const inlineScope: Record<string, unknown> = {
      ...scope,
      event: event ?? makeEvent("click", null),
    };
    const paramNames = Object.keys(inlineScope).filter((n) =>
      /^[A-Za-z_$][\w$]*$/.test(n),
    );
    const invoke = new Function(...paramNames, expression);
    invoke(...paramNames.map((n) => inlineScope[n]));
  }

  /**
   * Fire a bubbling event: the target's listeners first, then each ancestor's,
   * then document-level listeners, the way a browser does.
   */
  function fireBubbling(
    from: Record<string, unknown>,
    type: string,
    evt: unknown,
  ): void {
    let node: Record<string, unknown> | null = from;
    let depth = 0;
    while (node && depth++ < 50) {
      const hs = handlersByElement.get(node as object);
      if (hs) runHandlers({ handlers: hs }, type, evt);
      node = (node.parentElement as Record<string, unknown> | null) ?? null;
    }
    if (documentHandlers[type]?.length) {
      runHandlers({ handlers: documentHandlers }, type, evt);
    }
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
      (list as unknown as { forEach?: unknown }).forEach =
        Array.prototype.forEach;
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
    if (
      [
        "script",
        "style",
        "title",
        "meta",
        "link",
        "head",
        "noscript",
        "template",
      ].includes(tag)
    ) {
      return "";
    }
    const out = String(node.textContent ?? node.innerText ?? "")
      // Script/style source inside a container's raw text is never visible.
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ");
    // textContent already includes every descendant, so walking children here
    // would count the same text twice.
    return out
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }


  // Storage WORKS here, because it works in the preview: the panel installs an
  // in-memory store in its iframe before any app script runs (see
  // sandboxStorage.ts). This ran the other way for a while — the checker threw
  // on the first read, which was stricter than the product, so a correct build
  // was repaired for a failure the user would never see. The checker now
  // installs the same store, from the same source.
  // Callbacks a real browser would run after the current task. Recorded with
  // an id so clearTimeout/cancelAnimationFrame can cancel them, and run once
  // by drainTimers() — never repeatedly, so a timer loop cannot hang the run.
  const timers: Array<{ id: number; fn: Handler; cancelled: boolean }> = [];
  let nextTimerId = 1;
  const queueTimer = (fn: Handler): number => {
    const id = nextTimerId++;
    timers.push({ id, fn, cancelled: false });
    return id;
  };
  const cancelTimer = (id: unknown): void => {
    const timer = timers.find((t) => t.id === Number(id));
    if (timer) timer.cancelled = true;
  };
  const windowShim: Record<string, unknown> = {
    document: documentShim,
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
    // Computed style = the element's own inline style. That is what a test
    // checks right after a handler showed or hid something. (The sandbox does
    // not parse stylesheets, so a class-only rule cannot be computed.)
    getComputedStyle: (el?: { style?: Record<string, string> } | null) => {
      const style = (el?.style ?? {}) as Record<string, string>;
      const camel = (name: string) =>
        String(name).replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
      return {
        display: typeof style.display === "string" ? style.display : "",
        getPropertyValue: (name: string) => String(style[camel(name)] ?? ""),
      };
    },
    requestAnimationFrame: (fn: Handler) => queueTimer(fn),
    cancelAnimationFrame: (id: unknown) => cancelTimer(id),
    // Timers are recorded here and run ONCE by drainTimers(), before the
    // rendered text is counted. Running them in a loop would let a delayed
    // callback loop hang the action.
    setTimeout: (fn: Handler) => queueTimer(fn),
    clearTimeout: (id: unknown) => cancelTimer(id),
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
  installSandboxStorage(windowShim);

  // The artifact is NOT the top page. The preview puts it in a sandboxed
  // iframe, so `window.parent !== window` and `window.top !== window` there.
  // Generated apps probe exactly that to choose a backend, and the old shim
  // said it was top-level: the app took a branch the preview never takes, so it
  // could pass here and break there. The checker now shows the same frame.
  //
  // The parent is a separate window that answers the project data bridge (see
  // dataBridge.ts), because the real host does. An app that posts a request and
  // gets no reply would wait forever, so the host keeps its rows in memory and
  // replies to every request.
  const hostWindow = makeHostWindow((reply) => {
    queueMicrotask(() => {
      for (const fn of windowHandlers.message ?? []) {
        try {
          fn({
            type: "message",
            data: reply,
            origin: "https://forje.local",
            source: hostWindow,
          });
        } catch {
          // The app's own handler is judged by its own run, not here.
        }
      }
    });
  });

  // Framed, never top-level: the artifact runs inside the preview's iframe.
  (windowShim as Record<string, unknown>).parent = hostWindow;
  (windowShim as Record<string, unknown>).top = hostWindow;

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
    // A real Blob, not an empty stand-in: `URL.createObjectURL(new Blob([csv]))`
    // is how every export button works, and the stand-in made that call throw
    // "createObjectURL expects a Blob object". The builder then spent a repair
    // round rewriting a working export and reported the build as NOT clean.
    Blob: (globalThis as unknown as { Blob?: unknown }).Blob ?? class {},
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
    // Generated tests fire form submits with `new SubmitEvent("submit", {
    // cancelable: true, bubbles: true })`. Without this class that line threw
    // "SubmitEvent is not defined" and a working app was reported as broken.
    SubmitEvent: class {
      type: string;
      bubbles: boolean;
      cancelable: boolean;
      submitter: unknown;
      defaultPrevented = false;
      constructor(
        type: string = "",
        init: { bubbles?: boolean; cancelable?: boolean; submitter?: unknown } = {},
      ) {
        this.type = type;
        this.bubbles = init.bubbles ?? false;
        this.cancelable = init.cancelable ?? false;
        this.submitter = init.submitter ?? null;
      }
      preventDefault(): void {
        if (this.cancelable) this.defaultPrevented = true;
      }
      stopPropagation(): void {}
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
  const inlineRe =
    /<(?:button|input|select|textarea|form)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  const markupOnly = stripScriptBodies(html);
  let idx = 0;
  let im: RegExpExecArray | null;
  while ((im = inlineRe.exec(markupOnly))) {
    const attrs = im[1] ?? "";
    const onAttr =
      /\bon(?:click|submit|input|change)\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(
        attrs,
      );
    const expr = onAttr?.[1] ?? onAttr?.[2];
    if (expr) inlineHandlers.set(idx, expr);
    idx++;
  }

  // Every element the markup gives an id must resolve through
  // getElementById, not just the controls — artifacts routinely render into a
  // <div id="list"> or <p id="total"> that no click handler touches.
  for (const m of markupOnly.matchAll(
    /<([a-z][\w-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi,
  )) {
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
    scripts,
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
          const exempt =
            INTERACTIVE_RE.test(id) || INTERACTIVE_RE.test(classes);
          if (
            looksLikeRegion &&
            !exempt &&
            !LEAF_TAGS.has(tag) &&
            textOf(c) === ""
          ) {
            found.push(
              id ? `#${id}` : `.${classes.trim().split(/\s+/)[0] ?? tag}`,
            );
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
    drainTimers(): string[] {
      const thrown: string[] = [];
      let budget = MAX_TIMER_RUNS;
      // Callbacks queued BY these callbacks run too (a chart's first frame
      // queues the next), so the page reaches the state a browser shows. The
      // budget stops a self-requeueing callback from running forever.
      while (timers.length && budget-- > 0) {
        const timer = timers.shift()!;
        if (timer.cancelled) continue;
        try {
          timer.fn(0);
        } catch (err) {
          thrown.push(errorText(err));
        }
      }
      // Whatever is left is a timer loop: drop it instead of running it.
      timers.length = 0;
      return thrown;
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
      runInlineCode(expression, event);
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

  // Run the timers the page queued while booting before reading what it
  // shows. An app that fills its table in a setTimeout had painted nothing at
  // this point, so its data counted as missing; a browser would have run the
  // callback by the time a user looks. Capped, so a timer loop cannot hang
  // the action. A timer that throws fails the load, the same as any other
  // startup error.
  result.loadErrors.push(...sandbox.drainTimers());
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
    result.interactionErrors = [...new Set(result.interactionErrors)].slice(
      0,
      MAX_ERRORS,
    );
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
  const inlineRe =
    /<(?:button|input|select|textarea|form)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  let index = 0;
  let m: RegExpExecArray | null;
  while ((m = inlineRe.exec(src))) {
    const attrs = m[1] ?? "";
    const onAttr =
      /\bon(?:click|submit|input|change)\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(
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
          .join(
            " | ",
          )}. Fix the cause — do not wrap it in try/catch and do not remove the feature.`,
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
