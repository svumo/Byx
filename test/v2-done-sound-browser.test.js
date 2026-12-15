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
const { connect } = require("../v2/cdp");

const ROOT = path.join(__dirname, "..");
const CHROME = findBrowser(), BUILT = fs.existsSync(path.join(ROOT, "public", "v2", "index.html"));
const SKIP = !CHROME ? "no Chrome or Edge here" : !BUILT ? "the console is not built (npm run web:build)" : false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

// Runs in every new document before its scripts: records each AudioContext (state when made) and each oscillator start (with its frequency), and the chat states the page receives.
const INSTRUMENT = "(" + function () {
  if (window.__audio) return;
  const A = window.__audio = { ctx: [], starts: [], states: [] };
  const Orig = window.AudioContext;
  if (Orig) {
    const wrap = (C) => new Proxy(C, { construct(t, args, nt) { const c = Reflect.construct(t, args, nt); A.ctx.push({ born: c.state }); A.live = c; return c; } });
    const same = window.webkitAudioContext === Orig; window.AudioContext = wrap(Orig); if (same) window.webkitAudioContext = window.AudioContext;
  }
  const sv = AudioParam.prototype.setValueAtTime; AudioParam.prototype.setValueAtTime = function (v) { (this.__sets = this.__sets || []).push(v); return sv.apply(this, arguments); };
  const st = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function () { A.starts.push({ freq: (this.frequency.__sets || [this.frequency.value]).slice(-1)[0], state: this.context.state }); return st.apply(this, arguments); };
  const OW = window.WebSocket;
  window.WebSocket = new Proxy(OW, { construct(t, args, nt) { const s = Reflect.construct(t, args, nt); s.addEventListener("message", (e) => { try { const m = JSON.parse(e.data); if (m && m.type === "v2_term_state") A.states.push(m.id + ":" + m.status); } catch { /* not json */ } }); return s; } });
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
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
});
test.after(() => { try { driver && driver.close(); } catch { /* gone */ } try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } try { profile && fs.rmSync(profile, { recursive: true, force: true }); } catch { /* busy */ } });

const SW1 = '.snd-wrap .switch[aria-label="Play a sound when a chat finishes"]', TESTBTN = ".snd-wrap button.btn";
/** A fresh tab on Settings › Notifications; prefs is the stored setting before it loads (null: nothing stored). -> the page's helpers */
async function page(prefs) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await S("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; await sleep(1200); };
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  await load(() => S("Page.navigate", { url: origin + "/v2/#/settings/notify" }));
  await ev(prefs ? "localStorage.setItem('byx.v2.doneSound', " + JSON.stringify(JSON.stringify(prefs)) + ")" : "localStorage.removeItem('byx.v2.doneSound')");
  await load(() => S("Page.reload"));
  const mouse = (type, x, y) => S("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  // a real mouse click on the middle of sel
  const clickSel = async (sel) => {
    const a = await ev("(() => { const e = document.querySelector(" + JSON.stringify(sel) + "); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2); const hit = document.elementFromPoint(x, y); return { x, y, hit: !!hit && (hit === e || e.contains(hit)) }; })()");
    if (!a) throw new Error("no element " + sel); if (!a.hit) throw new Error("element covered: " + sel);
    await S("Input.dispatchMouseEvent", { type: "mouseMoved", x: a.x, y: a.y }); await mouse("mousePressed", a.x, a.y); await mouse("mouseReleased", a.x, a.y); await sleep(300);
  };
  const key = async (k, code, vk, text) => { await S("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) }); await S("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk }); await sleep(500); };
  const audio = () => ev("(() => { const A = window.__audio; return { ctx: A.ctx, state: A.live ? A.live.state : null, starts: A.starts, states: A.states.length }; })()");
  /** the page has seen chat id finish (running, then idle) after the point mark = (await seen()) taken before the message was sent */
  const seen = () => ev("window.__audio.states.length");
  const finished = async (id, mark, ms = 15000) => { const end = Date.now() + ms; for (;;) { const s = await ev("window.__audio.states.slice(" + mark + ")"); const r = s.indexOf(id + ":running"); if (r >= 0 && s.indexOf(id + ":idle", r) > r) return true; if (Date.now() > end) return false; await sleep(150); } };
  const sound = () => ev("(() => { const w = document.querySelector('.snd-wrap'); if (!w) return null; const prev = w.previousElementSibling, a = w.getBoundingClientRect(), b = prev ? prev.getBoundingClientRect() : null; return { h3: (w.querySelector('h3') || {}).textContent, d: (w.querySelector('p.d') || {}).textContent || null, rows: [...w.querySelectorAll('.li')].map((li) => ({ title: (li.querySelector('b') || {}).textContent || null, sub: (li.querySelector('small') || {}).textContent || null, sw: li.querySelector('.switch') ? li.querySelector('.switch').getAttribute('aria-checked') : null, btn: (li.querySelector('button.btn') || {}).textContent || null })), gapAbove: b ? Math.round(a.top - b.bottom) : null, ls: localStorage.getItem('byx.v2.doneSound') }; })()");
  return { ev, clickSel, key, audio, seen, finished, sound, close: () => cdp.send("Target.closeTarget", { targetId }), reload: () => load(() => S("Page.reload")) };
}
/** another window sends chat id a message: the fake server runs it (running now, idle about 3 s later) and tells every window */
const send = (id) => driver.send(JSON.stringify({ type: "v2_term_send", id, text: "x" }));
const chimes = (a) => a.starts.length / 2;

