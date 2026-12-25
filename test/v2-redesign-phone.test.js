"use strict";
// R13 (spec 6.14): the phone. The 12 terminal keys (the pure table in lib/termKeys.js: labels, bytes, aria-labels, order of the 6 x 2 grid), one write per
// tap with the focus kept where it was, the mini composer that types into the terminal, the Chat | Terminal strip under the header, and the CSS that makes
// keys and tabs 44 px on a phone. The phone screens carry no private-only trace without the capability (spec 4).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const src = (f) => fs.readFileSync(path.join(ROOT, "web", "src", f), "utf8").replace(/\r\n/g, "\n");   // a Windows checkout has CRLF
const phoneBlocks = (css) => css.split("@media (max-width: 899px)").slice(1).join("\n");

test("the 12 terminal keys: labels, bytes and aria-labels in the grid's reading order", async () => {
  const { TERM_KEYS } = await imp("lib/termKeys.js");
  assert.deepEqual(TERM_KEYS.map((k) => [k.label, k.seq, k.aria]), [
    ["Esc", "\x1b", "Escape"], ["Tab", "\t", "Tab"], ["⇧Tab", "\x1b[Z", "Shift Tab"], ["Ctrl C", "\x03", "Control C"], ["1", "1", "1"], ["2", "2", "2"],
    ["←", "\x1b[D", "Left arrow"], ["↑", "\x1b[A", "Up arrow"], ["↓", "\x1b[B", "Down arrow"], ["→", "\x1b[C", "Right arrow"], ["3", "3", "3"], ["⏎", "\r", "Enter"],
  ]);
  assert.ok(Object.isFrozen(TERM_KEYS) && TERM_KEYS.every((k) => Object.isFrozen(k)), "a pure, frozen table");
  assert.equal(new Set(TERM_KEYS.map((k) => k.aria)).size, 12, "every key has its own name");
});

test("keyTap: a tap (pointerdown, mousedown, click) writes once and keeps the focus; Enter or Space on a key is one click", async () => {
  const { keyTap } = await imp("lib/termKeys.js");
  const sent = []; let kept = 0, prevented = 0;
  const on = keyTap("\x1b[A", (d) => sent.push(d), () => kept++);
  const ev = () => ({ preventDefault: () => { prevented++; } });
  on.onPointerdown(ev()); on.onMousedown(ev()); on.onClick(ev());
  assert.deepEqual(sent, ["\x1b[A"], "one write per tap");
  assert.equal(prevented, 2, "the presses keep the focus where it is (no keyboard pop-up from the tap)");
  assert.equal(kept, 1, "the focus goes back to the terminal after the key");
  on.onClick(ev()); assert.deepEqual(sent, ["\x1b[A", "\x1b[A"], "a second tap is a second write");
});

test("miniWrites: the mini composer types its text, then Enter as its own write; empty is just Enter", async () => {
  const { miniWrites, NEWLINE_SEQ } = await imp("lib/termKeys.js");
  assert.deepEqual(miniWrites("yes"), ["yes", "\r"]);
  assert.deepEqual(miniWrites(""), ["\r"]); assert.deepEqual(miniWrites(null), ["\r"]);
  assert.deepEqual(miniWrites("a\nb"), ["a" + NEWLINE_SEQ + "b", "\r"], "a pasted newline is a newline in Claude Code, not a submit");
});

