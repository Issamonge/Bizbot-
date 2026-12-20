import { describe, expect, test } from "bun:test";
import { convexTest, type TestConvexForDataModel } from "convex-test";
import type { DataModel } from "../src/convex/_generated/dataModel";
import { api } from "../src/convex/_generated/api";
import schema from "../src/convex/schema";
import componentSchema from "../node_modules/convex-api-keys/dist/component/schema.js";

type TestConvex = TestConvexForDataModel<DataModel>;

const modules: Record<string, () => Promise<unknown>> = {};
const appGlob = new Bun.Glob("**/*.ts");
for (const rel of appGlob.scanSync({ cwd: "src/convex", onlyFiles: true })) {
  modules[`../src/convex/${rel}`] = () => import(`../src/convex/${rel}`);
}

// The component client talks to modules inside the component package. Map the
// needed files so convex-test can load them without Vite's import.meta.glob.
// The `_generated` entry lets convex-test find the module root.
const componentModules: Record<string, () => Promise<unknown>> = {
  "node_modules/convex-api-keys/dist/component/_generated/api.js": () =>
    import(
      "../node_modules/convex-api-keys/dist/component/_generated/api.js"
    ),
  "node_modules/convex-api-keys/dist/component/lib.js": () =>
    import("../node_modules/convex-api-keys/dist/component/lib.js"),
};

function createTest(): TestConvex {
  const t = convexTest(schema, modules);
  t.registerComponent("apiKeys", componentSchema, componentModules);
  return t;
}

async function createUser(t: TestConvex, name: string) {
  return await t.run(async (ctx) => await ctx.db.insert("users", { name }));
}

describe("apiKeys", () => {
  test("rejects every function when signed out", async () => {
    const t = createTest();

    await expect(t.mutation(api.apiKeys.create, { name: "My key" })).rejects.toThrow(
      "Not signed in",
    );
    await expect(t.query(api.apiKeys.list, {})).rejects.toThrow("Not signed in");
    await expect(
      t.query(api.apiKeys.validate, { token: "forje_anything" }),
    ).rejects.toThrow("Not signed in");
    await expect(
      t.mutation(api.apiKeys.refresh, { keyId: "not-a-key" }),
    ).rejects.toThrow("Not signed in");
    await expect(
      t.mutation(api.apiKeys.revoke, { keyId: "not-a-key" }),
    ).rejects.toThrow("Not signed in");
  });

  test("isolates keys so another user cannot see, validate, refresh, or revoke them", async () => {
    const t = createTest();
    const userA = await createUser(t, "Alice");
    const userB = await createUser(t, "Bob");
    const asA = t.withIdentity({ subject: userA });
    const asB = t.withIdentity({ subject: userB });

    const keyA = await asA.mutation(api.apiKeys.create, {
      name: "Alice key",
    });
    const keyB = await asB.mutation(api.apiKeys.create, {
      name: "Bob key",
    });

    const listA = await asA.query(api.apiKeys.list, {});
    const listB = await asB.query(api.apiKeys.list, {});
    expect(listA.page.map((item) => item.keyId)).toEqual([keyA.keyId]);
    expect(listB.page.map((item) => item.keyId)).toEqual([keyB.keyId]);

    expect(await asB.query(api.apiKeys.validate, { token: keyA.token })).toEqual({
      ok: false,
      reason: "not_found",
    });

    await expect(
      asB.mutation(api.apiKeys.refresh, { keyId: keyA.keyId }),
    ).rejects.toThrow("API key not found");
    await expect(
      asB.mutation(api.apiKeys.revoke, { keyId: keyA.keyId }),
    ).rejects.toThrow("API key not found");

    // Both keys still work after Bob tried to touch Alice's key.
    const validA = await asA.query(api.apiKeys.validate, {
      token: keyA.token,
    });
    const validB = await asB.query(api.apiKeys.validate, {
      token: keyB.token,
    });
    expect(validA.ok).toBe(true);
    expect(validB.ok).toBe(true);
  });

  test("refresh replaces the token and invalidates the old one", async () => {
    const t = createTest();
    const userA = await createUser(t, "Alice");
    const asA = t.withIdentity({ subject: userA });

    const created = await asA.mutation(api.apiKeys.create, {
      name: "Alice key",
    });

    const refreshed = await asA.mutation(api.apiKeys.refresh, {
      keyId: created.keyId,
      reason: "rotate",
    });
    expect(refreshed.ok).toBe(true);
    expect(refreshed.token).not.toBe(created.token);
    expect(refreshed.replacedKeyId).toBe(created.keyId);
    expect(refreshed.keyId).not.toBe(created.keyId);

    expect(await asA.query(api.apiKeys.validate, { token: created.token })).toEqual({
      ok: false,
      reason: "revoked",
    });

    const valid = await asA.query(api.apiKeys.validate, {
      token: refreshed.token,
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.keyId).toBe(refreshed.keyId);
      expect(valid.namespace).toBe(`user:${userA}`);
      expect(valid.metadata?.userId).toBe(userA);
    }
  });

  test("revoke invalidates the token immediately", async () => {
    const t = createTest();
    const userA = await createUser(t, "Alice");
    const asA = t.withIdentity({ subject: userA });

    const created = await asA.mutation(api.apiKeys.create, {
      name: "Alice key",
    });
    const before = await asA.query(api.apiKeys.validate, {
      token: created.token,
    });
    expect(before.ok).toBe(true);

    await asA.mutation(api.apiKeys.revoke, {
      keyId: created.keyId,
      reason: "no longer needed",
    });

    expect(await asA.query(api.apiKeys.validate, { token: created.token })).toEqual({
      ok: false,
      reason: "revoked",
    });
  });

  test("rejects malformed key ids as not found instead of leaking a component error", async () => {
    const t = createTest();
    const userA = await createUser(t, "Alice");
    const asA = t.withIdentity({ subject: userA });

    await expect(
      asA.mutation(api.apiKeys.refresh, { keyId: "not-a-valid-id" }),
    ).rejects.toThrow("API key not found");
    await expect(
      asA.mutation(api.apiKeys.revoke, { keyId: "not-a-valid-id" }),
    ).rejects.toThrow("API key not found");
  });
});
