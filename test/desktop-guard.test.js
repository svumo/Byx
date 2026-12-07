// Byx Desktop's guards (web/src/lib/desktopGuard.js): no WebView right-click menu outside text boxes and the terminal, no browser keys,
// and the app's and the terminal's own keys untouched.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom");
const web = (f) => path.join(__dirname, "..", "web", "src", f);
const lib = () => import(pathToFileURL(web("lib/desktopGuard.js")).href);
const K = (key, m = {}) => ({ key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...m });

test("browser keys: print, reload, back and forward, find, save, view source, zoom and devtools are the WebView's; typing and app keys are not", async () => {
  const { isBrowserKey } = await lib();
  const ctrl = { ctrlKey: true };
  for (const [k, m] of [["p", ctrl], ["P", { ctrlKey: true, shiftKey: true }], ["r", ctrl], ["R", { ctrlKey: true, shiftKey: true }], ["F5", {}], ["F5", ctrl], ["F5", { shiftKey: true }],
    ["ArrowLeft", { altKey: true }], ["ArrowRight", { altKey: true }], ["Home", { altKey: true }], ["BrowserBack", {}], ["BrowserForward", {}], ["BrowserRefresh", {}],
    ["f", ctrl], ["g", ctrl], ["F3", {}], ["F7", {}], ["s", ctrl], ["u", ctrl], ["o", ctrl], ["n", ctrl], ["j", ctrl], ["h", ctrl],
    ["+", ctrl], ["=", ctrl], ["-", ctrl], ["0", ctrl], ["F12", {}], ["I", { ctrlKey: true, shiftKey: true }], ["J", { ctrlKey: true, shiftKey: true }], ["C", { ctrlKey: true, shiftKey: true }]])
    assert.equal(isBrowserKey(K(k, m)), true, JSON.stringify([k, m]));
  for (const [k, m] of [["c", ctrl], ["v", ctrl], ["x", ctrl], ["a", ctrl], ["z", ctrl], ["y", ctrl], ["V", { ctrlKey: true, shiftKey: true }], ["k", ctrl], ["\\", ctrl],
    ["Enter", {}], ["Enter", { shiftKey: true }], ["Escape", {}], ["ArrowLeft", {}], ["ArrowLeft", ctrl], ["ArrowLeft", { ctrlKey: true, shiftKey: true }], ["Tab", {}], ["r", {}], ["p", {}],
    ["F1", {}], ["F2", {}], ["r", { ctrlKey: true, altKey: true }], ["e", { ctrlKey: true, altKey: true }], ["p", { altKey: true }]])
    assert.equal(isBrowserKey(K(k, m)), false, JSON.stringify([k, m]));
  assert.equal(isBrowserKey(K("F12"), { devtools: true }), false, "a debug build keeps devtools");
  assert.equal(isBrowserKey(K("I", { ctrlKey: true, shiftKey: true }), { devtools: true }), false);
  assert.equal(isBrowserKey(K("r", { ctrlKey: true }), { devtools: true }), true, "reload stays off in a debug build");
  assert.equal(isBrowserKey(null), false);
  assert.equal(isBrowserKey({}), false);
});

test("right-click: the edit menu stays in text boxes and the terminal, nowhere else", async () => {
  const { keepsEditMenu } = await lib();
  const restore = dom.install();
  try {
    const d = document, mk = (tag, attrs = {}, ...kids) => { const e = d.createElement(tag); for (const [a, v] of Object.entries(attrs)) e.setAttribute(a, v); e.append(...kids); return e; };
    for (const t of [undefined, "text", "search", "url", "email", "password", "number", "TEXT"]) assert.equal(keepsEditMenu(mk("input", t ? { type: t } : {})), true, String(t));
    for (const t of ["checkbox", "radio", "button", "range", "color", "file"]) assert.equal(keepsEditMenu(mk("input", { type: t })), false, t);
    assert.equal(keepsEditMenu(mk("textarea")), true);
    const inEditable = mk("span"); mk("div", { contenteditable: "true" }, inEditable);
    assert.equal(keepsEditMenu(inEditable), true, "inside a contenteditable");
    const cell = mk("canvas"); mk("div", { class: "raw-screen" }, mk("div", { class: "terminal xterm" }, mk("div", { class: "xterm-screen" }, cell)));
    assert.equal(keepsEditMenu(cell), true, "inside xterm.js: its own right-click paste");
    for (const el of [mk("div"), mk("button"), mk("a", { href: "#" }), mk("span", { class: "msg" }), mk("svg")]) assert.equal(keepsEditMenu(el), false, el.tagName);
    const inBtn = mk("span"); mk("button", {}, inBtn); assert.equal(keepsEditMenu(inBtn), false);
    assert.equal(keepsEditMenu(null), false);
    assert.equal(keepsEditMenu(d), false);
  } finally { restore(); }
});

