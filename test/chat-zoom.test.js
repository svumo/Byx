// Per-chat zoom (web/src/lib/chatZoom.js): the levels, the keys and the wheel, which chat a key acts on, and the per-chat store kept in this browser; then the chat view
// itself (ui/termView.js) on the mini DOM.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "chatZoom.js")).href);
const K = (key, m = {}) => ({ type: "keydown", key, code: "", ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...m });
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, m }; };

test("step: 50% to 200% in 10% steps, clamps at both ends and snaps float drift", async () => {
  const { step, MIN, MAX } = await lib();
  assert.equal(MIN, 0.5); assert.equal(MAX, 2);
  assert.equal(step(1, 1), 1.1);
  assert.equal(step(1.1, 1), 1.2, "1.1 + 0.1 is 1.2000000000000002 in floats");
  assert.equal(step(0.7, 1), 0.8);
  assert.equal(step(1, -1), 0.9);
  assert.equal(step(0.5, -1), 0.5, "a step past the low end does nothing");
  assert.equal(step(2, 1), 2, "a step past the high end does nothing");
  assert.equal(step(1.95, 1), 2, "an off-grid level snaps and clamps");
  assert.equal(step(9, -1), 1.9, "a level out of range is clamped first");
  assert.equal(step(NaN, 1), 1.1, "garbage counts as 100%");
});

test("apply: in, out and reset", async () => {
  const { apply } = await lib();
  assert.equal(apply(1, "in"), 1.1); assert.equal(apply(1, "out"), 0.9); assert.equal(apply(1.7, "reset"), 1); assert.equal(apply(1.3, "nonsense"), 1.3);
});

test("zoomKey: Ctrl or Cmd with + = - 0 and the numpad; AltGr and plain keys are not zoom", async () => {
  const { zoomKey } = await lib();
  const c = { ctrlKey: true }, m = { metaKey: true };
  assert.equal(zoomKey(K("=", c)), "in");
  assert.equal(zoomKey(K("+", { ctrlKey: true, shiftKey: true })), "in");
  assert.equal(zoomKey(K("-", c)), "out");
  assert.equal(zoomKey(K("_", { ctrlKey: true, shiftKey: true })), null, "Ctrl+_ (Ctrl+Shift+-) is undo in a shell and readline: it reaches the terminal");
  assert.equal(zoomKey(K("_", { ctrlKey: true, shiftKey: true, code: "Minus" })), null);
  assert.equal(zoomKey(K("0", c)), "reset");
  assert.equal(zoomKey(K("=", m)), "in"); assert.equal(zoomKey(K("-", m)), "out"); assert.equal(zoomKey(K("0", m)), "reset");
  assert.equal(zoomKey(K("Add", { ...c, code: "NumpadAdd" })), "in");
  assert.equal(zoomKey(K("Subtract", { ...c, code: "NumpadSubtract" })), "out");
  assert.equal(zoomKey(K("Insert", { ...c, code: "Numpad0" })), "reset");
  assert.equal(zoomKey(K("=", { ctrlKey: true, altKey: true })), null, "Ctrl+Alt is AltGr: a character");
  assert.equal(zoomKey(K("-", { metaKey: true, altKey: true })), null);
  assert.equal(zoomKey(K("=")), null); assert.equal(zoomKey(K("-")), null); assert.equal(zoomKey(K("0")), null);
  assert.equal(zoomKey(K("a", c)), null); assert.equal(zoomKey(K("Enter", c)), null);
  assert.equal(zoomKey(null), null); assert.equal(zoomKey({}), null);
});

test("zoomWheel: Ctrl and wheel up is in, down is out; no Ctrl is the page's own scroll", async () => {
  const { zoomWheel } = await lib();
  assert.equal(zoomWheel({ ctrlKey: true, deltaY: -100 }), "in");
  assert.equal(zoomWheel({ ctrlKey: true, deltaY: 3 }), "out");
  assert.equal(zoomWheel({ ctrlKey: true, deltaY: 0 }), null);
  assert.equal(zoomWheel({ ctrlKey: false, deltaY: -100 }), null);
  assert.equal(zoomWheel({ deltaY: 100 }), null);
  assert.equal(zoomWheel(null), null);
});

