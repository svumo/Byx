// The update notice in a REAL headless Chrome or Edge (skipped when none is installed, or the console is not built): the ring on What's new, on the sidebar's
// buttons when it is folded, the banner at the top of What's new, and a Server's plain browser console where none of it shows. It serves the built public/v2 with
// the fake local server (test/fixtures/v2-term/fake-server.js). Byx Desktop's shell is a stub the page gets before it loads (the same pattern as
// test/v2-server-newchat-blank-browser.test.js): update_status answers what the test sets, install_update and set_update_check are counted.
// No real update is made here: that is the smoke build on a real Windows machine (desktop/RELEASING.md).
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
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: "1795600000000", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "update-notice") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-update-notice-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
});
test.after(async () => {
  try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ }
  await removeProfile(profile, browser);
});

// The shell stub: window.__upd is what update_status answers (the test changes it); __calls counts the commands the window made.
const shellStub = (storage) => "window.__BYX_DESKTOP__ = { baseUrl: " + JSON.stringify(origin) + ", headers: { 'X-Byx-Launch': 'k'.repeat(40) } };" +
  "window.__calls = []; window.__upd = " + JSON.stringify({ auto: true, version: null, notes: "", phase: "idle", percent: null, error: null }) + ";" +
  // the first document of a tab starts clean (every tab of this browser shares one localStorage: what an earlier test looked at must not carry over), then a reload keeps what it saved
  "try { if (!sessionStorage.getItem('__seeded')) { localStorage.removeItem('byx.v2.update.seen'); localStorage.removeItem('byx.v2.sidebar'); for (const [k, v] of Object.entries(" + JSON.stringify(storage || {}) + ")) localStorage.setItem(k, v); } sessionStorage.setItem('__seeded', '1'); } catch (e) {}" +
  "window.__TAURI_INTERNALS__ = { invoke(cmd, args) { window.__calls.push([cmd, args]);" +
  "if (cmd === 'update_status') return Promise.resolve(JSON.parse(JSON.stringify(window.__upd)));" +
  "if (cmd === 'install_update') return Promise.resolve(null);" +
  "if (cmd === 'set_update_check') { window.__upd.auto = !!args.on; return Promise.resolve(!!args.on); }" +
  "if (cmd === 'server_links') return Promise.resolve({ servers: [], deviceName: 'device-a', os: 'linux' });" +
  "if (cmd === 'start_at_login') return Promise.resolve(false);" +
  "return Promise.reject({ code: 'failed', error: 'not in the stub shell: ' + cmd }); }, transformCallback() { return 0; } };";

/** A fresh tab at width w. shell: false = a plain browser (a Server's console). reduced: prefers-reduced-motion. -> { ev, waitFor, reload, goto, close } */
async function page(route, w, { shell = true, reduced = false, storage = null } = {}) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
  // always forced, both ways: a machine with system animations off (GitHub's Windows Server and macOS runners) reports reduce, and every animation check here would see the steady ring
  await S("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" }] });
  if (shell) await S("Page.addScriptToEvaluateOnNewDocument", { source: shellStub(storage) });
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; await sleep(1200); };
  await load(() => S("Page.navigate", { url: origin + "/v2/" + route }));
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const waitFor = async (expr, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(expr); if (v) return v; await sleep(100); } return v; };
  return { ev, waitFor, reload: () => load(() => S("Page.reload")), goto: (hash) => ev("location.hash = " + JSON.stringify(hash)).then(() => sleep(300)), close: () => cdp.send("Target.closeTarget", { targetId }) };
}
/** Sets what the shell's update_status says, then waits for the window to ask (it asks again every 5 minutes, every second while busy). */
const setUpd = (p, o) => p.ev("Object.assign(window.__upd, " + JSON.stringify(o) + "); true");
const ask = (p) => p.ev("window.dispatchEvent(new Event('focus')); true").then(() => sleep(400));
const ringState = (p) => p.ev("(() => { const b = document.querySelector('.sb-bolt'); const cs = b ? getComputedStyle(b, '::after') : null; return { ring: !!b && b.classList.contains('sb-ring'), anim: cs ? cs.animationName : '', content: cs ? cs.content : '', label: b ? b.getAttribute('aria-label') : '', title: b ? b.title : '' }; })()");
const buttonRings = (p) => p.ev("[...document.querySelectorAll('[data-sb-btn]')].filter((b) => !b.classList.contains('ring-skip') && b.getClientRects().length && getComputedStyle(b, '::after').animationName !== 'none' && document.querySelector('.app--ring-btn')).map((b) => b.getAttribute('aria-label'))");
const FOLDED = { "byx.v2.sidebar": JSON.stringify({ hidden: true }) };

