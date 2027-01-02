// The done sound in a REAL headless Chrome or Edge, with real mouse and key events (skipped when no browser is installed, or the console is not built).
// It serves the built public/v2 with the fake server (test/fixtures/v2-term/fake-server.js), so nothing live is touched, and a chat really goes running -> idle there
// (a second socket sends it a message, as another window would). AudioContext and OscillatorNode.prototype.start are wrapped before the page's own scripts run,
// so the counts below are what the browser was asked to play. test/v2-done-sound.test.js drives the same modules in node.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), cp = require("child_process"), os = require("os"), net = require("net");
const WebSocket = require("ws");
const { findBrowser } = require("../v2/livebrowser");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");
const { removeProfile } = require("./helpers/remove-profile");
const { connect } = require("../v2/cdp");

const ROOT = path.join(__dirname, "..");
const CHROME = findBrowser(), BUILT = fs.existsSync(path.join(ROOT, "public", "v2", "index.html"));
const SKIP = !CHROME ? "no Chrome or Edge here" : !BUILT ? "the console is not built (npm run web:build)" : false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

// Runs in every new document before its scripts: records each AudioContext (state when made) and each oscillator start (with its frequency and time), the chat states the page
// receives (with the time they arrived), and every socket message type.
const INSTRUMENT = "(" + function () {
  if (window.__audio) return;
  if (window.__noLocks) Object.defineProperty(Navigator.prototype, "locks", { get() { return undefined; }, configurable: true });      // a page without the Web Locks API (an old browser): no claim, the tab plays by itself
  window.__errs = []; window.addEventListener("error", (e) => window.__errs.push(String(e.message))); window.addEventListener("unhandledrejection", (e) => window.__errs.push(String(e.reason)));
  const A = window.__audio = { ctx: [], starts: [], states: [], stamps: {}, types: [] };
  const Orig = window.AudioContext;
  if (Orig) {
    const wrap = (C) => new Proxy(C, { construct(t, args, nt) { const c = Reflect.construct(t, args, nt); A.ctx.push({ born: c.state }); A.live = c; return c; } });
    const same = window.webkitAudioContext === Orig; window.AudioContext = wrap(Orig); if (same) window.webkitAudioContext = window.AudioContext;
  }
  const sv = AudioParam.prototype.setValueAtTime; AudioParam.prototype.setValueAtTime = function (v) { (this.__sets = this.__sets || []).push(v); return sv.apply(this, arguments); };
  const st = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function () { A.starts.push({ freq: (this.frequency.__sets || [this.frequency.value]).slice(-1)[0], state: this.context.state, at: performance.now() }); return st.apply(this, arguments); };
  const hf = Document.prototype.hasFocus; Document.prototype.hasFocus = function () { return window.__noFocus ? false : hf.call(this); };      // a window that another app has in front (tabs of a headless browser all report focus)
  const OW = window.WebSocket;
  window.WebSocket = new Proxy(OW, { construct(t, args, nt) { const s = Reflect.construct(t, args, nt); s.addEventListener("message", (e) => { try { const m = JSON.parse(e.data); if (m && typeof m.type === "string") { A.types.push(m.type); if (m.type === "v2_term_state") { A.states.push(m.id + ":" + m.status); A.stamps[m.id + ":" + m.status] = performance.now(); } } } catch { /* not json */ } }); return s; } });
}.toString() + ")();";

let fake, browser, cdp, origin, profile, port, driver;
test.before(async () => {
  if (SKIP) return;
  port = await free();
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: "1795600000000", BYX_FAKE_SERVERS: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "done-sound-test") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  driver = new WebSocket("ws://127.0.0.1:" + port + "/ws"); await new Promise((res, rej) => { driver.on("open", res); driver.on("error", rej); });
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-sound-test-"));
  // no --autoplay-policy flag: the browser's own rule (silent until the page has had a click or a key) is part of what is tested
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-features=CalculateNativeWinOcclusion", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
});
test.after(async () => { try { driver && driver.close(); } catch { /* gone */ } try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(profile, browser); });

