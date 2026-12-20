/**
 * The bridge between a generated app and Forje's real backend.
 *
 * A built app runs inside a sandboxed iframe with no network access, so it
 * cannot call Convex directly (and it must not: the sandbox contract bans
 * fetch/external URLs). Instead every project embeds this tiny data client,
 * which Forje injects verbatim:
 *
 *   - inside the Forje app  → postMessage to the host window, which runs the
 *     authenticated `appData` mutations on the user's behalf. Data persists in
 *     Convex, per user, across reloads and devices.
 *   - on a shared link or a downloaded file → the same API served from
 *     localStorage, so the app still works instead of erroring.
 *
 * The builder therefore never invents a data layer; it just calls `DB.*`.
 */

/** Wire format shared by the generated client and the host window. */
export const BRIDGE_CHANNEL = "forje:data";

export type BridgeOp = "list" | "put" | "del" | "clear" | "call";

export interface BridgeRequest {
  id: string;
  /** The app namespace the request claims; the host must match it. */
  app: string;
  op: BridgeOp;
  collection: string;
  recordId?: string;
  value?: unknown;
  /** For the "call" op: name of the custom backend function to run. */
  name?: string;
  /** For the "call" op: arguments passed to that function. */
  args?: unknown;
}

export interface BridgeResponse {
  id: string;
  ok: boolean;
  data?: unknown;
  error?: string;
}

const OPS: BridgeOp[] = ["list", "put", "del", "clear", "call"];

/** Stable, storage-safe namespace for one app's data. */
export function makeAppKey(seed: string): string {
  const slug = seed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 18);
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, (b) => (b % 36).toString(36)).join("");
  return `${slug || "app"}-${suffix}`;
}

/**
 * The exact source pasted into every project. Deterministic given the app key,
 * so the same project always ships the same client, and compilable by the
 * builder's own syntax check before anything else runs.
 */