test("a newer version rings What's new, the ring survives a sidebar redraw, and looking at What's new stops it for good", { skip: SKIP }, async () => {
  const p = await page("#/fleet", 1440);
  try {
    assert.deepEqual(await ringState(p), { ring: false, anim: "none", content: "none", label: "What's new", title: "What's new" }, "nothing waiting: no ring");
    await setUpd(p, { version: "2.3.0", notes: "A thing changed." }); await ask(p);
    const on = await p.waitFor("document.querySelector('.sb-bolt.sb-ring')");
    assert.ok(on, "the ring shows by itself");
    const s = await ringState(p);
    assert.equal(s.anim, "sb-ring"); assert.equal(s.label, "What's new: version 2.3.0 is ready"); assert.equal(s.title, s.label);
    // the same element and the same animation keep going while the sidebar redraws (a new node would start the animation over)
    await p.ev("window.__bolt = document.querySelector('.sb-bolt'); window.__anim = window.__bolt.getAnimations({ subtree: true })[0]; window.__t0 = window.__anim.currentTime; true");
    await sleep(300);
    for (const h of ["#/library", "#/fleet", "#/library"]) await p.goto(h);
    const kept = await p.ev("(() => { const b = document.querySelector('.sb-bolt'); const a = b.getAnimations({ subtree: true })[0]; return { same: b === window.__bolt, sameAnim: a === window.__anim, running: a.playState, moved: a.currentTime > window.__t0 }; })()");
    assert.deepEqual(kept, { same: true, sameAnim: true, running: "running", moved: true });
    await p.goto("#/changelog");
    await p.waitFor("!document.querySelector('.sb-bolt.sb-ring')");
    assert.equal((await ringState(p)).ring, false, "opening What's new stops the ring");
    assert.match(await p.ev("document.querySelector('.upd .upd-t').textContent"), /^Version 2\.3\.0 is ready$/, "the banner stays");
    await p.goto("#/fleet");
    assert.equal((await ringState(p)).ring, false);
    await p.reload();
    await ask(p);
    assert.equal((await ringState(p)).ring, false, "off after a reload (the last looked-at version is kept in the browser)");
    await setUpd(p, { version: "2.4.0" }); await ask(p);
    assert.ok(await p.waitFor("document.querySelector('.sb-bolt.sb-ring')"), "a later version rings again");
  } finally { await p.close(); }
});