const SW1 = '.snd-wrap .switch[aria-label="Play a sound when a chat finishes"]', SW2 = ".snd-wrap .switch[aria-label=\"Also for the chat I'm viewing\"]", TESTBTN = ".snd-wrap button.btn";
/** Polls fn until it returns something truthy (returns it), or throws with what after ms. No fixed sleeps: a slow machine only takes longer. */
async function until(fn, what, ms = 20000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error("timed out waiting for " + what); await sleep(50); } }
const DESKTOP_SCRIPT = "window.__BYX_DESKTOP__ = { baseUrl: location.origin, headers: { 'X-Byx-Launch': 'x'.repeat(40) } };";

/**
 * A fresh tab. prefs: the stored setting before it loads (null: nothing stored). o.hash: the page (default Settings > Notifications). o.focus: focus emulation on (a window in front
 * with the keyboard focus) or off (another window has it). o.desktop: Byx Desktop's console with the made-up Linked Servers (the dev flag), as the shell hands it over.
 */
async function page(prefs, o = {}) {
  const hash = o.hash || "#/settings/notify", focus = o.focus !== false, scale = o.slow ? 6 : 1;      // slow: a heavily loaded machine (a VM with two tabs): every call and every wait gets six times as long
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 * scale });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await S("Emulation.setFocusEmulationEnabled", { enabled: focus });
  await S("Page.addScriptToEvaluateOnNewDocument", { source: (o.noLocks ? "window.__noLocks = true;" : "") + INSTRUMENT + (focus ? "" : "window.__noFocus = true;") });
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  /** loaded and drawn: the chat list has arrived and the sidebar shows it (the sound only watches once the list is loaded), and the Sound group when the page is Settings */
  const ready = () => until(() => ev("(() => !!window.__audio && window.__audio.types.includes('v2_term_list') && !!document.querySelector('a.srow[href=\"#/sessions/t1\"]') && (location.hash.startsWith('#/settings') ? !!document.querySelector('.snd-wrap') : true))()"), "the console to load " + hash, 20000 * scale);
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000 * scale).catch(() => null); await fn(); await fired; await ready(); };
  await load(() => S("Page.navigate", { url: origin + "/v2/" + hash }));
  await ev(prefs ? "localStorage.setItem('byx.v2.doneSound', " + JSON.stringify(JSON.stringify(prefs)) + ")" : "localStorage.removeItem('byx.v2.doneSound')");
  await ev("localStorage.setItem('byx.dev.soundTrace', '1')");      // the page keeps what the sound decided in window.__byxSoundTrace (diag() prints it when a test fails)
  if (o.desktop) {
    await ev("localStorage.setItem('byx.v2.serverSwitching', '1'); localStorage.setItem('byx.dev.mockServers', '1')");
    await S("Page.addScriptToEvaluateOnNewDocument", { source: DESKTOP_SCRIPT });
  }
  await load(() => S("Page.reload"));
  const mouse = (type, x, y) => S("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  const clickAt = async (x, y) => { await S("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }); await mouse("mousePressed", x, y); await mouse("mouseReleased", x, y); };
  // a real mouse click on the middle of sel, once it is in the same place twice and on top there; a click that did not reach it is an error
  const clickSel = async (sel) => {
    const spot = () => ev("(() => { const e = document.querySelector(" + JSON.stringify(sel) + "); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2); const hit = document.elementFromPoint(x, y); return { x, y, hit: !!hit && (hit === e || e.contains(hit)) }; })()");
    let a = null;
    for (const end = Date.now() + 10000 * scale; ;) {
      const before = await spot(); await sleep(100); a = await spot();
      if (before && a && a.hit && before.x === a.x && before.y === a.y) break;
      if (Date.now() > end) throw new Error(!a ? "no element " + sel : !a.hit ? "element covered: " + sel : "element never stopped moving: " + sel);
    }
    await ev("(() => { window.__clicked = false; document.querySelector(" + JSON.stringify(sel) + ").addEventListener('click', () => { window.__clicked = true; }, { capture: true, once: true }); })()");
    await clickAt(a.x, a.y);
    if (!(await ev("window.__clicked"))) throw new Error("the click did not reach " + sel + " at " + a.x + "," + a.y + " (it moved or was covered between the reading and the click)");
  };
  /** a real click on a spot of the page that does nothing (not a link, button, field or terminal): it only counts as the user's first click for the browser's audio rule */
  const clickBlank = async () => {
    const pt = await ev("(() => { for (let y = 8; y < 880; y += 24) for (let x = 8; x < 1270; x += 24) { const e = document.elementFromPoint(x, y); if (e && !e.closest('a, button, input, textarea, select, [role], [tabindex], [contenteditable], .xterm, .raw-screen, .composer, .switch')) return { x, y }; } return null; })()");
    if (!pt) throw new Error("no blank spot to click"); await clickAt(pt.x, pt.y);
  };
  const press = async (k, code, vk, text) => { await S("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) }); await S("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk }); };
  const audio = () => ev("(() => { const A = window.__audio; return { ctx: A.ctx, state: A.live ? A.live.state : null, starts: A.starts, states: A.states.length }; })()");
  const seen = () => ev("window.__audio.states.length");
  /** the page has been told chat id went running, then idle, after the point mark = (await seen()) taken before the message was sent. Resolves with the time (page clock) the idle arrived. */
  const finished = (id, mark, ms = 20000 * scale) => until(() => ev("(() => { const s = window.__audio.states.slice(" + mark + "), r = s.indexOf(" + JSON.stringify(id + ":running") + "); return r >= 0 && s.indexOf(" + JSON.stringify(id + ":idle") + ", r) > r ? window.__audio.stamps[" + JSON.stringify(id + ":idle") + "] : 0; })()"), id + " to finish in the page", ms);
  const sound = () => ev("(() => { const w = document.querySelector('.snd-wrap'); if (!w) return null; const prev = w.previousElementSibling, a = w.getBoundingClientRect(), b = prev ? prev.getBoundingClientRect() : null; return { h3: (w.querySelector('h3') || {}).textContent, d: (w.querySelector('p.d') || {}).textContent || null, rows: [...w.querySelectorAll('.li')].map((li) => ({ title: (li.querySelector('b') || {}).textContent || null, sub: (li.querySelector('small') || {}).textContent || null, sw: li.querySelector('.switch') ? li.querySelector('.switch').getAttribute('aria-checked') : null, btn: (li.querySelector('button.btn') || {}).textContent || null })), gapAbove: b ? Math.round(a.top - b.bottom) : null, ls: localStorage.getItem('byx.v2.doneSound') }; })()");
  const state = () => ev("({ focus: document.hasFocus(), visible: document.visibilityState, hash: location.hash, desktop: !!document.querySelector('.titlebar, .sidebar .machine, [data-machine]') })");
  return { ev, clickSel, clickBlank, press, audio, seen, finished, sound, state, until: (fn, what, ms = 20000 * scale) => until(fn, what, ms), close: () => cdp.send("Target.closeTarget", { targetId }), reload: () => load(() => S("Page.reload")) };
}
/** another window sends chat id a message: the fake server runs it (running now, idle about 3 s later) and tells every window */
const send = (id) => driver.send(JSON.stringify({ type: "v2_term_send", id, text: "x" }));
const chimes = (a) => a.starts.length / 2;
const total = async (...ps) => { let n = 0; for (const p of ps) n += chimes(await p.audio()); return n; };
/**
 * What each tab knew when a two-tab test failed: whether the page is in front (focus, visibility), which claim path ran (Web Locks or none: "path" in the first trace entry), and every decision
 * the sound made with its time (epoch ms, the same clock in all tabs): which chats it found, which it skipped because the tab shows them or another tab does, who won each claim. Printed with the failure.
 */
