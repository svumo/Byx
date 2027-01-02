// A space's colour in a REAL headless Chrome or Edge, with real mouse and key events (skipped when no browser is installed, or the console is not built). It serves the built
// public/v2 with the fake server (test/fixtures/v2-term/fake-server.js) and answers /api/v2/settings from the repo's real settings store (v2/settings.js, in a temp file), so a colour is
// saved, validated and read back as it is for a person. test/v2-redesign-sidebar.test.js drives the same menu in the mini DOM; test/v2-space-colours.test.js checks the CSS maths.
// The same file runs in the Windows, macOS and Linux lanes: nothing here depends on the system, only on a browser.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), cp = require("child_process"), os = require("os"), net = require("net");
const { findBrowser } = require("../v2/livebrowser");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");
const { removeProfile } = require("./helpers/remove-profile");
const { connect } = require("../v2/cdp");
const { createSettings } = require("../v2/settings");

const ROOT = path.join(__dirname, "..");
const CHROME = findBrowser(), BUILT = fs.existsSync(path.join(ROOT, "public", "v2", "index.html"));
const SKIP = !CHROME ? "no Chrome or Edge here" : !BUILT ? "the console is not built (npm run web:build)" : false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Poll read() until ok(value) holds (up to ms, default 5 s) and return the last value either way: a slow machine saves settings and repaints later, so no fixed sleep stands in for that. */
const settle = async (read, ok = (v) => v, ms = 5000) => { const end = Date.now() + ms; let v; for (;;) { v = await read(); if (ok(v) || Date.now() >= end) return v; await sleep(100); } };
/** Like settle, but fails the test when the value never matches. */
const until = async (read, ok, msg, ms = 5000) => { const v = await settle(read, ok, ms); assert.ok(ok(v), msg + " (not true after " + ms + " ms; last: " + JSON.stringify(v) + ")"); return v; };
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const NAMED = { Teal: "#46d6c8", Green: "#2bd373", Blue: "#5b8def", Violet: "#9b7bf5", Pink: "#e879c8", Red: "#ef5b5b", Orange: "#f59e3b", Yellow: "#e8c547", Slate: "#8a96ad" };

// in the page: finders and the colour maths (WCAG contrast of the icon's stroke on what is really behind it)
const LIB = "window.__h = {" +
  "row: (n) => [...document.querySelectorAll('.ph--space')].find((r) => r.querySelector('.ph-t').textContent === n)," +
  "c: (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: r.width, h: r.height, l: r.left, t: r.top, r: r.right, b: r.bottom }; }," +
  "menu: () => { const m = document.querySelector('.menu'); if (!m) return null; const r = m.getBoundingClientRect(); return { title: (m.querySelector('.menu-title') || {}).textContent || null, items: [...m.querySelectorAll('button')].map((b) => ({ l: b.querySelector('.menu-l').textContent, hint: (b.querySelector('small') || {}).textContent || '', sel: b.getAttribute('aria-selected') })), cut: [...m.querySelectorAll('small, .menu-l')].filter((s) => s.scrollWidth > s.clientWidth).map((s) => s.textContent), rect: { l: r.left, t: r.top, r: r.right, b: r.bottom } }; }," +
  "item: (label) => __h.c([...document.querySelectorAll('.menu button')].find((b) => b.querySelector('.menu-l').textContent === label))," +
  "px: (col) => { const c = document.createElement('canvas'); c.width = c.height = 1; const x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#000'; x.fillStyle = col; x.fillRect(0, 0, 1, 1); const d = x.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; }," +
  "bgOf: (el) => { const chain = []; for (let e = el; e; e = e.parentElement) chain.unshift(e); let col = [255, 255, 255]; for (const e of chain) { const b = __h.px(getComputedStyle(e).backgroundColor); if (b[3] > 0) col = [0, 1, 2].map((i) => b[i] * b[3] + col[i] * (1 - b[3])); } return col; }," +
  "lum: (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); }," +
  "contrast: (a, b) => { const x = __h.lum(a), y = __h.lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }," +
  "icon: (n) => { const r = __h.row(n); if (!r) return null; const s = r.querySelector('.ph-name svg'), stroke = getComputedStyle(s.querySelector('path')).stroke; return { color: getComputedStyle(s).color, stroke, data: r.dataset.colour || null, hovered: !!r.querySelector('.ph-name:hover'), contrast: __h.contrast(__h.px(stroke), __h.bgOf(s)) }; }," +
  "spaces: () => [...document.querySelectorAll('.ph--space .ph-t')].map((x) => x.textContent)" +
  "};";

let fake, browser, cdp, origin, tmp, store, touch;
let held = null;      // while this is a list, the page's reads of the settings wait in it: a test lets them in later, as if another device's change had just arrived
const mainCdp = { send: (...a) => cdp.send(...a), once: (...a) => cdp.once(...a) };
const savedSpaces = () => (store.get("local").sidebar || {}).spaces || [];
const fresh = (local = {}) => { fs.rmSync(path.join(tmp, "settings.json"), { force: true }); store = createSettings({ file: path.join(tmp, "settings.json") }); if (Object.keys(local).length) assert.ok(store.set("local", local).ok); };

