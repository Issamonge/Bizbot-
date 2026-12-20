import { describe, expect, test } from "bun:test";
import * as assetsMod from "../src/convex/assets";
import * as errorsMod from "../src/convex/errors";
import * as planCacheMod from "../src/convex/planCache";

function makeStore() {
  return { assets: [] as any[], artifacts: [] as any[], projects: [] as any[], runtimeErrors: [] as any[], planCache: [] as any[] };
}

function makeCtx(userId: string | null, store: any) {
  const db = {
    get: async (id: string) => {
      for (const t of ["assets", "artifacts", "projects", "runtimeErrors", "planCache"]) {
        const d = store[t].find((x: any) => x._id === id);
        if (d) return d;
      }
      return null;
    },
    insert: async (table: string, doc: any) => {
      const id = `${table}_${store[table].length + 1}`;
      store[table].push({ _id: id, ...doc });
      return id;
    },
    delete: async (id: string) => {
      for (const t of ["assets", "artifacts", "projects", "runtimeErrors", "planCache"]) {
        const i = store[t].findIndex((x: any) => x._id === id);
        if (i >= 0) {
          store[t].splice(i, 1);
          return;
        }
      }
    },
    patch: async (id: string, patch: any) => {
      const d = await db.get(id);
      Object.assign(d, patch);
    },
    query: (table: string) => {
      let filtered = [...store[table]];
      const q: any = {
        withIndex: (_name: string, fn?: (b: any) => any) => {
          const conds: { op: string; field: string; value: any }[] = [];
          const b = {
            eq: (f: string, v: any) => { conds.push({ op: "eq", field: f, value: v }); return b; },
            lt: (f: string, v: any) => { conds.push({ op: "lt", field: f, value: v }); return b; },
          };
          if (fn) fn(b);
          filtered = filtered.filter((d) =>
            conds.every((c) =>
              c.op === "eq" ? d[c.field] === c.value : d[c.field] < c.value,
            ),
          );
          return q;
        },
        order: (dir: string) => {
          if (dir === "desc") filtered.reverse();
          return q;
        },
        first: async () => filtered[0] ?? null,
        take: async (n: number) => filtered.slice(0, n),
      };
      return q;
    },
  };
  return {
    db,
    auth: { getUserIdentity: async () => (userId ? { subject: userId } : null) },
  } as any;
}

describe("assets mutations", () => {
  test("save stores an asset and list returns it", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);
    const id = await (assetsMod.save as any)._handler(ctx, {
      name: "pic.png",
      contentType: "image/png",
      size: 10,
      dataUrl: "data:image/png;base64,AAAA",
    });
    expect(typeof id).toBe("string");
    const list = await (assetsMod.list as any)._handler(ctx, {});
    expect(list.length).toBe(1);
    expect(list[0].name).toBe("pic.png");
  });

  test("save rejects non-data-url", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);
    await expect(
      (assetsMod.save as any)._handler(ctx, {
        name: "x.png",
        contentType: "image/png",
        size: 10,
        dataUrl: "https://example.com/x.png",
      }),
    ).rejects.toThrow("Invalid asset data");
  });

  test("save rejects oversized asset", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);
    await expect(
      (assetsMod.save as any)._handler(ctx, {
        name: "x.png",
        contentType: "image/png",
        size: 700_001,
        dataUrl: "data:image/png;base64,AAAA",
      }),
    ).rejects.toThrow("Asset too large");
  });

  test("save requires sign-in", async () => {
    const store = makeStore();
    const ctx = makeCtx(null, store);
    await expect(
      (assetsMod.save as any)._handler(ctx, {
        name: "x.png",
        contentType: "image/png",
        size: 10,
        dataUrl: "data:image/png;base64,AAAA",
      }),
    ).rejects.toThrow("Not signed in");
  });

  test("remove deletes owned asset", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);
    const id = await (assetsMod.save as any)._handler(ctx, {
      name: "pic.png",
      contentType: "image/png",
      size: 10,
      dataUrl: "data:image/png;base64,AAAA",
    });
    await (assetsMod.remove as any)._handler(ctx, { assetId: id });
    const list = await (assetsMod.list as any)._handler(ctx, {});
    expect(list.length).toBe(0);
  });

  test("remove cannot delete another user's asset", async () => {
    const store = makeStore();
    const ctx1 = makeCtx("u1", store);
    const id = await (assetsMod.save as any)._handler(ctx1, {
      name: "pic.png",
      contentType: "image/png",
      size: 10,
      dataUrl: "data:image/png;base64,AAAA",
    });
    const ctx2 = makeCtx("u2", store);
    await expect((assetsMod.remove as any)._handler(ctx2, { assetId: id })).rejects.toThrow(
      "Asset not found",
    );
  });
});

