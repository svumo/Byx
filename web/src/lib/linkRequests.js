// A Byx Desktop asking to link with this Server (devices.js pairing requests), as the Web console shows it everywhere: the banner at the top of every page
// (ui/linkBar.js), the badge on Settings in the sidebar (ui/sidebarFoot.js) and the approval card in Settings › Sign-in and security (ui/security.js).
// The list comes from GET /api/v2/security/link-requests and the v2_link_requests push (v2/security.js); it never carries the request's code.
// A request runs out after ten minutes; the server notices that lazily, so the console hides one itself once its expiresAt has passed.
// Pure (no DOM): unit-tested in node.

/** Where the approval card is: Settings › Sign-in and security. */
export const LINK_ROUTE = "#/settings/security";
const OS = { windows: "Windows", macos: "macOS", linux: "Linux" };
/** @param {unknown} os */
export const osLabel = (os) => OS[/** @type {keyof typeof OS} */ (String(os))] || "unknown OS";

/**
 * The requests still waiting now, in a safe shape: { id, name, os, expiresAt }. Anything malformed is dropped.
 * @param {unknown} list @param {number} [now]
 * @returns {{ id: string, name: string, os: string, expiresAt: number }[]}
 */
export function liveRequests(list, now = Date.now()) {
  if (!Array.isArray(list)) return [];
  return list.filter((p) => p && typeof p === "object" && typeof p.id === "string" && p.id && Number(p.expiresAt) > now)
    .map((p) => ({ id: p.id, name: String(p.name || "").slice(0, 40), os: String(p.os || ""), expiresAt: Number(p.expiresAt) }));
}
/** When the next one runs out (ms from now), or 0 when none waits: the console redraws then. @param {unknown} list @param {number} [now] */
export function nextExpiry(list, now = Date.now()) {
  const l = liveRequests(list, now);
  return l.length ? Math.max(0, Math.min(...l.map((p) => p.expiresAt)) - now) : 0;
}
/**
 * The banner's words: one request names the device and its OS, more than one says how many.
 * byxText: the console passes lib/brand.js byxText (the name in its font); left out, the plain text (to compare, and in tests).
 * @template T @param {{ name: string, os: string }[]} live @param {(s: string) => T} [byxText] @returns {T | string}
 */
export function bannerText(live, byxText = /** @type {(s: string) => any} */ ((s) => s)) {
  if (!live.length) return "";
  if (live.length > 1) return byxText(live.length + " Byx Desktops want to link");
  return byxText("A Byx Desktop wants to link: " + (live[0].name || "a device") + " (" + osLabel(live[0].os) + ")");
}
/** The Settings badge's label (title and aria-label), or "" for none. @param {number} n */
export const badgeLabel = (n) => (n > 0 ? n + " link request" + (n === 1 ? "" : "s") + " waiting in Settings" : "");
/** The page that shows the approval card already, where the banner would only repeat it (build choice). @param {{ dest?: string, sub?: string } | null | undefined} route */
export const onApprovalPage = (route) => !!route && route.dest === "settings" && route.sub === "security";