test.before(async () => {
  if (SKIP) return;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "byx-space-colours-"));
  const port = await free();
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: "1795600000000", BYX_FAKE_SERVERS: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "space-colours-test") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  touch = await launch(["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"]);      // a second browser told it is a touch screen (hover 1 = none, pointer 2 = coarse), for the wide-window touch test; headless Chrome on macOS reports hover by default, so it is forced here and not left to the default
  const m = await launch(["--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4"]);
  browser = m.browser; cdp = m.cdp;
});

/** Start a headless browser with extra flags and answer its settings from the real store (not the fake server's fixed answer). */
async function launch(flags) {
  const prof = fs.mkdtempSync(path.join(tmp, "profile-"));
  // headless Chromium reports (hover: none) and no fine pointer, which keeps every dots button on screen and hides the real desktop path; Emulation.setEmulatedMedia has no hover or pointer feature, so the main browser is told it has a mouse (hover 2 = hover, pointer 4 = fine)
  const b = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + prof, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", ...flags, "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(prof, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  const c = await connect(ws, { timeoutMs: 30000 });
  c.on("Fetch.requestPaused", (p, sessionId) => {
    const rq = p.request;
    const answer = () => {
      let body;
      if (rq.method === "POST") { let patch = null; try { patch = JSON.parse(rq.postData || "null"); } catch { /* bad body */ } const r = store.set("local", patch); body = r.ok ? { ok: true, settings: r.settings } : { ok: false, error: r.error }; }
      else body = { ok: true, settings: store.get("local") };
      c.send("Fetch.fulfillRequest", { requestId: p.requestId, responseCode: body.ok ? 200 : 400, responseHeaders: [{ name: "content-type", value: "application/json" }, { name: "cache-control", value: "no-store" }], body: Buffer.from(JSON.stringify(body)).toString("base64") }, { sessionId }).catch(() => { /* page gone */ });
    };
    if (held && rq.method !== "POST") held.push(answer); else answer();
  });
  return { browser: b, cdp: c };
}

test.after(async () => { for (const x of [cdp, touch && touch.cdp]) { try { x && x.close && x.close(); } catch { /* gone */ } } for (const x of [browser, touch && touch.browser]) { try { x && x.kill(); } catch { /* gone */ } } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(tmp, browser, touch && touch.browser); });

/** A fresh tab on route at w x h, in theme ("dark" | "light"). cdp: the browser to open it in (the one with a mouse unless a test passes the touch one). */
async function page(route, w, h, theme = "dark", cdp = mainCdp) {
  // Chrome can be slow to answer the first commands on a busy machine (Windows): one retry with a fresh tab, and each setup command waits up to 60 s
  const made = {};
  try { return await pageSetup(route, w, h, theme, cdp, made); }
  catch (e) { if (!/did not answer|timed out/i.test(String(e && e.message))) throw e; if (made.targetId) await cdp.send("Target.closeTarget", { targetId: made.targetId }).catch(() => { /* gone */ }); return pageSetup(route, w, h, theme, cdp, {}); }
}
async function pageSetup(route, w, h, theme, cdp, made) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" }); made.targetId = targetId;
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 60000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Fetch.enable", { patterns: [{ urlPattern: "*/api/v2/settings*" }] });
  await S("Page.addScriptToEvaluateOnNewDocument", { source: LIB });
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; await sleep(1200); };
  await load(() => S("Page.navigate", { url: origin + "/v2/" + route }));
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  await ev("localStorage.clear(); localStorage.setItem('byx.v2.theme', " + JSON.stringify(theme) + ")"); await load(() => S("Page.reload"));
  const move = (x, y) => S("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  const mouse = (type, x, y, button = "left") => S("Input.dispatchMouseEvent", { type, x, y, button, buttons: type === "mouseReleased" ? 0 : button === "right" ? 2 : 1, clickCount: 1 });
  const click = async (a, button = "left") => { assert.ok(a, "click: nothing there"); await move(a.x, a.y); await sleep(60); await mouse("mousePressed", a.x, a.y, button); await mouse("mouseReleased", a.x, a.y, button); await sleep(300); };
  const key = async (k, vk, extra = {}) => { await S("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...extra }); await S("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }); await sleep(250); };
  const waitFor = async (expr, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(expr); if (v) return v; await sleep(120); } return v; };
  const P = { ev, move, click, key, waitFor, reload: () => load(() => S("Page.reload")), close: () => cdp.send("Target.closeTarget", { targetId }) };
  P.park = async () => { await move(Math.round(w * 0.7), Math.round(h * 0.6)); await sleep(150); };
  P.show = (name) => ev("(() => { __h.row(" + JSON.stringify(name) + ").scrollIntoView({ block: 'center' }); return true; })()");      // the Spaces can sit below the fold of the sidebar's list (taller rows on another system), under the footer
  P.dots = async (name) => { await P.show(name); const rc = await ev("__h.c(__h.row(" + JSON.stringify(name) + ").querySelector('.ph-name'))"); await move(rc.x, rc.y); const d = await until(() => ev("__h.c(__h.row(" + JSON.stringify(name) + ").querySelector('.pl'))"), (v) => v && v.w, "the dots button shows"); await click(d); return d; };
  P.rclick = async (name) => { await P.show(name); return click(await ev("__h.c(__h.row(" + JSON.stringify(name) + ").querySelector('.ph-name'))"), "right"); };
  P.menu = async () => { await waitFor("!!document.querySelector('.menu')", 5000); return ev("__h.menu()"); };
  P.pick = async (label) => { const it = await settle(() => ev("__h.item(" + JSON.stringify(label) + ")"), (v) => v, 5000); assert.ok(it, "no menu item " + label + ": " + JSON.stringify(await ev("__h.menu()"))); await click(it); };
  P.colour = async (name, label, how = "dots") => { if (how === "dots") await P.dots(name); else await P.rclick(name); await P.pick("Colour"); await waitFor("document.querySelector('.menu-title')"); await P.pick(label); };
  P.icon = (name) => ev("__h.icon(" + JSON.stringify(name) + ")");
  P.rowRect = (name) => ev("__h.c(__h.row(" + JSON.stringify(name) + "))");
  // the keyboard way in: focus the row's name, Tab to the dots button (it shows while the row has focus inside), Enter, then down to Colour and Enter
  P.keyColour = async (name) => {
    await ev("__h.row(" + JSON.stringify(name) + ").querySelector('.ph-name').focus()"); assert.ok(await ev("document.activeElement.classList.contains('ph-name')"), "the row's name has focus");
    await key("Tab", 9); assert.ok(await ev("document.activeElement.classList.contains('pl')"), "Tab reaches the dots button");
    await key("Enter", 13, { text: "\r" }); await waitFor("!!document.querySelector('.menu')");
    await key("ArrowDown", 40); assert.equal(await ev("document.activeElement.querySelector('.menu-l').textContent"), "Colour", "Down reaches Colour");
    await key("Enter", 13, { text: "\r" }); await waitFor("document.querySelector('.menu-title')");
  };
  // the colour picker that "Custom colour…" makes (an invisible input the browser's own picker opens from): where it was put, read the moment it is added
  P.watchPicker = () => ev("window.__picks = []; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.classList && n.classList.contains('pc-pick')) { const r = n.getBoundingClientRect(); window.__picks.push({ l: r.left, t: r.top }); } }).observe(document.body, { childList: true }); true");
  P.picks = () => ev("window.__picks || []");
  P.newSpace = async (name) => {
    const hd = await ev("__h.c(document.querySelector('.sb-sec--spaces'))"); await move(hd.x, hd.y); await sleep(150);
    const plus = await ev("__h.c(document.querySelector('.sb-sec--spaces .sb-plus'))"); assert.ok(plus && plus.w, "+ on Spaces"); await click(plus);
    await waitFor("document.activeElement && document.activeElement.classList.contains('sb-newspace-in')");
    await S("Input.insertText", { text: name }); await key("Enter", 13, { text: "\r" }); await waitFor("!!__h.row(" + JSON.stringify(name) + ")");
  };
  P.type = (t) => S("Input.insertText", { text: t });
  // a redraw of the sidebar (a poll or a chat's status does it; here another section, not Spaces or Projects, is folded or unfolded, from a script so no pointer or focus moves): every row is a new element afterwards
  P.redraw = async (name) => { await ev("window.__old = __h.row(" + JSON.stringify(name) + "); [...document.querySelectorAll('.sec-toggle')].find((b) => !b.closest('.sb-sec--spaces') && !b.closest('.sb-sec--projects')).click(); true"); await waitFor("__h.row(" + JSON.stringify(name) + ") !== window.__old"); assert.equal(await ev("document.body.contains(window.__old)"), false, "the old row left the page"); };
  P.focused = () => ev("(() => { const a = document.activeElement, r = a.closest && a.closest('.ph'); return { tag: a.tagName, cls: a.className, inRow: r ? (r.querySelector('.ph-t') || {}).textContent : null }; })()");
  return P;
}
/** How far apart two rects ({l,t,r,b}) are: 0 = they touch or overlap. */
const gap = (a, b) => ({ dx: Math.max(a.l - b.r, b.l - a.r, 0), dy: Math.max(a.t - b.b, b.t - a.b, 0) });
const rgbOf = (hex) => { const n = [...Buffer.from(hex.slice(1), "hex")]; return "rgb(" + n.join(", ") + ")"; };
const idOf = (name) => { const l = savedSpaces().find((e) => e.startsWith("s\t") && e.split("\t")[2] === name); return l && l.split("\t")[1]; };

