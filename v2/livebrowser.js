"use strict";
// The live browser: a real Chrome that Byx owns, which an agent drives through the byx-browser MCP server (scripts/browser-mcp.js) and the person watches,
// and can take over, in the Web tab of the chat's side panel. One browser per chat (terminal id), up to three at once.
//
//   agent  --MCP tools--> scripts/browser-mcp.js --HTTP /api/browser-agent/<tool>--> here --CDP--> Chrome
//   person <--ws v2_web_* (state, log, jpeg frames)-- here        person --ws v2_web_input--> here --CDP--> Chrome (only after "Take over")
//
// Safety, in the order it matters:
//   * Chrome runs headless, in one of three fixed, reused profile folders (chrome-profile.js explains why they are fixed), and every start wipes cookies, cache and
//     site storage, so an agent always starts signed out. Nothing the person signs in to survives the session.
//   * Every request the page makes is paused and checked against v2/livebrowser-policy.js (SG-7): the name is resolved and every answer must be a PUBLIC address (no loopback, private,
//     link-local, tailnet or IPv4-mapped-private address, however it is spelled), every redirect hop is checked again, http/https only, never Byx's own port or the browser's debugging port.
//     The address Chrome really connected to is checked too, and the page may never be left on chrome:, file:, devtools: or view-source:.
//   * The agent's door is its own route with a key derived from this process's secret and the terminal id; it is not the host token, and it opens nothing but this module.
//     With the tmux backend the key and Byx's address reach the chat's MCP server through an owner-only file (mcpFor's `file`), never argv: a chat that tmux keeps alive across a
//     restart of Byx reads the new port and key there (rewrite(), once listening; the old process's key is refused because its secret is gone). Without tmux (Windows) a chat
//     never outlives Byx, so the key is in its environment, as before.
//   * The agent never types into a password field; sign-in is the person's job (Take over, type, hand back). Downloads are refused, pop-ups are closed.
//   * Page text handed to the agent is marked as untrusted by the MCP server.
const fs = require("fs"), path = require("path"), crypto = require("crypto"), http = require("http");
const { spawn } = require("child_process");
const { scrubEnv } = require("../server/child-env");
const { writeSecretFile } = require("../server/secure-file");
const { withProfile, killHolders } = require("../server/chrome-profile");
const { connectPipe } = require("./cdp");
const POLICY = require("./livebrowser-policy");
const PAGE = require("./livebrowser-page");
const { readBody } = require("../server/http-kit");
const PLAT = require("../src/platform/index.ts");

// The Chrome or Edge on this machine (BYX_CHROME overrides), or null.
function defaultFindBrowser() {
  const c = [process.env.BYX_CHROME, ...PLAT.chromeCandidates()].filter(Boolean);      // where Chrome and Edge usually live on this OS (src/platform)
  return c.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

const VIEW = { w: 1280, h: 800 };      // where a browser starts, until a viewer says how wide its picture is
/** The page size that suits a picture `width` CSS pixels wide on a screen of density `dpr`. Chrome's screencast always draws one pixel per CSS pixel of the page (it ignores the screen's
 *  density), so the page is laid out as wide as the picture is in REAL screen pixels (width x density, density at most 2): the frame then maps one to one onto the screen and stays sharp, where a
 *  fixed 1280-wide page shrunk into a small panel turns small text to mush. Never under 720 or over 1600, always 16:10, in steps of 40 so dragging the panel does not re-lay-out the page at every pixel. */
function pickView(width, dpr) {
  const wd = Number.isFinite(+width) ? +width : VIEW.w, d = Number.isFinite(+dpr) ? Math.min(2, Math.max(1, +dpr)) : 1;
  const w = Math.min(1600, Math.max(720, Math.round(wd * d / 40) * 40));
  return { w, h: Math.round(w * 10 / 16) };
}
const SLOTS = ["live1", "live2", "live3"];
const MARKER = "byx-browser.pid";      // in the profile folder while a browser of ours runs there (boot / teardown)
const FRAME_GAP_MS = 70;
const ID = /^t\d{1,8}$/;
const KEYS = { Enter: [13, "Enter"], Tab: [9, "Tab"], Escape: [27, "Escape"], Backspace: [8, "Backspace"], Delete: [46, "Delete"], ArrowUp: [38, "ArrowUp"], ArrowDown: [40, "ArrowDown"], ArrowLeft: [37, "ArrowLeft"], ArrowRight: [39, "ArrowRight"], PageUp: [33, "PageUp"], PageDown: [34, "PageDown"], Home: [36, "Home"], End: [35, "End"], Space: [32, "Space"] };
const MODS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(+v) ? +v : lo));
const fail = (msg, extra) => Object.assign(new Error(msg), extra || {});

