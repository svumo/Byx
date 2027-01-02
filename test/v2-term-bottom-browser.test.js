// The phone Terminal tab in a REAL headless Chrome with mobile emulation (skipped when no Chrome or Edge is installed, or the console
// is not built). It serves the built public/v2 with the fake server (test/fixtures/v2-term/fake-server.js), so nothing live is touched.
// The last row of the terminal must stay above the key dock: FitAddon measures the parent, so padding on it (with border-box) once made it fit one row too many.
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
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: "1795600000000", BYX_FAKE_SERVERS: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "term-bottom-test") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(tmp, "byx-term-bottom-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
});
test.after(async () => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(profile, browser); });

/** A fresh tab on route at width w x h. mobile: phone emulation. Every /term-ws send is recorded in window.__sent. */
async function page(route, w, h, mobile) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile });
  await S("Page.addScriptToEvaluateOnNewDocument", { source: "(() => { const o = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { try { if (String(this.url).includes('/term-ws')) (window.__sent = window.__sent || []).push(String(d)); } catch (e) { /* ignore */ } return o.call(this, d); }; })();" });
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; await sleep(1200); };
  await load(() => S("Page.navigate", { url: origin + "/v2/" + route }));
  await S("Runtime.evaluate", { expression: "localStorage.clear()" }); await load(() => S("Page.reload"));
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const waitFor = async (expr, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(expr); if (v) return v; await sleep(150); } return v; };
  const resize = async (hh) => { await S("Emulation.setDeviceMetricsOverride", { width: w, height: hh, deviceScaleFactor: 1, mobile }); await sleep(900); };
  return { ev, waitFor, S, resize, close: () => cdp.send("Target.closeTarget", { targetId }) };
}
const tabClick = (name) => "(() => { const t = [...document.querySelectorAll('[role=tab]')].find((x) => x.textContent.trim() === " + JSON.stringify(name) + "); if (!t) return false; t.click(); return true; })()";
const resizes = "(window.__sent || []).map((s) => JSON.parse(s)).filter((m) => m.type === 'resize')";
// where the last row ends, where the screen's content ends (its bottom minus the padding), and where the dock begins
const MEASURE = "(() => { const sc = document.querySelector('.raw-screen'), cs = getComputedStyle(sc), r = sc.getBoundingClientRect(), rows = document.querySelectorAll('.xterm-rows > div'), last = rows[rows.length - 1].getBoundingClientRect(), xs = document.querySelector('.xterm-screen').getBoundingClientRect(), dock = document.querySelector('.raw-dock').getBoundingClientRect(); return { rows: rows.length, lastBottom: last.bottom, contentBottom: r.bottom - parseFloat(cs.paddingBottom), dockTop: dock.top, xtermRight: xs.right, contentRight: r.right - parseFloat(cs.paddingRight), vvh: document.documentElement.style.getPropertyValue('--vvh') }; })()";

async function openTerminal(p) {
  await p.waitFor("document.querySelectorAll('[role=tab]').length > 0");
  assert.equal(await p.ev(tabClick("Terminal")), true, "the Terminal tab is there");
  await p.waitFor("document.querySelectorAll('.xterm-rows > div').length > 0 && document.querySelector('.raw-screen').getBoundingClientRect().height > 0");
  await sleep(900);
}

test("phone Terminal tab: the last row ends above the key dock at 844, 700, 600 and 500 px tall, and the columns fit", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page("#/sessions/t1", 390, 844, true);
  try {
    await openTerminal(p);
    for (const hh of [844, 700, 600, 500]) {
      await p.resize(hh);
      const m = await p.ev(MEASURE);
      assert.ok(m.rows >= 5, hh + ": the terminal has rows: " + JSON.stringify(m));
      assert.ok(m.lastBottom <= m.contentBottom + 0.5, hh + ": the last row (" + m.lastBottom + ") is inside the screen's content (" + m.contentBottom + ")");
      assert.ok(m.lastBottom <= m.dockTop + 0.5, hh + ": the last row (" + m.lastBottom + ") is above the dock (" + m.dockTop + ")");
      assert.ok(m.xtermRight <= m.contentRight + 0.5, hh + ": the columns end inside the screen's content: " + m.xtermRight + " vs " + m.contentRight);
      assert.equal(m.vvh, hh + "px", "the app follows the visual viewport");
    }
  } finally { await p.close(); }
});

test("phone Terminal tab: the size is sent again on Chat to Terminal, on visibilitychange and on window focus", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page("#/sessions/t1", 390, 844, true);
  try {
    await openTerminal(p);
    await p.ev("window.__sent = []");
    assert.equal(await p.ev(tabClick("Chat")), true); await sleep(500);
    await p.ev("window.__sent = []");
    assert.equal(await p.ev(tabClick("Terminal")), true);
    await p.waitFor("(" + resizes + ").length > 0");
    const first = await p.ev(resizes); assert.ok(first.length >= 1 && first[0].cols > 0 && first[0].rows > 0, "Chat to Terminal sends the size: " + JSON.stringify(first));
    await sleep(900);
    await p.ev("window.__sent = []"); await p.ev("document.dispatchEvent(new Event('visibilitychange'))"); await sleep(200);
    assert.ok((await p.ev(resizes)).length >= 1, "visibilitychange sends the size");
    await p.ev("window.__sent = []"); await p.ev("window.dispatchEvent(new Event('focus'))"); await sleep(200);
    assert.ok((await p.ev(resizes)).length >= 1, "a window focus sends the size");
  } finally { await p.close(); }
});

test("phone Terminal tab: pinch zoom does not change the rows or the app height", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page("#/sessions/t1", 390, 844, true);
  try {
    await openTerminal(p);
    const before = await p.ev(MEASURE);
    await p.ev("window.__sent = []");
    await p.S("Emulation.setPageScaleFactor", { pageScaleFactor: 2 }); await sleep(1200);
    assert.ok((await p.ev("window.visualViewport.scale")) > 1.5, "the page is zoomed");
    const zoomed = await p.ev(MEASURE);
    assert.equal(zoomed.rows, before.rows, "the same rows while zoomed");
    assert.equal(zoomed.vvh, before.vvh, "the app keeps its height");
    assert.equal((await p.ev(resizes)).filter((m) => m.rows !== before.rows).length, 0, "no smaller size was sent");
    await p.S("Emulation.setPageScaleFactor", { pageScaleFactor: 1 }); await sleep(900);
    assert.equal((await p.ev(MEASURE)).rows, before.rows, "and back at 100%");
  } finally { await p.close(); }
});

test("a wide window never gets --vvh", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await page("#/sessions/t1", 1280, 900, false);
  try {
    await p.waitFor("!!document.querySelector('.app')");
    assert.equal(await p.ev("document.documentElement.style.getPropertyValue('--vvh')"), "");
  } finally { await p.close(); }
});
