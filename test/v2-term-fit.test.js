"use strict";
// The phone's Terminal tab keeps its last row above the key dock: the size is re-sent whenever the tab is looked at again (another viewer of the same
// terminal may have changed it), the view follows new output only while it is at the bottom, and the app is as tall as the visual viewport (the on-screen keyboard).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");

const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);
const src = (f) => fs.readFileSync(path.join(__dirname, "..", "web", "src", f), "utf8").replace(/\r\n/g, "\n");      // a Windows checkout has CRLF
const tick = () => new Promise((r) => setTimeout(r, 0));

/** The page around the terminal: stubbed xterm (the size never changes by itself, so a fit reports nothing), a window with listeners, a ResizeObserver we can fire, a socket we can feed. */
async function rig(t) {
  const restore = dom.install();
  const saved = ["window", "getComputedStyle", "ResizeObserver", "requestAnimationFrame", "cancelAnimationFrame"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  t.after(() => { restore(); for (const [k, d] of saved) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } });
  document.head = document.createElement("head"); document.querySelector = () => ({});      // xterm.css is "already there"
  document.visibilityState = "visible";
  const terms = [], observers = [], sent = [];
  class Terminal {
    constructor(o) { this.opts = { ...o }; this.cols = 80; this.rows = 24; this.scrolls = 0; this.buffer = { active: { type: "normal", viewportY: 0, baseY: 0 } }; terms.push(this); }
    loadAddon(a) { a.term = this; } open() {} focus() {} dispose() {} reset() {} onData() {} onResize(f) { this.ls = (this.ls || []).concat(f); } attachCustomKeyEventHandler() {}
    scrollToBottom() { this.scrolls++; this.buffer.active.viewportY = this.buffer.active.baseY; }
    write(d, cb) { this.buffer.active.baseY += this.grow || 0; if (cb) cb(); }
  }
  class FitAddon { fit() { const t = this.term, n = t.next; if (!n) return; t.next = null; t.cols = n.cols; t.rows = n.rows; for (const l of t.ls) l(n); } }      // t.next: the size the next fit finds
  const ls = {};
  globalThis.window = {
    Terminal, FitAddon: { FitAddon }, matchMedia: () => ({ matches: false }),
    addEventListener: (type, f) => { (ls[type] = ls[type] || []).push(f); }, removeEventListener: (type, f) => { ls[type] = (ls[type] || []).filter((x) => x !== f); },
  };
  const fire = (type) => { for (const f of (ls[type] || []).slice()) f({ type }); };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
  globalThis.requestAnimationFrame = (f) => setTimeout(f, 0); globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  globalThis.ResizeObserver = class { constructor(f) { this.f = f; observers.push(this); } observe() {} disconnect() { this.gone = true; } };
  let sock = null;
  const net = { openSocket: (p, ok) => { sock = { readyState: 1, send: (s) => sent.push(JSON.parse(s)), close() {} }; ok(sock); return () => {}; }, getCsrf: () => "", setCsrf() {} };
  const { createRawTerm } = await imp("ui/termRaw.js");
  const raw = createRawTerm({ net });
  raw.show("t1"); await tick();
  const feed = (m) => sock.onmessage({ data: JSON.stringify(m) });
  return { raw, terms, term: terms[0], observers, sent, ls, fire, feed, resizes: () => sent.filter((m) => m.type === "resize") };
}

test("show() on the chat that is already open sends one resize, even when the size did not change, and scrolls to the bottom", async (t) => {
  const r = await rig(t);
  r.term.buffer.active.baseY = 50; r.term.buffer.active.viewportY = 10;
  r.sent.length = 0; r.term.scrolls = 0;
  r.raw.show("t1");
  assert.deepEqual(r.sent, [{ type: "resize", cols: 80, rows: 24 }], "the window you look at wins: its size is told again");
  assert.equal(r.term.scrolls, 1); assert.equal(r.term.buffer.active.viewportY, 50);
  r.raw.hide();
});

