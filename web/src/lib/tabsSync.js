// The open chat tabs shared by every browser of one login (pure, unit-tested in node). The state is the split view as saved (lib/mux.js saveMux); the server keeps the
// last copy it was sent (v2/settings.js tabs, stamped with the server's time) and tells the login's other sockets (v2_tabs).
//   heard(tabs)  the server's copy (v2_settings on connect, v2_tabs after a change). Newer than the last one heard: applied, unless it is this page's own copy and the
//                page already shows it. The server has none: this page's tabs are sent, so the first device seeds it. A change that could not be sent goes again.
//   changed()    the tabs changed on this page: sent after a short pause (one request for a burst of drags), never before the server's copy was heard, never while
//                applying the server's own copy (no echo).
// The server's copy always wins in the end: when this page's own copy comes back (the answer to its POST, or its v2_tabs) and the page shows something else
// (another page's older change arrived in between), the page goes back to the server's copy, so two pages never stay apart.
export function createTabsSync({ read, apply, post, cid = Math.random().toString(36).slice(2, 12), delayMs = 400, retryMs = [5000, 15000, 45000], setTimer = setTimeout, clearTimer = clearTimeout }) {
  let at = 0, heardOnce = false, applying = false, timer = null, dirty = false, tries = 0;
  const show = (mux) => { if (mux === read()) return; applying = true; try { apply(mux); } finally { applying = false; } };
  function send() {
    timer = null;
    const mux = read();
    Promise.resolve(post({ mux, cid })).then((r) => {
      const t = r && r.ok && r.settings && r.settings.tabs;
      if (!t || typeof t.mux !== "string" || !Number.isFinite(t.at)) return failed();
      dirty = false; tries = 0;
      if (t.at > at) { at = t.at; if (!timer) show(t.mux); }      // the server's copy is ours; a change of ours still waiting goes out next
    }, failed);
  }
  // not sent (offline, a server error): tried again a few times, and again on the next connect (heard)
  function failed() {
    dirty = true;
    if (tries < retryMs.length && !timer) timer = setTimer(send, retryMs[tries++]);
  }
  function changed() {
    if (!heardOnce || applying) return;
    if (timer) clearTimer(timer);
    timer = setTimer(send, delayMs);
  }
  function heard(tabs) {
    const first = !heardOnce; heardOnce = true;
    if (!tabs || typeof tabs.mux !== "string") { if (first || dirty) { tries = 0; changed(); } return; }
    if (dirty && !timer) { tries = 0; changed(); return; }      // ours did not get there: send it rather than take an older copy
    if (!(tabs.at > at)) return;
    at = tabs.at;
    if (timer) return;      // a change of ours is about to go out: it becomes the newest copy
    show(tabs.mux);
  }
  return { heard, changed, cid };
}
