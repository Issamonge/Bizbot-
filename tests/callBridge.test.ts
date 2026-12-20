import { describe, expect, test } from "bun:test";
import { BRIDGE_CHANNEL, buildDataClient } from "../src/lib/dataBridge";
import { createSandbox } from "../src/lib/runtimeSmoke";

interface BridgeMessage {
  id: string;
  [key: string]: unknown;
}

type MessageHandler = (event: { type: string; data: unknown }) => void;

interface TestWindow {
  addEventListener: (type: string, fn: MessageHandler) => void;
  parent: {
    postMessage: (msg: BridgeMessage) => void;
  };
  DB: {
    call: (name: string, args: unknown) => Promise<unknown>;
  };
}

describe("DB.call bridge path", () => {
  test("posts a call request with name and args and resolves with the host reply", async () => {
    const html = `<!DOCTYPE html><html><body><script>${buildDataClient("k")}</script></body></html>`;
    const { sandbox } = createSandbox(html);
    if (!sandbox) throw new Error("sandbox was not created");
    const win = sandbox.scope.window as unknown as TestWindow;
    const handlers: MessageHandler[] = [];
    const origAdd = win.addEventListener.bind(win);
    win.addEventListener = (type: string, fn: MessageHandler) => {
      if (type === "message") handlers.push(fn);
      return origAdd(type, fn);
    };
    const posted: BridgeMessage[] = [];
    const parent = win.parent;
    parent.postMessage = (msg: BridgeMessage) => {
      posted.push(msg);
      const reply = {
        channel: BRIDGE_CHANNEL,
        source: "forje-host",
        id: msg.id,
        ok: true,
        data: 42,
      };
      queueMicrotask(() => {
        for (const fn of handlers) {
          try {
            fn({ type: "message", data: reply });
          } catch {
            // ignore listener failures in the test double
          }
        }
      });
    };
    for (const source of sandbox.scripts) sandbox.runSource(source);
    const db = win.DB;
    const result = await db.call("double", { n: 4 });
    expect(result).toBe(42);
    expect(posted.length).toBe(1);
    expect(posted[0]).toMatchObject({
      op: "call",
      collection: "_fn",
      name: "double",
      args: { n: 4 },
    });
  });
});