test("a visibilitychange to visible, a pageshow and a window focus each send one resize; a hidden page sends none; after hide() nothing is left listening", async (t) => {
  const r = await rig(t);
  r.sent.length = 0;
  document.visibilityState = "hidden"; document.dispatchEvent({ type: "visibilitychange" });
  assert.deepEqual(r.resizes(), [], "going to the background sends nothing");
  document.visibilityState = "visible"; document.dispatchEvent({ type: "visibilitychange" });
  assert.equal(r.resizes().length, 1);
  r.fire("pageshow"); assert.equal(r.resizes().length, 2);
  r.fire("focus"); assert.equal(r.resizes().length, 3);
  assert.ok(r.resizes().every((m) => m.cols === 80 && m.rows === 24));
  r.raw.hide(); r.sent.length = 0;
  document.dispatchEvent({ type: "visibilitychange" }); r.fire("pageshow"); r.fire("focus");
  assert.deepEqual(r.sent, [], "no resize after hide()");
  assert.equal((document._ls.visibilitychange || []).length, 0, "no document listener is left");
  assert.equal((r.ls.pageshow || []).length + (r.ls.focus || []).length, 0, "no window listener is left");
});

test("the ResizeObserver refit (after the frame gate) sends one resize even when the size is the same; a changed size is still sent once", async (t) => {
  const r = await rig(t);
  r.sent.length = 0;
  r.observers[0].f(); r.observers[0].f(); r.observers[0].f(); await tick(); await tick();
  assert.deepEqual(r.sent, [{ type: "resize", cols: 80, rows: 24 }], "three callbacks in one frame, one refit, one resize");
  // a fit that really changes the size reports it through xterm's onResize: that and the resync must not double up
  r.sent.length = 0; r.term.next = { cols: 60, rows: 30 };
  r.observers[0].f(); await tick(); await tick();
  assert.deepEqual(r.sent, [{ type: "resize", cols: 60, rows: 30 }]);
  r.raw.hide(); await tick();
  assert.equal(r.observers[0].gone, true, "the observer is disconnected by hide()");
});

test("new output keeps the view at the bottom when it was there; scrolled up, it stays where the person put it", async (t) => {
  const r = await rig(t);
  const b = r.term.buffer.active;
  b.baseY = 100; b.viewportY = 100; r.term.grow = 3; r.term.scrolls = 0;
  r.feed({ type: "out", data: "more" });
  assert.equal(r.term.scrolls, 1, "followed the output"); assert.equal(b.viewportY, 103);
  b.viewportY = 20; r.term.scrolls = 0;
  r.feed({ type: "out", data: "more" });
  assert.equal(r.term.scrolls, 0, "left alone"); assert.equal(b.viewportY, 20);
});

test("a ResizeObserver refit and a window focus scroll only when the view was at the bottom; a pageshow resync always does", async (t) => {
  const r = await rig(t);
  const b = r.term.buffer.active;
  b.baseY = 100; b.viewportY = 40; r.term.scrolls = 0;
  r.observers[0].f(); await tick(); await tick();
  assert.equal(r.term.scrolls, 0, "scrolled up: a refit leaves it");
  b.viewportY = 100;
  r.observers[0].f(); await tick(); await tick();
  assert.equal(r.term.scrolls, 1, "at the bottom: it stays there");
  b.viewportY = 40; r.fire("focus");
  assert.equal(r.term.scrolls, 1, "the window back in focus: a view scrolled up stays where it is");
  r.fire("pageshow");
  assert.equal(r.term.scrolls, 2, "coming back to the page brings the last row into view");
  r.raw.hide();
});

function vvRig({ narrow, vv }) {
  const mq = { matches: narrow, ls: [], addEventListener(t, f) { this.ls.push(f); }, removeEventListener(t, f) { this.ls = this.ls.filter((x) => x !== f); } };
  const props = {};
  const classes = new Set();
  const root = { style: { setProperty: (k, v) => { props[k] = v; }, removeProperty: (k) => { delete props[k]; } }, classList: { toggle: (c, v) => { if (v) classes.add(c); else classes.delete(c); }, remove: (c) => classes.delete(c) } };
  const vvls = {};
  const visualViewport = vv ? { height: vv, scale: 1, addEventListener: (t, f) => { (vvls[t] = vvls[t] || []).push(f); }, removeEventListener: (t, f) => { vvls[t] = (vvls[t] || []).filter((x) => x !== f); } } : undefined;
  const win = { matchMedia: (q) => { if (q === "(pointer: coarse)") return { matches: false }; assert.equal(q, "(max-width: 899px)"); return mq; }, visualViewport };
  return { classes, mq, props, root, win, vvls, setMatch(m) { mq.matches = m; for (const f of mq.ls.slice()) f({ matches: m }); }, fireVv(type, h) { visualViewport.height = h; for (const f of (vvls[type] || []).slice()) f({ type }); } };
}

