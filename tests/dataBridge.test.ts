import { describe, expect, test } from "bun:test";
import {
  BRIDGE_CHANNEL,
  buildDataClient,
  dataClientContract,
  makeAppKey,
  parseBridgeRequest,
  parseBridgeResponse,
} from "../src/lib/dataBridge";
import { createSandbox } from "../src/lib/runtimeSmoke";
import { auditArtifactHtml, hasBlockingIssues } from "../src/lib/artifactAudit";

describe("makeAppKey", () => {
  test("is a storage-safe, per-app key", () => {
    const key = makeAppKey("Bloom Bakery CRM!");
    expect(key).toMatch(/^bloom-bakery-crm-[a-z0-9]{4}$/);
    expect(key.length).toBeLessThanOrEqual(48);
  });

  test("two apps never share a key", () => {
    const keys = new Set(
      Array.from({ length: 20 }, () => makeAppKey("Bloom Bakery CRM")),
    );
    expect(keys.size).toBe(20);
  });

  test("falls back to a generic slug for an unusable title", () => {
    expect(makeAppKey("!!!")).toMatch(/^app-[a-z0-9]{4}$/);
  });
});

describe("dataClientContract", () => {
  test("documents the client with the app's real key, never a placeholder", () => {
    const contract = dataClientContract("bloom-42");
    expect(contract).toContain('var APP = "bloom-42"');
    expect(contract).toContain("DB.save");
    expect(contract).not.toContain("APPKEY");
  });
});

describe("buildDataClient", () => {
  test("is valid JavaScript that passes the offline audit", () => {
    const client = buildDataClient("bloom-42");
    expect(() => new Function(client)).not.toThrow();
    const issues = auditArtifactHtml(
      `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title></head><body><div id="a">x</div><script>${client}</script></body></html>`,
    );
    expect(hasBlockingIssues(issues)).toBe(false);
  });

  test("uses the app key it was given and never calls fetch", () => {
    const client = buildDataClient("bloom-42");
    expect(client).toContain('var APP = "bloom-42"');
    expect(client).not.toMatch(/\bfetch\s*\(/);
    expect(client).not.toMatch(/https?:\/\//);
    expect(client).toContain(BRIDGE_CHANNEL);
  });

  test("exposes the documented API on window", () => {
    const client = buildDataClient("k");
    for (const method of ["list:", "save:", "remove:", "clear:", "call:"]) {
      expect(client).toContain(method);
    }
    expect(client).toContain("window.DB = DB");
  });
});

describe("the client works standalone", () => {
  test("persists through localStorage when it is not framed", async () => {
    const html = `<!DOCTYPE html><html><body><script>${buildDataClient(
      "k",
    )}</script></body></html>`;
    const { sandbox } = createSandbox(html);
    expect(sandbox).not.toBeNull();
    for (const source of sandbox!.scripts) sandbox!.runSource(source);
    const db = sandbox!.scope.DB as {
      save: (c: string, r: unknown) => Promise<unknown>;
      list: (c: string) => Promise<Array<Record<string, unknown>>>;
      remove: (c: string, id: string) => Promise<unknown>;
      clear: (c: string) => Promise<unknown>;
    };
    await db.save("tasks", { id: "a", title: "Bake the bread" });
    await db.save("tasks", { id: "b", title: "Call the supplier" });
    const rows = await db.list("tasks");
    expect(rows).toHaveLength(2);
    await db.remove("tasks", "a");
    expect(await db.list("tasks")).toHaveLength(1);
    await db.clear("tasks");
    expect(await db.list("tasks")).toHaveLength(0);
  });

  test("refuses a record with no id instead of writing a broken one", () => {
    const html = `<!DOCTYPE html><html><body><script>${buildDataClient(
      "k",
    )}</script></body></html>`;
    const { sandbox } = createSandbox(html);
    for (const source of sandbox!.scripts) sandbox!.runSource(source);
    const db = sandbox!.scope.DB as { save: (c: string, r: unknown) => Promise<unknown> };
    expect(() => db.save("tasks", { title: "no id" })).toThrow(/needs an id/);
  });
});

describe("parseBridgeRequest", () => {
  const valid = {
    channel: BRIDGE_CHANNEL,
    source: "forje-artifact",
    app: "bloom-42",
    id: "bloom-42-1",
    op: "put",
    collection: "tasks",
    recordId: "a",
    value: { id: "a", title: "x" },
  };

  test("accepts a well-formed request", () => {
    expect(parseBridgeRequest(valid)).toEqual({
      id: "bloom-42-1",
      app: "bloom-42",
      op: "put",
      collection: "tasks",
      recordId: "a",
      value: { id: "a", title: "x" },
    });
  });

  test("rejects anything that is not one of our messages", () => {
    expect(parseBridgeRequest(null)).toBeNull();
    expect(parseBridgeRequest("hello")).toBeNull();
    expect(parseBridgeRequest({ ...valid, channel: "other" })).toBeNull();
    expect(parseBridgeRequest({ ...valid, source: "forje-host" })).toBeNull();
    expect(parseBridgeRequest({ ...valid, op: "drop table" })).toBeNull();
    expect(parseBridgeRequest({ ...valid, collection: "tasks; rm -rf" })).toBeNull();
    expect(parseBridgeRequest({ ...valid, app: "../other" })).toBeNull();
    expect(parseBridgeRequest({ ...valid, id: "" })).toBeNull();
    const noApp: Record<string, unknown> = { ...valid };
    delete noApp.app;
    expect(parseBridgeRequest(noApp)).toBeNull();
  });
});

describe("parseBridgeResponse", () => {
  test("accepts both outcomes", () => {
    expect(
      parseBridgeResponse({
        channel: BRIDGE_CHANNEL,
        source: "forje-host",
        id: "x",
        ok: true,
        data: [1, 2],
      }),
    ).toEqual({ id: "x", ok: true, data: [1, 2] });
    expect(
      parseBridgeResponse({
        channel: BRIDGE_CHANNEL,
        source: "forje-host",
        id: "x",
        ok: false,
        error: "boom",
      }),
    ).toEqual({ id: "x", ok: false, error: "boom" });
  });

  test("rejects foreign messages", () => {
    expect(parseBridgeResponse({ id: "x", ok: true })).toBeNull();
  });
});

describe("parseBridgeRequest call op", () => {
  const base = {
    channel: BRIDGE_CHANNEL,
    source: "forje-artifact",
    app: "bloom-42",
    id: "bloom-42-1",
    op: "call",
    collection: "_fn",
    name: "double",
    args: { n: 4 },
  };

  test("accepts a call naming a function", () => {
    expect(parseBridgeRequest(base)).toMatchObject({ op: "call", name: "double", args: { n: 4 } });
  });

  test("rejects a call with no function name", () => {
    const noName = { ...base };
    delete (noName as Record<string, unknown>).name;
    expect(parseBridgeRequest(noName)).toBeNull();
  });

  test("rejects a call naming an invalid identifier", () => {
    expect(parseBridgeRequest({ ...base, name: "1bad" })).toBeNull();
  });
});