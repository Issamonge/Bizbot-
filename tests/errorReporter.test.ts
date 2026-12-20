import { describe, expect, test } from "bun:test";
import { errorReporterSnippet, withErrorReporter } from "../src/lib/errorReporter";

describe("errorReporterSnippet", () => {
  test("includes artifactId in payload", () => {
    const s = errorReporterSnippet({ artifactId: "a1" });
    expect(s).toContain("\"artifactId\":\"a1\"");
  });
  test("includes postMessage and fetch fallback", () => {
    const s = errorReporterSnippet({});
    expect(s).toContain("postMessage");
    expect(s).toContain("fetch(\"/errors\"");
  });
});

describe("withErrorReporter", () => {
  test("returns empty for empty html", () => {
    expect(withErrorReporter("")).toBe("");
  });
  test("injects snippet after head", () => {
    const out = withErrorReporter("<html><head></head><body></body></html>");
    expect(out.indexOf("<script>")).toBeLessThan(out.indexOf("<body>"));
  });
  test("injects at start when no head/html", () => {
    const out = withErrorReporter("<div>hi</div>");
    expect(out.startsWith("<script>")).toBe(true);
  });
});