test("store: {chat, term} per chat, 100% by default, saved under byx.v2.zoom", async () => {
  const { createZoomStore } = await lib();
  const st = mem(), z = createZoomStore(st);
  assert.deepEqual(z.get("t1"), { chat: 1, term: 1 });
  z.set("t1", { chat: 1.3 }); z.set("t1", { term: 0.8 }); z.set("t2", { chat: 1.5 });
  assert.deepEqual(z.get("t1"), { chat: 1.3, term: 0.8 });
  assert.deepEqual(z.get("t2"), { chat: 1.5, term: 1 });
  assert.deepEqual(z.get("t3"), { chat: 1, term: 1 }, "a new chat opens at 100%");
  assert.ok(st.m.has("byx.v2.zoom"));
  assert.deepEqual(createZoomStore(st).get("t1"), { chat: 1.3, term: 0.8 }, "kept across a reload");
  z.set("t1", { chat: 1.04 });
  assert.equal(z.get("t1").chat, 1, "off-grid values snap");
});

test("store: a level of 1 is deleted, not stored", async () => {
  const { createZoomStore } = await lib();
  const st = mem(), z = createZoomStore(st);
  z.set("t1", { chat: 1.2 }); z.set("t1", { term: 1.4 });
  z.set("t1", { chat: 1 });
  assert.deepEqual(z.get("t1"), { chat: 1, term: 1.4 });
  assert.doesNotMatch(st.getItem("byx.v2.zoom"), /1\.2/);
  z.set("t1", { term: 1 });
  assert.equal(JSON.parse(st.getItem("byx.v2.zoom")).length, 0, "the chat's entry is gone once both are 100%");
});

test("store: only the newest 200 chats are kept", async () => {
  const { createZoomStore } = await lib();
  const st = mem(), z = createZoomStore(st);
  for (let i = 0; i < 201; i++) z.set("c" + i, { chat: 1.5 });
  assert.deepEqual(z.get("c0"), { chat: 1, term: 1 }, "the oldest is dropped");
  assert.equal(z.get("c1").chat, 1.5); assert.equal(z.get("c200").chat, 1.5);
  assert.equal(JSON.parse(st.getItem("byx.v2.zoom")).length, 200);
  z.set("c1", { term: 1.2 });      // touched again: now the newest, so c2 goes next
  z.set("c201", { chat: 1.5 });
  assert.equal(z.get("c1").term, 1.2); assert.equal(z.get("c2").chat, 1);
});

test("store: numeric-looking chat ids keep their order", async () => {
  const { createZoomStore } = await lib();
  const z = createZoomStore(mem());
  for (let i = 300; i > 99; i--) z.set(String(i), { chat: 1.1 });      // 201 ids set from 300 down to 100: id 300 is the oldest
  z.set("5", { chat: 1.1 });
  assert.equal(z.get("300").chat, 1); assert.equal(z.get("5").chat, 1.1);
});

test("store: storage that throws, or none, still holds the level for the session", async () => {
  const { createZoomStore } = await lib();
  for (const st of [null, undefined, { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } }, { getItem: () => null, setItem() { throw new Error("full"); } }, { getItem: () => "{not json", setItem() {} }]) {
    const z = createZoomStore(st);
    assert.deepEqual(z.get("t1"), { chat: 1, term: 1 });
    z.set("t1", { chat: 1.6 }); z.set("t1", { term: 0.6 });
    assert.deepEqual(z.get("t1"), { chat: 1.6, term: 0.6 });
  }
});

test("store: a bad stored value is ignored", async () => {
  const { createZoomStore } = await lib();
  const st = mem(); st.setItem("byx.v2.zoom", JSON.stringify([["t1", 9, "x"], "junk", ["t2", 1.2, 0.8]]));
  const z = createZoomStore(st);
  assert.deepEqual(z.get("t1"), { chat: 2, term: 1 }, "clamped, and text counts as 100%");
  assert.deepEqual(z.get("t2"), { chat: 1.2, term: 0.8 });
});

