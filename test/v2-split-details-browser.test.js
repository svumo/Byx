// The details panel beside the split view, in a REAL headless Chrome (skipped when no Chrome or Edge is installed, or the console is not built).
// The single chat's right-hand details panel (Overview, Files, Browser, Chats) as an option in split view too.
// The split view's header has its own panel button (aria-pressed, kept in localStorage byx.v2.splitPanel); the one panel (app.js) shows the focused
// window's chat and names it at its top; focusing another window or picking another chat tab re-points it. Under 1100 px it opens as a sheet with a close button.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), cp = require("child_process"), os = require("os");
const { findBrowser } = require("../v2/livebrowser");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");
const { removeProfile } = require("./helpers/remove-profile");
const { connect } = require("../v2/cdp");
const net = require("net");
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
async function startFake(env) {
  const port = await free();
  const proc = cp.spawn(process.execPath, [path.join(__dirname, "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: path.join(__dirname, ".."), env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; proc.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); proc.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  return { proc, port };
}

const ROOT = path.join(__dirname, "..");
const CHROME = findBrowser(), BUILT = fs.existsSync(path.join(ROOT, "public", "v2", "index.html"));
const SKIP = !CHROME ? "no Chrome or Edge here" : !BUILT ? "the console is not built (npm run web:build)" : false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let fake, browser, cdp, origin, profile;
test.before(async () => {
  if (SKIP) return;
  const started = await startFake({ BYX_FAKE_NOW: "1795600000000", BYX_FAKE_FULL: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "split-details-test") }); fake = started.proc;
  origin = "http://127.0.0.1:" + started.port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-split-details-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 60000 });
});
test.after(async () => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(profile, browser); });

/** The chats have arrived: their tabs show their own titles. Before that a click is lost in the redraw, and every title is the same placeholder (seen on a loaded machine). */
const named = async (p) => { const ok = await p.until("(() => new Set([" + ["t4", "t7", "t6"].map((id) => titleOf(id)).join(", ") + "]).size === 3 ? 1 : null)()"); assert.ok(ok, "the chats loaded"); };
// two windows: t4 alone, and t7 with t6 behind a tab (three different titles in the fake data)
const MUX = { ids: ["t4", "t7"], groups: [{ u: "t4", chats: ["t4"], active: "t4" }, { u: "t7", chats: ["t7", "t6"], active: "t7" }], focus: "t4", tree: null, tabs: {} };

async function page(w, h = 900, extra = {}) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 60000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; await sleep(900); };
  await load(() => S("Page.navigate", { url: origin + "/v2/#/sessions/t4" }));
  const ls = { "byx.v2.mux": JSON.stringify(MUX), ...extra };
  await ev("localStorage.clear(); " + Object.entries(ls).map(([k, v]) => "localStorage.setItem(" + JSON.stringify(k) + ", " + JSON.stringify(v) + ")").join("; "));
  await load(() => S("Page.reload"));
  const until = async (expr, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(expr); if (v) return v; await sleep(120); } return v; };
  await until("document.querySelectorAll('.mwin').length === 2");
  // the windows draw from the saved layout before the chat list arrives, with "Claude terminal" on every tab: wait for the real titles
  await until("(() => { const t = [...document.querySelectorAll('.mwin .ctab-t')]; return t.length === 3 && t.every((x) => x.textContent !== 'Claude terminal'); })()");
  return { ev, until, reload: () => load(() => S("Page.reload")), close: () => cdp.send("Target.closeTarget", { targetId }) };
}
const STATE = "(() => { const b = document.querySelector('.mux-panel'), p = document.querySelector('.app > .panel'), r = p && p.getBoundingClientRect(); return { pressed: b && b.getAttribute('aria-pressed'), shown: !!p && getComputedStyle(p).display !== 'none' && r.width > 0, title: p ? (p.querySelector('.panel-dh-s') || {}).textContent : null, headShown: !!p && getComputedStyle(p.querySelector('.panel-dh')).display !== 'none', saved: localStorage.getItem('byx.v2.splitPanel'), right: r ? Math.round(r.right) : 0, left: r ? Math.round(r.left) : 0, gridRight: Math.round(document.querySelector('.mux-grid').getBoundingClientRect().right), sheet: document.querySelector('.app').classList.contains('app--sheet'), tabs: p ? [...p.querySelectorAll('.ptab')].filter((x) => x.offsetParent).map((x) => x.textContent) : [] }; })()";
const titleOf = (id) => "document.querySelector('.mwin .ctab[data-id=\"" + id + "\"] .ctab-t').textContent";

