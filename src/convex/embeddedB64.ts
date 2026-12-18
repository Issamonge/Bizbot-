/**
 * Base64 helpers for the embedded prebuilt SPA (src/convex/embedded/*).
 *
 * Convex's runtime has no Buffer, so decoding goes through atob plus a
 * byte-wise TextDecoder pass to correctly reconstruct UTF-8 content.
 */
export function fromB64(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder("utf-8").decode(bytes);
}