async function diag(ps) {
  const out = [];
  for (const [i, p] of ps.entries()) {
    try { out.push("tab " + (i + 1) + ": " + JSON.stringify(await p.ev("({ focus: document.hasFocus(), visible: document.visibilityState, secureContext: window.isSecureContext, webLocks: typeof navigator.locks, noFocusOverride: !!window.__noFocus, pageNow: Math.round(performance.now()), arrived: Object.fromEntries(Object.entries(window.__audio.stamps).map(([k, v]) => [k, Math.round(v)])), chimeStarts: window.__audio.starts.map((s) => Math.round(s.at)), trace: window.__byxSoundTrace || null })"))); }
    catch (e) { out.push("tab " + (i + 1) + ": no diagnostics (" + e.message + ")"); }
  }
  return out.join("\n");
}
/** runs fn; when it fails, the failure carries diag(ps) */
async function withDiag(ps, fn) {
  try { return await fn(); }
  catch (e) {
    const d = await diag(ps).catch(() => "");
    console.error("--- diagnostics: claim path, focus, visibility and every decision of each tab ---\n" + d);      // the whole log, line by line
    // the test runner prints only the first line of a failure's message: the diagnostics are part of that line (one line, tabs split by " || ")
    e.message = String(e.message).split("\n")[0] + " || DIAGNOSTICS " + d.split("\n").join(" || ");
    throw e;
  }
}
/** a finish of chat id in page(s) ps: waits until every page has seen it, and returns the time (page clock) it arrived in the first */
async function finishIn(id, ...ps) { const marks = []; for (const p of ps) marks.push(await p.seen()); send(id); let at = 0; for (let i = 0; i < ps.length; i++) { const t = await ps[i].finished(id, marks[i]); if (!i) at = t; } return at; }
/** the app's gap between two chimes is 1.5 s: waits (polls the page clock) until it is over, so the next finish is not dropped for being too close */
const pastGap = (p, since) => p.until(() => p.ev("performance.now() - " + since + " > 1700"), "the gap between chimes");