function createLiveBrowser(o = {}) {
  const log = o.log || (() => {}), audit = o.audit || (() => {});
  const findBrowser = o.findBrowser || defaultFindBrowser;
  const idleMs = o.idleMs != null ? o.idleMs : 15 * 60 * 1000;
  // SG-7: loopback is forbidden unless the host opted in (BYX_BROWSER_ALLOW_LOCALHOST=1, or allowLoopback: true in tests). The browser's own debugging port is always off limits.
  const allowLoopback = o.allowLoopback !== undefined ? !!o.allowLoopback : process.env.BYX_BROWSER_ALLOW_LOCALHOST === "1";
  const policyOpts = (s) => ({ allowLoopback, lookup: o.lookup, blockedPorts: [...(o.blockedPorts || []), ...(s && s.port ? [s.port] : [])], blockedHosts: [...(o.blockedHosts || [])] });
  const secret = crypto.randomBytes(32);
  const keyFor = (id) => crypto.createHmac("sha256", secret).update("browser:" + id).digest("hex");
  const keyOk = (id, got) => { const a = Buffer.from(keyFor(id)), b = Buffer.from(String(got || "")); return a.length === b.length && crypto.timingSafeEqual(a, b); };
  const S = new Map();
  // Viewers who asked to watch a chat before it has a browser: chat id -> Map(reply -> ws). The agent can open the browser after the panel was opened, and the panel must
  // then show it without anyone pressing anything. They join the session as soon as one exists (ensure) and go back here when it closes, so a reopened browser is shown too.
  const WAIT = new Map();
  const waitFor = (id, reply, ws) => { let w = WAIT.get(id); if (!w) { w = new Map(); WAIT.set(id, w); } w.set(reply, ws); };
  let sweeper = null;

  // ---- one browser, from launch to teardown
  function lease() {
    return (async () => {
      const until = Date.now() + (o.leaseWaitMs != null ? o.leaseWaitMs : 6000);       // a browser that is just being closed frees its folder within a few seconds
      do {
        for (const slot of o.slots || SLOTS) {
          try {
            return await new Promise((resolve, reject) => {
              let release; const held = new Promise((r) => { release = r; });
              withProfile(slot, (dir) => { resolve({ dir, release, slot }); return held; }, { waitMs: 300, base: o.chromeDir, staleMs: 60000 }).catch(reject);
            });
          } catch { /* in use (by another chat, or another Byx process): try the next */ }
        }
        await sleep(300);
      } while (Date.now() < until);
      throw fail("three browsers are already open; close one first", { code: "too_many" });
    })();
  }
  async function boot(s) {
    const exe = findBrowser(); if (!exe) throw fail("no Chrome or Edge is installed on this computer (set BYX_CHROME to its path)", { code: "no_browser" });
    const L = await lease(); s.lease = L;
    try {
      const profile = L.dir, marker = path.join(profile, MARKER), oldPortFile = path.join(profile, "DevToolsActivePort");      // the fixed folder withProfile handed over (test/chrome-profile.test.js guards this)
      // We hold this folder's lock, so a browser still using it is a leftover of a crash: stop it (a slow sweep, so only when our marker, or an older Byx's port file, was left behind).
      const leftovers = [marker, oldPortFile].filter((f) => fs.existsSync(f));
      if (leftovers.length) { await killHolders(L.dir); for (const f of leftovers) { try { fs.unlinkSync(f); } catch { /* gone */ } } }
      // DevTools over a pipe (fd 3 in, fd 4 out), never a TCP port: no other program on this computer can attach to this browser, read what is signed in there or
      // switch off the request guard (threat model T5). Only this process holds the pipe.
      const args = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--mute-audio", "--disable-extensions", "--disable-sync", "--remote-debugging-pipe", "--user-data-dir=" + profile, "--window-size=" + VIEW.w + "," + VIEW.h, ...PLAT.chromeArgs(), "about:blank"];      // chromeArgs: what this OS needs (Linux: --disable-dev-shm-usage)
      let link = null;
      for (let attempt = 0; attempt < 2 && !link; attempt++) {
        const proc = spawn(exe, args, { windowsHide: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env: scrubEnv(process.env) }); s.proc = proc;
        let exited = false, up = false;      // a launch that dies before it answers (the previous browser of this folder still shutting down hands it over and quits) is tried once more, not given up
        proc.on("exit", () => { if (!up) { exited = true; return; } if (!s.closed && s.proc === proc) teardown(s, "The browser was closed."); });
        proc.on("error", () => { if (!s.closed && s.proc === proc) teardown(s, "The browser could not be started."); });
        const pipe = connectPipe(proc.stdio[3], proc.stdio[4]);
        for (let i = 0; i < 70 && !up; i++) {
          if (s.closed) throw fail("closed while starting"); if (exited) break;
          try { await pipe.browser.send("Browser.getVersion", {}, { ms: 1500 }); up = true; } catch { await sleep(150); }
        }
        if (up) { link = pipe; try { fs.writeFileSync(marker, String(proc.pid)); } catch { /* only used to find a leftover after a crash */ } }
        else { s.proc = null; try { pipe.browser.close(); } catch { /* gone */ } try { proc.kill(); } catch { /* gone */ } await killHolders(L.dir); }      // one more try after clearing leftovers
      }
      if (!link) throw fail("the browser did not start in time");
      s.bcdp = link.browser;
      let page = null; for (let i = 0; i < 30 && !page; i++) { const r = await s.bcdp.send("Target.getTargets"); page = (r.targetInfos || []).find((t) => t.type === "page"); if (!page) await sleep(150); }
      if (!page) throw fail("the browser opened no page");
      s.targetId = page.targetId;
      s.cdp = await link.attach(page.targetId);
      s.cdp.on("close", () => { if (!s.closed) teardown(s, "The browser was closed."); });
      await setup(s);
    } catch (e) { teardown(s, ""); throw e; }
    return s;
  }

  async function setup(s) {
    const c = s.cdp, soft = (p) => p.catch(() => {});
    await c.send("Page.enable"); await c.send("Network.enable");
    await soft(c.send("Emulation.setDeviceMetricsOverride", { width: s.view.w, height: s.view.h, deviceScaleFactor: 1, mobile: false }));
    await soft(c.send("Network.clearBrowserCookies")); await soft(c.send("Network.clearBrowserCache"));
    await soft(c.send("Storage.clearDataForOrigin", { origin: "*", storageTypes: "all" }));
    await soft(c.send("Page.setDownloadBehavior", { behavior: "deny" }));
    // every request the page makes is paused and checked
    // (a redirect is a new request, so it is paused and judged again: every hop, and the DNS answer for each, goes through the same guard)
    const guard = POLICY.createRequestGuard({ opts: () => policyOpts(s), send: (m, params) => soft(c.send(m, params)), onBlock: (url, why) => { s.blockedCount = (s.blockedCount || 0) + 1; log("livebrowser: " + s.id + " blocked a request (" + String(why).slice(0, 120) + ")"); } });
    c.on("Fetch.requestPaused", (p) => { guard(p); });
    // what Chrome really connected to: a name that answered differently the second time (DNS rebinding) is caught here, the page is dropped and nothing of it is shown
    c.on("Network.responseReceived", (p) => {
      const r = p && p.response, why = r && POLICY.remoteAddressRefusal(r.remoteIPAddress, policyOpts(s), r.remotePort);
      if (why) { s.blockedCount = (s.blockedCount || 0) + 1; log("livebrowser: " + s.id + " dropped a page that connected to a forbidden address (" + String(why).slice(0, 100) + ")"); soft(c.send("Page.stopLoading")); soft(c.send("Page.navigate", { url: "about:blank" })); }
    });
    // the page itself may never be left on chrome:, file:, devtools:, view-source: ...
    c.on("Page.frameNavigated", (p) => {
      const f = p && p.frame; if (!f || f.parentId) return;
      const why = POLICY.topFrameRefusal(f.url); if (why) { s.blockedCount = (s.blockedCount || 0) + 1; soft(c.send("Page.navigate", { url: "about:blank" })); }
    });
    await c.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    c.on("Page.frameStartedLoading", () => { s.loading = true; announce(s); });
    c.on("Page.frameStoppedLoading", () => { s.loading = false; announce(s); });
    c.on("Page.screencastFrame", (p) => {
      soft(c.send("Page.screencastFrameAck", { sessionId: p.sessionId }));
      const m = p.metadata || {}; s.lastFrame = { data: p.data, w: Math.round(m.deviceWidth || s.view.w), h: Math.round(m.deviceHeight || s.view.h) };
      // about 14 pictures a second at most (Chrome offers up to 60): enough to watch an agent work, and a tailnet link does not carry more. A frame held back is still sent
      // a moment later, so the last state of a page is never the one that gets lost.
      const wait = Math.max(0, FRAME_GAP_MS - (Date.now() - (s.lastPushAt || 0)));
      if (wait === 0) { s.lastPushAt = Date.now(); pushFrame(s); }
      else if (!s.pushTimer) s.pushTimer = setTimeout(() => { s.pushTimer = null; if (!s.closed) { s.lastPushAt = Date.now(); pushFrame(s); } }, wait);
    });
    // title and address come from the browser's own target info; pop-ups are closed (a link that opens a new tab opens in this one instead)
    c.on("Page.windowOpen", (p) => { POLICY.checkUrlAsync(p.url, policyOpts(s)).then((c2) => { if (c2.ok && !s.closed) soft(c.send("Page.navigate", { url: c2.url })); }, () => {}); });
    const b = s.bcdp;
    b.on("Target.targetInfoChanged", (p) => { const t = p.targetInfo; if (t && t.targetId === s.targetId) { s.url = t.url || s.url; s.title = t.title || ""; announce(s); } });
    b.on("Target.targetCreated", (p) => {
      const t = p.targetInfo; if (!t || t.targetId === s.targetId || t.type !== "page") return;
      soft(b.send("Target.closeTarget", { targetId: t.targetId }));      // the address, if any, arrives as Page.windowOpen above
    });
    await b.send("Target.setDiscoverTargets", { discover: true });
  }

  function teardown(s, reason) {
    if (s.closed) return; s.closed = true;
    S.delete(s.id); clearTimeout(s.pushTimer);
    try { s.cdp && s.cdp.close(); } catch { /* gone */ } try { s.bcdp && s.bcdp.close(); } catch { /* gone */ }
    try { s.proc && s.proc.kill(); } catch { /* gone */ }
    const dir = s.lease && s.lease.dir, rel = s.lease && s.lease.release;
    // the marker says a browser of ours runs in this folder: remove it once it is stopped, or the next start would think the folder holds a crashed browser and sweep for it (slow)
    Promise.resolve(dir ? killHolders(dir) : null).finally(() => { if (dir) { try { fs.unlinkSync(path.join(dir, MARKER)); } catch { /* none */ } } if (rel) rel(); });
    for (const [reply, v] of s.viewers) { v.reply({ type: "v2_web_state", id: s.id, open: false, reason: reason || "" }); waitFor(s.id, reply, v.ws); }
    s.viewers.clear();
    if (reason !== "") log("livebrowser: " + s.id + " closed (" + reason + ")");
  }

  // ---- what the viewers get
  const stateOf = (s) => ({ type: "v2_web_state", id: s.id, open: true, url: s.url, title: s.title, loading: !!s.loading, paused: !!s.paused, busy: !!s.busy, w: s.view.w, h: s.view.h, log: s.actions.slice(-30) });
  function announce(s) { if (s.closed) return; const m = stateOf(s); delete m.log; m.type = "v2_web_state"; for (const v of s.viewers.values()) v.reply(m); }
  function pushFrame(s, only) {
    const f = s.lastFrame; if (!f) return;
    for (const v of only ? [only] : s.viewers.values()) {
      if (v.ws && v.ws.bufferedAmount > (2 << 20)) continue;       // a slow screen skips frames instead of piling them up
      v.reply({ type: "v2_web_frame", id: s.id, data: f.data, w: f.w, h: f.h });
    }
  }
  const act = (s, who, text) => { const e = { t: Date.now(), who, text: String(text).slice(0, 140) }; s.actions.push(e); if (s.actions.length > 60) s.actions.shift(); for (const v of s.viewers.values()) v.reply({ type: "v2_web_log", id: s.id, entry: e }); };
  async function casting(s) {
    if (s.closed || !s.cdp || !s.cdp.open) return;
    const want = s.viewers.size > 0;
    try {
      if (want && !s.casting) { s.casting = true; await s.cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: s.view.w, maxHeight: s.view.h, everyNthFrame: 1 }); }
      else if (!want && s.casting) { s.casting = false; await s.cdp.send("Page.stopScreencast"); }
    } catch { s.casting = false; }
  }
  /** The page takes the size the viewer's picture asks for (see pickView). Same size: nothing happens. A running screencast is restarted at the new size. */
  async function applyView(s, v) {
    const o = s.view; if (o.w === v.w && o.h === v.h) return;
    s.view = v;
    await s.cdp.send("Emulation.setDeviceMetricsOverride", { width: v.w, height: v.h, deviceScaleFactor: 1, mobile: false });
    if (s.casting) { s.casting = false; try { await s.cdp.send("Page.stopScreencast"); } catch { /* gone */ } s.lastFrame = null; await casting(s); }
    announce(s);
  }
  function addViewer(s, reply, ws) {
    const v = { reply, ws }; s.viewers.set(reply, v);
    reply(stateOf(s)); if (s.lastFrame) pushFrame(s, v);
    casting(s);
  }
  function dropViewer(reply) { for (const w of WAIT.values()) w.delete(reply); for (const s of S.values()) if (s.viewers.delete(reply)) casting(s); }
  const sockets = new WeakSet();

  // ---- sessions
  function session(id) { return S.get(id) || null; }
  async function ensure(id) {
    if (!ID.test(String(id))) throw fail("bad chat id");
    let s = S.get(id);
    if (s && !s.closed) { await s.ready; return s; }
    s = { id, view: { ...VIEW }, viewers: new Map(), actions: [], paused: false, busy: false, closed: false, lastAct: Date.now(), url: "about:blank", title: "", loading: false, lastFrame: null, casting: false, q: Promise.resolve() };
    S.set(id, s);
    s.ready = boot(s).then(() => { audit({ kind: "browser", what: "Live browser opened for chat " + id, who: "browser", res: "info" }); return s; }, (e) => { S.delete(id); throw e; });
    s.ready.catch(() => {});
    const waiting = WAIT.get(id); if (waiting) { WAIT.delete(id); s.ready.then(() => { for (const [reply, ws] of waiting) if (!s.closed && !s.viewers.has(reply)) addViewer(s, reply, ws); }, () => { for (const [reply, ws] of waiting) waitFor(id, reply, ws); }); }
    await s.ready; return s;
  }
  const enqueue = (s, fn) => { const p = s.q.then(fn, fn); s.q = p.catch(() => {}); return p; };

  // ---- doing things in the page
  const evalIn = async (s, expr) => {
    const r = await s.cdp.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw fail("the page refused: " + String((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text).slice(0, 160));
    return r.result ? r.result.value : undefined;
  };
  async function go(s, url) {
    const loaded = s.cdp.once("Page.loadEventFired", 20000).catch(() => null);
    const r = await s.cdp.send("Page.navigate", { url });
    if (r.errorText) throw fail(/BLOCKED_BY_CLIENT/.test(r.errorText) ? "byx's browser rules blocked that address" : "could not load the page (" + r.errorText.replace(/^net::/, "") + ")");
    await loaded; await sleep(350);
  }
  async function mouse(s, type, x, y, extra) { await s.cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...(extra || {}) }); }
  async function clickAt(s, x, y) { await s.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }); await mouse(s, "mousePressed", x, y); await sleep(40); await mouse(s, "mouseReleased", x, y); }
  async function key(s, name) {
    const k = KEYS[name]; if (!k) throw fail("unsupported key '" + String(name).slice(0, 20) + "'. Use one of: " + Object.keys(KEYS).join(", "));
    const text = name === "Enter" ? "\r" : name === "Space" ? " " : undefined;
    await s.cdp.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: name === "Space" ? " " : name, code: k[1], windowsVirtualKeyCode: k[0], ...(text ? { text } : {}) });
    await s.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: name === "Space" ? " " : name, code: k[1], windowsVirtualKeyCode: k[0] });
  }
  async function where(s, ref) {
    const n = Number(ref); if (!Number.isInteger(n) || n < 1 || n > 5000) throw fail("ref must be a number from the latest snapshot");
    const loc = await evalIn(s, PAGE.call(PAGE.locate, n));
    if (!loc) throw fail("element " + n + " is no longer on the page; take a new snapshot");
    return loc;
  }
  const brief = async (s) => { try { const r = await evalIn(s, "({url:location.href,title:document.title})"); s.url = r.url; s.title = r.title; } catch { /* the cached ones will do */ } return { url: s.url, title: s.title }; };

  async function doTool(s, tool, a) {
    switch (tool) {
      case "navigate": {
        const c = await POLICY.checkUrlAsync(a.url, policyOpts(s)); if (!c.ok) throw fail(c.error);
        act(s, "agent", "Open " + c.url.slice(0, 100)); await go(s, c.url); return { ...(await brief(s)), loaded: true };
      }
      case "back": { act(s, "agent", "Go back"); await evalIn(s, "history.back()"); await sleep(600); return await brief(s); }
      case "snapshot": {
        act(s, "agent", "Read the page"); const r = await evalIn(s, PAGE.call(PAGE.snapshot, 150)); s.url = r.url || s.url; s.title = r.title || s.title; return r;
      }
      case "screenshot": {
        act(s, "agent", "Take a screenshot"); const r = await s.cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 70, clip: { x: 0, y: 0, width: s.view.w, height: s.view.h, scale: 1 } }); return { image: r.data, mime: "image/jpeg", ...(await brief(s)) };
      }
      case "click": {
        let x, y, label;
        if (a.ref != null) { const l = await where(s, a.ref); x = l.x; y = l.y; label = l.name || l.tag; await evalIn(s, PAGE.call(PAGE.highlight, x, y, l.w, l.h, "click")); }
        else if (Number.isFinite(+a.x) && Number.isFinite(+a.y)) { x = clamp(a.x, 0, s.view.w); y = clamp(a.y, 0, s.view.h); label = "(" + Math.round(x) + ", " + Math.round(y) + ")"; await evalIn(s, PAGE.call(PAGE.highlight, x, y, 24, 24, "click")); }
        else throw fail("give a ref from the snapshot, or x and y");
        act(s, "agent", "Click " + label); await sleep(250); await clickAt(s, x, y); await sleep(500); return { clicked: label, ...(await brief(s)) };
      }
      case "type": {
        const text = typeof a.text === "string" ? a.text : ""; if (!text || text.length > 5000) throw fail("text is required (up to 5000 characters)");
        let label = "the focused field";
        if (a.ref != null) {
          const l = await where(s, a.ref);
          if (l.password) throw fail("this is a password field: the agent does not type passwords. Ask the person to sign in (Take over in the Web tab).");
          if (!l.editable) throw fail("that element is not a text field");
          label = l.name || l.tag; await evalIn(s, PAGE.call(PAGE.highlight, l.x, l.y, l.w, l.h, "type")); await clickAt(s, l.x, l.y); await sleep(120);
          if (a.clear !== false) await evalIn(s, PAGE.call(PAGE.selectAll, Number(a.ref)));
        } else {
          const f = await evalIn(s, PAGE.call(PAGE.focusInfo)); if (f.none || !f.editable) throw fail("no text field has focus; pass a ref");
          if (f.password) throw fail("the focused field is a password field: the agent does not type passwords. Ask the person to sign in (Take over in the Web tab).");
        }
        act(s, "agent", "Type into " + label); await s.cdp.send("Input.insertText", { text });
        if (a.submit === true) { await sleep(100); await key(s, "Enter"); await sleep(600); }
        return { typed: text.length, ...(await brief(s)) };
      }
      case "press": { act(s, "agent", "Press " + String(a.key).slice(0, 20)); await key(s, String(a.key)); await sleep(300); return await brief(s); }
      case "scroll": {
        const d = String(a.direction || "down"), amt = clamp(a.amount == null ? 600 : a.amount, 50, 3000);
        act(s, "agent", "Scroll " + d);
        if (d === "top") await evalIn(s, "scrollTo(0,0)"); else if (d === "bottom") await evalIn(s, "scrollTo(0,document.documentElement.scrollHeight)");
        else if (d === "up" || d === "down") await s.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: s.view.w / 2, y: s.view.h / 2, deltaX: 0, deltaY: d === "up" ? -amt : amt });
        else throw fail("direction must be up, down, top or bottom");
        await sleep(300); return { scroll: await evalIn(s, "({y:Math.round(scrollY),height:document.documentElement.scrollHeight,view:innerHeight})") };
      }
      case "wait_for": {
        const text = typeof a.text === "string" ? a.text : "", ms = clamp(a.ms == null ? 10000 : a.ms, 200, 15000);
        act(s, "agent", text ? "Wait for \"" + text.slice(0, 40) + "\"" : "Wait " + ms + " ms");
        if (!text) { await sleep(ms); return await brief(s); }
        const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await evalIn(s, PAGE.call(PAGE.hasText, text))) return { found: true, ...(await brief(s)) }; await sleep(300); }
        return { found: false, ...(await brief(s)) };
      }
      default: throw fail("unknown tool '" + String(tool).slice(0, 30) + "'");
    }
  }

  /** One agent action (already authenticated). Serialised per chat. */
  async function agentCall(id, tool, args) {
    if (tool === "close") { const s = S.get(id); if (s) teardown(s, "The agent closed the browser."); return { closed: true }; }
    let s = S.get(id);
    if (!s || s.closed) { if (tool !== "navigate") throw fail("no browser is open yet: call navigate with an address first"); s = await ensure(id); }
    else await s.ready;
    if (s.paused) throw fail("The person has taken control of the browser. Wait a moment and try again.", { paused: true });
    s.lastAct = Date.now();
    return enqueue(s, async () => {
      if (s.closed) throw fail("the browser was closed");
      s.busy = true; announce(s);
      try { return await doTool(s, tool, args && typeof args === "object" ? args : {}); }
      finally { s.busy = false; s.lastAct = Date.now(); announce(s); }
    });
  }

  // ---- the person
  async function userInput(s, ev) {
    if (!s.paused || !ev || typeof ev !== "object") return;
    s.lastAct = Date.now();
    if (ev.t === "mouse") {
      const x = clamp(ev.x, 0, s.view.w), y = clamp(ev.y, 0, s.view.h), button = ["left", "right", "middle"].includes(ev.button) ? ev.button : "left";
      const type = { move: "mouseMoved", down: "mousePressed", up: "mouseReleased", wheel: "mouseWheel" }[ev.type]; if (!type) return;
      await s.cdp.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" || type === "mouseWheel" ? "none" : button, buttons: type === "mousePressed" ? 1 : 0, clickCount: clamp(ev.clicks || 1, 1, 3), ...(type === "mouseWheel" ? { deltaX: clamp(ev.dx || 0, -3000, 3000), deltaY: clamp(ev.dy || 0, -3000, 3000) } : {}) });
    } else if (ev.t === "key") {
      const name = String(ev.key || "").slice(0, 20), code = String(ev.code || "").slice(0, 20); if (!name) return;
      const mods = ["Alt", "Control", "Meta", "Shift"].reduce((n, k) => n | (ev.mods && ev.mods[k] ? MODS[k] : 0), 0);
      const vk = Number.isInteger(ev.vk) && ev.vk >= 0 && ev.vk < 256 ? ev.vk : 0, text = typeof ev.text === "string" && ev.text.length === 1 ? ev.text : "";
      if (ev.down) await s.cdp.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: name, code, modifiers: mods, windowsVirtualKeyCode: vk, ...(text ? { text, unmodifiedText: text } : {}) });
      else await s.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, modifiers: mods, windowsVirtualKeyCode: vk });
    } else if (ev.t === "text" && typeof ev.text === "string") {
      await s.cdp.send("Input.insertText", { text: ev.text.slice(0, 10000) });
    }
  }
  async function userNav(s, m) {
    s.lastAct = Date.now();
    if (m.action === "reload") { await s.cdp.send("Page.reload"); act(s, "you", "Reload"); return; }
    if (m.action === "back" || m.action === "forward") {
      const h = await s.cdp.send("Page.getNavigationHistory"), i = h.currentIndex + (m.action === "back" ? -1 : 1), e = h.entries[i];
      if (e) { await s.cdp.send("Page.navigateToHistoryEntry", { entryId: e.id }); act(s, "you", m.action === "back" ? "Back" : "Forward"); } return;
    }
    const c = await POLICY.checkUrlAsync(m.url, policyOpts(s)); if (!c.ok) throw fail(c.error);
    act(s, "you", "Open " + c.url.slice(0, 100)); await s.cdp.send("Page.navigate", { url: c.url });
  }

  /** The ws messages of the console: v2_web_open | sub | unsub | close | nav | pause | input. */
  function handleWs(m, { reply, login, ws }) {
    if (!m || typeof m.type !== "string" || !m.type.startsWith("v2_web_")) return false;
    if (ws && typeof ws.on === "function" && !sockets.has(ws)) { sockets.add(ws); ws.on("close", () => dropViewer(reply)); }
    const id = String(m.id || ""), err = (e) => reply({ type: "v2_web_state", id, open: false, error: String((e && e.message) || e).slice(0, 200) });
    const op = m.type.slice(7);
    (async () => {
      if (!ID.test(id)) return err("bad chat id");
      if (op === "sub") { const s = S.get(id); if (s && !s.closed) { await s.ready; addViewer(s, reply, ws); } else { reply({ type: "v2_web_state", id, open: false }); waitFor(id, reply, ws); } return; }
      if (op === "unsub") { const w = WAIT.get(id); if (w) w.delete(reply); const s = S.get(id); if (s && s.viewers.delete(reply)) casting(s); return; }
      if (op === "close") { const s = S.get(id); if (s) { audit({ kind: "browser", what: "Live browser closed for chat " + id, who: login || "", res: "info" }); teardown(s, "Closed."); } else reply({ type: "v2_web_state", id, open: false }); return; }
      if (op === "open") {
        reply({ type: "v2_web_state", id, open: true, starting: true });
        const s = await ensure(id); if (!s.viewers.has(reply)) addViewer(s, reply, ws);
        if (m.url) { const c = await POLICY.checkUrlAsync(m.url, policyOpts(s)); if (!c.ok) throw fail(c.error); act(s, "you", "Open " + c.url.slice(0, 100)); await s.cdp.send("Page.navigate", { url: c.url }); }
        return;
      }
      const s = S.get(id); if (!s || s.closed) return reply({ type: "v2_web_state", id, open: false });
      await s.ready;
      if (op === "pause") { s.paused = m.paused === true; act(s, "you", s.paused ? "Took over" : "Handed back to the agent"); announce(s); return; }
      if (op === "view") return await applyView(s, pickView(m.width, m.dpr));
      if (op === "nav") return await userNav(s, m);
      if (op === "input") return await userInput(s, m.ev);
    })().catch((e) => { if (op === "open") err(e); else reply({ type: "v2_web_error", id, error: String((e && e.message) || e).slice(0, 200) }); });
    return true;
  }

  // ---- the agent's door
  /** POST /api/browser-agent/<tool>. Headers: x-byx-terminal (the chat id), Authorization: Bearer <key from mcpFor>. Replies { ok, result } or { ok:false, error }. */
  async function handleAgent(req, res, url, { sendJson }) {
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "POST only" });
    const tool = decodeURIComponent(url.pathname.slice("/api/browser-agent/".length)), id = String(req.headers["x-byx-terminal"] || "");
    const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization || ""));
    // A chat started by an older Byx that tmux kept alive still sends the old process's key: say what to do (the agent shows this to the person). Nothing about the key is revealed.
    if (!ID.test(id) || !bearer || !keyOk(id, bearer[1])) return sendJson(res, 403, { ok: false, error: "not allowed: this chat's browser key is not one this Byx gave out. If Byx was restarted or updated while the chat ran, restart the chat (stop it, then Resume) to use the browser again" });
    let args; try { args = await readBody(req, { limit: 20000 }); } catch (e) { return sendJson(res, 400, { ok: false, error: "bad request" }); }
    try { return sendJson(res, 200, { ok: true, result: await agentCall(id, tool, args) }); }
    catch (e) { return sendJson(res, 200, { ok: false, error: String((e && e.message) || e).slice(0, 300), ...(e && e.paused ? { paused: true } : {}) }); }
  }
  const matchesAgent = (p) => p.startsWith("/api/browser-agent/");
  /** The chat a request on the agent's door comes from, by its key, else null (v2/chrome-tool.js). */
  const chatOf = (req) => { const id = String(req.headers["x-byx-terminal"] || ""), m = /^Bearer (.+)$/.exec(String(req.headers.authorization || "")); return ID.test(id) && m && keyOk(id, m[1]) ? id : null; };

  // Chats handed a key file: chat id -> { file, url }. rewrite() fills each one again with this process's address and key (a restart, PORT=0's new port).
  const FILES = new Map();
  const urlOf = (u) => String((typeof u === "function" ? u() : u) || "");
  const writeKey = (id, f) => writeSecretFile(f.file, JSON.stringify({ url: urlOf(f.url), key: keyFor(id) }) + "\n");      // owner-only, written atomically (secure-file.js); fails closed
  /** What a terminal needs to reach its browser: an MCP definition for claude, and the environment the MCP server reads. With `file` (terminals.js) the address and key go
   *  into that owner-only file and the environment names only the file; `url` may be a function, read at every write. Without `file` the key is in the environment. */
  function mcpFor(id, { url, script, node = process.execPath, file = "" }) {
    const config = { mcpServers: { "byx-browser": { command: node, args: [String(script).replace(/\\/g, "/")] } } };
    const inEnv = () => ({ config, env: { BYX_BROWSER_URL: urlOf(url), BYX_BROWSER_KEY: keyFor(id), BYX_BROWSER_TERM: id } });
    if (!file) return inEnv();
    const f = { file: String(file), url };
    // The file could not be made owner-only (secure-file fails closed): the key goes in the environment as before, so the chat keeps its browser but will not follow a restart.
    try { writeKey(id, f); } catch (e) { log("livebrowser: " + id + ": " + e.message + "; its key is in its environment instead"); FILES.delete(id); return inEnv(); }
    FILES.set(id, f);
    return { config, env: { BYX_BROWSER_FILE: f.file, BYX_BROWSER_TERM: id } };
  }
  /** The chat exited or was removed (terminals.js): its key file is gone, so nothing to write again for it. */
  const forget = (id) => { FILES.delete(String(id)); };
  /** Every key file handed out by this process, written again with the current address (server.js, once listening). Returns how many were written. Never logs a key. */
  function rewrite() {
    let n = 0;
    for (const [id, f] of [...FILES]) {
      if (!fs.existsSync(f.file)) { FILES.delete(id); continue; }      // the chat was removed (terminals deletes its file): nothing to write
      try { writeKey(id, f); n++; } catch (e) { log("livebrowser: " + id + ": " + e.message); }
    }
    return n;
  }

  function start() { if (!sweeper) { sweeper = setInterval(() => { for (const s of [...S.values()]) if (!s.closed && !s.viewers.size && !s.busy && Date.now() - s.lastAct > idleMs) teardown(s, "Closed after being idle."); }, 30000); if (sweeper.unref) sweeper.unref(); } }
  function stop() { if (sweeper) { clearInterval(sweeper); sweeper = null; } for (const s of [...S.values()]) teardown(s, "byx is stopping."); }
  return { handleWs, handleAgent, chatOf, matchesAgent, mcpFor, rewrite, forget, agentCall, start, stop, keyFor, session, ensure, _S: S };
}

module.exports = { createLiveBrowser, VIEW, pickView, findBrowser: defaultFindBrowser };
