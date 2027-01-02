// The split view in a REAL headless Chrome (skipped when no Chrome or Edge is installed, or the console is not built): one new line in one window must not
// lay out every window's whole transcript again. Owner report 2026-11-30: four windows (the window "+" pressed four times) made the browser lag badly.
// Measured then: a one-line change at the end of one transcript (about 570 rows in each window) cost a 180 ms layout with two windows, 280 ms with three
// and 300 to 550 ms with four, against 6 ms for the same chat on its own. Chrome laid every window's transcript out twice (once at its full height to
// measure it, then at the window's height, the scroll bar coming and going between the two). split.css now holds each row, stack and window at the size the
// layout gives it (contain: size layout) and keeps the transcript's scroll bar room (scrollbar-gutter: stable); ui/mux.js gives each row and stack its
// smallest size so a split too narrow for its windows still scrolls.
// The check is relative, so a slow or busy machine does not fail it: the same page with those rules switched off must be several times slower.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), cp = require("child_process"), os = require("os"), net = require("net");
const { findBrowser } = require("../v2/livebrowser");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");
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
  const port = await free();
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: "1795600000000", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "split-layout-test") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-split-layout-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 60000 });
});
test.after(async () => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(profile, browser); });

/** A fresh tab at width w with this split saved (lib/mux.js state), on the first chat's route. -> { ev, close } */
async function splitPage(mux, w, h = 900) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 60000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; await sleep(800); };
  await load(() => S("Page.navigate", { url: origin + "/v2/#/sessions/" + mux.ids[0] }));
  await ev("localStorage.clear(); localStorage.setItem('byx.v2.mux', " + JSON.stringify(JSON.stringify(mux)) + ")"); await load(() => S("Page.reload"));
  const end = Date.now() + 15000; while (Date.now() < end && (await ev("document.querySelectorAll('.mwin .log .row').length")) < mux.ids.length) await sleep(150);
  return { ev, size: (width) => S("Emulation.setDeviceMetricsOverride", { width, height: h, deviceScaleFactor: 1, mobile: false }), close: () => cdp.send("Target.closeTarget", { targetId }) };
}
const muxOf = (ids, tree = null) => ({ ids, groups: ids.map((id) => ({ u: id, chats: [id], active: id })), focus: ids[0], tree, tabs: {} });

// Every window's transcript grows to about 600 rows (copies of its own), then: the median time of one layout after one short line is added at the end of
// the first window's transcript. Run with split.css as it is, and again with the rules this test guards switched off.
const FILL = "(() => { for (const l of document.querySelectorAll('.mwin .log')) { const rows = [...l.children].filter((x) => x.matches('.row, .job, details, .tevent')); if (!rows.length) continue; let i = 0; while (l.children.length < 600) l.append(rows[i++ % rows.length].cloneNode(true)); } return [...document.querySelectorAll('.mwin .log')].map((l) => l.children.length); })()";
const COST = "(() => { const last = document.querySelector('.mwin .log').lastElementChild, t = []; void document.body.offsetHeight; for (let i = 0; i < 21; i++) { const s = document.createElement('span'); s.textContent = ' line ' + i; last.append(s); const a = performance.now(); void document.body.offsetHeight; t.push(performance.now() - a); } t.sort((a, b) => a - b); return t[10]; })()";
const OFF = ".msplit { contain: none !important; min-width: 0 !important; min-height: 0 !important; } .mwin { contain: none !important; } .mwin .log { scrollbar-gutter: auto !important; }";
async function costs(p) {
  const rows = await p.ev(FILL);
  const on = await p.ev(COST);
  await p.ev("(() => { const s = document.createElement('style'); s.id = 'test-off'; s.textContent = " + JSON.stringify(OFF) + "; document.head.append(s); })()");
  const off = await p.ev(COST);
  await p.ev("document.getElementById('test-off').remove()");
  const again = await p.ev(COST);
  return { rows, on: Math.min(on, again), off };
}