test("split view: the panel button turns the details panel on beside the windows, and the choice is remembered", { skip: SKIP }, async () => {
  const p = await page(1600);
  try {
    let s = await p.ev(STATE);
    assert.equal(s.pressed, "false", "off until turned on"); assert.equal(s.shown, false);
    await p.ev("document.querySelector('.mux-panel').click()");
    s = await p.until("(() => { const s = " + STATE + "; return s.shown ? s : null; })()");
    assert.ok(s && s.shown, "the panel shows"); assert.equal(s.pressed, "true"); assert.equal(s.saved, "1");
    assert.ok(s.left >= s.gridRight - 2, "the panel sits at the right of the split area (windows shrank): " + s.left + " vs " + s.gridRight);
    assert.ok(s.headShown, "the panel names the chat it follows"); assert.equal(s.title, await p.ev(titleOf("t4")));
    assert.deepEqual(s.tabs.slice().sort(), ["Browser", "Chats", "Files", "Overview"]);
    await p.reload(); await p.until("document.querySelectorAll('.mwin').length === 2");
    s = await p.until("(() => { const s = " + STATE + "; return s.shown ? s : null; })()");
    assert.ok(s && s.shown && s.pressed === "true", "still on after a reload");
    await p.ev("document.querySelector('.mux-panel').click()");
    s = await p.until("(() => { const s = " + STATE + "; return s.shown ? null : s; })()");
    assert.equal(s.shown, false); assert.equal(s.saved, "0"); assert.equal(s.pressed, "false");
  } finally { await p.close(); }
});

test("split view: the panel follows the focused window, and the chat tab picked in it", { skip: SKIP }, async () => {
  const p = await page(1600, 900, { "byx.v2.splitPanel": "1" });
  try {
    await named(p);
    const t4 = await p.ev(titleOf("t4")), t7 = await p.ev(titleOf("t7")), t6 = await p.ev(titleOf("t6"));
    assert.equal(new Set([t4, t7, t6]).size, 3, "three different titles: " + [t4, t7, t6]);
    assert.equal((await p.until("(() => { const s = " + STATE + "; return s.shown ? s : null; })()")).title, t4);
    const second = "[...document.querySelectorAll('.mwin')].find((w) => w.querySelector('.ctab[data-id=\"t7\"]'))";
    await p.ev("(() => { const w = " + second + "; w.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); })()");
    assert.equal(await p.until("(() => { const s = " + STATE + "; return s.title === " + JSON.stringify(t7) + " ? s.title : null; })()"), t7, "focusing the other window re-points the panel");
    await p.ev("document.querySelector('.mwin .ctab[data-id=\"t6\"]').click()");
    assert.equal(await p.until("(() => { const s = " + STATE + "; return s.title === " + JSON.stringify(t6) + " ? s.title : null; })()"), t6, "picking another chat tab in the focused window re-points the panel");
    assert.equal(await p.ev("document.querySelectorAll('.app > .panel, .app aside.panel').length"), 1, "one panel, re-pointed");
  } finally { await p.close(); }
});

test("split view under 1100 px: the panel button opens the details as a sheet with a close button", { skip: SKIP }, async () => {
  const p = await page(900, 900, { "byx.v2.splitPanel": "1" });
  try {
    let s = await p.ev(STATE);
    assert.equal(s.shown, false, "a narrow window never opens with the windows covered");
    await named(p);
    await p.ev("document.querySelector('.mux-panel').click()");
    s = await p.until("(() => { const s = " + STATE + "; return s.sheet && s.shown ? s : null; })()");
    assert.ok(s, "the sheet opens"); assert.equal(s.pressed, "true"); assert.equal(s.title, await p.ev(titleOf("t4")));
    assert.ok(await p.ev("(() => { const x = document.querySelector('.app > .panel .panel-x'); return !!x && x.getBoundingClientRect().width > 0; })()"), "a close button");
    await p.ev("document.querySelector('.app > .panel .panel-x').click()");
    s = await p.until("(() => { const s = " + STATE + "; return !s.sheet ? s : null; })()");
    assert.ok(s && !s.shown && s.pressed === "false", "closed");
  } finally { await p.close(); }
});