test("with the sidebar folded the ring sits on the button that opens it, never also on the bolt; the same in a narrow window", { skip: SKIP }, async () => {
  for (const [route, width] of [["#/fleet", 1440], ["#/new", 1440], ["#/fleet", 390]]) {
    const p = await page(route, width, { storage: width > 899 ? FOLDED : null });
    try {
      await setUpd(p, { version: "2.3.0" }); await ask(p);
      await p.waitFor("document.querySelector('.app--ring-btn')");
      const rings = await buttonRings(p);
      assert.equal(rings.length, 1, route + " at " + width + ": one button rings, got " + JSON.stringify(rings));
      assert.match(rings[0], /What's new: version 2\.3\.0 is ready/, "the words are in its accessible name");
      assert.equal(await p.ev("!!document.querySelector('.sb-bolt.sb-ring') && getComputedStyle(document.querySelector('.sb-bolt'), '::after').content !== 'none'"), false, "not both");
    } finally { await p.close(); }
  }
  const p = await page("#/fleet", 1440);      // sidebar open: only the bolt
  try {
    await setUpd(p, { version: "2.3.0" }); await ask(p);
    await p.waitFor("document.querySelector('.sb-bolt.sb-ring')");
    assert.equal((await buttonRings(p)).length, 0);
    assert.equal(await p.ev("document.querySelector('.app--ring-btn')"), null);
  } finally { await p.close(); }
});

test("with reduced motion the ring is steady, and it reads in the light and the dark theme", { skip: SKIP }, async () => {
  const p = await page("#/fleet", 1440, { reduced: true });
  try {
    await setUpd(p, { version: "2.3.0" }); await ask(p);
    await p.waitFor("document.querySelector('.sb-bolt.sb-ring')");
    const s = await p.ev("(() => { const cs = getComputedStyle(document.querySelector('.sb-bolt'), '::after'); return { anim: cs.animationName, opacity: Number(cs.opacity), border: cs.borderTopWidth }; })()");
    assert.equal(s.anim, "none"); assert.ok(s.opacity > 0.5, "a ring you can see"); assert.equal(s.border, "2px");
    for (const theme of ["light", "dark"]) {
      await p.ev("document.documentElement.setAttribute('data-theme', " + JSON.stringify(theme) + "); true");
      const c = await p.ev("getComputedStyle(document.querySelector('.sb-bolt'), '::after').borderTopColor");
      assert.notEqual(c, "rgba(0, 0, 0, 0)", theme);
    }
  } finally { await p.close(); }
});

test("the banner: version, notes as plain text, working words with and without a size, a failure with Try again, no sideways scroll, and the list is not redrawn", { skip: SKIP }, async () => {
  for (const width of [390, 1440]) {
    const p = await page("#/changelog", width);
    try {
      const html = "<img src=x onerror=\"window.__xss=1\"> <b>bold</b>";
      await setUpd(p, { version: "2.3.0", notes: html }); await ask(p);
      await p.waitFor("!document.querySelector('.upd').hidden");
      assert.equal(await p.ev("document.querySelector('.upd-t').textContent"), "Version 2.3.0 is ready");
      assert.equal(await p.ev("document.querySelector('.upd-notes').textContent"), html, "notes with HTML show as typed characters");
      assert.equal(await p.ev("document.querySelectorAll('.upd-notes img, .upd-notes b').length + (window.__xss || 0)"), 0);
      assert.equal(await p.ev("document.querySelector('.upd .btn').textContent"), "Download and install");
      await setUpd(p, { notes: "" }); await ask(p);
      assert.equal(await p.ev("document.querySelector('.upd-notes').hidden"), true, "no notes line when the feed has only the old link text");
      await p.ev("window.__list = document.querySelector('.cl-card'); true");
      await setUpd(p, { phase: "checking" }); await ask(p);
      assert.equal(await p.ev("document.querySelector('.upd .btn').disabled"), true);
      await setUpd(p, { phase: "downloading", percent: 40 }); await ask(p);
      assert.equal(await p.ev("document.querySelector('.upd-w').textContent"), "Downloading 40%");
      assert.equal(await p.ev("document.querySelector('.upd-bar').getAttribute('aria-valuenow')"), "40");
      assert.equal(await p.ev("document.querySelector('.upd-bar').hidden"), false);
      await setUpd(p, { percent: null }); await ask(p);
      assert.equal(await p.ev("document.querySelector('.upd-w').textContent"), "Downloading", "no size: no percentage");
      await setUpd(p, { phase: "installing" }); await ask(p);
      assert.equal(await p.ev("document.querySelector('.upd-w').textContent"), "Installing");
      assert.equal(await p.ev("document.querySelector('.cl-card') === window.__list"), true, "progress never redraws the list");
      await setUpd(p, { phase: "failed", error: "The update to 2.3.0 was not installed, and nothing was stopped." }); await ask(p);
      assert.equal(await p.ev("document.querySelector('.upd-err').textContent"), "The update to 2.3.0 was not installed, and nothing was stopped.");
      assert.equal(await p.ev("document.querySelector('.upd .btn').textContent"), "Try again");
      await p.ev("document.querySelector('.upd .btn').click(); true"); await sleep(300);
      assert.equal(await p.ev("window.__calls.filter((c) => c[0] === 'install_update').length"), 1, "one install asked, with no argument");
      assert.deepEqual(await p.ev("window.__calls.find((c) => c[0] === 'install_update')[1]"), {});
      assert.equal(await p.ev("document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth"), true, "no sideways scroll at " + width);
      assert.equal(await p.ev("[...document.querySelectorAll('.upd .btn')].every((b) => b.getBoundingClientRect().height >= " + (width < 900 ? 44 : 28) + ")"), true);
    } finally { await p.close(); }
  }
});

test("Settings > Updates has the switch (on by default), saves it, and puts it back when saving fails; there is no Check now button", { skip: SKIP }, async () => {
  const p = await page("#/settings/updates", 1440);
  try {
    await ask(p);
    const sw = "[...document.querySelectorAll('button.switch')].find((b) => b.getAttribute('aria-label') === 'Check for new versions automatically')";
    assert.equal(await p.waitFor("!!" + sw), true);
    assert.equal(await p.ev(sw + ".getAttribute('aria-checked')"), "true");
    assert.ok((await p.ev("document.body.textContent")).includes("Asks GitHub when Byx starts, then at most every 6 hours while it is open."));
    assert.equal(/check now/i.test(await p.ev("document.body.textContent")), false);
    await p.ev(sw + ".click(); true"); await sleep(400);
    assert.deepEqual(await p.ev("window.__calls.filter((c) => c[0] === 'set_update_check').map((c) => c[1])"), [{ on: false }]);
    assert.equal(await p.ev(sw + ".getAttribute('aria-checked')"), "false");
    await p.ev("const i = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = (c, a) => c === 'set_update_check' ? Promise.reject({ error: 'disk full' }) : i(c, a); true");
    await p.ev(sw + ".click(); true"); await sleep(500);
    assert.equal(await p.ev(sw + ".getAttribute('aria-checked')"), "false", "put back");
    assert.match(await p.ev("document.body.textContent"), /Could not save this setting\. It was put back\./);
  } finally { await p.close(); }
});

test("a plain browser (a Server's console): no ring, no banner, no switch, and the shell is never called", { skip: SKIP }, async () => {
  const p = await page("#/changelog", 1440, { shell: false });
  try {
    await sleep(800);
    assert.equal(await p.ev("document.querySelectorAll('.sb-ring, .app--ring-btn').length"), 0);
    assert.equal(await p.ev("[...document.querySelectorAll('.upd')].every((e) => e.hidden)"), true);
    await p.goto("#/settings/updates");
    assert.equal(await p.ev("[...document.querySelectorAll('button.switch')].some((b) => /new versions/i.test(b.getAttribute('aria-label') || ''))"), false);
    assert.equal(await p.ev("typeof window.__TAURI_INTERNALS__"), "undefined");
  } finally { await p.close(); }
});
