// The console's drags in a REAL headless Chrome, with real mouse presses, moves and releases (skipped when no Chrome or Edge is installed, or the console
// is not built). It serves the built public/v2 with the fake server (test/fixtures/v2-term/fake-server.js), so nothing live is touched.
// Each drag here once looked fine in code and did nothing on screen; test/v2-drag.test.js drives the same handlers in the mini DOM.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), cp = require("child_process"), os = require("os"), net = require("net");
const { findBrowser } = require("../v2/livebrowser");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");      // the fake server's live browser never touches the real ~/.byx/chrome-profiles, nor v2-livebrowser's slot (its own subfolder)
const { removeProfile } = require("./helpers/remove-profile");
const { connect } = require("../v2/cdp");

const ROOT = path.join(__dirname, "..");
const CHROME = findBrowser(), BUILT = fs.existsSync(path.join(ROOT, "public", "v2", "index.html"));
const SKIP = !CHROME ? "no Chrome or Edge here" : !BUILT ? "the console is not built (npm run web:build)" : false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

let fake, browser, cdp, origin, profile;
test.before(async () => {
  if (SKIP) return;
  const tmp = os.tmpdir(), port = await free();
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: "1795600000000", BYX_FAKE_SERVERS: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "drag-test") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(tmp, "byx-drag-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
});
test.after(async () => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(profile, browser); });

/** A fresh tab on route at width w. -> { ev(expr), drag(from, to), click(at), reload() } */
async function page(route, w, h = 900) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; await sleep(1200); };
  await load(() => S("Page.navigate", { url: origin + "/v2/" + route }));
  await S("Runtime.evaluate", { expression: "localStorage.clear()" }); await load(() => S("Page.reload"));      // each test starts from the default layout (the tabs share one profile)
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const mouse = (type, x, y) => S("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  const drag = async (a, b, steps = 10) => {
    await S("Input.dispatchMouseEvent", { type: "mouseMoved", x: a.x, y: a.y }); await mouse("mousePressed", a.x, a.y);
    for (let i = 1; i <= steps; i++) { await mouse("mouseMoved", a.x + (b.x - a.x) * i / steps, a.y + (b.y - a.y) * i / steps); await sleep(25); }
    for (let k = 0; k < 4; k++) { await mouse("mouseMoved", b.x + (k % 2), b.y); await sleep(80); }      // the browser's own drag (a chat row) needs a few dragover ticks over the target
    await mouse("mouseReleased", b.x, b.y); await sleep(300);
  };
  const click = async (a) => { await S("Input.dispatchMouseEvent", { type: "mouseMoved", x: a.x, y: a.y }); await mouse("mousePressed", a.x, a.y); await mouse("mouseReleased", a.x, a.y); await sleep(250); };
  const waitFor = async (expr, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(expr); if (v) return v; await sleep(150); } return v; };
  return { ev, drag, click, waitFor, reload: () => load(() => S("Page.reload")), close: () => cdp.send("Target.closeTarget", { targetId }) };
}
// the centre of the first element matching sel whose text includes txt (dy: px from the top instead of the middle)
const at = (sel, txt = "", dy = null) => "(() => { const e = [...document.querySelectorAll(" + JSON.stringify(sel) + ")].find((x) => x.textContent.includes(" + JSON.stringify(txt) + ")); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + Math.min(40, r.width / 2)), y: Math.round(" + (dy == null ? "r.top + r.height / 2" : "r.top + " + dy) + ") }; })()";
const list = (sel, inner) => "[...document.querySelectorAll(" + JSON.stringify(sel) + ")].map((x) => (x.querySelector(" + JSON.stringify(inner) + ") || x).textContent.trim())";

