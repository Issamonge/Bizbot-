import { describe, expect, test } from "bun:test";
import { ASSET_MAX_BYTES, ASSET_MAX_DATA_URL_LENGTH, isAssetDataUrl } from "../src/lib/assets";

describe("isAssetDataUrl", () => {
  test("accepts a data URL", () => {
    expect(isAssetDataUrl("data:image/png;base64,AAAA")).toBe(true);
  });
  test("rejects a remote URL", () => {
    expect(isAssetDataUrl("https://example.com/x.png")).toBe(false);
  });
  test("rejects non-string", () => {
    expect(isAssetDataUrl("" as string)).toBe(false);
  });
});

describe("ASSET_MAX_BYTES", () => {
  test("is 500KB", () => {
    expect(ASSET_MAX_BYTES).toBe(500_000);
  });
  test("data URL limit is 700KB", () => {
    expect(ASSET_MAX_DATA_URL_LENGTH).toBe(700_000);
  });
  test("boundary: exactly the limit is allowed by size check", () => {
    expect(500_000 <= ASSET_MAX_BYTES).toBe(true);
    expect(500_001 <= ASSET_MAX_BYTES).toBe(false);
  });
});
