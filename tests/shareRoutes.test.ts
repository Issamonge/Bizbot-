import { describe, expect, test } from "bun:test";
import { getFunctionName } from "convex/server";
import { http } from "../src/convex/http";
import * as artifactsMod from "../src/convex/artifacts";
import * as projectsMod from "../src/convex/projects";
import { createMockContext, invokeHandler } from "./mockConvex";

const ARTIFACT_SHARE = "abcdefghij";
const PROJECT_SHARE = "klmnopqrst";

function makeStore() {
  return {
    artifacts: [
      {
        _id: "artifact_1",
        userId: "user_1",
        title: "Counter",
        version: 1,
        html: "<!DOCTYPE html><html><head><title>Counter</title></head><body><h1>Hi</h1></body></html>",
        shareId: ARTIFACT_SHARE,
      },
    ],
    projects: [
      {
        _id: "project_1",
        userId: "user_1",
        title: "Todo",
        version: 1,
        appKey: "todo-demo",
        shareId: PROJECT_SHARE,
        files: [
          {
            path: "index.html",
            language: "html",
            content:
              '<!DOCTYPE html><html><head><link rel="stylesheet" href="styles.css"></head><body><h1>Todo</h1><script src="app.js"></script></body></html>',
          },
          {
            path: "styles.css",
            language: "css",
            content: "h1 { color: red; }",
          },
          {
            path: "app.js",
            language: "javascript",
            content: "document.title = 'Todo';",
          },
        ],
      },
    ],
  };
}

function makeCtx(store: ReturnType<typeof makeStore>) {
  const dataCtx = createMockContext(store, null);
  return {
    runQuery: async (ref: unknown, args: { shareId: string }) => {
      const name = getFunctionName(
        ref as Parameters<typeof getFunctionName>[0],
      );
      if (name === "artifacts:getShared") {
        return await invokeHandler(artifactsMod.getShared, dataCtx, args);
      }
      if (name === "projects:getShared") {
        return await invokeHandler(projectsMod.getShared, dataCtx, args);
      }
      throw new Error(`Unexpected query in share route test: ${name}`);
    },
  };
}

async function get(path: string, store = makeStore()) {
  const match = http.lookup(path, "GET");
  if (!match) throw new Error(`No route for ${path}`);
  return await invokeHandler<Response>(
    match[0],
    makeCtx(store),
    new Request(`https://forje.test${path}`),
  );
}

describe("share route registration", () => {
  test("/a/ and /p/ are matched before the SPA catch-all", () => {
    expect(http.lookup(`/a/${ARTIFACT_SHARE}`, "GET")?.[2]).toBe("/a/*");
    expect(http.lookup(`/p/${PROJECT_SHARE}`, "GET")?.[2]).toBe("/p/*");
    expect(http.lookup("/dashboard", "GET")?.[2]).toBe("/*");
  });
});

describe("/a/ artifact share route", () => {
  test("serves published artifact HTML with share-safe headers", async () => {
    const res = await get(`/a/${ARTIFACT_SHARE}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe(
      "public, max-age=0, must-revalidate",
    );
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("content-security-policy")).toContain(
      "default-src 'none'",
    );
    const body = await res.text();
    expect(body).toContain("<title>Counter</title>");
    expect(body).toContain(`"shareId":"${ARTIFACT_SHARE}"`);
  });

  test("returns 404 for an unknown or unpublished share id", async () => {
    const res = await get("/a/zzzzzzzzzz");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("This link is no longer available.");
  });

  test("returns 404 for a malformed share id", async () => {
    const res = await get("/a/short");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not found");
  });
});

describe("/p/ project share route", () => {
  test("serves the bundled project with inlined files and share metadata", async () => {
    const res = await get(`/p/${PROJECT_SHARE}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe(
      "public, max-age=0, must-revalidate",
    );
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("content-security-policy")).toContain(
      "default-src 'none'",
    );
    const body = await res.text();
    expect(body).toContain("<h1>Todo</h1>");
    expect(body).toContain("<style>\nh1 { color: red; }\n</style>");
    expect(body).toContain("<script>\ndocument.title = 'Todo';\n</script>");
    expect(body).not.toContain('href="styles.css"');
    expect(body).toContain(`"shareId":"${PROJECT_SHARE}"`);
    expect(body).toContain('"appKey":"todo-demo"');
  });

  test("returns 404 for an unknown unpublished share id", async () => {
    const res = await get("/p/zzzzzzzzzz");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("This link is no longer available.");
  });

  test("returns 404 when the project has no HTML entry file", async () => {
    const store = makeStore();
    store.projects[0].files = [
      {
        path: "app.js",
        language: "javascript",
        content: "console.log('no html');",
      },
    ];
    const res = await get(`/p/${PROJECT_SHARE}`, store);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("This link is no longer available.");
  });

  test("returns 404 for a malformed share id", async () => {
    const res = await get("/p/short");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not found");
  });
});