test("the Terminal tab draws the 12 keys with aria-labels and the mini composer; a key writes once to the terminal socket", async (t) => {
  const restore = dom.install(); t.after(restore);
  const { createRawTerm } = await imp("ui/termRaw.js");
  const raw = createRawTerm();
  document.body.append(raw.el);
  const group = raw.el.querySelector(".pkeys");
  assert.ok(group); assert.equal(group.getAttribute("role"), "group"); assert.equal(group.getAttribute("aria-label"), "Terminal keys");
  const keys = group.querySelectorAll("button");
  assert.equal(keys.length, 12);
  assert.deepEqual(keys.map((b) => b.getAttribute("aria-label")), ["Escape", "Tab", "Shift Tab", "Control C", "1", "2", "Left arrow", "Up arrow", "Down arrow", "Right arrow", "3", "Enter"]);
  assert.deepEqual(keys.map((b) => b.textContent), ["Esc", "Tab", "⇧Tab", "Ctrl C", "1", "2", "←", "↑", "↓", "→", "3", "⏎"]);
  assert.ok(keys.every((b) => b.getAttribute("type") === "button"));
  const inp = raw.el.querySelector(".raw-mini-in");
  assert.ok(inp, "the mini composer"); assert.equal(inp.getAttribute("aria-label"), "Type into the terminal"); assert.equal(inp.getAttribute("placeholder"), "Type into the terminal");
  assert.ok(raw.el.querySelector(".raw-mini button[type=submit]"), "with a send button");
  const tr = src("ui/termRaw.js");
  assert.match(tr, /keyTap\(k\.seq, \(d\) => send\(\{ type: "in", data: d \}\)/, "each key writes its bytes to the terminal socket through keyTap (one write per tap)");
  assert.doesNotMatch(tr, /const KEYS = /, "the old 6-key row is gone: the table lives in lib/termKeys.js");
});

test("CSS: keys and the Chat | Terminal tabs are 44 px on a phone; the keys are a 6 x 2 grid; the mini input does not zoom iOS", () => {
  const ph = phoneBlocks(src("chat.css"));
  assert.match(ph, /\.pkeys \{[^}]*grid-template-columns: repeat\(6, minmax\(0, 1fr\)\)/);
  assert.match(ph, /\.pkeys button \{[^}]*min-height: 44px/);
  assert.match(ph, /\.tchat \.chat-head\.chd-phone \.seg button \{[^}]*min-width: 44px[^}]*min-height: 44px/, "the switch sits in the header row: 44 x 44 px segments");
  // 600 to 899 px: the switch is the strip under the header row, two equal 44 px segments (spec 6.14)
  assert.match(ph, /\.tchat \.ctabs \.seg \{[^}]*display: grid;[^}]*grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\)/, "the strip: two equal segments");
  assert.match(ph, /\.tchat \.ctabs \.seg button \{[^}]*min-height: 44px/, "the strip's segments are 44 px tall");
  assert.match(ph, /\.tchat \.chat-head\.chd-phone \.seg \.seg-t \{[^}]*clip-path: inset\(50%\)/, "under 600 px the words are kept for screen readers and the icons show");
  assert.match(ph, /\.raw-mini-in \{[^}]*height: 44px[^}]*font: 16px/);
  assert.doesNotMatch(src("chat.css"), /#[0-9a-fA-F]{3,8}\b/, "colours come from tokens.css only");
});

test("CSS: on iOS no field is under 16 px (Safari zooms into a smaller one); banners keep to 45% of the chat and the waiting first message to three lines", () => {
  const shell = src("shell.css"), chat = src("chat.css"), ios = shell.slice(shell.indexOf("@supports (-webkit-touch-callout: none)"));
  const block = ios.slice(0, ios.indexOf("\n}\n"));
  assert.match(block, /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\):not\(\[type="range"\]\), textarea, select \{ font-size: 16px !important; \}/);
  assert.equal(shell.split("font-size: 16px !important").length, 2, "only inside the iOS block");
  assert.match(chat, /\n\.tbanners \{ max-height: 45%; overflow-y: auto;/);
  assert.match(chat, /\n\.tbanner--first \.bt span \{ display: block; max-height: 4\.35em; overflow-y: auto;/);
});

test("the phone's chat and terminal screens show no private-only trace without the capability (spec 4)", async (t) => {
  const restore = dom.install(); t.after(restore);
  const { createRawTerm } = await imp("ui/termRaw.js");
  const raw = createRawTerm();
  const txt = gate.visibleText(raw.el) + " " + raw.el.querySelectorAll("[aria-label]").map((e) => e.getAttribute("aria-label")).join(" ");
  assert.doesNotMatch(txt, /workflow|tasks?\b|\/btw|move (this chat )?to (another )?account|5h|7d|usage/i);
});

test("the phone header (under 600 px): Open another chat (phone tabs) is in its ... menu, not a + in the row; the Linked Server header keeps its 44 px +", () => {
  const th = src("ui/termHead.js");
  const narrow = th.slice(th.indexOf("} else if (phone) {"), th.indexOf("} else if (v.narrow.matches) {"));
  assert.ok(th.indexOf("} else if (phone) {") > 0 && narrow.length > 0, "the phone branch comes before the 600-899 px one");
  assert.match(narrow, /\.\.\.\(onSplit \? \[\{ label: "Open another chat", value: "add" \}\] : \[\]\)/, "in the ... menu, only when onSplit is set");
  assert.match(narrow, /it\.value === "add" \? onSplit\(at, v\.id\(\)\)/, "calls onSplit with the chat's id");
  assert.doesNotMatch(narrow, /hd-add/, "no + in the row (it squeezed the title beside Stop)");
  assert.ok(narrow.indexOf("stopBtn, tabs, moreBtn") > 0, "the row: Stop, the Chat | Terminal switch and the ... menu");
  assert.match(narrow, /value: "panel"[^\n]*\}\],\n[^\n]*onTogglePanel\(\)/, "the ... menu opens the details panel");
  const comp = src("components.css"), block = comp.slice(comp.indexOf("@media (max-width: 899px)"));
  assert.match(block, /\.btn, \.iconbtn, [^{]*\{ min-height: 44px; \}/); assert.match(block, /\.iconbtn \{ min-width: 44px; \}/, ".iconbtn is 44 x 44 on touch screens");
  assert.match(src("ui/remoteChat.js"), /class: "iconbtn hd-add", type: "button", "aria-label": "Open another chat", title: "Open another chat"[^\n]*icon\("plus", 18\)/, "the Linked Server chat header has the same button for a phone");
});