test("a space's menu: New chat, Colour, Rename, Delete (dots and right-click); Red is saved, drawn, kept after a reload and shown selected; Default undoes it; rename keeps it; delete drops it", { skip: SKIP, timeout: 150000 }, async () => {
  fresh();
  const p = await page("#/new", 1280, 900, "dark");
  try {
    await p.waitFor("!!document.querySelector('.sb-sec--spaces')");
    await p.newSpace("Client"); await p.park();
    // the untinted colour, once the hover fade from the mouse leaving has finished
    let prev = null; const plain = await until(async () => { const i = await p.icon("Client"); const same = prev && prev.color === i.color; prev = i; return same && !i.hovered ? i : null; }, (v) => v, "the untinted icon settles");
    assert.equal(plain.data, null); const untinted = plain.color;
    // from the dots button: the order, the title, the nine colours, then Custom colour… and Default, nothing cut off
    await p.dots("Client");
    let m = await p.menu(); assert.deepEqual(m.items.map((i) => i.l), ["New chat", "Colour", "Rename", "Delete"]);
    assert.equal(m.items[1].hint, "folder icon", "the hint says folder icon"); assert.deepEqual(m.cut, [], "no label or hint is cut off in the space menu");
    await p.pick("Colour"); await p.waitFor("document.querySelector('.menu-title')"); m = await p.menu();
    assert.equal(m.title, "Client: colour"); assert.deepEqual(m.items.map((i) => i.l), [...Object.keys(NAMED), "Custom colour…", "Default"]);
    assert.deepEqual(m.cut, [], "no label or hint is cut off in the colour menu: " + JSON.stringify(m.cut));
    assert.equal(m.items.at(-1).hint, "theme"); assert.equal(m.items.find((i) => i.sel === "true").l, "Default", "Default is the selected one with no colour");
    assert.ok(m.rect.l >= 0 && m.rect.t >= 0 && m.rect.r <= 1280 && m.rect.b <= 900, "the menu is on screen");
    { const row = await p.rowRect("Client"), g = gap(m.rect, row); assert.ok(g.dx <= 24 && g.dy <= 24, "the menu is beside the row, not in a corner: " + JSON.stringify(m.rect)); }
    await p.pick("Red");
    const id = await until(async () => idOf("Client"), (v) => v, "the space is saved");
    await until(async () => savedSpaces(), (s) => s.includes("k\t" + id + "\t" + NAMED.Red), "saved as a k entry");
    let ic = await until(() => p.icon("Client"), (i) => i && i.data === NAMED.Red && i.color === rgbOf(NAMED.Red), "the icon is drawn in the saved colour on a dark sidebar");
    await p.reload(); await p.waitFor("!!__h.row('Client')");
    await until(() => p.icon("Client"), (i) => i && i.color === rgbOf(NAMED.Red), "kept after a reload");
    // right-click opens the same menu; the current colour is selected
    await p.park(); await p.rclick("Client"); m = await p.menu(); assert.deepEqual(m.items.map((i) => i.l), ["New chat", "Colour", "Rename", "Delete"]);
    await p.pick("Colour"); await p.waitFor("document.querySelector('.menu-title')"); m = await p.menu();
    assert.deepEqual(m.items.filter((i) => i.sel === "true").map((i) => i.l), ["Red"], "the current colour is selected");
    await p.key("Escape", 27); await p.park();
    // Rename keeps it
    await p.dots("Client"); await p.pick("Rename"); await p.waitFor("!!document.querySelector('input.ft-in')");
    await p.key("a", 65, { modifiers: 2, commands: ["selectAll"] }); await p.type("Client work"); await p.key("Enter", 13, { text: "\r" });
    await p.waitFor("!!__h.row('Client work')"); await p.park();
    await until(() => p.icon("Client work"), (i) => i && i.color === rgbOf(NAMED.Red), "renaming keeps the colour");
    await until(async () => savedSpaces(), (s) => s.includes("k\t" + id + "\t" + NAMED.Red) && s.some((e) => e.endsWith("\tClient work")), "the colour is still saved after the rename");
    // Default removes the k entry and the theme's own colour returns
    await p.colour("Client work", "Default"); await p.park();
    await until(async () => savedSpaces(), (s) => !s.some((e) => e.startsWith("k\t")), "no k entry");
    ic = await until(() => p.icon("Client work"), (i) => i && i.data === null && i.color === untinted, "back to the theme's colour");
    // Delete drops the space and its colour
    await p.colour("Client work", "Blue"); await p.park(); await until(async () => savedSpaces(), (s) => s.some((e) => e.startsWith("k\t")), "Blue is saved");
    await p.dots("Client work"); await p.pick("Delete"); assert.ok(await p.ev("!!__h.row('Client work')"), "the first press only arms it");
    await p.pick("Click again to delete");
    await until(() => p.ev("__h.spaces()"), (s) => s.length === 0, "the space is gone"); await until(async () => savedSpaces(), (s) => s.length === 0, "the colour went with the space");
  } finally { await p.close(); }
});