test("zoomKeyHandler: a zoom key zooms and never reaches the CLI; other keys go to the wrapped handler", async () => {
  const { zoomKeyHandler } = await lib();
  const seen = [], zoomed = []; let prevented = 0;
  const h = zoomKeyHandler((e) => { seen.push(e.key); return true; }, (a) => zoomed.push(a));
  const ev = (o) => K("-", { preventDefault: () => { prevented++; }, ...o });
  assert.equal(h(ev({ ctrlKey: true })), false);
  assert.equal(h(ev({ ctrlKey: true, type: "keypress" })), false);
  assert.equal(h(ev({ ctrlKey: true, type: "keyup" })), false);
  assert.deepEqual(zoomed, ["out"], "zoomed once, on keydown");
  assert.equal(prevented, 1);
  assert.deepEqual(seen, [], "the wrapped handler never saw it");
  assert.equal(h(ev({ key: "x" })), true); assert.deepEqual(seen, ["x"]);
  assert.equal(h(ev({ ctrlKey: true, altKey: true })), true, "AltGr + - is a character for the CLI");
});

test("the Terminal tab at 150%: xterm's font is 20 px, it refits, the server gets one resize; Ctrl 0 brings back 13 px and the old size", async (t) => {
  const dom = require("./helpers/mini-dom.js");
  const restore = dom.install();
  const saved = ["window", "getComputedStyle", "ResizeObserver"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  t.after(() => { restore(); for (const [k, d] of saved) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } });
  document.head = document.createElement("head"); document.querySelector = () => ({});      // xterm.css is "already there"
  const terms = [];
  class Terminal {      // a stand-in for xterm.js: cols and rows follow the font size like a real cell grid, onResize fires only on a change
    constructor(o) { this.opts = { ...o }; this.cols = 0; this.rows = 0; this.ls = []; this.buffer = { active: { type: "normal" } }; terms.push(this); const self = this; this.options = { get fontSize() { return self.opts.fontSize; }, set fontSize(v) { self.opts.fontSize = v; } }; }
    loadAddon(a) { a.term = this; } open() {} focus() {} dispose() {} write() {} reset() {} onData() {} attachCustomKeyEventHandler(f) { this.keys = f; }
    onResize(f) { this.ls.push(f); }
  }
  class FitAddon { fit() { const t = this.term, f = t.opts.fontSize, c = Math.floor(960 / (f * 0.6)), r = Math.floor(480 / (f * 1.2)); if (c === t.cols && r === t.rows) return; t.cols = c; t.rows = r; for (const l of t.ls) l({ cols: c, rows: r }); } }
  globalThis.window = { Terminal, FitAddon: { FitAddon }, matchMedia: () => ({ matches: false }) };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  const sent = [];
  const net = { openSocket: (p, ok) => { ok({ readyState: 1, send: (s) => sent.push(JSON.parse(s)), close() {} }); return () => {}; }, getCsrf: () => "", setCsrf() {} };
  const zoomed = [];
  const { createRawTerm } = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "ui", "termRaw.js")).href);
  const raw = createRawTerm({ net, onZoom: (a) => zoomed.push(a) });
  raw.show("t1"); await new Promise((r) => setTimeout(r, 0));
  const term = terms[0];
  assert.ok(term, "xterm was made"); assert.equal(term.opts.fontSize, 13);
  const base = { cols: term.cols, rows: term.rows }; sent.length = 0;
  raw.setScale(1.5);
  assert.equal(term.opts.fontSize, 20, "round(13 x 1.5)");
  assert.ok(term.cols < base.cols && term.rows < base.rows, "fewer columns and rows");
  assert.deepEqual(sent, [{ type: "resize", cols: term.cols, rows: term.rows }], "one resize, so the CLI redraws to the new width");
  sent.length = 0; raw.setScale(1);
  assert.equal(term.opts.fontSize, 13); assert.deepEqual({ cols: term.cols, rows: term.rows }, base, "back to the old size");
  assert.deepEqual(sent, [{ type: "resize", ...base }]);
  sent.length = 0;
  assert.equal(term.keys({ type: "keydown", key: "-", code: "Minus", ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, preventDefault() {} }), false, "xterm.js does not handle it");
  assert.deepEqual(zoomed, ["out"]); assert.deepEqual(sent, [], "and the CLI gets nothing for it");
  assert.equal(term.keys({ type: "keydown", key: "_", code: "Minus", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false, preventDefault() {} }), true, "Ctrl+_ is xterm.js's to send");
  raw.hide();
  raw.setScale(1.2); raw.show("t2"); await new Promise((r) => setTimeout(r, 0));
  assert.equal(terms[1].opts.fontSize, 16, "a level set before xterm is made is used when it opens (round(13 x 1.2))");
  raw.hide();
});