test("off by default: the Sound group reads right, a click makes no AudioContext, a finish plays nothing; the test button plays the two notes and leaves no audio running", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page(null);
  try {
    const s = await p.sound();
    assert.equal(s.h3, "Sound"); assert.equal(s.d, "Plays on this device only, in the open Byx window.");
    assert.equal(s.rows.length, 2, "the switch and the test button only (no sub-switch while it is off): " + JSON.stringify(s.rows));
    assert.equal(s.rows[0].title, "Play a sound when a chat finishes"); assert.equal(s.rows[0].sub, "Also plays when a chat needs you or fails."); assert.equal(s.rows[0].sw, "false");
    assert.equal(s.rows[1].title, null, "the test row has no label of its own"); assert.equal(s.rows[1].btn, "Play test sound");
    assert.ok(s.gapAbove >= 16, "room above the Sound heading: " + s.gapAbove); assert.equal(s.ls, null, "nothing stored until it is changed");
    await p.clickSel(".snd-wrap h3");
    assert.equal((await p.audio()).ctx.length, 0, "a click anywhere makes no AudioContext while the setting is off");
    // a finish while off: the next finish (a later message, in order) has been processed too before anything is checked
    const at = await finishIn("t1", p); await pastGap(p, at); await finishIn("t4", p);
    const off = await p.audio(); assert.equal(chimes(off), 0, "finishes play nothing while off"); assert.equal(off.ctx.length, 0, "and make no AudioContext");
    await p.clickSel(TESTBTN);
    const a = await p.until(async () => { const x = await p.audio(); return x.starts.length >= 2 ? x : null; }, "the test sound");
    assert.deepEqual(a.starts.map((x) => x.freq), [659.25, 880], "E5 then A5"); assert.equal(a.ctx.length, 1); assert.ok(a.starts.every((x) => x.state === "running"));
    await p.until(async () => (await p.audio()).state === "closed", "the context to be closed again (the setting is off)");
  } finally { await p.close(); }
});