test("a desktop with a mouse, the hover rules really in force (hover: hover, pointer: fine): the colour menu and the custom colour picker open beside the Space row, from the dots, a right-click and the keyboard", { skip: SKIP, timeout: 150000 }, async () => {
  fresh();
  const p = await page("#/new", 1280, 850, "dark");
  try {
    assert.equal(await p.ev("matchMedia('(hover: hover)').matches"), true, "the page really has hover");
    assert.equal(await p.ev("matchMedia('(pointer: fine)').matches"), true, "the page really has a fine pointer");
    await p.waitFor("!!document.querySelector('.sb-sec--spaces')");
    for (const n of ["Alpha", "Beta", "Client"]) await p.newSpace(n);
    await p.park();
    assert.equal(await p.ev("getComputedStyle(__h.row('Client').querySelector('.pl')).display"), "none", "the dots button is hidden unless its row is hovered or has focus");
    await p.show("Client"); const rc = (await p.rowRect("Client"));
    for (const how of ["dots", "right-click", "keyboard"]) {
      await p.park();
      if (how === "dots") { await p.dots("Client"); await p.pick("Colour"); await p.waitFor("document.querySelector('.menu-title')"); }
      else if (how === "right-click") { await p.rclick("Client"); await p.pick("Colour"); await p.waitFor("document.querySelector('.menu-title')"); }
      else await p.keyColour("Client");
      const m = await p.menu(), row = await p.rowRect("Client");
      assert.equal(m.title, "Client: colour", how);
      const g = gap(m.rect, row);
      assert.ok(g.dx <= 24 && g.dy <= 24, how + ": the colour menu is beside the row (menu " + JSON.stringify(m.rect) + ", row " + JSON.stringify({ l: row.l, t: row.t, r: row.r, b: row.b }) + ")");
      assert.ok(m.rect.l > 8 || m.rect.t > 8, how + ": not in the window's top-left corner");
      // "Custom colour…": the input the browser's picker opens from is put under the row, 24px in
      await p.watchPicker(); await p.pick("Custom colour…");
      const picks = await until(() => p.picks(), (v) => v.length > 0, how + ": the picker input is added");
      const now = await p.rowRect("Client");
      assert.ok(Math.abs(picks[0].l - (now.l + 24)) <= 3 && Math.abs(picks[0].t - now.b) <= 3, how + ": the picker input is at the row (input " + JSON.stringify(picks[0]) + ", row left " + now.l + " bottom " + now.b + ")");
      assert.deepEqual(rc && Math.round(now.t), Math.round(rc.t), "the row did not move");
      await p.ev("document.querySelectorAll('.pc-pick').forEach((e) => e.remove())");
      await until(async () => (await p.ev("!!document.querySelector('.menu')")) === false, (v) => v, how + ": the menu is closed");
    }
  } finally { await p.close(); }
});

