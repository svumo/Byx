// The reduced answer a Server gives a Read only device (server/http-kit.js, a route's readOnly view): { ok, device: true, access: "read", ... } without paths, identities or text.
// Which fields each route leaves in is with the route (v2/account-store.js, server/mcp.js, v2/shared-setup.js, v2/claude-memory.js, v2/custom-providers.js, server/library.js). A page that asks one of them says so in place of what is missing.
export const isReduced = (r) => !!r && r.device === true && r.access === "read";
/** The one line under such a page. what: what it does not show ("the notes are"). */
export const readOnlyLine = (what) => "This device is Read only, so " + what + " not shown.";
/** Login folders on the Server's computer that are not accounts yet: a Read only device is told how many. "" for none. */
export const moreFoundLine = (n) => (n ? n + (n === 1 ? " more login folder is" : " more login folders are") + " on this Server. " + readOnlyLine(n === 1 ? "it is" : "they are") : "");
