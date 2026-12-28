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

let fake, cdp, mouse, origin;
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
  mouse = await launch(["--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4"]);      // headless Chrome may report no mouse: the pin button only shows with one
});
test.after(() => { for (const b of launched) { try { b.cdp && b.cdp.close && b.cdp.close(); } catch { /* gone */ } try { b.proc.kill(); } catch { /* gone */ } try { fs.rmSync(b.dir, { recursive: true, force: true }); } catch { /* busy */ } } try { fake && fake.kill(); } catch { /* gone */ } });

/** A fresh tab at width w on chat `id`, the sidebar (or the phone drawer) showing. -> { ev, until, errors, close } */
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
  return { ev, until, errors, close: () => chrome.send("Target.closeTarget", { targetId }) };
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

test("pin a chat (1280 px, mouse): hover moves no title, keyboard keeps the focus, a 200 px sidebar does not overflow", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await listPage(1280, false, "t6", { "byx.v2.sidebar": JSON.stringify({ width: 200 }) }, mouse);
  try {
    const first = "document.querySelector('.sidebar .sb-block--recent .srow--two')";
    const box = "(() => { const r = " + first + ".querySelector('.srow-t').getBoundingClientRect(); return [r.x, r.y, r.width]; })()";
    const before = await p.ev(box);
    await p.ev(first + ".querySelector('.srow-pin').focus({ focusVisible: true }), true");
    assert.deepEqual(await p.ev(box), before, "the title does not move when the buttons show");
    const [pin, more] = await p.ev("['.srow-pin', '.srow-more'].map((c) => { const r = " + first + ".querySelector(c).getBoundingClientRect(); return { l: r.left, r: r.right, w: r.width }; })");
    assert.ok(pin.w === 26 && pin.r <= more.l + 0.5, "side by side: " + JSON.stringify([pin, more]));
    const title = await p.ev(first + ".querySelector('.srow-t').textContent");
    await p.ev(first + ".querySelector('.srow-pin').click(), true");
    await p.until("document.querySelector('.sidebar .sb-ghead-t').textContent === 'Pinned'", "the Pinned group");
    assert.equal(await p.ev("document.activeElement.getAttribute('aria-label')"), "Unpin " + title);
    const fill = (sel) => p.ev("getComputedStyle(document.querySelector(" + JSON.stringify(".sidebar " + sel + " svg") + ")).fill");
    assert.equal(await fill(".srow-pin:not(.on)"), "none", "an outline while not pinned");
    assert.notEqual(await fill(".srow-pin.on"), "none", "filled once pinned");
    assert.equal(await p.ev("document.querySelectorAll('.sidebar .srow-pinned').length"), 1, "the pinned row keeps its mark");
    assert.deepEqual(await p.ev(sideways), { page: false, sidebar: false });
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test("the pin button is not shown on touch (390 px)", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await listPage(390, true, "t6");
  try { assert.equal(await p.ev("getComputedStyle(document.querySelector('.sidebar .srow-pin')).display"), "none"); } finally { await p.close(); }
});

test("the chat header's pill says what still runs after the main turn ended (1280 px)", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await listPage(1280, false, "t9");
  try {
    await p.until("!!document.querySelector('.chat-title')", "the chat header");
    await p.until("/background/.test((document.querySelector('.chd .pill') || {}).textContent || '')", "the pill");
    assert.equal(await p.ev("document.querySelector('.chd .pill').textContent.trim()"), "Running " + DOT + " 2 background jobs");
  } finally { await p.close(); }
});