test("the chat view: one document keydown listener for the zoom keys, the wheel on its own root, no zoom on the dock, and a phone gets 44 px chips", () => {
  const fs = require("fs");
  const src = (f) => fs.readFileSync(path.join(__dirname, "..", "web", "src", f), "utf8").replace(/\r\n/g, "\n");      // a Windows checkout has CRLF
  const tv = src("ui/termView.js");
  assert.doesNotMatch(tv, /el\.addEventListener\("keydown"/, "no per-section key listener: it only heard keys while the focus was inside");
  assert.match(tv, /const zoomKeys = createZoomKeys\(\);/, "one registry for the page, so a split window has a single listener");
  assert.match(tv, /el\.addEventListener\("wheel", [\s\S]*?\{ capture: true, passive: false \}\)/, "the wheel can be prevented, before xterm scrolls");
  assert.match(tv, /const zoomStore = createZoomStore\(\);/, "one store for the page, so split windows share the stored levels");
  const paint = tv.slice(tv.indexOf("function paintZoom()"), tv.indexOf("function doZoom("));
  assert.deepEqual([...paint.matchAll(/([\w.]+)\.style\.zoom =/g)].map((m) => m[1]), ["l", "composer.el"], "only the transcript (log.el) and the composer box");
  assert.doesNotMatch(tv, /dock\.style\.zoom|needsHost\.style\.zoom|queueHost\.style\.zoom/, "not the dock that holds .tneeds-host and .tqueue-host: their height caps stay real");
  assert.match(src("ui/remoteChat.js"), /zoomKey: \([^)]*\) => remoteId\(machineOfCur\(\), id\)/, "a Linked Server chat's zoom is kept under <machine>~<id>");
  const css = src("chat.css"), phone = css.split("@media (max-width: 899px)").slice(1).join("\n");
  assert.match(phone, /\.chd-zoomchip \{[^}]*min-height: 44px; min-width: 44px/);
});

test("store: a local chat and a Linked Server chat with the same number keep separate levels across a reload", async () => {
  const { createZoomStore } = await lib();
  const st = mem(), z = createZoomStore(st);
  z.set("t1", { chat: 1.5 }); z.set("device-a~t1", { chat: 1 });
  assert.equal(createZoomStore(st).get("t1").chat, 1.5); assert.equal(createZoomStore(st).get("device-a~t1").chat, 1);
  z.set("device-a~t1", { chat: 0.8 });
  assert.equal(createZoomStore(st).get("t1").chat, 1.5); assert.equal(createZoomStore(st).get("device-a~t1").chat, 0.8);
  assert.deepEqual(JSON.parse(st.getItem("byx.v2.zoom")).map((r) => r[0]), ["t1", "device-a~t1"]);
});

