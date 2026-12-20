/**
 * Storage for generated apps in the preview, and for the headless checker.
 *
 * The preview iframe is sandboxed WITHOUT `allow-same-origin`, so touching
 * `window.localStorage` there would throw a SecurityError. A generated app that
 * reads its saved state at load (the common pattern:
 * `JSON.parse(localStorage.getItem(KEY)) || SEED`) would die on that first line
 * and render nothing.
 *
 * So the preview supplies a working store: this shim installs an in-memory
 * localStorage and sessionStorage before any app script runs. (`allow-same-
 * origin` is not an option: it would give generated code the host's origin,
 * cookies and tokens.) Storage therefore WORKS in the preview, and the headless
 * checker installs the very same store from this file, so the two agree. It
 * used to throw instead, which made the checker stricter than the product and
 * sent correct builds into a repair round for a failure no user would see.
 */

const STORE_SOURCE = `(function () {
  function makeStore() {
    var map = new Map();
    return {
      getItem: function (key) { key = String(key); return map.has(key) ? map.get(key) : null; },
      setItem: function (key, value) { map.set(String(key), String(value)); },
      removeItem: function (key) { map.delete(String(key)); },
      clear: function () { map.clear(); },
      key: function (index) {
        var keys = Array.from(map.keys());
        return index >= 0 && index < keys.length ? keys[index] : null;
      },
      get length() { return map.size; }
    };
  }
  // Two stores, because the browser has two: data written to one must never
  // show up in the other.
  var local = makeStore();
  var session = makeStore();
  try {
    Object.defineProperty(window, "localStorage", { configurable: true, get: function () { return local; } });
  } catch (e) {}
  try {
    Object.defineProperty(window, "sessionStorage", { configurable: true, get: function () { return session; } });
  } catch (e) {}
})();`;

export const SANDBOX_STORAGE_SHIM = `<script>${STORE_SOURCE}</script>`;

/**
 * Install that same store on a plain window object. The headless checker calls
 * this, so it runs the exact code the preview injects. One definition, so the
 * two cannot drift apart.
 */
export function installSandboxStorage(target: Record<string, unknown>): void {
  // The source is a string because the preview injects it as a script tag.
  new Function("window", STORE_SOURCE)(target);
}

/**
 * Put the shim first in the document so it runs before any app script. Inserted
 * right after `<head>` (or `<html>`, or at the very start when neither exists).
 */
export function withSandboxStorage(html: string): string {
  if (!html) return html;
  const opening = /<(?:head|html)\b[^>]*>/i.exec(html);
  const at = opening ? opening.index + opening[0].length : 0;
  return html.slice(0, at) + SANDBOX_STORAGE_SHIM + html.slice(at);
}