test("on: a real running -> idle plays one chime; the context is suspended after it and closed when the switch goes off; the sub-switch shows only while on; nothing plays on load", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page(null);
  try {
    await p.clickSel(SW1);
    // the click re-draws the group a moment later: wait for the sub-switch row instead of reading the page at once (a loaded machine read it too early)
    await p.until(async () => { const x = await p.sound(); return x && x.rows.length === 3 ? x : null; }, "the sub-switch to show after the switch went on");
    const s = await p.sound();
    assert.equal(s.rows.length, 3); assert.equal(s.rows[0].sw, "true"); assert.equal(s.rows[1].title, "Also for the chat I'm viewing"); assert.equal(s.rows[1].sw, "false"); assert.match(s.ls, /"on":true/);
    assert.equal(chimes(await p.audio()), 0, "turning it on plays nothing");
    const at = await finishIn("t1", p);
    const a = await p.until(async () => { const x = await p.audio(); return x.starts.length >= 2 ? x : null; }, "the chime");
    assert.equal(chimes(a), 1, "one chime for one finish: " + JSON.stringify(a.starts)); assert.deepEqual(a.starts.map((x) => x.freq), [659.25, 880]); assert.ok(a.starts.every((x) => x.state === "running"));
    assert.ok(a.starts[0].at > at, "after the finish arrived");
    await p.until(async () => (await p.audio()).state === "suspended", "the context to be suspended after the chime");
    await pastGap(p, at); await finishIn("t4", p);
    await p.until(async () => chimes(await p.audio()) === 2, "the next chime, after the context was woken again");
    await p.reload(); assert.equal(chimes(await p.audio()), 0, "nothing plays on a reload");
    await p.clickSel(SW1); assert.equal((await p.sound()).rows.length, 2, "off again hides the sub-switch");
    await p.until(async () => (await p.audio()).state === "closed", "the context to be closed when the switch went off (a click made it again after the reload)").catch(async () => { assert.equal((await p.audio()).ctx.length, 0, "no context was made after the reload, so there is none to close"); });
  } finally { await p.close(); }
});

test("keyboard: pressing a switch with the space bar keeps the focus on that switch", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page(null);
  try {
    const focused = () => p.ev("(document.activeElement && document.activeElement.getAttribute('aria-label')) || null");
    await p.ev("document.querySelector(" + JSON.stringify(SW1) + ").focus()");
    await p.press(" ", "Space", 32, " ");
    await p.until(async () => (await p.sound()).rows.length === 3, "the sub-switch to appear");
    assert.equal(await focused(), "Play a sound when a chat finishes", "focus stays on the main switch after it was turned on");
    await p.ev("document.querySelector(" + JSON.stringify(SW2) + ").focus()");
    await p.press(" ", "Space", 32, " ");
    await p.until(async () => (await p.sound()).rows[1].sw === "true", "the sub-switch to turn on");
    assert.equal(await focused(), "Also for the chat I'm viewing", "focus stays on the sub-switch");
    await p.ev("document.querySelector(" + JSON.stringify(SW1) + ").focus()");
    await p.press(" ", "Space", 32, " ");
    await p.until(async () => (await p.sound()).rows.length === 2, "the sub-switch to go");
    assert.equal(await focused(), "Play a sound when a chat finishes", "focus stays on the main switch after it was turned off");
  } finally { await p.close(); }
});

test("two tabs of one browser, both clicked: each finish plays in exactly one of them", { skip: SKIP, timeout: 600000 }, async () => {
  const one = await page({ on: true, alsoViewed: false }, { slow: true }), two = await page({ on: true, alsoViewed: false }, { slow: true });
  try {
    await withDiag([one, two], async () => {
      await one.clickBlank(); await two.clickBlank();      // each tab has had a click, so each could play
      let n = 0;
      for (const id of ["t1", "t4", "t1"]) {
        const at = await finishIn(id, one, two); n++;
        await one.until(async () => (await total(one, two)) >= n, id + ": a chime");
        await pastGap(one, at);      // the next finish comes after the gap; a second chime for this one would have been made long before
        assert.equal(await total(one, two), n, id + ": one chime across both tabs, not two (tab 1 " + chimes(await one.audio()) + ", tab 2 " + chimes(await two.audio()) + ")");
      }
    });
  } finally { await one.close(); await two.close(); }
});