for (const [label, ids] of [["two windows side by side", ["t1", "t4"]], ["three windows side by side", ["t1", "t4", "t7"]], ["four windows, two by two", ["t1", "t4", "t7", "t6"]]]) {
  test("split view, " + label + ": a new line in one window does not lay out every window's transcript again", { skip: SKIP, timeout: 120000 }, async (t) => {
    const p = await splitPage(muxOf(ids), 1600);
    try {
      assert.equal(await p.ev("document.querySelectorAll('.mwin').length"), ids.length);
      assert.deepEqual(await p.ev("[...new Set([...document.querySelectorAll('.msplit, .mwin')].map((x) => getComputedStyle(x).contain))]"), ["size layout"], "every row, stack and window is held at its layout size");
      assert.equal(await p.ev("getComputedStyle(document.querySelector('.mwin .log')).scrollbarGutter"), "stable");
      const c = await costs(p);
      t.diagnostic("one line: " + c.on.toFixed(1) + " ms with the rules, " + c.off.toFixed(1) + " ms without");
      assert.ok(c.rows.every((n) => n >= 600), "the transcripts were filled: " + c.rows);
      assert.ok(c.off > c.on * 4, "with the rules switched off one line costs several times more (" + c.off.toFixed(1) + " ms against " + c.on.toFixed(1) + " ms); if the two are close, the rules no longer do their job");
    } finally { await p.close(); }
  });
}

test("split view: windows too wide for the page still scroll (a row keeps its smallest size), and Large view of a window's browser drops the containment", { skip: SKIP, timeout: 60000 }, async () => {
  const ids = ["t1", "t4", "t7", "t6"];
  const p = await splitPage(muxOf(ids, { d: "r", k: ids, s: [1, 1, 1, 1] }), 1180);
  try {
    const m = await p.ev("(() => { const g = document.querySelector('.mux-grid'), r = document.querySelector('.mux-grid > .msplit'); return { sw: g.scrollWidth, cw: g.clientWidth, mw: getComputedStyle(r).minWidth, wins: [...document.querySelectorAll('.mwin')].map((w) => Math.round(w.getBoundingClientRect().width)) }; })()");
    assert.equal(m.mw, 4 * 280 + 3 * 6 + "px", "the row's smallest size: four windows and three lines");
    assert.ok(m.sw > m.cw, "the split scrolls sideways: " + JSON.stringify(m));
    assert.ok(m.wins.every((w) => w >= 280), "no window is squeezed under its smallest width: " + m.wins);
    const before = await p.ev("(() => { const w = document.querySelector('.mwin'), x = document.createElement('div'); x.className = 'web--big'; x.id = 'test-big'; w.querySelector('.mwin-body').append(x); return [getComputedStyle(w).contain, getComputedStyle(document.querySelector('.mux-grid > .msplit')).contain]; })()");
    assert.deepEqual(before, ["none", "none"], "the window and the rows around it give up the containment while its browser is in Large view (position: fixed must cover the page)");
    assert.equal(await p.ev("document.getElementById('test-big').remove(); getComputedStyle(document.querySelector('.mwin')).contain"), "size layout", "and take it back after");
  } finally { await p.close(); }
});

test("the quick start form fits its box at desktop and phone widths: nothing in it is wider than the box, and the box stays in view", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await splitPage(muxOf(["t1", "t4"]), 1280);
  try {
    await p.ev("(() => { document.querySelector('.ctab-add').click(); document.querySelector('.tp-new').click(); })()");
    for (const w of [1280, 899, 390, 320]) {
      await p.size(w); await sleep(200);
      const m = await p.ev("(() => { const e = document.querySelector('.tpop'), x = e.querySelector('.tp-x').getBoundingClientRect(), b = e.getBoundingClientRect(); return { form: !!e.querySelector('.tp-form'), sw: e.scrollWidth, cw: e.clientWidth, x: x.right <= b.right, box: [b.left, b.top, innerWidth - b.right, innerHeight - b.bottom] }; })()");
      assert.ok(m.form && m.sw <= m.cw && m.x && m.box.every((n) => n >= 0), w + " px: " + JSON.stringify(m));
    }
    // a line under the message (here "Starting…", its create held back) makes the box taller: Start stays in view
    await p.size(1280);
    const s = await p.ev("(() => { const send = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { if (!String(d).includes('v2_term_create')) send.call(this, d); }; const go = document.querySelectorAll('.tp-acts button')[1]; go.click(); return { text: document.querySelector('.tp-msg').textContent, go: go.getBoundingClientRect().bottom, box: document.querySelector('.tpop').getBoundingClientRect().bottom }; })()");
    assert.equal(s.text, "Starting…"); assert.ok(s.go <= s.box, JSON.stringify(s));
  } finally { await p.close(); }
});