test("sidebar: projects move by drag and the order survives a reload; a click still folds; sections move by drag (machines live in Fleet now); no Reorder with a mouse", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page("#/new", 1280, 1400);      // tall enough that every row is on screen
  try {
    const names = () => p.ev(list(".ph--movable", ".ph-t"));
    await p.waitFor("document.querySelectorAll('.ph--movable').length >= 2");
    const start = await names(); assert.ok(start.length >= 2, "two projects in the fixture: " + start);
    await p.drag(await p.ev(at(".ph--movable", start[start.length - 1])), await p.ev(at(".ph--movable", start[0], 3)));
    const moved = await names(); assert.equal(moved[0], start[start.length - 1], "the last project dropped on the first one's top half is first: " + moved);
    assert.equal(await p.ev("!!document.querySelector('.ph--movable .ph-name[aria-expanded=\"true\"]') && document.querySelectorAll('.ph-name[aria-expanded=\"false\"]').length"), 0, "the drag did not also fold the project it started on");
    await p.reload(); await p.waitFor("document.querySelectorAll('.ph--movable').length >= 2"); assert.deepEqual(await names(), moved, "kept after a reload");
    await p.click(await p.ev(at(".ph--movable .ph-name", moved[0])));
    assert.equal(await p.ev("document.querySelector('.ph--movable .ph-name').getAttribute('aria-expanded')"), "false", "a plain click (no move) still folds the project");
    assert.equal(await p.ev("getComputedStyle(document.querySelector('.sb-reorder')).display"), "none", "a desktop with a mouse has no Reorder button");
    // sections: Projects dragged above Spaces (the chat list stays on top: it has no head of its own in the redesign)
    const blocks = () => p.ev("[...document.querySelectorAll('.sb-scroll > *')].map((b) => (b.className.match(/sb-block--(\\w+)/) || [])[1]).filter(Boolean)");
    const before = await blocks();
    await p.drag(await p.ev(at(".sb-sec--projects .sec-title", "Projects")), await p.ev(at(".sb-sec--spaces", "", 4)));
    const after = await blocks(); assert.deepEqual(after.slice(0, 3), ["recent", "projects", "spaces"], "Projects is now above Spaces, under the chat list: " + before + " -> " + after);
    assert.equal(await p.ev("document.querySelectorAll('.sb-block--servers .srv-row').length"), 0, "no machines in the sidebar");
  } finally { await p.close(); }
});

test("the Reorder button is there on a phone-wide window (touch has no drag)", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await page("#/new", 390, 844);
  try { assert.notEqual(await p.ev("getComputedStyle(document.querySelector('.sb-reorder')).display"), "none"); } finally { await p.close(); }
});

test("details panel: a tab dragged onto the bottom-left place splits the panel", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await page("#/sessions/t4", 1600);
  try {
    await p.waitFor("document.querySelectorAll('.ptab').length >= 5");
    const box = await p.ev("(() => { const r = document.querySelector('.panel').getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; })()");
    await p.drag(await p.ev(at(".ptab", "Files")), { x: Math.round(box.l + box.w * 0.25), y: Math.round(box.t + box.h * 0.8) });
    assert.deepEqual(await p.ev(list(".pane--bl .ptab", ".x")), ["Files"], "Files has its own pane at the bottom left");
    assert.ok(!(await p.ev(list(".pane--tl .ptab", ".x"))).includes("Files"));
    assert.equal(await p.ev("document.querySelectorAll('.pane-drop:not([hidden])').length"), 0, "the drop zones are gone");
  } finally { await p.close(); }
});