test("a page without the Web Locks API: one tab still plays one chime for each finish and throws nothing", { skip: SKIP, timeout: 180000 }, async () => {
  const p = await page({ on: true, alsoViewed: false }, { noLocks: true, slow: true });
  try {
    await withDiag([p], async () => {
      assert.equal(await p.ev("typeof navigator.locks"), "undefined", "the page has no Web Locks");
      await p.clickBlank();
      await p.until(async () => (await p.audio()).ctx.length === 1, "the audio");
      assert.equal(await p.ev("(window.__byxSoundTrace || []).find((e) => e.ev === 'init').path"), "none", "no Web Locks: no claim");
      let n = 0;
      for (const id of ["t1", "t4", "t1"]) {
        const at = await finishIn(id, p); n++;
        await p.until(async () => chimes(await p.audio()) >= n, id + ": a chime");
        await pastGap(p, at);
        assert.equal(chimes(await p.audio()), n, id + ": one chime, not two");
      }
      assert.deepEqual(await p.ev("window.__errs"), [], "no error in the page");
      assert.equal(await p.ev("Object.keys(localStorage).filter((k) => k.startsWith('byx.v2.dingClaim')).length"), 0, "and no claim entry in storage");
    });
  } finally { await p.close(); }
});

test("two tabs, one of them with no click yet: the tab that can play plays, and the tab that cannot does not hold the turn", { skip: SKIP, timeout: 180000 }, async () => {
  const silent = await page({ on: true, alsoViewed: false }), clicked = await page({ on: true, alsoViewed: false });
  try {
    await clicked.clickBlank();      // only this tab has had a click; the silent one was loaded first, so it would be first to claim
    await clicked.until(async () => (await clicked.audio()).ctx.length === 1, "the clicked tab to make its audio");
    const at = await finishIn("t1", silent, clicked);
    await clicked.until(async () => chimes(await clicked.audio()) === 1, "the clicked tab to chime");
    await pastGap(clicked, at); await finishIn("t4", silent, clicked);
    await clicked.until(async () => chimes(await clicked.audio()) === 2, "the clicked tab to chime again");
    const s = await silent.audio();
    assert.equal(chimes(s), 0, "the tab with no click plays nothing: " + JSON.stringify(s.starts)); assert.ok(s.ctx.length === 0 || s.state !== "running", "and its audio is not running");
  } finally { await silent.close(); await clicked.close(); }
});

test("no click on the page yet: a finish the browser would silence is dropped, and plays nothing later on the first click; the next finish plays", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page({ on: true, alsoViewed: false });
  try {
    const at = await finishIn("t1", p);
    const a = await p.audio();
    if (a.ctx.length && a.ctx[0].born === "running") return;      // a browser that lets a page with no click play: nothing to drop
    await pastGap(p, at); await finishIn("t4", p);      // a later finish has been processed too
    assert.equal(chimes(await p.audio()), 0, "no oscillator was made on a silent context");
    await p.press("Shift", "ShiftLeft", 16);      // not a user action for the browser
    await p.ev("new Promise((r) => setTimeout(r, 300))");
    assert.notEqual((await p.audio()).state, "running", "Shift alone does not wake the audio");
    await p.clickBlank();
    await p.until(async () => (await p.audio()).state === "running", "the first click to wake the audio");
    assert.equal(chimes(await p.audio()), 0, "and the earlier finishes do not play late, all at once");
    await finishIn("t4", p);
    await p.until(async () => chimes(await p.audio()) === 1, "the next finish to play once");
  } finally { await p.close(); }
});

// ---- the wiring in app.js: what is on screen, the window focus and Linked Servers

