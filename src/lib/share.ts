/**
 * Public share links for built artifacts and projects.
 *
 * The Convex deployment serves HTTP actions on its `.site` domain (which is
 * also where this app is hosted), so a share link is the deployment URL with
 * `.cloud` swapped for `.site` plus the item's path: `/a/<shareId>` for a
 * single-file artifact, `/p/<shareId>` for a multi-file project.
 */
export function shareUrl(shareId: string, prefix: "a" | "p" = "a"): string {
  const base = (import.meta.env.VITE_CONVEX_URL as string | undefined) ?? "";
  const origin = base.replace(/\.cloud(?=\/|$)/, ".site").replace(/\/$/, "");
  return `${origin}/${prefix}/${shareId}`;
}