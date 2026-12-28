// The chat list (the sidebar's Running / Needs you / Recent groups, two-line rows, icon tiles, search chips) and "running includes background work", in a
// REAL headless Chrome against the fake server with BYX_FAKE_ACTIVITY=1 (skipped when no Chrome or Edge is installed, or the console is not built): a chat
// whose main turn ended while a monitor or background jobs still run sits under Running and says what runs, the search button's chips filter the list, the
// header pill and the phone's chat tabs say the same words, and nothing overflows sideways, at 1280 px with a mouse and at 390 px in the phone drawer.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), cp = require("child_process"), os = require("os"), net = require("net");
const { findBrowser } = require("../v2/livebrowser");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");
const { connect } = require("../v2/cdp");

const ROOT = path.join(__dirname, "..");
const CHROME = findBrowser(), BUILT = fs.existsSync(path.join(ROOT, "public", "v2", "index.html"));
const SKIP = !CHROME ? "no Chrome or Edge here" : !BUILT ? "the console is not built (npm run web:build)" : false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const DOT = "\u00b7";

let fake, cdp, mouse, touch, origin;
const launched = [];      // { proc, dir, cdp } per Chrome
async function launch(flags) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-chatlist-test-"));
  const proc = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + dir, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--force-device-scale-factor=1", ...flags, "about:blank"], { stdio: "ignore" });
  const one = { proc, dir, cdp: null }; launched.push(one);
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(dir, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  one.cdp = await connect(ws, { timeoutMs: 60000 });
  return one.cdp;
}
test.before(async () => {
  if (SKIP) return;
  const port = await free();
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: "1795600000000", BYX_FAKE_ACTIVITY: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "chat-list-browser-test") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  cdp = await launch([]);
  // the machine decides what a headless Chrome reports (a Linux container has no mouse, a Windows or Mac machine has one): say it, so the runs are the same everywhere
  mouse = await launch(["--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4"]);
  touch = await launch(["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"]);
});
test.after(() => { for (const b of launched) { try { b.cdp && b.cdp.close && b.cdp.close(); } catch { /* gone */ } try { b.proc.kill(); } catch { /* gone */ } try { fs.rmSync(b.dir, { recursive: true, force: true }); } catch { /* busy */ } } try { fake && fake.kill(); } catch { /* gone */ } });

/** A fresh tab at width w on chat `id`, the sidebar (or the phone drawer) showing. -> { S, ev, until, reload, errors, close } */
async function listPage(w, phone, id, storage = {}, chrome = cdp) {
  const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => chrome.send(m, p, { sessionId, ms: 60000 });
  const errors = [];
  chrome.onAny((m) => { if (m.sessionId === sessionId && m.method === "Runtime.exceptionThrown") errors.push(((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text).slice(0, 300)); });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: phone ? 844 : 800, deviceScaleFactor: 1, mobile: !!phone });
  if (phone) await S("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const until = async (expr, what, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ev(expr)) return; await sleep(120); } throw new Error("timed out waiting for " + what); };
  const load = async (fn) => { const fired = chrome.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; };
  await load(() => S("Page.navigate", { url: origin + "/v2/" }));
  await ev("localStorage.clear(); " + Object.entries(storage).map(([k, v]) => "localStorage.setItem(" + JSON.stringify(k) + ", " + JSON.stringify(v) + ");").join(" ") + " true");
  await load(() => S("Page.reload"));
  await ev("location.hash = '#/sessions/" + id + "', true");
  await until("!!document.querySelector('.sidebar .srow--two')", "the chat list");
  if (phone) await ev("document.querySelector('.app').classList.add('app--drawer'), true");
  await sleep(300);
  const reload = async () => { await load(() => S("Page.reload")); await until("!!document.querySelector('.sidebar .srow--two')", "the chat list again"); await sleep(300); };
  return { S, ev, until, reload, errors, close: () => chrome.send("Target.closeTarget", { targetId }) };
}
const GROUPS = "[...document.querySelectorAll('.sidebar .sb-ghead')].map((g) => g.querySelector('.sb-ghead-t').textContent)";
const ROWS = (key) => "[...document.querySelectorAll('.sidebar .sb-block--recent .srow--two')].map((r) => ({ t: r.querySelector('.srow-t').textContent, sub: r.querySelector('.srow-sub').textContent, h: r.getBoundingClientRect().height }))";
const sideways = "(() => { const sb = document.querySelector('.sidebar'), r = sb.getBoundingClientRect(), wide = [...sb.querySelectorAll('.srow--two, .sb-ghead, .nav-tile, .sb-chip')].find((x) => { const b = x.getBoundingClientRect(); return b.width && (b.right > r.right + 1 || b.left < r.left - 1); }); return { page: document.documentElement.scrollWidth > innerWidth + 1, sidebar: wide ? wide.className + ': ' + wide.textContent.slice(0, 60) : false }; })()";