test("the chat on screen in the window in front stays quiet; a chat nobody is looking at chimes; 'Also for the chat I'm viewing' makes the shown chat chime", { skip: SKIP, timeout: 180000 }, async () => {
  const p = await page({ on: true, alsoViewed: false }, { hash: "#/sessions/t1", focus: true });
  try {
    await p.clickBlank();
    const st = await p.state(); assert.ok(st.focus && st.visible === "visible" && st.hash === "#/sessions/t1", "the window is in front and shows t1: " + JSON.stringify(st));
    await p.until(async () => (await p.audio()).ctx.length === 1, "audio to be unlocked");
    const at = await finishIn("t1", p);      // the chat on screen
    await pastGap(p, at);
    const marker = await finishIn("t4", p);      // a later chat nobody is looking at: it is processed after t1, and it is the only one that plays
    const a = await p.until(async () => { const x = await p.audio(); return x.starts.length >= 2 ? x : null; }, "the chime for t4");
    assert.equal(chimes(a), 1, "only the other chat chimed: " + JSON.stringify(a.starts)); assert.ok(a.starts[0].at > marker, "and it came after t4's finish, so t1 played nothing");
  } finally { await p.close(); }
  const q = await page({ on: true, alsoViewed: true }, { hash: "#/sessions/t1", focus: true });
  try {
    await q.clickBlank(); await q.until(async () => (await q.audio()).ctx.length === 1, "audio to be unlocked");
    await finishIn("t1", q);
    await q.until(async () => chimes(await q.audio()) === 1, "the chat on screen to chime with 'Also for the chat I'm viewing' on");
  } finally { await q.close(); }
  // the same window with another app in front (no focus): the chat on screen chimes
  const w = await page({ on: true, alsoViewed: false }, { hash: "#/sessions/t1", focus: false });
  try {
    await w.clickBlank(); await w.until(async () => (await w.audio()).ctx.length === 1, "audio to be unlocked");
    const s = await w.state(); assert.ok(!s.focus && s.visible === "visible", "the page is visible but another app has the focus: " + JSON.stringify(s));
    await finishIn("t1", w);
    await w.until(async () => chimes(await w.audio()) === 1, "the chat on screen to chime while the window has no focus");
  } finally { await w.close(); }
});

test("two tabs, the chat shown in the one in front: no chime from either tab", { skip: SKIP, timeout: 600000 }, async () => {
  const front = await page({ on: true, alsoViewed: false }, { hash: "#/sessions/t1", focus: true, slow: true });
  const back = await page({ on: true, alsoViewed: false }, { hash: "#/sessions/t1", focus: false, slow: true });
  try {
    await withDiag([front, back], async () => {
      await front.clickBlank(); await back.clickBlank();      // both tabs could play
      await front.until(async () => (await front.audio()).ctx.length === 1, "tab 1 audio"); await back.until(async () => (await back.audio()).ctx.length === 1, "tab 2 audio");
      const sf = await front.state(), sb = await back.state();
      assert.ok(sf.focus && sf.visible === "visible" && !sb.focus, "tab 1 is in front and tab 2 is not: " + JSON.stringify([sf, sb]));
      const at = await finishIn("t1", front, back);
      const sf2 = await front.state(); assert.ok(sf2.focus && sf2.visible === "visible", "tab 1 was still in front when t1 finished (a window that Windows hid or covered would make t1 a chat nobody looks at): " + JSON.stringify(sf2));
      await pastGap(front, at);
      const marker = await finishIn("t4", front, back);      // the next finish, processed after t1 in both tabs: it plays once
      await front.until(async () => (await total(front, back)) >= 1, "the chime for t4");
      await pastGap(front, marker);      // a second chime for t4, or one for t1 that came late, would have been made by now
      const f = await front.audio(), g = await back.audio();
      assert.equal(chimes(f) + chimes(g), 1, "one chime in all, for t4: tab 1 " + JSON.stringify(f.starts) + ", tab 2 " + JSON.stringify(g.starts));
      const won = []; for (const p of [front, back]) won.push(...await p.ev("(window.__byxSoundTrace || []).filter((e) => e.ev === 'claim' && e.won).map((e) => e.id)"));
      assert.deepEqual(won, ["t4"], "the one chime is the t4 one: " + JSON.stringify(won));
    });
  } finally { await front.close(); await back.close(); }
});

test("a chat on a Linked Server chimes when it stops working (Byx Desktop's console, made-up Servers)", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page({ on: true, alsoViewed: false }, { desktop: true });
  try {
    await p.until(() => p.ev("!!window.__byxMockServers"), "the made-up Linked Servers");
    await p.until(() => p.ev("!!document.querySelector('a.srow[href*=\"studio\"]')"), "the Linked Server's chats in the list");
    await p.clickBlank(); await p.until(async () => (await p.audio()).ctx.length === 1, "audio to be unlocked");
    assert.equal(chimes(await p.audio()), 0, "nothing plays for the Server's chats on load");
    await p.ev("window.__byxMockServers.needs()");      // Studio's running chat stops to ask something
    await p.until(async () => chimes(await p.audio()) === 1, "a chime for the Linked Server's chat");
  } finally { await p.close(); }
});
