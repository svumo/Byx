// The one click that opens a chat in preview (lib/mux.js follow, soloPreview): a sidebar row marks it just before its link changes the route, and the
// draw's decision (lib/showing.js whatShows, asked by app.js) takes the mark. Anything else that opens a chat (a link, the search, Open beside) opens it kept.
let mark = "", at = 0;
/** A one-click open of chat `id` is under way. */
export function markPreview(id) { mark = String(id || ""); at = Date.now(); }
/** A double-click keeps the chat: forget the mark its clicks left, so a later open of that chat (back link, search) is not taken for a preview. */
export function dropPreview() { mark = ""; }
/** Whether the route that now names `id` came from that one click (the mark is used up either way). */
export function takePreview(id) { const ok = !!mark && mark === id && Date.now() - at < 4000; mark = ""; return ok; }
