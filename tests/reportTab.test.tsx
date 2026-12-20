import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as artifactsMod from "../src/convex/artifacts";
import * as errorsMod from "../src/convex/errors";
import { ReportTab } from "../src/components/chat/Verification";
import { auditAccessibility, contrastFindings } from "../src/lib/artifactAudit";
import { formatBuildReport, type BuildFact } from "../src/lib/buildReport";
import { smokeTestHtml } from "../src/lib/runtimeSmoke";

/**
 * End-to-end report test: a build with a real runtime error goes through the
 * same end-of-build checks the builder runs (audit + headless smoke test +
 * build report), is stored with the real mutations, and the shipped app
 * reports an error back. The report tab then has to show it.
 */

const HTML = [
  "<!DOCTYPE html><html><head><title>Buggy list</title><style>",
  "body{background:#ffffff;color:#cccccc}",
  "</style></head><body>",
  "<p>Items</p>",
  "<script>throw new Error('boom on load');</script>",
  "</body></html>",
].join("");

function buildFacts(html: string): BuildFact[] {
  const smoke = smokeTestHtml(html);
  return [
    { label: "Planned", detail: "planned and built in one pass", ok: true },
    {
      label: "Built",
      detail: `single-file app · ${html.split("\n").length} lines`,
      ok: true,
    },
    {
      label: "Ran it",
      detail: smoke.executed
        ? `${smoke.errors.length} runtime error(s)`
        : (smoke.skipReason ?? "runtime check skipped"),
      ok: smoke.executed && smoke.errors.length === 0,
    },
  ];
}

function makeStore() {
  return {
    chats: [{ _id: "c1", userId: "u1", title: "Chat" }] as any[],
    artifacts: [] as any[],
    projects: [] as any[],
    runtimeErrors: [] as any[],
    assets: [] as any[],
    planCache: [] as any[],
  };
}

function makeCtx(userId: string | null, store: ReturnType<typeof makeStore>) {
  const tables = Object.keys(store) as Array<keyof typeof store>;
  const db = {
    get: async (id: string) => {
      for (const t of tables) {
        const d = store[t].find((x: any) => x._id === id);
        if (d) return d;
      }
      return null;
    },
    insert: async (table: keyof typeof store, doc: any) => {
      const id = `${table}_${store[table].length + 1}`;
      store[table].push({ _id: id, ...doc });
      return id;
    },
    delete: async (id: string) => {
      for (const t of tables) {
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
    query: (table: keyof typeof store) => {
      let filtered = [...store[table]];
      const q: any = {
        withIndex: (_name: string, fn?: (b: any) => any) => {
          const conds: { f: string; v: any }[] = [];
          const b = {
            eq: (f: string, v: any) => {
              conds.push({ f, v });
              return b;
            },
          };
          if (fn) fn(b);
          filtered = filtered.filter((d) => conds.every((c) => d[c.f] === c.v));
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
    auth: {
      getUserIdentity: async () => (userId ? { subject: userId } : null),
    },
  } as any;
}

describe("report tab", () => {
  test("a full build's runtime error reaches the report tab", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);

    const facts = buildFacts(HTML);
    expect(facts.some((f) => !f.ok && f.detail.includes("runtime error"))).toBe(
      true,
    );
    const report = formatBuildReport("Buggy list", facts);
    const contrast = contrastFindings(auditAccessibility(HTML));
    expect(contrast.length).toBeGreaterThan(0);

    const artifactId = await (artifactsMod.create as any)._handler(ctx, {
      chatId: "c1",
      title: "Buggy list",
      html: HTML,
      report,
      contrast,
      modelTier: "light",
    });

    // The shipped page reports the error it threw back to the builder.
    await (errorsMod.report as any)._handler(ctx, {
      artifactId,
      message: "Uncaught Error: boom on load",
      stack: "at list.js:1",
    });
    const runtimeErrors = await (errorsMod.listByArtifact as any)._handler(
      ctx,
      { artifactId },
    );
    expect(runtimeErrors.length).toBe(1);

    const markup = renderToStaticMarkup(
      <ReportTab
        report={report}
        contrast={contrast}
        runtimeErrors={runtimeErrors}
      />,
    );
    expect(markup).toContain("Runtime errors reported (1)");
    expect(markup).toContain("Uncaught Error: boom on load");
    expect(markup).toContain("Contrast preview");
    expect(markup).toContain("4.5:1");
  });
});
