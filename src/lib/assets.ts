/** Maximum size (bytes) for a single uploaded asset. */
export const ASSET_MAX_BYTES = 500_000;

/** Max length of the stored data URL (Convex document cap ~1MB). */
export const ASSET_MAX_DATA_URL_LENGTH = 700_000;

/** An asset must be stored as a data URL so it can be embedded offline. */
export function isAssetDataUrl(value: string): boolean {
  return value.startsWith("data:");
}

export function isAssetDataUrlWithinLimit(value: string): boolean {
  return value.length <= ASSET_MAX_DATA_URL_LENGTH;
}