test("split view: a chat row drags into the split, a chat tab drags into another window, a window moves by its empty bar", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page("#/sessions/t4", 1600);
  try {
    await p.waitFor("document.querySelectorAll('.srow-split').length >= 2");
    await p.ev("document.querySelector('.srow-split').click()"); await new Promise((r) => setTimeout(r, 500));
    await p.ev("document.querySelector('.srow-split').click()"); await new Promise((r) => setTimeout(r, 700));
    const wins = () => p.ev("[...document.querySelectorAll('.mwin')].map((w) => [...w.querySelectorAll('.ctab')].map((t) => t.dataset.id))");
    const w0 = await wins(); assert.equal(w0.length, 3, "three windows: " + JSON.stringify(w0));
    // a tab onto the second window's tab strip
    const t0 = await p.ev(at(".ctab", "")), strip = await p.ev("(() => { const r = document.querySelectorAll('.mwin .ctab')[1].getBoundingClientRect(); return { x: Math.round(r.right - 8), y: Math.round(r.top + r.height / 2) }; })()");
    await p.drag(t0, strip);
    const w1 = await wins(); assert.equal(w1.length, 2, "the tab joined the other window: " + JSON.stringify(w1)); assert.equal(w1[0].length, 2);
    // a window by its empty bar onto the right side of the other
    const gap = await p.ev("(() => { const r = document.querySelectorAll('.mwin-gap')[1].getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()");
    const first = await p.ev("(() => { const r = document.querySelector('.mwin').getBoundingClientRect(); return { x: Math.round(r.left + 12), y: Math.round(r.top + r.height / 2) }; })()");
    await p.drag(gap, first);
    const w2 = await wins(); assert.deepEqual(w2[0], w1[1], "the second window moved to the left of the first: " + JSON.stringify(w1) + " -> " + JSON.stringify(w2));
    // a sidebar chat row (the browser's own drag) onto the right side of a window
    const row = await p.ev("(() => { const r = [...document.querySelectorAll('.sb-block--recent .srow')].find((x) => !x.classList.contains('srow--split')); if (!r) return null; const b = r.getBoundingClientRect(); return { x: Math.round(b.left + 60), y: Math.round(b.top + b.height / 2) }; })()");
    const right = await p.ev("(() => { const r = document.querySelector('.mwin').getBoundingClientRect(); return { x: Math.round(r.right - 16), y: Math.round(r.top + r.height / 2) }; })()");
    await p.drag(row, right);
    assert.equal((await wins()).length, 3, "the chat opened in a window of its own");
  } finally { await p.close(); }
});

// The edge handles: after a drag the grab strip is on the new edge (and only there), so it drags again. edge = where that pane's edge is drawn now.
const EDGE = { sb: "document.querySelector('.sidebar').getBoundingClientRect().right", pn: "document.querySelector('.panel').getBoundingClientRect().left" };
const edgeX = async (p, k) => Math.round(await p.ev(EDGE[k]));
const onHandle = (p, k, x) => p.ev("!!document.elementFromPoint(" + x + ", 450)?.classList.contains('rz--" + k + "')");
async function dragHandle(p, k, dx) {
  const from = await edgeX(p, k);
  assert.ok(await onHandle(p, k, from), k + ": the handle is on the edge at " + from);
  await p.drag({ x: from, y: 450 }, { x: from + dx, y: 450 });
  return { from, to: await edgeX(p, k) };
}

test("sidebar handle: it moves with the edge after a drag, and drags again from there", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await page("#/new", 1280);
  try {
    await p.waitFor("!!document.querySelector('.rz--sb')");
    const a = await dragHandle(p, "sb", 80);
    assert.ok(Math.abs(a.to - a.from - 80) <= 2, "80px wider: " + JSON.stringify(a));
    assert.ok(await onHandle(p, "sb", a.to), "the handle is at the new edge"); assert.ok(!(await onHandle(p, "sb", a.from)), "and not at the old one");
    const b = await dragHandle(p, "sb", -40);
    assert.ok(Math.abs(b.to - b.from + 40) <= 2, "dragged again: " + JSON.stringify(b));
  } finally { await p.close(); }
});

test("panel handle: the same, unclamped and when a narrow window holds the panel back from its saved width", { skip: SKIP, timeout: 90000 }, async () => {
  for (const [width, dx] of [[1600, -80], [1150, -300]]) {
    const p = await page("#/sessions/t4", width);
    try {
      await p.waitFor("!!document.querySelector('.panel')?.getBoundingClientRect().width");
      const a = await dragHandle(p, "pn", dx);
      assert.ok(a.to < a.from, "wider: " + JSON.stringify(a));
      if (width === 1150) assert.ok(a.from - a.to < 300, "held back by the window: " + JSON.stringify(a));
      assert.ok(await onHandle(p, "pn", a.to), "the handle is at the new edge"); assert.ok(!(await onHandle(p, "pn", a.from)), "and not at the old one");
      const b = await dragHandle(p, "pn", 40);
      assert.ok(Math.abs(b.to - b.from - 40) <= 2, "dragged again: " + JSON.stringify(b));
    } finally { await p.close(); }
  }
});