for (const [label, w, phone] of [["1280 px, mouse", 1280, false], ["390 px, phone drawer", 390, true]]) {
  test("chat list at " + label + ": Running / Needs you / Recent, background work counts as running, the search chips filter, nothing overflowing", { skip: SKIP, timeout: 120000 }, async () => {
    const p = await listPage(w, phone, "t6");
    try {
      const groups = await p.ev(GROUPS);
      assert.equal(groups[0], "Running", "Running first: " + groups);
      assert.ok(groups.includes("Recent"), "a Recent group: " + groups);
      const rows = await p.ev(ROWS());
      const watch = rows.find((r) => r.t === "Watch the release run"), roll = rows.find((r) => r.t === "Roll back the voice brain"), work = rows.find((r) => r.t === "Check the layout");
      assert.ok(watch && roll && work, "the fake chats are listed: " + JSON.stringify(rows.map((r) => r.t)));
      assert.ok(watch.sub.endsWith("Running " + DOT + " 1 monitor"), "an idle chat with a monitor left is running: " + watch.sub);
      assert.ok(roll.sub.endsWith("Running " + DOT + " 2 background jobs"), roll.sub);
      assert.ok(work.sub.endsWith("Running " + DOT + " 1 sub-agent"), work.sub);
      const running = await p.ev("(() => { const out = []; let g = ''; for (const n of document.querySelectorAll('.sidebar .sb-block--recent .sb-ghead, .sidebar .sb-block--recent .srow--two')) { if (n.classList.contains('sb-ghead')) g = n.querySelector('.sb-ghead-t').textContent; else if (g === 'Running') out.push(n.querySelector('.srow-t').textContent); } return out; })()");
      for (const t of ["Watch the release run", "Roll back the voice brain", "Check the layout"]) assert.ok(running.includes(t), t + " is under Running: " + running);
      if (phone) assert.ok(rows.every((r) => r.h >= 44), "rows are at least 44 px tall: " + JSON.stringify(rows.map((r) => r.h)));
      // the tiles row: Fleet's tile carries its count
      const fleet = await p.ev("(() => { const t = document.querySelector('.sidebar .nav-tile[data-dest=fleet]'); return t && { n: (t.querySelector('.nav-n') || {}).textContent || '', label: t.getAttribute('aria-label'), h: t.getBoundingClientRect().height }; })()");
      assert.ok(fleet && /^Fleet/.test(fleet.label), "a Fleet tile: " + JSON.stringify(fleet));
      if (phone) assert.ok(fleet.h >= 44, "the tile is easy to tap");
      assert.deepEqual(await p.ev(sideways), { page: false, sidebar: false }, "the chat list");
      // the search box in use shows the chips; Running keeps only the running chats
      await p.ev("(() => { const s = document.querySelector('.sidebar .sb-search'); s.focus(); s.dispatchEvent(new FocusEvent('focus')); return true; })()");
      await p.until("document.querySelectorAll('.sidebar .sb-chip').length >= 3", "the search chips");
      const chips = await p.ev("[...document.querySelectorAll('.sidebar .sb-chip')].map((c) => c.textContent.trim())");
      assert.deepEqual(chips.slice(0, 3), ["All", "Running", "Needs you"]);
      await p.ev("[...document.querySelectorAll('.sidebar .sb-chip')].find((c) => c.textContent.trim() === 'Running').click(), true");
      await p.until("document.querySelector('.sidebar .sb-chip[aria-pressed=true]').textContent.trim() === 'Running'", "the Running chip on");
      const only = await p.ev(ROWS());
      assert.ok(only.length >= 3 && only.every((r) => new RegExp(DOT + " Running").test(r.sub) || /^Running/.test(r.sub)), "only running chats: " + JSON.stringify(only.map((r) => r.sub)));
      assert.deepEqual(await p.ev(sideways), { page: false, sidebar: false }, "with the chips open");
      assert.deepEqual(p.errors, [], "no script error on the page");
    } finally { await p.close(); }
  });
}

