import { describe, expect, test } from "bun:test";
import * as assetsMod from "../src/convex/assets";
import * as errorsMod from "../src/convex/errors";
import * as planCacheMod from "../src/convex/planCache";
import {
  createMockContext,
  invokeHandler,
  type MockDoc,
} from "./mockConvex";

type AssetRow = MockDoc & {
  name?: string;
  contentType?: string;
  size?: number;
  dataUrl?: string;
  userId?: string;
};

type ArtifactRow = MockDoc & {
  userId?: string;
  title?: string;
  version?: number;
  html?: string;
  shareId?: string;
};

type RuntimeErrorRow = MockDoc & {
  message?: string;
  stack?: string;
  userId?: string;
  artifactId?: string;
};

type PlanRow = MockDoc & {
  key?: string;
  plan?: string;
  createdAt?: number;
};

type Store = {
  assets: AssetRow[];
  artifacts: ArtifactRow[];
  projects: MockDoc[];
  runtimeErrors: RuntimeErrorRow[];
  planCache: PlanRow[];
};

function makeStore(): Store {
  return {
    assets: [],
    artifacts: [],
    projects: [],
    runtimeErrors: [],
    planCache: [],
  };
}

function makeCtx(userId: string | null, store: Store) {
  return createMockContext(store, userId);
}

describe("assets mutations", () => {
  test("save stores an asset and list returns it", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);
    const id = await invokeHandler<string>(assetsMod.save, ctx, {
      name: "pic.png",
      contentType: "image/png",
      size: 10,
      dataUrl: "data:image/png;base64,AAAA",
    });
    expect(typeof id).toBe("string");
    const list = await invokeHandler<AssetRow[]>(assetsMod.list, ctx, {});
    expect(list.length).toBe(1);
    expect(list[0]?.name).toBe("pic.png");
  });

  test("save rejects non-data-url", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);
    await expect(
      invokeHandler(assetsMod.save, ctx, {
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
      invokeHandler(assetsMod.save, ctx, {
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
      invokeHandler(assetsMod.save, ctx, {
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
    const id = await invokeHandler<string>(assetsMod.save, ctx, {
      name: "pic.png",
      contentType: "image/png",
      size: 10,
      dataUrl: "data:image/png;base64,AAAA",
    });
    await invokeHandler(assetsMod.remove, ctx, { assetId: id });
    const list = await invokeHandler<AssetRow[]>(assetsMod.list, ctx, {});
    expect(list.length).toBe(0);
  });

  test("remove cannot delete another user's asset", async () => {
    const store = makeStore();
    const ctx1 = makeCtx("u1", store);
    const id = await invokeHandler<string>(assetsMod.save, ctx1, {
      name: "pic.png",
      contentType: "image/png",
      size: 10,
      dataUrl: "data:image/png;base64,AAAA",
    });
    const ctx2 = makeCtx("u2", store);
    await expect(
      invokeHandler(assetsMod.remove, ctx2, { assetId: id }),
    ).rejects.toThrow("Asset not found");
  });
});

describe("runtime error reporting", () => {
  test("report stores a runtime error", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);
    const res = await invokeHandler<{ ok: boolean }>(errorsMod.report, ctx, {
      message: "boom",
      stack: "at x",
      url: "https://example.com",
    });
    expect(res.ok).toBe(true);
    expect(store.runtimeErrors.length).toBe(1);
    expect(store.runtimeErrors[0]?.message).toBe("boom");
    expect(store.runtimeErrors[0]?.userId).toBe("u1");
  });

  test("report resolves shareId to artifact", async () => {
    const store = makeStore();
    store.artifacts.push({
      _id: "a1",
      userId: "u1",
      title: "T",
      version: 1,
      html: "x",
      shareId: "sh1",
    });
    const ctx = makeCtx(null, store);
    await invokeHandler(errorsMod.report, ctx, { shareId: "sh1", message: "err" });
    expect(store.runtimeErrors.length).toBe(1);
    expect(store.runtimeErrors[0]?.artifactId).toBe("a1");
    expect(store.runtimeErrors[0]?.userId).toBe("u1");
  });

  test("report truncates long message and stack", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);
    await invokeHandler(errorsMod.report, ctx, {
      message: "m".repeat(3000),
      stack: "s".repeat(5000),
    });
    expect(store.runtimeErrors[0]?.message?.length).toBe(2000);
    expect(store.runtimeErrors[0]?.stack?.length).toBe(4000);
  });

  test("listByArtifact returns errors for owner only", async () => {
    const store = makeStore();
    store.artifacts.push({
      _id: "a1",
      userId: "u1",
      title: "T",
      version: 1,
      html: "x",
    });
    const ctx1 = makeCtx("u1", store);
    await invokeHandler(errorsMod.report, ctx1, {
      artifactId: "a1",
      message: "e1",
    });
    const listOwner = await invokeHandler<MockDoc[]>(
      errorsMod.listByArtifact,
      ctx1,
      { artifactId: "a1" },
    );
    expect(listOwner.length).toBe(1);
    const ctx2 = makeCtx("u2", store);
    const listOther = await invokeHandler<MockDoc[]>(
      errorsMod.listByArtifact,
      ctx2,
      { artifactId: "a1" },
    );
    expect(listOther.length).toBe(0);
  });
});

describe("plan cache mutations", () => {
  test("set stores and get returns plan", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);
    const id = await invokeHandler<string>(planCacheMod.set, ctx, {
      key: "k1",
      plan: "P",
    });
    expect(typeof id).toBe("string");
    const got = await invokeHandler<string | null>(planCacheMod.get, ctx, {
      key: "k1",
    });
    expect(got).toBe("P");
  });

  test("set updates existing key", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);
    await invokeHandler(planCacheMod.set, ctx, { key: "k1", plan: "P1" });
    await invokeHandler(planCacheMod.set, ctx, { key: "k1", plan: "P2" });
    expect(store.planCache.length).toBe(1);
    const got = await invokeHandler<string | null>(planCacheMod.get, ctx, {
      key: "k1",
    });
    expect(got).toBe("P2");
  });

  test("set evicts stale entries", async () => {
    const store = makeStore();
    const old = Date.now() - 40 * 24 * 60 * 60 * 1000;
    store.planCache.push({ _id: "old", key: "old", plan: "x", createdAt: old });
    const ctx = makeCtx("u1", store);
    await invokeHandler(planCacheMod.set, ctx, { key: "new", plan: "n" });
    expect(store.planCache.find((r) => r.key === "old")).toBeUndefined();
  });
});