test("a redraw while the menu is open: the colour menu and the custom colour picker still open beside the row (not in the window corner), and the focus goes back to the row's name from Escape and from a keyboard pick", { skip: SKIP, timeout: 200000 }, async () => {
  fresh();
  const p = await page("#/new", 1280, 900, "dark");
  try {
    await p.waitFor("!!document.querySelector('.sb-sec--spaces')");
    for (const n of ["Alpha", "Client"]) await p.newSpace(n);
    await p.park();
    const beside = async (m, how) => { const row = await p.rowRect("Client"), g = gap(m.rect, row); assert.ok(g.dx <= 24 && g.dy <= 24 && (m.rect.l > 8 || m.rect.t > 8), how + ": beside the row, not in a corner (menu " + JSON.stringify(m.rect) + ", row " + JSON.stringify({ l: row.l, t: row.t, r: row.r, b: row.b }) + ")"); };
    // the dots menu is open, the sidebar is redrawn, then Colour is picked
    await p.dots("Client"); await p.menu(); await p.redraw("Client");
    await p.pick("Colour"); await p.waitFor("document.querySelector('.menu-title')");
    let m = await p.menu(); assert.equal(m.title, "Client: colour"); await beside(m, "redrawn before Colour");
    // the colour menu is open, the sidebar is redrawn again, then Custom colour… is picked
    await p.redraw("Client"); await p.watchPicker(); await p.pick("Custom colour…");
    const picks = await until(() => p.picks(), (v) => v.length > 0, "the picker input is added");
    const now = await p.rowRect("Client");
    assert.ok(Math.abs(picks[0].l - (now.l + 24)) <= 3 && Math.abs(picks[0].t - now.b) <= 3, "the picker input is at the live row (input " + JSON.stringify(picks[0]) + ", row left " + now.l + " bottom " + now.b + ")");
    await p.ev("document.querySelectorAll('.pc-pick').forEach((e) => e.remove())"); await p.park();
    // and again from the dots menu
    await p.dots("Client"); await p.menu(); await p.redraw("Client"); await p.pick("Colour"); await p.waitFor("document.querySelector('.menu-title')"); m = await p.menu(); await beside(m, "redrawn again");
    await p.key("Escape", 27); await p.park();
    // focus: Escape from the colour menu, from the keyboard way in
    await p.keyColour("Client");
    await p.key("Escape", 27);
    assert.deepEqual(await p.focused(), { tag: "BUTTON", cls: "ph-name", inRow: "Client" }, "Escape: the focus is on the row's name button");
    await p.keyColour("Client"); await p.redraw("Client");
    await p.key("ArrowDown", 40); await p.key("Enter", 13, { text: "\r" });
    await until(async () => savedSpaces(), (s) => s.some((e) => e.startsWith("k\t")), "a colour was picked from the keyboard");
    await until(() => p.focused(), (f) => f.cls === "ph-name" && f.inRow === "Client", "a keyboard pick: the focus is on the row's name button, not the page");
    // the same for a project head's colour menu (right-click or the context-menu key)
    const proj = await p.ev("(() => { const r = [...document.querySelectorAll('.ph:not(.ph--space)')].find((x) => x.querySelector('.ph-t')); if (r) r.scrollIntoView({ block: 'center' }); return r ? { name: r.querySelector('.ph-t').textContent, c: __h.c(r.querySelector('.ph-name')) } : null; })()");      // the taller sidebar top can put the head below a 900 px window
    assert.ok(proj, "the fake server has a project head");
    {
      await p.click(proj.c, "right"); const first = await p.menu(); assert.equal(first.title, proj.name);      // the short menu (Colour opens the colours as their own menu)
      await p.pick("Colour"); await p.waitFor("document.querySelector('.menu-title') && document.querySelector('.menu-title').textContent.endsWith(': colour')"); const pm = await p.menu(); assert.equal(pm.title, proj.name + ": colour");
      await p.key("Escape", 27);
      const f = await until(() => p.focused(), (x) => x.cls === "ph-name" && x.inRow === proj.name, "a project head's colour menu: Escape puts the focus on the head's name button");
      assert.equal(f.tag, "BUTTON");
    }
  } finally { await p.close(); }
});