test("store: a reused chat id does not inherit the old chat's zoom (createdAt); a row saved without a stamp is still read, and gets one at the next change", async () => {
  const { createZoomStore } = await lib();
  const st = mem(), z = createZoomStore(st);
  z.set("t3", { chat: 1.5, term: 1.4 }, 1000);
  assert.deepEqual(z.get("t3", 2000), { chat: 1, term: 1 }, "another chat under the same id");
  assert.deepEqual(z.get("t3", 1000), { chat: 1.5, term: 1.4 });
  assert.deepEqual(createZoomStore(st).get("t3", 1000), { chat: 1.5, term: 1.4 }, "the stamp survives a reload");
  assert.deepEqual(z.get("t3"), { chat: 1.5, term: 1.4 }, "no stamp known (the list not loaded): read as before");
  z.set("t3", { term: 1.2 });
  assert.deepEqual(z.get("t3", 2000), { chat: 1, term: 1 }, "a change without a stamp keeps the one stored");
  z.set("t3", { chat: 1.3 }, 2000);
  assert.deepEqual(z.get("t3", 2000), { chat: 1.3, term: 1 }, "the new chat starts from 100%: nothing of the old one is mixed in");
  assert.deepEqual(JSON.parse(st.getItem("byx.v2.zoom")), [["t3", 1.3, 1, 2000]]);
  st.setItem("byx.v2.zoom", JSON.stringify([["t3", 1.5, 1]]));      // saved before the stamp was added
  assert.equal(z.get("t3", 12345).chat, 1.5);
  z.set("t3", { term: 1.1 }, 12345);
  assert.deepEqual(JSON.parse(st.getItem("byx.v2.zoom")), [["t3", 1.5, 1.1, 12345]]);
  assert.equal(z.get("t3", 99).chat, 1);
});

test("pickZoomTarget: the focus beats the pointer, then the pointer, else no chat", async () => {
  const { pickZoomTarget } = await lib();
  const A = {}, B = {};
  assert.equal(pickZoomTarget(A, B), A);
  assert.equal(pickZoomTarget(null, B), B);
  assert.equal(pickZoomTarget(A, null), A);
  assert.equal(pickZoomTarget(null, null), null);
});

// ---- the chat view itself, on the mini DOM

/** A fresh mini DOM with a page's localStorage (one per test file process: termView.js keeps one store for the page). */
const pageStore = mem();
function page(t) {
  const restore = require("./helpers/mini-dom.js").install();
  const saved = ["window", "localStorage"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  Object.defineProperty(globalThis, "localStorage", { value: pageStore, configurable: true, writable: true });
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  pageStore.setItem("byx.v2.zoom", "[]");      // (removing the key would leave the store on what it holds in memory)
  t.after(() => { restore(); for (const [k, d] of saved) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } });
}
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);
const term = (id, createdAt) => ({ id, name: "Tidy " + id, title: "", status: "idle", cwd: "/home/demo/projects/demo-app", project: "demo-app", account: "", createdAt, lastActiveAt: createdAt });
async function chatView(id, terms, o = {}) {
  const { createTermView } = await imp("ui/termView.js"), { createBus } = await imp("lib/bus.js");
  let st = { route: { id }, v2terms: terms, termsLoaded: true, conn: "open", termAccounts: [], termModes: [] };
  const view = createTermView({ ws: { send: () => true, call: async () => ({ type: "v2_term_ack", ok: true }) }, bus: createBus(), getState: () => st, compact: true, ...o });
  document.body.append(view.el); view.update(st);
  return { view, log: view.el.querySelector(".tpane").children[1], level: () => { const c = view.el.querySelector(".chd-zoomchip"); return c ? c.textContent : "100%"; }, set: (patch) => { st = { ...st, ...patch }; view.update(st); } };
}
/** A key press where the focus is. Returns the event, to see whether the page may still zoom. */
function press(key, o = {}) {
  const e = require("./helpers/mini-dom.js").makeEvent("keydown", { key, code: "", ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, ...o });
  document.activeElement.dispatchEvent(e);
  return e;
}
const over = (node) => { const e = require("./helpers/mini-dom.js").makeEvent("pointerover"); (node || document.body).dispatchEvent(e); };

test("zoom keys in a split: one document listener for every view; the focus beats the pointer; with neither the browser keeps the key", async (t) => {
  page(t);
  const terms = [term("t1", 10), term("t2", 20)];
  const a = await chatView("t1", terms);
  const count = () => (document._ls.keydown || []).length, one = count();
  const b = await chatView("t2", terms), c = await chatView("t1", terms);
  assert.equal(count(), one, "no more keydown listeners with more views");
  c.view.el.remove();      // a released split window
  over(null); let e = press("=");
  assert.equal(e.defaultPrevented, false, "neither focus nor pointer in a chat: the browser zooms the page"); assert.deepEqual([a.level(), b.level()], ["100%", "100%"]);
  over(b.log); e = press("=");
  assert.equal(e.defaultPrevented, true); assert.deepEqual([a.level(), b.level()], ["100%", "110%"], "no focus, the pointer over B: B only");
  a.view.el.focus(); e = press("-");
  assert.equal(e.defaultPrevented, true); assert.deepEqual([a.level(), b.level()], ["90%", "110%"], "focus in A beats the pointer over B");
  assert.equal(press("_", { shiftKey: true }).defaultPrevented, false, "Ctrl+_ is not a zoom key");
  b.view.el.hidden = true; document.activeElement.blur(); over(b.log);
  assert.equal(press("=").defaultPrevented, false, "a chat that is not on screen takes no keys");
});