test("installed guards: prevent only what nobody took, never stop it, and come off again", async () => {
  const { installDesktopGuard } = await lib();
  const restore = dom.install();
  try {
    const d = document, ls = {};
    const win = { addEventListener: (t, f) => { (ls[t] = ls[t] || []).push(f); }, removeEventListener: (t, f) => { ls[t] = (ls[t] || []).filter((x) => x !== f); } };
    const fire = (type, init) => { const e = dom.makeEvent(type, init); for (const f of (ls[type] || []).slice()) f(e); return e; };
    const off = installDesktopGuard(win);
    const div = d.createElement("div"), ta = d.createElement("textarea");
    assert.equal(fire("contextmenu", { target: div }).defaultPrevented, true, "no WebView menu on the page");
    assert.equal(fire("contextmenu", { target: ta }).defaultPrevented, false, "the edit menu in a text box");
    const p = fire("keydown", K("p", { ctrlKey: true }));
    assert.equal(p.defaultPrevented, true, "Ctrl+P prints nothing"); assert.equal(p._stop, false, "and still reaches the page");
    assert.equal(fire("keydown", K("F12")).defaultPrevented, true, "no devtools in a release build");
    assert.equal(fire("keydown", K("c", { ctrlKey: true })).defaultPrevented, false, "copy is the WebView's to do");
    assert.equal(fire("keydown", K("v", { ctrlKey: true })).defaultPrevented, false, "paste too");
    let calls = 0;
    const taken = dom.makeEvent("keydown", { ...K("r", { ctrlKey: true }), preventDefault() { calls++; this.defaultPrevented = true; } });
    taken.defaultPrevented = true; for (const f of ls.keydown) f(taken);
    assert.equal(calls, 0, "a key xterm.js or the app took already is left alone");
    for (const k of ["=", "+", "-", "0"]) {      // chat zoom (lib/chatZoom.js) takes Ctrl +, -, 0 inside a chat and prevents them: the guard must leave those alone, so Desktop zooms the chat and still blocks page zoom elsewhere
      let n = 0;
      const zoomed = dom.makeEvent("keydown", { ...K(k, { ctrlKey: true }), preventDefault() { n++; this.defaultPrevented = true; } });
      zoomed.defaultPrevented = true; for (const f of ls.keydown) f(zoomed);
      assert.equal(n, 0, "Ctrl+" + k + " that chat zoom already prevented is not touched");
      assert.equal(fire("keydown", K(k, { ctrlKey: true })).defaultPrevented, true, "Ctrl+" + k + " outside a chat is still blocked");
    }
    assert.equal(fire("mouseup", { button: 3 }).defaultPrevented, true, "the mouse's back button");
    assert.equal(fire("mouseup", { button: 4 }).defaultPrevented, true, "the mouse's forward button");
    assert.equal(fire("mouseup", { button: 0 }).defaultPrevented, false);
    assert.equal(fire("mouseup", { button: 2 }).defaultPrevented, false);
    off();
    assert.ok(Object.values(ls).every((a) => a.length === 0), "all listeners removed");
    const on = installDesktopGuard(win, { devtools: true });
    assert.equal(fire("keydown", K("F12")).defaultPrevented, false, "a debug build keeps F12");
    assert.equal(fire("keydown", K("F5")).defaultPrevented, true);
    on();
  } finally { restore(); }
});

test("wiring: only inside the desktop shell, after the title bar; in the bubble phase (xterm.js skips a prevented key); a debug build of the shell says so", () => {
  const main = fs.readFileSync(web("main.js"), "utf8"), g = fs.readFileSync(web("lib/desktopGuard.js"), "utf8");
  assert.match(main, /if \(hasShell\(\)\) installDesktopGuard\(window, \{ devtools: \/\*\* @type \{any\} \*\/ \(window\)\.__BYX_DEVTOOLS__ === true \}\);/);
  assert.ok(main.indexOf("installDesktopGuard(window") > main.indexOf("createTitleBar().el"));
  for (const t of ["contextmenu", "keydown", "mouseup"]) assert.match(g, new RegExp('win\\.addEventListener\\("' + t + '", [a-z]+\\);'), t + ": bubble phase, no capture");
  assert.doesNotMatch(g, /stopPropagation|stopImmediatePropagation/, "nothing is kept from the page");
  const rs = fs.readFileSync(path.join(__dirname, "..", "desktop", "src-tauri", "src", "main.rs"), "utf8");
  assert.match(rs, /\.initialization_script\(if cfg!\(debug_assertions\) \{ "window\.__BYX_DEVTOOLS__=true;" \} else \{ "" \}\)/);
});