export function buildDataClient(appKey: string): string {
  return `(function () {
  var APP = ${JSON.stringify(appKey)};
  var CHANNEL = ${JSON.stringify(BRIDGE_CHANNEL)};
  var KEY = "forje.db." + APP;
  var seq = 0;
  var pending = {};
  // The preview supplies storage, but a frame with a different document can
  // still refuse it. Keep the same data in memory so the app still saves,
  // lists and deletes instead of losing rows.
  var memory = null;

  function readAll() {
    try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch (e) { return memory || {}; }
  }
  function writeAll(data) {
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { memory = data; }
  }
  function framed() {
    try {
      return !!(window.parent && window.parent !== window &&
        typeof window.parent.postMessage === "function");
    } catch (e) { return false; }
  }
  function local(op, args) {
    var data = readAll();
    var rows = data[args.collection] || [];
    if (op === "list") return Promise.resolve(rows.slice());
    if (op === "put") {
      var next = rows.filter(function (r) { return r.id !== args.recordId; });
      next.push(args.value);
      data[args.collection] = next;
      writeAll(data);
      return Promise.resolve(args.value);
    }
    if (op === "del") {
      data[args.collection] = rows.filter(function (r) { return r.id !== args.recordId; });
      writeAll(data);
      return Promise.resolve(null);
    }
    if (op === "call") {
      return Promise.reject(new Error("custom functions need the Forje backend"));
    }
    data[args.collection] = [];
    writeAll(data);
    return Promise.resolve([]);
  }
  function rpc(op, args) {
    if (!framed()) return local(op, args);
    var id = APP + "-" + (++seq);
    return new Promise(function (resolve) {
      var settled = false;
      var timer = setTimeout(function () {
        if (!settled) { settled = true; resolve(local(op, args)); }
      }, 2500);
      pending[id] = function (response) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(response && response.ok ? response.data : local(op, args));
      };
      window.parent.postMessage({
        channel: CHANNEL, source: "forje-artifact", app: APP, id: id,
        op: op, collection: args.collection, recordId: args.recordId, value: args.value,
        name: args.name, args: args.args
      }, "*");
    });
  }
  window.addEventListener("message", function (event) {
    var data = event && event.data;
    if (!data || data.channel !== CHANNEL || data.source !== "forje-host") return;
    var handler = pending[data.id];
    if (handler) { delete pending[data.id]; handler(data); }
  });
  var DB = {
    app: APP,
    list: function (collection) { return rpc("list", { collection: collection }); },
    save: function (collection, record) {
      if (!record || !record.id) throw new Error("A saved record needs an id");
      return rpc("put", { collection: collection, recordId: record.id, value: record });
    },
    remove: function (collection, id) {
      return rpc("del", { collection: collection, recordId: id });
    },
    clear: function (collection) { return rpc("clear", { collection: collection }); },
    call: function (name, args) { return rpc("call", { collection: "_fn", name: name, args: args }); }
  };
  window.DB = DB;
})();`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate an inbound message. The host must never act on a message that did
 * not come from its own artifact iframe, so this only parses the payload — the
 * caller checks `event.source`.
 */
export function parseBridgeRequest(data: unknown): BridgeRequest | null {
  if (!isRecord(data)) return null;
  if (data.channel !== BRIDGE_CHANNEL) return null;
  if (data.source !== "forje-artifact") return null;
  const op = data.op;
  if (typeof op !== "string" || !OPS.includes(op as BridgeOp)) return null;
  const collection = data.collection;
  if (typeof collection !== "string" || !/^[a-zA-Z0-9_-]{1,48}$/.test(collection)) {
    return null;
  }
  const id = data.id;
  if (typeof id !== "string" || !id || id.length > 120) return null;
  const app = data.app;
  if (typeof app !== "string" || !/^[a-zA-Z0-9-]{1,48}$/.test(app)) return null;
  const name =
    typeof data.name === "string" && /^[A-Za-z_$][A-Za-z0-9_$]{0,47}$/.test(data.name)
      ? data.name
      : undefined;
  // A "call" op must name a function; otherwise drop it.
  if (op === "call" && !name) return null;
  return {
    id,
    app,
    op: op as BridgeOp,
    collection,
    recordId: typeof data.recordId === "string" ? data.recordId.slice(0, 120) : undefined,
    value: data.value,
    name,
    args: data.args,
  };
}

/** Validate the reply the host sends back into the iframe. */
export function parseBridgeResponse(data: unknown): BridgeResponse | null {
  if (!isRecord(data)) return null;
  if (data.channel !== BRIDGE_CHANNEL || data.source !== "forje-host") return null;
  const id = data.id;
  if (typeof id !== "string" || !id) return null;
  if (data.ok === true) return { id, ok: true, data: data.data };
  return {
    id,
    ok: false,
    error: typeof data.error === "string" ? data.error.slice(0, 200) : "request failed",
  };
}

/**
 * How the client is documented to the builder. It is pasted above the code so
 * the model calls a real, tested API instead of writing its own fake backend.
 *
 * The app key is the real one, so even a model that inlines this snippet
 * verbatim binds to the correct data store — but the client is injected into
 * every bundle regardless (see bundleProject), so the app never depends on the
 * model remembering to copy it.
 */
export function dataClientContract(appKey: string): string {
  return `THIS APP HAS A REAL BACKEND. Persisted data must NEVER be hardcoded and must NEVER live only in localStorage.

Forje injects this exact data client into your page (it is already there, before your scripts — do not rewrite it, do not define another "DB"):

\`\`\`js
${buildDataClient(appKey)}
\`\`\`

Use it like this:
- \`await DB.list("tasks")\` → array of records (each has \`id\`).
- \`await DB.save("tasks", record)\` → insert or update; every record needs a unique \`id\`.
- \`await DB.remove("tasks", id)\` → delete one.
- \`await DB.clear("tasks")\` → empty a collection.\n- \`await DB.call("name", args)\` → run a custom backend function (query or mutation) the project defined for this app; its result is returned.
- Load a collection on start-up and render it; save on every create/edit/delete. Data then persists in the owner's Forje account across reloads and devices, and falls back to this browser on a shared link.
- Seed demo records the first time a collection is empty (write them through DB.save so they are real, deletable records), never a parallel in-memory array that shadows the store.`;
}