test("a space deleted while its menu is open (another device, the list arrives late): Escape, a pick and a click outside close the menu with no page error, and the focus goes to the Spaces section toggle", { skip: SKIP, timeout: 175000 }, async () => {
  fresh();
  const p = await page("#/new", 1280, 900, "dark");
  const onToggle = () => p.ev("document.activeElement.matches('.sb-sec--spaces .sec-toggle')");
  try {
    await p.waitFor("!!document.querySelector('.sb-sec--spaces')");
    await p.newSpace("Keep");
    // Colour picked once the space is gone (the colour menu hangs off a stand-in for the row), by all three ways out; then each menu already open when the space goes
    const cases = [...["Escape", "a pick", "a click outside"].map((how) => ["Colour picked after the delete", how]), ["the colour menu", "Escape"], ["the row menu", "Escape"]];
    for (const [when, how] of cases) {
      const what = when + ", " + how;
      await p.park();
      await p.newSpace("Doomed"); await until(async () => idOf("Doomed"), (v) => v, what + ": the space is saved");
      const id = idOf("Doomed");
      // the page draws its cached list and reads the saved one once, at the start: that read is held back until the menu is open
      held = []; await p.reload();
      await until(async () => held.length, (n) => n > 0, what + ": the read of the saved list is waiting");      // the page asks after its load: a slow machine is not there yet
      await p.waitFor("!!__h.row('Doomed')");
      await p.ev("window.__errs = []; addEventListener('error', (e) => window.__errs.push(String(e.message))); true");
      const remove = async () => {
        assert.ok(store.set("local", { sidebar: { spaces: savedSpaces().filter((e) => e.split("\t")[1] !== id) } }).ok);
        const waiting = held; held = null; waiting.forEach((f) => f());
        await until(() => p.ev("__h.spaces()"), (s) => !s.includes("Doomed"), what + ": the space is gone and the sidebar redrawn");
      };
      const openColour = async () => { await p.pick("Colour"); await until(() => p.ev("(document.querySelector('.menu-title') || {}).textContent || ''"), (t) => t === "Doomed: colour", what + ": the colour menu is open"); };
      await p.dots("Doomed"); await p.menu();
      if (when === "the row menu") await remove();
      else if (when === "the colour menu") { await openColour(); await remove(); }
      else { await remove(); await openColour(); }
      if (how === "Escape") await p.key("Escape", 27);
      else if (how === "a pick") await p.pick("Red");
      else { assert.equal(await p.ev("!!document.elementFromPoint(1270, 890).closest('button, a, input, textarea, select, [tabindex], .menu')"), false, "the click lands on nothing"); await p.click({ x: 1270, y: 890 }); }
      await until(() => p.ev("!!document.querySelector('.menu')"), (v) => v === false, what + ": the menu closed");
      assert.deepEqual(await p.ev("window.__errs"), [], what + ": no page error");
      await until(onToggle, (v) => v, what + ": the focus is on the Spaces section toggle");
      assert.equal(savedSpaces().some((e) => e.split("\t")[1] === id), false, what + ": nothing is saved for the deleted space");
    }
  } finally { const waiting = held || []; held = null; waiting.forEach((f) => f()); await p.close(); }
});

