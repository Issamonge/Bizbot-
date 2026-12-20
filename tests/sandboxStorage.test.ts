import { describe, expect, test } from "bun:test";
import {
  installSandboxStorage,
  SANDBOX_STORAGE_SHIM,
  withSandboxStorage,
} from "@/lib/sandboxStorage";

/**
 * The preview iframe is sandboxed without `allow-same-origin`, so reading
 * localStorage throws. These cover the shim that keeps a built app alive.
 */
describe("sandbox storage shim", () => {
  test("runs before the app's first script", () => {
    const html = `<!DOCTYPE html><html><head><title>x</title></head><body><script>var a=1;</script></body></html>`;
    const out = withSandboxStorage(html);
    const shimAt = out.indexOf(SANDBOX_STORAGE_SHIM);
    const appAt = out.indexOf("<script>var a=1;</script>");
    expect(shimAt).toBeGreaterThan(-1);
    expect(appAt).toBeGreaterThan(shimAt);
  });

  test("handles a document without a head", () => {
    const out = withSandboxStorage(`<html><body><script>var a=1;</script></body></html>`);
    expect(out.indexOf(SANDBOX_STORAGE_SHIM)).toBeLessThan(out.indexOf("<script>var a=1;"));
    expect(withSandboxStorage(`<div>plain</div>`).startsWith(SANDBOX_STORAGE_SHIM)).toBe(true);
  });

  test("leaves the original document intact and empty html alone", () => {
    const html = `<!DOCTYPE html><html><head></head><body><p>hi</p></body></html>`;
    const out = withSandboxStorage(html);
    expect(out.replace(SANDBOX_STORAGE_SHIM, "")).toBe(html);
    expect(withSandboxStorage("")).toBe("");
  });

  test("installs the same store on a plain window object", () => {
    // The headless checker calls this, so it runs the exact code the iframe gets.
    const target: Record<string, unknown> = {};
    installSandboxStorage(target);
    const local = target.localStorage as Storage;
    const session = target.sessionStorage as Storage;
    local.setItem("a", "1");
    expect(local.getItem("a")).toBe("1");
    expect(local.length).toBe(1);
    expect(session.getItem("a")).toBeNull();
  });

  test("shim defines both storages with a working memory store", () => {
    expect(SANDBOX_STORAGE_SHIM).toContain('"localStorage"');
    expect(SANDBOX_STORAGE_SHIM).toContain('"sessionStorage"');
    expect(SANDBOX_STORAGE_SHIM).toContain("getItem");
    expect(SANDBOX_STORAGE_SHIM).toContain("setItem");
  });
});
