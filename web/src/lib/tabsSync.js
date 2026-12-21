// The open chat tabs shared by every browser of one login (pure, unit-tested in node). The state is the split view as saved (lib/mux.js saveMux); the server keeps the
// last copy it was sent (v2/settings.js tabs, stamped with the server's time) and tells the login's other sockets (v2_tabs).
//   heard(tabs)  the server's copy (v2_settings on connect, v2_tabs after a change). Newer than the last one heard and from another page: applied. The server has none:
//                this page's tabs are sent, so the first device seeds it.
//   changed()    the tabs changed on this page: sent after a short pause (one request for a burst of drags), never before the server's copy was heard, never while
//                applying the server's own copy (no echo).
export function createTabsSync({ read, apply, post, cid = Math.random().toString(36).slice(2, 12), delayMs = 400, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let at = 0, heardOnce = false, applying = false, timer = null;
  function send() {
    timer = null;
    Promise.resolve(post({ mux: read(), cid })).then((r) => { const t = r && r.ok && r.settings && r.settings.tabs; if (t && Number.isFinite(t.at)) at = Math.max(at, t.at); }, () => {});
  }
  function changed() {
    if (!heardOnce || applying) return;
    if (timer) clearTimer(timer);
    timer = setTimer(send, delayMs);
  }
  function heard(tabs) {
    const first = !heardOnce; heardOnce = true;
    if (!tabs || typeof tabs.mux !== "string") { if (first) changed(); return; }
    if (!(tabs.at > at)) return;
    at = tabs.at;
    if (tabs.cid === cid || tabs.mux === read()) return;
    if (timer) { clearTimer(timer); timer = null; }      // a change of ours still waiting loses to the newer copy
    applying = true; try { apply(tabs.mux); } finally { applying = false; }
  }
  return { heard, changed, cid };
}