test("paintZoom zooms the transcript and the composer box; nothing around the question card or the queued follow-ups is zoomed", async (t) => {
  page(t);
  const a = await chatView("t1", [term("t1", 10)]);
  a.view.el.focus(); for (let i = 0; i < 10; i++) press("=");
  assert.equal(a.level(), "200%");
  assert.equal(a.log.style.zoom, "2"); assert.equal(a.view.composer.el.style.zoom, "2");
  for (const sel of [".tneeds-host", ".tqueue-host"]) for (let n = a.view.el.querySelector(sel); n; n = n.parentNode) assert.ok(!n.style || !n.style.zoom, sel + " is inside nothing zoomed");
});

test("a chat that reuses an old number opens at 100%, also when its list arrives after the page shows it", async (t) => {
  page(t);
  const a = await chatView("t3", [term("t3", 1000)]);
  a.view.el.focus(); for (let i = 0; i < 5; i++) press("=");
  assert.equal(a.level(), "150%");
  a.view.hide(); a.set({ v2terms: [term("t3", 1000)] }); assert.equal(a.level(), "150%", "the same chat keeps it");
  a.view.hide(); a.set({ v2terms: [term("t3", 2000)] }); assert.equal(a.level(), "100%", "a new t3");
  assert.equal(a.log.style.zoom, "");
  a.view.hide(); a.set({ v2terms: [], termsLoaded: false });      // a reload: the route is known before the list
  a.set({ v2terms: [term("t3", 3000)], termsLoaded: true }); assert.equal(a.level(), "100%", "the stamp arrives late: the old levels are dropped then");
});

test("a Linked Server chat is stored under <machine>~<id>, with its createdAt from that Server's list", async (t) => {
  page(t);
  const { createRemoteChat } = await imp("ui/remoteChat.js");
  const local = await chatView("t1", [term("t1", 10)]);
  local.view.el.focus(); for (let i = 0; i < 5; i++) press("=");
  let terms = [term("t1", 777)];
  const sess = { id: "s1", name: "device-a", origin: "https://device-a.example.ts.net", open: () => true, ws: { send: () => true, call: async () => ({ type: "v2_term_ack", ok: true }) }, on: () => () => {}, terms: () => terms, accounts: () => [], modes: () => [], access: () => "full",
    net: { remote: true, getJson: async () => null, openSocket: () => () => {}, mediaSrc() {}, getCsrf: () => "", setCsrf() {} } };
  const st = { route: { id: "device-a~t1" }, machines: [{ id: "device-a", name: "device-a", status: "connected", lastSeen: 1, chats: [{ id: "device-a~t1", term: "t1", name: "Tidy", status: "idle", cwd: "", project: "" }] }], projects: [] };
  const rc = createRemoteChat({ getState: () => st, sessionOf: () => sess, compact: true });
  document.body.append(rc.el); rc.update(st);
  const remote = rc.el.querySelector(".tchat"), level = () => { const c = remote.querySelector(".chd-zoomchip"); return c ? c.textContent : "100%"; };
  assert.equal(level(), "100%", "the local t1's 150% is not this chat's");
  remote.focus(); press("-");
  assert.deepEqual(JSON.parse(pageStore.getItem("byx.v2.zoom")), [["t1", 1.5, 1, 10], ["device-a~t1", 0.9, 1, 777]]);
  rc.hide(); terms = [term("t1", 888)]; rc.update(st);
  assert.equal(level(), "100%", "that Server's t1 is a new chat now");
});
