import { describe, expect, test } from "bun:test";
import { BRIDGE_CHANNEL, buildDataClient } from "../src/lib/dataBridge";
import { createSandbox } from "../src/lib/runtimeSmoke";

describe("DB.call bridge path", () => {
  test("posts a call request with name and args and resolves with the host reply", async () => {
    const html = `<!DOCTYPE html><html><body><script>${buildDataClient("k")}</script></body></html>`;
    const { sandbox } = createSandbox(html);
    expect(sandbox).not.toBeNull();
    const win = (sandbox as any).scope.window as any;
    const handlers: any[] = [];
    const origAdd = win.addEventListener.bind(win);
    win.addEventListener = (type: string, fn: any) => {
      if (type === "message") handlers.push(fn);
      return origAdd(type, fn);
    };
    const posted: any[] = [];
    const parent = win.parent;
    parent.postMessage = (msg: any) => {
      posted.push(msg);
      const reply = { channel: BRIDGE_CHANNEL, source: "forje-host", id: msg.id, ok: true, data: 42 };
      queueMicrotask(() => {
        for (const fn of handlers) {
          try { fn({ type: "message", data: reply }); } catch {}
        }
      });
    };
    for (const source of (sandbox as any).scripts) (sandbox as any).runSource(source);
    const db = win.DB as { call: (n: string, a: unknown) => Promise<unknown> };
    const result = await db.call("double", { n: 4 });
    expect(result).toBe(42);
    expect(posted.length).toBe(1);
    expect(posted[0]).toMatchObject({ op: "call", collection: "_fn", name: "double", args: { n: 4 } });
  });
});