test("startViewportHeight: narrow sets --vvh to the visual viewport's height and follows its resize and scroll; wide never sets it; wide again removes it", async () => {
  const { startViewportHeight } = await imp("lib/viewportHeight.js");
  const a = vvRig({ narrow: true, vv: 512.4 });
  const stop = startViewportHeight(a.win, a.root);
  assert.equal(a.props["--vvh"], "512px");
  a.fireVv("resize", 380.6); assert.equal(a.props["--vvh"], "381px", "the keyboard opened");
  a.fireVv("scroll", 390); assert.equal(a.props["--vvh"], "390px");
  a.setMatch(false); assert.equal("--vvh" in a.props, false, "narrow to wide: removed");
  assert.equal((a.vvls.resize || []).length + (a.vvls.scroll || []).length, 0, "and no listener is left");
  a.setMatch(true); assert.equal(a.props["--vvh"], "390px");
  stop(); assert.equal("--vvh" in a.props, false); assert.equal(a.mq.ls.length, 0);
  const w = vvRig({ narrow: false, vv: 700 }); startViewportHeight(w.win, w.root);
  assert.deepEqual(w.props, {}, "a wide window never sets it");
  w.fireVv("resize", 500); assert.deepEqual(w.props, {});
  const n = vvRig({ narrow: true, vv: 0 }); startViewportHeight(n.win, n.root);
  assert.deepEqual(n.props, {}, "no visualViewport: never set");
});

test("startViewportHeight: a page that iOS slides up for the keyboard is put back, and where it stays slid the app moves along", async () => {
  const { startViewportHeight } = await imp("lib/viewportHeight.js");
  const a = vvRig({ narrow: true, vv: 852 }), wls = {}, timers = []; let stuck = false;
  Object.assign(a.win, { innerHeight: 852, addEventListener: (t, f) => { (wls[t] = wls[t] || []).push(f); }, removeEventListener: (t, f) => { wls[t] = (wls[t] || []).filter((x) => x !== f); },
    setTimeout: (f) => timers.push(f), clearTimeout: () => {}, scrollTo: () => { if (!stuck) a.win.visualViewport.pageTop = 0; } });
  a.win.visualViewport.pageTop = 0;
  const stop = startViewportHeight(a.win, a.root);
  assert.equal(a.props["--vvt"], "0px"); assert.equal(a.classes.has("kb-open"), false);
  a.win.visualViewport.pageTop = 300; a.fireVv("resize", 480);
  assert.equal(a.props["--vvh"], "480px"); assert.equal(a.props["--vvt"], "0px", "put back to the top"); assert.ok(a.classes.has("kb-open"));
  stuck = true; a.win.visualViewport.pageTop = 210; for (const f of wls.scroll) f();
  assert.equal(a.props["--vvt"], "210px", "iOS keeps it slid: the app is where the screen is");
  a.win.visualViewport.pageTop = 90; for (const f of wls.focusin) f(); assert.equal(timers.length, 3); timers[2](); assert.equal(a.props["--vvt"], "90px", "also when the last move came without an event");
  a.win.visualViewport.pageTop = 0; a.fireVv("resize", 852); assert.equal(a.props["--vvt"], "0px"); assert.equal(a.classes.has("kb-open"), false, "the keyboard is gone");
  stop(); assert.deepEqual(a.props, {}); assert.equal(Object.values(wls).flat().length, 0);
});

