// Key mapping of the raw terminal (web/src/lib/termKeys.js): Shift/Ctrl/Alt+Enter send ESC CR (a newline in Claude Code), not xterm.js's plain CR.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "termKeys.js")).href);
const key = (o) => ({ type: "keydown", key: "Enter", shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, ...o });

test("keySeq: Enter with Shift, Ctrl or Alt is ESC CR; plain Enter is left to xterm.js", async () => {
  const { keySeq, NEWLINE_SEQ } = await lib();
  assert.equal(NEWLINE_SEQ, "\x1b\r");
  assert.equal(keySeq(key({})), null, "plain Enter still submits (xterm.js sends CR)");
  assert.equal(keySeq(key({ shiftKey: true })), "\x1b\r");
  assert.equal(keySeq(key({ ctrlKey: true })), "\x1b\r");
  assert.equal(keySeq(key({ altKey: true })), "\x1b\r", "the same bytes xterm.js already sends for Alt+Enter");
  assert.equal(keySeq(key({ shiftKey: true, ctrlKey: true })), "\x1b\r");
});

test("keySeq: Meta+Enter, an IME composing, other keys and no event are left alone", async () => {
  const { keySeq } = await lib();
  assert.equal(keySeq(key({ metaKey: true, shiftKey: true })), null);
  assert.equal(keySeq(key({ shiftKey: true, isComposing: true })), null, "Enter that ends an IME composition is not a newline");
  assert.equal(keySeq(key({ shiftKey: true, keyCode: 229 })), null, "Safari commits an IME composition with keyCode 229 and isComposing false");
  assert.equal(keySeq(key({ key: "a", shiftKey: true })), null);
  assert.equal(keySeq(key({ key: "Tab", shiftKey: true })), null);
  assert.equal(keySeq(null), null);
});

test("TERM_KEYS (spec 6.14): the 12 terminal keys and their bytes, in the 6 x 2 grid's order", async () => {
  const { TERM_KEYS } = await lib();
  assert.deepStrictEqual(TERM_KEYS.map((k) => k.seq), ["\x1b", "\t", "\x1b[Z", "\x03", "1", "2", "\x1b[D", "\x1b[A", "\x1b[B", "\x1b[C", "3", "\r"]);
  assert.deepStrictEqual(TERM_KEYS.map((k) => k.label), ["Esc", "Tab", "⇧Tab", "Ctrl C", "1", "2", "←", "↑", "↓", "→", "3", "⏎"]);
});

test("the Terminal tab's handler (zoomKeyHandler over keyHandler): Ctrl+- zooms and sends nothing; Shift+Enter still sends a newline", async () => {
  const { keyHandler, NEWLINE_SEQ } = await lib();
  const { zoomKeyHandler } = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "chatZoom.js")).href);
  const sent = [], zoomed = []; let prevented = 0;
  const h = zoomKeyHandler(keyHandler((d) => sent.push(d)), (a) => zoomed.push(a));
  const ev = (o) => key({ code: "", preventDefault: () => { prevented++; }, ...o });
  assert.equal(h(ev({ key: "-", ctrlKey: true })), false, "xterm.js must send nothing for it");
  assert.equal(h(ev({ key: "=", ctrlKey: true })), false);
  assert.equal(h(ev({ key: "0", ctrlKey: true })), false);
  assert.deepStrictEqual(sent, [], "the CLI got nothing");
  assert.deepStrictEqual(zoomed, ["out", "in", "reset"]);
  assert.equal(h(ev({ shiftKey: true })), false);
  assert.deepStrictEqual(sent, [NEWLINE_SEQ], "Shift+Enter is still a newline");
  assert.equal(h(ev({ key: "x" })), true, "other keys go to xterm.js");
  assert.equal(h(ev({ key: "_", code: "Minus", ctrlKey: true, shiftKey: true })), true, "Ctrl+_ (undo in a shell) goes to xterm.js, which sends it");
  assert.equal(h(ev({ key: "-", ctrlKey: true, altKey: true })), true, "AltGr + - is a character, not zoom");
  assert.deepStrictEqual(zoomed, ["out", "in", "reset"]);
});

test("keyHandler: sends once on keydown, blocks xterm.js on keydown, keypress and keyup, passes other keys", async () => {
  const { keyHandler } = await lib();
  const sent = []; let prevented = 0;
  const h = keyHandler((d) => sent.push(d));
  const ev = (o) => key({ preventDefault: () => { prevented++; }, ...o });
  assert.equal(h(ev({ shiftKey: true })), false, "keydown: xterm.js must not send its own CR");
  assert.equal(h(ev({ type: "keypress", shiftKey: true })), false);
  assert.equal(h(ev({ type: "keyup", shiftKey: true })), false);
  assert.deepStrictEqual(sent, ["\x1b\r"], "sent once, on keydown");
  assert.equal(prevented, 1, "keydown's default is prevented (no input event from the textarea)");
  assert.equal(h(ev({})), true, "plain Enter goes to xterm.js");
  assert.equal(h(ev({ key: "x" })), true);
  assert.deepStrictEqual(sent, ["\x1b\r"]);
});
