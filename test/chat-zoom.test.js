// Per-chat zoom (web/src/lib/chatZoom.js): the levels, the keys and the wheel, and the per-chat store kept in this browser.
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

test("zoomKey: Ctrl or Cmd with + = - _ 0 and the numpad; AltGr and plain keys are not zoom", async () => {
  const { zoomKey } = await lib();
  const c = { ctrlKey: true }, m = { metaKey: true };
  assert.equal(zoomKey(K("=", c)), "in");
  assert.equal(zoomKey(K("+", { ctrlKey: true, shiftKey: true })), "in");
  assert.equal(zoomKey(K("-", c)), "out");
  assert.equal(zoomKey(K("_", { ctrlKey: true, shiftKey: true })), "out");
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
  z.set("t1", "chat", 1.3); z.set("t1", "term", 0.8); z.set("t2", "chat", 1.5);
  assert.deepEqual(z.get("t1"), { chat: 1.3, term: 0.8 });
  assert.deepEqual(z.get("t2"), { chat: 1.5, term: 1 });
  assert.deepEqual(z.get("t3"), { chat: 1, term: 1 }, "a new chat opens at 100%");
  assert.ok(st.m.has("byx.v2.zoom"));
  assert.deepEqual(createZoomStore(st).get("t1"), { chat: 1.3, term: 0.8 }, "kept across a reload");
  z.set("t1", "chat", 1.04);
  assert.equal(z.get("t1").chat, 1, "off-grid values snap");
});

test("store: a level of 1 is deleted, not stored", async () => {
  const { createZoomStore } = await lib();
  const st = mem(), z = createZoomStore(st);
  z.set("t1", "chat", 1.2); z.set("t1", "term", 1.4);
  z.set("t1", "chat", 1);
  assert.deepEqual(z.get("t1"), { chat: 1, term: 1.4 });
  assert.doesNotMatch(st.getItem("byx.v2.zoom"), /1\.2/);
  z.set("t1", "term", 1);
  assert.equal(JSON.parse(st.getItem("byx.v2.zoom")).length, 0, "the chat's entry is gone once both are 100%");
});

test("store: only the newest 200 chats are kept", async () => {
  const { createZoomStore } = await lib();
  const st = mem(), z = createZoomStore(st);
  for (let i = 0; i < 201; i++) z.set("c" + i, "chat", 1.5);
  assert.deepEqual(z.get("c0"), { chat: 1, term: 1 }, "the oldest is dropped");
  assert.equal(z.get("c1").chat, 1.5); assert.equal(z.get("c200").chat, 1.5);
  assert.equal(JSON.parse(st.getItem("byx.v2.zoom")).length, 200);
  z.set("c1", "term", 1.2);      // touched again: now the newest, so c2 goes next
  z.set("c201", "chat", 1.5);
  assert.equal(z.get("c1").term, 1.2); assert.equal(z.get("c2").chat, 1);
});

test("store: numeric-looking chat ids keep their order", async () => {
  const { createZoomStore } = await lib();
  const z = createZoomStore(mem());
  for (let i = 300; i > 99; i--) z.set(String(i), "chat", 1.1);      // 201 ids set from 300 down to 100: id 300 is the oldest
  z.set("5", "chat", 1.1);
  assert.equal(z.get("300").chat, 1); assert.equal(z.get("5").chat, 1.1);
});

test("store: storage that throws, or none, still holds the level for the session", async () => {
  const { createZoomStore } = await lib();
  for (const st of [null, undefined, { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } }, { getItem: () => null, setItem() { throw new Error("full"); } }, { getItem: () => "{not json", setItem() {} }]) {
    const z = createZoomStore(st);
    assert.deepEqual(z.get("t1"), { chat: 1, term: 1 });
    z.set("t1", "chat", 1.6); z.set("t1", "term", 0.6);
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
  assert.deepEqual(zoomed, ["out"]); assert.deepEqual(sent, [], "and the CLI gets no Ctrl+_");
  raw.hide();
  raw.setScale(1.2); raw.show("t2"); await new Promise((r) => setTimeout(r, 0));
  assert.equal(terms[1].opts.fontSize, 16, "a level set before xterm is made is used when it opens (round(13 x 1.2))");
  raw.hide();
});

test("the chat view: zoom listens in the capture phase on its own root, zooms only the transcript and composer, and a phone gets 44 px chips", () => {
  const fs = require("fs");
  const src = (f) => fs.readFileSync(path.join(__dirname, "..", "web", "src", f), "utf8").replace(/\r\n/g, "\n");      // a Windows checkout has CRLF
  const tv = src("ui/termView.js");
  assert.match(tv, /el\.addEventListener\("keydown", \(e\) => \{\n\s*const a = zoomKey\(e\); if \(!a \|\| !curId\) return;\n\s*e\.preventDefault\(\); e\.stopPropagation\(\);/, "keys: this view only, prevented so the page and Byx Desktop's guard leave them");
  assert.match(tv, /el\.addEventListener\("wheel", [\s\S]*?\{ capture: true, passive: false \}\)/, "the wheel can be prevented, before xterm scrolls");
  assert.match(tv, /const zoomStore = createZoomStore\(\);/, "one store for the page, so split windows share the stored levels");
  const zoomed = [...tv.matchAll(/([\w.]+)\.style\.zoom =/g)].map((m) => m[1]);
  assert.deepEqual(zoomed, ["l", "dock"], "only the transcript (log.el) and the composer dock: not the header, banners or tabs");
  assert.match(tv, /zoom = zoomStore\.get\(id\); paintZoom\(\); raw\.setScale\(zoom\.term\);/, "a chat opens at its own levels");
  const css = src("chat.css"), phone = css.split("@media (max-width: 899px)").slice(1).join("\n");
  assert.match(phone, /\.chd-zoomchip \{[^}]*min-height: 44px; min-width: 44px/);
});