test("startViewportHeight: a phone that shrinks its window for the keyboard has it up too, but only on a touch screen with a text field focused", async () => {
  const { startViewportHeight } = await imp("lib/viewportHeight.js");
  const start = (coarse) => {
    const a = vvRig({ narrow: true, vv: 793 }), mm = a.win.matchMedia, field = { tagName: "TEXTAREA" };
    a.win.matchMedia = (q) => (/coarse/.test(q) ? { matches: coarse } : mm(q)); a.win.document = { activeElement: null }; a.win.innerHeight = 793; a.win.visualViewport.width = 393;
    startViewportHeight(a.win, a.root);
    return { a, field, both: (h) => { a.win.innerHeight = h; a.fireVv("resize", h); } };
  };
  const p = start(true);
  p.both(700); assert.equal(p.a.classes.has("kb-open"), false, "the browser's own bars");
  p.a.win.document.activeElement = p.field; p.both(468); assert.ok(p.a.classes.has("kb-open"));
  p.both(793); assert.equal(p.a.classes.has("kb-open"), false, "closed, the field still focused");
  p.a.win.visualViewport.width = 852; p.both(393); assert.equal(p.a.classes.has("kb-open"), false, "turned: another width has its own height");
  p.both(180); assert.ok(p.a.classes.has("kb-open"), "up while on its side"); p.a.win.visualViewport.width = 393; p.both(468); assert.ok(p.a.classes.has("kb-open"), "turned back with it up");
  const q = start(true); q.a.win.document.activeElement = q.field; q.both(468); q.a.win.visualViewport.width = 852; q.both(180); q.both(181);
  assert.ok(q.a.classes.has("kb-open"), "turned with it up, to a width not seen before");
  q.both(393); assert.equal(q.a.classes.has("kb-open"), false, "closed there"); q.both(180); assert.ok(q.a.classes.has("kb-open"), "and up again");
  const r = start(true); r.a.win.document.activeElement = r.field; r.both(793); r.both(468); r.a.win.visualViewport.width = 852; r.both(393); r.both(180); assert.ok(r.a.classes.has("kb-open"), "turned, the keyboard back a moment later");
  r.both(393); assert.equal(r.a.classes.has("kb-open"), false, "and closed");
  p.a.win.document.activeElement = null; p.a.win.visualViewport.width = 393; p.both(793); p.both(468); assert.equal(p.a.classes.has("kb-open"), false, "nothing is typed in");
  const d = start(false); d.a.win.document.activeElement = d.field; d.both(468); assert.equal(d.a.classes.has("kb-open"), false, "a desktop window made smaller");
});

test("startViewportHeight: while the page is pinch-zoomed the last value stays, and it follows again at 100%", async () => {
  const { startViewportHeight } = await imp("lib/viewportHeight.js");
  const a = vvRig({ narrow: true, vv: 844 });
  startViewportHeight(a.win, a.root);
  assert.equal(a.props["--vvh"], "844px");
  a.win.visualViewport.scale = 2; a.fireVv("resize", 422);
  assert.equal(a.props["--vvh"], "844px", "zoomed in: the app keeps its height");
  a.fireVv("scroll", 422); assert.equal(a.props["--vvh"], "844px");
  a.win.visualViewport.scale = 1.01; a.fireVv("resize", 500); assert.equal(a.props["--vvh"], "500px", "a rounding error around 1 is not a zoom");
  a.win.visualViewport.scale = 1; a.fireVv("resize", 844); assert.equal(a.props["--vvh"], "844px");
});

test("CSS: .app takes var(--vvh, 100dvh) only inside the 899 px block (with the title bar subtracted); app.js starts it once", () => {
  const css = src("shell.css");
  const phone = css.split("@media (max-width: 899px)").slice(1).join("\n");
  assert.match(phone, /\.app \{ height: var\(--vvh, 100dvh\); top: var\(--vvt, 0px\); \}/);
  assert.match(phone, /body\.has-tb \.app \{ height: calc\(var\(--vvh, 100dvh\) - var\(--tb-h\)\); \}/);
  const wide = css.split("@media (max-width: 899px)")[0];
  assert.doesNotMatch(wide, /--vv[ht]/, "desktop rules are unchanged");
  const app = src("app.js");
  assert.equal((app.match(/startViewportHeight\(/g) || []).length, 1);
});

test("CSS: .raw-screen is content-box, so the fit does not count its padding", () => {
  assert.match(src("chat.css"), /\.raw-screen \{ box-sizing: content-box;/);
});