test("off by default: the Sound group reads right, a click makes no AudioContext, a finish plays nothing; the test button plays the two notes", { skip: SKIP, timeout: 90000 }, async () => {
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
    const mark = await p.seen(); send("t1"); assert.ok(await p.finished("t1", mark), "t1 went running -> idle in the page"); await sleep(600);
    assert.equal(chimes(await p.audio()), 0, "a finish plays nothing while off"); assert.equal((await p.audio()).ctx.length, 0);
    await p.clickSel(TESTBTN); await sleep(500);
    const a = await p.audio();
    assert.deepEqual(a.starts.map((x) => x.freq), [659.25, 880], "E5 then A5"); assert.equal(a.ctx.length, 1); assert.equal(a.state, "running");
  } finally { await p.close(); }
});

test("on: a real running -> idle plays one chime; the sub-switch shows only while on; nothing plays on load", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page(null);
  try {
    await p.clickSel(SW1);
    const s = await p.sound();
    assert.equal(s.rows.length, 3); assert.equal(s.rows[0].sw, "true"); assert.equal(s.rows[1].title, "Also for the chat I'm viewing"); assert.equal(s.rows[1].sw, "false"); assert.match(s.ls, /"on":true/);
    assert.equal(chimes(await p.audio()), 0, "turning it on plays nothing");
    const mark = await p.seen(); send("t1"); assert.ok(await p.finished("t1", mark)); await sleep(700);
    const a = await p.audio();
    assert.equal(chimes(a), 1, "one chime for one finish: " + JSON.stringify(a.starts)); assert.deepEqual(a.starts.map((x) => x.freq), [659.25, 880]); assert.ok(a.starts.every((x) => x.state === "running"));
    await p.reload(); assert.equal(chimes(await p.audio()), 0, "nothing plays on a reload");
    await p.clickSel(SW1); assert.equal((await p.sound()).rows.length, 2, "off again hides the sub-switch");
  } finally { await p.close(); }
});

test("two tabs of one browser: each finish plays in exactly one of them", { skip: SKIP, timeout: 120000 }, async () => {
  const one = await page({ on: true, alsoViewed: false }), two = await page({ on: true, alsoViewed: false });
  try {
    await one.clickSel(".snd-wrap h3"); await two.clickSel(".snd-wrap h3");      // each tab has had a click, so each could play
    const seenBy = [];
    for (const id of ["t1", "t4", "t1"]) {
      const m1 = await one.seen(), m2 = await two.seen(), before = chimes(await one.audio()) + chimes(await two.audio());
      send(id);
      seenBy.push((await one.finished(id, m1)) && (await two.finished(id, m2))); await sleep(700);
      const after = chimes(await one.audio()) + chimes(await two.audio());
      assert.equal(after - before, 1, id + ": one chime across both tabs, not two (tab 1 " + chimes(await one.audio()) + ", tab 2 " + chimes(await two.audio()) + ")");
      await sleep(1600);      // past the gap between chimes
    }
    assert.ok(seenBy.every(Boolean), "both tabs saw every finish");
  } finally { await one.close(); await two.close(); }
});

test("no click on the page yet: a finish the browser would silence is dropped, and plays nothing later on the first click; the next finish plays", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page({ on: true, alsoViewed: false });
  try {
    const mark = await p.seen(); send("t1"); assert.ok(await p.finished("t1", mark)); await sleep(700);
    const a = await p.audio();
    if (a.ctx.length && a.ctx[0].born === "running") return;      // a browser that lets a page with no click play: nothing to drop
    assert.equal(chimes(a), 0, "no oscillator was made on a silent context: " + JSON.stringify(a.starts));
    await p.key("Shift", "ShiftLeft", 16);      // not a user action for the browser
    assert.notEqual((await p.audio()).state, "running", "Shift alone does not wake the audio");
    await p.clickSel(".snd-wrap h3"); await sleep(900);
    const b = await p.audio();
    assert.equal(b.state, "running", "the first click wakes it"); assert.equal(chimes(b), 0, "and the earlier finish does not play late, all at once");
    const m2 = await p.seen(); send("t4"); assert.ok(await p.finished("t4", m2)); await sleep(700);
    assert.equal(chimes(await p.audio()), 1, "after the click the next finish plays once");
  } finally { await p.close(); }
});