describe("runtime error reporting", () => {
  test("report stores a runtime error", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);
    const res = await (errorsMod.report as any)._handler(ctx, {
      message: "boom",
      stack: "at x",
      url: "https://example.com",
    });
    expect(res.ok).toBe(true);
    expect(store.runtimeErrors.length).toBe(1);
    expect(store.runtimeErrors[0].message).toBe("boom");
    expect(store.runtimeErrors[0].userId).toBe("u1");
  });

  test("report resolves shareId to artifact", async () => {
    const store = makeStore();
    store.artifacts.push({ _id: "a1", userId: "u1", title: "T", version: 1, html: "x", shareId: "sh1" });
    const ctx = makeCtx(null, store);
    await (errorsMod.report as any)._handler(ctx, { shareId: "sh1", message: "err" });
    expect(store.runtimeErrors.length).toBe(1);
    expect(store.runtimeErrors[0].artifactId).toBe("a1");
    expect(store.runtimeErrors[0].userId).toBe("u1");
  });

  test("report truncates long message and stack", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);
    await (errorsMod.report as any)._handler(ctx, {
      message: "m".repeat(3000),
      stack: "s".repeat(5000),
    });
    expect(store.runtimeErrors[0].message.length).toBe(2000);
    expect(store.runtimeErrors[0].stack.length).toBe(4000);
  });

  test("listByArtifact returns errors for owner only", async () => {
    const store = makeStore();
    store.artifacts.push({ _id: "a1", userId: "u1", title: "T", version: 1, html: "x" });
    const ctx1 = makeCtx("u1", store);
    await (errorsMod.report as any)._handler(ctx1, { artifactId: "a1", message: "e1" });
    const listOwner = await (errorsMod.listByArtifact as any)._handler(ctx1, { artifactId: "a1" });
    expect(listOwner.length).toBe(1);
    const ctx2 = makeCtx("u2", store);
    const listOther = await (errorsMod.listByArtifact as any)._handler(ctx2, { artifactId: "a1" });
    expect(listOther.length).toBe(0);
  });
});

describe("plan cache mutations", () => {
  test("set stores and get returns plan", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);
    const id = await (planCacheMod.set as any)._handler(ctx, { key: "k1", plan: "P" });
    expect(typeof id).toBe("string");
    const got = await (planCacheMod.get as any)._handler(ctx, { key: "k1" });
    expect(got).toBe("P");
  });

  test("set updates existing key", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);
    await (planCacheMod.set as any)._handler(ctx, { key: "k1", plan: "P1" });
    await (planCacheMod.set as any)._handler(ctx, { key: "k1", plan: "P2" });
    expect(store.planCache.length).toBe(1);
    const got = await (planCacheMod.get as any)._handler(ctx, { key: "k1" });
    expect(got).toBe("P2");
  });

  test("set evicts stale entries", async () => {
    const store = makeStore();
    const old = Date.now() - 40 * 24 * 60 * 60 * 1000;
    store.planCache.push({ _id: "old", key: "old", plan: "x", createdAt: old });
    const ctx = makeCtx("u1", store);
    await (planCacheMod.set as any)._handler(ctx, { key: "new", plan: "n" });
    expect(store.planCache.find((r: any) => r.key === "old")).toBeUndefined();
  });
});