const FIRST = "document.querySelector('.sidebar .sb-block--recent .srow--two')";
const FOCUS = "document.activeElement.getAttribute('aria-label') || document.activeElement.className";
const press = async (p, key) => { for (const type of ["keyDown", "keyUp"]) await p.S("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: { Enter: 13, ArrowDown: 40 }[key], ...(key === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }); };
const at = (p, sel) => p.ev("(() => { const r = " + FIRST + (sel ? ".querySelector('" + sel + "')" : "") + ".getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");

for (const theme of ["light", "dark"]) {
  test("pin a chat with the mouse (200 px sidebar, " + theme + "): hover moves no title, the click does not open the chat, the pin is there after a reload", { skip: SKIP, timeout: 60000 }, async () => {
    const p = await listPage(1280, false, "t6", { "byx.v2.sidebar": JSON.stringify({ width: 200 }), "byx.v2.theme": theme }, mouse);
    try {
      const box = "(() => { const r = " + FIRST + ".querySelector('.srow-t').getBoundingClientRect(); return [r.x, r.y, r.width]; })()";
      const opacity = () => p.ev("getComputedStyle(" + FIRST + ".querySelector('.srow-pin')).opacity");
      assert.equal(await p.ev("document.documentElement.getAttribute('data-theme')"), theme);
      await p.S("Input.dispatchMouseEvent", { type: "mouseMoved", x: 900, y: 400 });
      const before = await p.ev(box), hash = await p.ev("location.hash");
      assert.equal(await opacity(), "0", "no pin button at rest");
      await p.S("Input.dispatchMouseEvent", { type: "mouseMoved", ...(await at(p, "")) });
      await p.until("getComputedStyle(" + FIRST + ".querySelector('.srow-pin')).opacity === '1'", "the pin button on hover");
      assert.deepEqual(await p.ev(box), before, "the title does not move when the buttons show");
      const [pin, more] = await p.ev("['.srow-pin', '.srow-more'].map((c) => { const r = " + FIRST + ".querySelector(c).getBoundingClientRect(); return { l: r.left, r: r.right, w: r.width }; })");
      assert.ok(pin.w === 26 && pin.r <= more.l + 0.5, "side by side: " + JSON.stringify([pin, more]));
      assert.deepEqual(await p.ev(sideways), { page: false, sidebar: false }, "hovered");
      const title = await p.ev(FIRST + ".querySelector('.srow-t').textContent"), spot = await at(p, ".srow-pin");
      for (const type of ["mousePressed", "mouseReleased"]) await p.S("Input.dispatchMouseEvent", { type, ...spot, button: "left", clickCount: 1 });
      const pinned = "document.querySelector('.sidebar .sb-ghead-t').textContent === 'Pinned'";
      await p.until(pinned, "the Pinned group");
      assert.equal(await p.ev("location.hash"), hash, "the chat was not opened");
      const fill = (sel) => p.ev("getComputedStyle(document.querySelector(" + JSON.stringify(".sidebar " + sel + " svg") + ")).fill");
      assert.equal(await fill(".srow-pin:not(.on)"), "none", "an outline while not pinned");
      assert.notEqual(await fill(".srow-pin.on"), "none", "filled once pinned");
      assert.equal(await p.ev("document.querySelectorAll('.sidebar .srow-pinned').length"), 1, "the pinned row keeps its mark");
      assert.deepEqual(await p.ev(sideways), { page: false, sidebar: false }, "pinned");
      await p.reload();
      assert.ok(await p.ev(pinned), "still pinned after a reload"); assert.equal(await p.ev(FIRST + ".querySelector('.srow-t').textContent"), title);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });
}

test("pin a chat with the keyboard (1280 px): the focus stays on the chat's button, also from the menu, and goes to the group's head when the row is folded away", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await listPage(1280, false, "t6", {}, mouse);
  try {
    const title = await p.ev(FIRST + ".querySelector('.srow-t').textContent"), row = await p.ev(FIRST + ".getAttribute('data-chat')");
    const group = await p.ev("document.querySelector('.sidebar .sb-ghead').className.match(/sb-ghead--(\\w+)/)[1]");
    await p.ev(FIRST + ".querySelector('.srow-pin').focus({ focusVisible: true }), true");
    assert.equal(await p.ev(FOCUS), "Pin " + title);
    await press(p, "Enter");
    await p.until("document.querySelector('.sidebar .sb-ghead-t').textContent === 'Pinned'", "the Pinned group");
    assert.equal(await p.ev(FOCUS), "Unpin " + title);
    // the ... menu: down to Unpin, Enter
    await p.ev(FIRST + ".querySelector('.srow-more').focus({ focusVisible: true }), true");
    await press(p, "Enter");
    await p.until("!!document.querySelector('.menu')", "the chat's menu");
    for (let i = 0; i < 12 && !(await p.ev("/^Unpin/.test(document.activeElement.textContent)")); i++) await press(p, "ArrowDown");
    await press(p, "Enter");
    await p.until("document.querySelector('.sidebar .sb-ghead-t').textContent !== 'Pinned'", "no Pinned group");
    assert.deepEqual(await p.ev("[document.activeElement.classList.contains('srow-more'), document.activeElement.closest('.srow--two').getAttribute('data-chat')]"), [true, row]);
    // pin again, fold the group it came from, unpin: its row is not drawn, so the focus is on that group's head
    await p.ev(FIRST + ".querySelector('.srow-pin').click(), document.querySelector('.sidebar .sb-ghead--" + group + "').click(), true");
    await p.ev("document.querySelector('.sidebar .srow-pin.on').focus({ focusVisible: true }), true");
    await press(p, "Enter");
    await p.until("document.querySelector('.sidebar .sb-ghead-t').textContent !== 'Pinned'", "no Pinned group again");
    assert.ok(await p.ev("document.activeElement.classList.contains('sb-ghead--" + group + "')"), "on the group's head: " + (await p.ev(FOCUS)));
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test("pin from a row in Projects with the keyboard's menu (1280 px): the focus stays on that row, not on the chat's row in Chats", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await listPage(1280, false, "t6", {}, mouse);
  try {
    const ROW = "document.querySelector('.sidebar .sb-block--projects [data-chat]')", key = await p.ev(ROW + ".getAttribute('data-chat')");
    const here = "[!!document.activeElement.closest('.sb-block--projects'), document.activeElement.getAttribute('data-chat')]";
    for (const word of ["Pin", "Unpin"]) {
      await p.ev(ROW + ".focus({ focusVisible: true }), " + ROW + ".dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), true");
      await p.until("!!document.querySelector('.menu')", "the menu");
      for (let i = 0; i < 12 && !(await p.ev("new RegExp('^" + word + "').test(document.activeElement.textContent)")); i++) await press(p, "ArrowDown");
      await press(p, "Enter");
      await p.until("(document.querySelector('.sidebar .sb-ghead-t').textContent === 'Pinned') === " + (word === "Pin"), word + " took effect");
      assert.deepEqual(await p.ev(here), [true, key], "after " + word);
    }
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test("touch (390 px): every row shows its pin and its ... button; a tap pins, a long press opens the same menu", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await listPage(390, true, "t6", {}, touch);
  try {
    await p.ev("document.querySelector('.app').classList.remove('app--drawer'), document.dispatchEvent(new CustomEvent('byx:sidebar')), true");      // the drawer opened the real way: listPage only sets its class, which leaves the sidebar inert to touches
    await p.until("!document.querySelector('.sidebar').inert && " + FIRST + ".getBoundingClientRect().left >= 0", "the drawer");
    const pins = await p.ev("[...document.querySelectorAll('.sidebar .sb-block--recent .srow--two')].map((r) => { const b = r.querySelector('.srow-pin').getBoundingClientRect(), i = r.querySelector('.srow-pin svg').getBoundingClientRect(), d = r.querySelector('.srow-more').getBoundingClientRect(), ends = ['.srow-t', '.srow-sub', '.srow-m'].map((c) => r.querySelector(c).getBoundingClientRect().right); return { w: Math.min(b.width, d.width), h: Math.min(b.height, d.height), clear: ends.every((x) => x <= i.left) && b.right <= d.left + 0.5 && d.right <= r.getBoundingClientRect().right + 0.5, row: r.getBoundingClientRect().height }; })");
    assert.ok(pins.length > 1 && pins.every((x) => x.w >= 44 && x.h >= 44 && x.clear && x.row <= 56), "two 44 px targets on every row, side by side, clear of the title and the time: " + JSON.stringify(pins));
    const hash = await p.ev("location.hash"), pinFill = "getComputedStyle(" + FIRST + ".querySelector('.srow-pin svg')).fill";
    assert.equal(await p.ev(pinFill), "none", "an outline while not pinned");
    const tap = async () => { await p.S("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [await at(p, ".srow-pin")] }); await p.S("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); };
    await tap();
    await p.until("document.querySelector('.sidebar .sb-ghead-t').textContent === 'Pinned'", "the Pinned group after a tap");
    assert.notEqual(await p.ev(pinFill), "none", "filled once pinned");
    assert.equal(await p.ev("location.hash"), hash, "the tap opens no chat");
    await tap();
    await p.until("document.querySelector('.sidebar .sb-ghead-t').textContent !== 'Pinned'", "unpinned by a second tap");
    await p.S("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [await at(p, ".srow-more")] }); await p.S("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await p.until("!!document.querySelector('.menu')", "the menu from the ... button");
    assert.equal(await p.ev("location.hash"), hash, "the ... button opens no chat");
    await p.ev("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true");
    await p.until("!document.querySelector('.menu')", "the menu closed");
    await p.S("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [await at(p, "")] });
    await p.until("!!document.querySelector('.menu')", "the long press menu");
    await p.S("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await p.ev("[...document.querySelectorAll('.menu button')].find((b) => b.querySelector('.menu-l').textContent === 'Pin').click(), true");
    await p.until("document.querySelector('.sidebar .sb-ghead-t').textContent === 'Pinned'", "the Pinned group");
    assert.deepEqual(await p.ev(sideways), { page: false, sidebar: false });
    // a keyboard on a touch screen: the focus stays in the row after a pick in its menu
    const row = await p.ev(FIRST + ".getAttribute('data-chat')");
    await p.ev(FIRST + ".focus({ focusVisible: true }), " + FIRST + ".dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), true");
    await p.until("!!document.querySelector('.menu')", "the menu from the keyboard");
    for (let i = 0; i < 12 && !(await p.ev("/^Unpin/.test(document.activeElement.textContent)")); i++) await press(p, "ArrowDown");
    await press(p, "Enter");
    await p.until("document.querySelector('.sidebar .sb-ghead-t').textContent !== 'Pinned'", "no Pinned group");
    assert.equal(await p.ev("(document.activeElement.closest('.srow--two') || document.body).getAttribute('data-chat')"), row, "the focus stays on the chat");
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test("the chat header's pill says what still runs after the main turn ended (1280 px)", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await listPage(1280, false, "t9");
  try {
    await p.until("!!document.querySelector('.chat-title')", "the chat header");
    await p.until("/background/.test((document.querySelector('.chd .pill') || {}).textContent || '')", "the pill");
    assert.equal(await p.ev("document.querySelector('.chd .pill').textContent.trim()"), "Running " + DOT + " 2 background jobs");
  } finally { await p.close(); }
});