test("a mouse click on a space's or a project's name: the redraw it causes does not keep the focus, so the count stays and the second button goes away; from the keyboard the focus is kept", { skip: SKIP, timeout: 150000 }, async () => {
  fresh();
  const p = await page("#/new", 1280, 900, "dark");
  const look = (expr) => p.ev("(() => { const r = " + expr + ", pc = r.querySelector('.pc'), pl = r.querySelector('.pl'); return { focusInside: r.contains(document.activeElement), count: getComputedStyle(pc).display !== 'none', button: !!pl && getComputedStyle(pl).display !== 'none' }; })()");
  const rest = { focusInside: false, count: true, button: false };
  try {
    await p.waitFor("!!document.querySelector('.sb-sec--spaces')");
    await p.newSpace("Client"); await p.park();
    const space = "__h.row('Client')";
    await p.ev("window.__old = " + space + "; true");
    await p.click(await p.ev("__h.c(__h.row('Client').querySelector('.ph-name'))"));
    await p.waitFor(space + " !== window.__old"); await p.park();
    assert.deepEqual(await look(space), rest, "a space, right after the click's own redraw");
    await p.redraw("Client");
    assert.deepEqual(await look(space), rest, "a space, after another redraw");
    // a project with chats folds on a click, which redraws the sidebar too
    const key = await p.ev("(() => { const r = [...document.querySelectorAll('.ph[data-key]')].find((x) => x.querySelector('.ph-name[aria-expanded=true]') && x.querySelector('.pc')); if (!r) return null; r.scrollIntoView({ block: 'center' }); return r.getAttribute('data-key'); })()");
    assert.ok(key, "the fake server has an open project");
    const proj = "[...document.querySelectorAll('.ph[data-key]')].find((x) => x.getAttribute('data-key') === " + JSON.stringify(key) + ")";
    await p.ev("window.__old = " + proj + "; true");
    await p.click(await p.ev("__h.c(" + proj + ".querySelector('.ph-name'))"));
    await p.waitFor(proj + " !== window.__old"); await p.park();
    assert.deepEqual(await look(proj), rest, "a project, after the click's redraw");
    // the keyboard: Enter on the name folds the space and redraws, and the focus stays on the name
    await p.ev(space + ".querySelector('.ph-name').focus(); true");
    await p.key("Tab", 9); await p.key("Tab", 9, { modifiers: 8 });
    assert.ok(await p.ev("document.activeElement.matches('.ph--space .ph-name:focus-visible')"), "the name has keyboard focus");
    await p.ev("window.__old = " + space + "; true");
    await p.key("Enter", 13, { text: "\r" });
    await p.waitFor(space + " !== window.__old");
    assert.deepEqual(await p.focused(), { tag: "BUTTON", cls: "ph-name", inRow: "Client" }, "from the keyboard the focus is kept through the redraw");
  } finally { await p.close(); }
});

test("a touch screen at a wide window (hover: none, no fine pointer, 1280 px): the dots button is there without hover, and the colour menu and the custom colour picker open beside the row", { skip: SKIP, timeout: 150000 }, async () => {
  fresh();
  const p = await page("#/new", 1280, 900, "dark", touch.cdp);
  try {
    assert.equal(await p.ev("matchMedia('(hover: none)').matches"), true, "the page really has no hover");
    assert.equal(await p.ev("matchMedia('(pointer: fine)').matches"), false, "and no fine pointer");
    assert.equal(await p.ev("innerWidth"), 1280, "a wide window");
    await p.waitFor("!!document.querySelector('.sb-sec--spaces')");
    await p.newSpace("Client"); await p.park();
    const d = await until(() => p.ev("__h.c(__h.row('Client').querySelector('.pl'))"), (v) => v && v.w >= 28 && v.h >= 28, "the dots button shows with no hover");
    await p.click(d); await p.pick("Colour"); await p.waitFor("document.querySelector('.menu-title')");
    const m = await p.menu(), row = await p.rowRect("Client"), g = gap(m.rect, row);
    assert.equal(m.title, "Client: colour");
    assert.ok(g.dx <= 24 && g.dy <= 24 && (m.rect.l > 8 || m.rect.t > 8), "beside the row, not in a corner (menu " + JSON.stringify(m.rect) + ", row " + JSON.stringify({ l: row.l, t: row.t, r: row.r, b: row.b }) + ")");
    assert.deepEqual(m.cut, [], "nothing cut off");
    await p.watchPicker(); await p.pick("Custom colour…");
    const picks = await until(() => p.picks(), (v) => v.length > 0, "the picker input is added");
    const now = await p.rowRect("Client");
    assert.ok(Math.abs(picks[0].l - (now.l + 24)) <= 3 && Math.abs(picks[0].t - now.b) <= 3, "the picker input is at the row");
    await p.ev("document.querySelectorAll('.pc-pick').forEach((e) => e.remove())"); await p.park();
    await p.colour("Client", "Red");
    await until(async () => savedSpaces(), (s) => s.includes("k\t" + idOf("Client") + "\t" + NAMED.Red), "Red is saved");
    await until(() => p.icon("Client"), (i) => i && i.data === NAMED.Red && i.color === rgbOf(NAMED.Red), "and drawn");
  } finally { await p.close(); }
});

