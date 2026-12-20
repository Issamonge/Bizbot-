import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as artifactsMod from "../src/convex/artifacts";
import * as errorsMod from "../src/convex/errors";
import { ReportTab } from "../src/components/chat/Verification";
import { auditAccessibility, contrastFindings } from "../src/lib/artifactAudit";
import { formatBuildReport, type BuildFact } from "../src/lib/buildReport";
import { smokeTestHtml } from "../src/lib/runtimeSmoke";
import {
  createMockContext,
  invokeHandler,
  type MockDoc,
} from "./mockConvex";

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

type ChatRow = MockDoc & {
  userId?: string;
  title?: string;
};

type ArtifactRow = MockDoc & {
  chatId?: string;
  title?: string;
  html?: string;
  report?: string;
  contrast?: unknown[];
  modelTier?: string;
  userId?: string;
};

type RuntimeErrorRow = MockDoc & {
  _id: string;
  reportedAt: number;
  message: string;
};

type Store = {
  chats: ChatRow[];
  artifacts: ArtifactRow[];
  projects: MockDoc[];
  runtimeErrors: RuntimeErrorRow[];
  assets: MockDoc[];
  planCache: MockDoc[];
};

function makeStore(): Store {
  return {
    chats: [{ _id: "c1", userId: "u1", title: "Chat" }],
    artifacts: [],
    projects: [],
    runtimeErrors: [],
    assets: [],
    planCache: [],
  };
}

function makeCtx(userId: string | null, store: Store) {
  return createMockContext(store, userId);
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

    const artifactId = await invokeHandler<string>(artifactsMod.create, ctx, {
      chatId: "c1",
      title: "Buggy list",
      html: HTML,
      report,
      contrast,
      modelTier: "light",
    });

    // The shipped page reports the error it threw back to the builder.
    await invokeHandler(errorsMod.report, ctx, {
      artifactId,
      message: "Uncaught Error: boom on load",
      stack: "at list.js:1",
    });
    const runtimeErrors = await invokeHandler<RuntimeErrorRow[]>(
      errorsMod.listByArtifact,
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