test("light theme: every named colour's icon is 3:1 or more against the sidebar at rest and hovered, and the saved colour is the one picked", { skip: SKIP, timeout: 200000 }, async () => {
  fresh({ theme: "light" });
  const p = await page("#/new", 1280, 900, "light");
  try {
    await p.waitFor("!!document.querySelector('.sb-sec--spaces')");
    assert.equal(await p.ev("document.documentElement.getAttribute('data-theme')"), "light");
    await p.newSpace("Keep"); await p.park();
    await until(() => p.icon("Keep"), (i) => i && !i.hovered && i.contrast >= 3, "the untinted icon reads");
    const low = [];
    for (const [name, hex] of Object.entries(NAMED)) {
      await p.colour("Keep", name); await p.park();
      await until(async () => savedSpaces(), (s) => s.includes("k\t" + idOf("Keep") + "\t" + hex), name + " is saved as chosen");
      const rest = await until(() => p.icon("Keep"), (i) => i && i.data === hex && !i.hovered && i.color !== rgbOf(hex), name + " is drawn darkened for light, not as saved");
      const rc = await p.ev("__h.c(__h.row('Keep').querySelector('.ph-name'))"); await p.move(rc.x, rc.y);
      const hov = await settle(() => p.icon("Keep"), (i) => i && i.hovered && i.contrast >= 3); assert.ok(hov.hovered, "the row is hovered");
      if (rest.contrast < 3) low.push(name + " rest " + rest.contrast.toFixed(2)); if (hov.contrast < 3) low.push(name + " hover " + hov.contrast.toFixed(2));
    }
    assert.deepEqual(low, [], "under 3:1 on the light sidebar");
  } finally { await p.close(); }
});

test("a phone-wide window: the dots button is there without hover, and the colour menu fits the screen with nothing cut off", { skip: SKIP, timeout: 200000 }, async () => {
  fresh();
  const p = await page("#/new", 390, 844);
  try {
    await p.click(await p.ev("__h.c(document.querySelector('[aria-label=\"Open sidebar\"]'))")); await p.waitFor("document.querySelector('.app--drawer')");
    await p.ev("document.querySelector('.sb-sec--spaces').scrollIntoView({ block: 'center' })");
    await p.click(await p.ev("__h.c(document.querySelector('.sb-sec--spaces .sb-plus'))"));
    await p.waitFor("document.activeElement && document.activeElement.classList.contains('sb-newspace-in')"); await p.type("Phone"); await p.key("Enter", 13, { text: "\r" }); await p.waitFor("!!__h.row('Phone')");
    await p.ev("__h.row('Phone').scrollIntoView({ block: 'center' })");
    const d = await until(() => p.ev("__h.c(__h.row('Phone').querySelector('.pl'))"), (v) => v && v.w >= 28 && v.h >= 28, "the dots button shows with no hover");
    await p.click(d); await p.pick("Colour"); await p.waitFor("document.querySelector('.menu-title')");
    const m = await p.menu(); assert.equal(m.title, "Phone: colour"); assert.deepEqual(m.cut, [], "nothing cut off: " + JSON.stringify(m.cut));
    assert.ok(m.rect.l >= 0 && m.rect.t >= 0 && m.rect.r <= 390 && m.rect.b <= 844, "inside the screen: " + JSON.stringify(m.rect));
    assert.equal(await p.ev("document.documentElement.scrollWidth > innerWidth"), false, "the page does not scroll sideways");
    await p.pick("Orange");
    await until(() => p.icon("Phone"), (i) => i && i.data === NAMED.Orange, "Orange is drawn"); assert.equal(await p.ev("!!document.querySelector('.app--drawer')"), true, "the drawer stays open");
  } finally { await p.close(); }
});
