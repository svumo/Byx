// The phone chat tabs and the chat header at each width, in a REAL headless Chrome (skipped when no Chrome or Edge is installed, or the console is not built).
// It serves the built public/v2 with the fake server (test/fixtures/v2-term/fake-server.js), so nothing live is touched. test/v2-phone-tabs.test.js and
// test/v2-redesign-chat.test.js check the same parts in the mini DOM; this one checks what only a browser can: the layout really fits.
//   under 600 px: the strip of open chats, the Open chats sheet, and one header row (title, Stop, Chat | Terminal as icons, the ... menu with zoom, Open another chat and details);
//   600-899 px: the header keeps zoom and the details button, and Chat | Terminal is the strip under it, words only;
//   a desktop: no strip under the status bar (.app::before is for iPhone and iPad only).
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
// four chats open in one window, t6 (running, "Check the layout") showing: the phone draws them as the strip
const MUX = JSON.stringify({ groups: [{ u: "g1", chats: ["t1", "t2", "t6", "t4"], active: "t6" }], focus: "g1", mode: "auto", tabs: {} });

let fake, browser, cdp, origin, profile;
test.before(async () => {
  if (SKIP) return;
  const port = await free();
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: "1795600000000", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "phone-tabs-test") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-phone-tabs-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
});
test.after(() => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } try { profile && fs.rmSync(profile, { recursive: true, force: true }); } catch { /* busy */ } });

/** A fresh tab at width w with the given localStorage, on route. -> { ev(expr), waitFor(expr), close() } */
async function page(route, w, storage = {}, h = 844) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; await sleep(1200); };
  await load(() => S("Page.navigate", { url: origin + "/v2/" }));
  await S("Runtime.evaluate", { expression: "localStorage.clear(); " + Object.entries(storage).map(([k, v]) => "localStorage.setItem(" + JSON.stringify(k) + ", " + JSON.stringify(v) + ");").join(" ") });
  await load(() => S("Page.navigate", { url: "about:blank" }));      // a fresh document: a hash-only change would keep the state read before the storage was set
  await load(() => S("Page.navigate", { url: origin + "/v2/" + route }));
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const waitFor = async (expr, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(expr); if (v) return v; await sleep(150); } return v; };
  return { ev, waitFor, close: () => cdp.send("Target.closeTarget", { targetId }) };
}

// The visible chat header: its height, whether anything spills out of it, the title's width, and which controls show.
const HEAD = `(() => {
  const head = [...document.querySelectorAll(".tchat .chat-head")].find((x) => x.offsetParent);
  if (!head) return null;
  const r = head.getBoundingClientRect(), shown = (sel) => { const e = head.querySelector(sel); return !!e && e.offsetParent !== null && getComputedStyle(e).display !== "none"; };
  const kids = [...head.children].filter((k) => k.offsetParent !== null).map((k) => k.getBoundingClientRect());
  const title = head.querySelector(".chat-title b");
  const strip = head.closest(".tchat").querySelector(".ctabs");
  const segSvg = [...head.closest(".tchat").querySelectorAll(".seg button svg")].filter((s) => s.getBoundingClientRect().width > 0).length;
  const segWords = [...head.closest(".tchat").querySelectorAll(".seg button .seg-t")].filter((s) => s.getBoundingClientRect().width > 1).length;
  return { h: Math.round(r.height), right: Math.round(r.right), maxRight: Math.round(Math.max(...kids.map((k) => k.right))), rows: new Set(kids.map((k) => Math.round(k.top + k.height / 2))).size > 0 ? Math.round(Math.max(...kids.map((k) => k.bottom)) - Math.min(...kids.map((k) => k.top))) : 0,
    titleW: title ? Math.round(title.getBoundingClientRect().width) : 0, stop: shown(".btn--stop"), chip: shown(".chd-zoomchip"), more: shown(".chd-more"), zoom: shown(".chd-zoom"),
    panelBtn: !![...head.querySelectorAll("button")].find((b) => b.title === "Details and files" && b.offsetParent), phone: head.classList.contains("chd-phone"),
    inHead: !!head.querySelector("[role=tablist]"), strip: !!strip && !strip.hidden && strip.offsetParent !== null, segSvg, segWords,
    small: [...head.querySelectorAll("button")].filter((b) => b.offsetParent).map((b) => b.getBoundingClientRect()).filter((b) => b.width < 44 || b.height < 44).length,
    stripSmall: strip && !strip.hidden ? [...strip.querySelectorAll("button")].filter((b) => b.offsetParent).map((b) => b.getBoundingClientRect()).filter((b) => b.width < 44 || b.height < 44).length : -1,
    pageOver: document.documentElement.scrollWidth > innerWidth };
})()`;

test("under 600 px: the strip of open chats, 44 px targets, the count opens the Open chats sheet; the page never scrolls sideways", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page("#/sessions/t6", 390, { "byx.v2.mux": MUX });
  try {
    assert.ok(await p.waitFor("(() => { const e = document.querySelector('.ptabs'); return e && !e.hidden && e.offsetParent !== null; })()"), "the strip shows with four chats open");
    const strip = await p.ev(`(() => { const e = document.querySelector('.ptabs'); const r = e.getBoundingClientRect(); const btns = [...e.querySelectorAll('button')].filter((b) => b.offsetParent).map((b) => b.getBoundingClientRect());
      return { tabs: e.querySelectorAll('.ptab').length, on: (e.querySelector('.ptab.on') || {}).textContent || '', right: Math.round(r.right), minH: Math.round(Math.min(...btns.map((b) => b.height))), pinVisible: e.querySelector('.ptabs-pin').getBoundingClientRect().right <= innerWidth + 0.5, over: document.documentElement.scrollWidth > innerWidth }; })()`);
    assert.equal(strip.tabs, 4); assert.ok(strip.on.length > 0, "a tab is the showing one");
    assert.ok(strip.minH >= 44, "every button in the strip is at least 44 px tall: " + strip.minH);
    assert.ok(strip.pinVisible, "the count and the + stay on screen"); assert.equal(strip.over, false, "the page does not scroll sideways");
    await p.ev("document.querySelector('.ptab-all').click()");
    assert.ok(await p.waitFor("document.querySelectorAll('.pts-row').length === 4"), "the Open chats sheet lists the four chats");
    assert.equal(await p.ev("document.querySelectorAll('.pts-row.on').length"), 1, "the showing chat is marked");
    assert.ok(await p.ev("[...document.querySelectorAll('.pts-pick, .pts-x')].every((b) => b.getBoundingClientRect().height >= 44)"), "its rows and X are 44 px targets");
  } finally { await p.close(); }
});

for (const w of [360, 381, 390, 430]) {
  test("the phone header at " + w + " px with Stop, zoomed to 130%: one row, nothing spills out, the title keeps room, Chat | Terminal as icons only, the level on the ... menu", { skip: SKIP, timeout: 120000 }, async () => {
    const p = await page("#/sessions/t6", w, { "byx.v2.zoom": JSON.stringify([["t6", 1.3, 1]]) });
    try {
      await p.waitFor("!!document.querySelector('.tchat .chat-head .btn--stop')");
      const hd = await p.ev(HEAD);
      assert.ok(hd, "a chat header");
      assert.ok(hd.phone, "the phone row"); assert.ok(hd.stop, "Stop shows (t6 is running)"); assert.ok(!hd.chip, "no N% chip in the row (it squeezed the title beside Stop)"); assert.ok(hd.more, "the ... menu");
      assert.ok(hd.inHead && !hd.strip, "Chat | Terminal is in the row, no strip under it");
      assert.equal(hd.segWords, 0, "no words beside the icons"); assert.equal(hd.segSvg, 2, "the two icons show");
      assert.ok(hd.h <= 64, "one row: " + hd.h + " px tall"); assert.ok(hd.maxRight <= hd.right + 0.5, "nothing spills past the right edge: " + hd.maxRight + " > " + hd.right);
      assert.ok(hd.titleW >= 90, "the title keeps at least 90 px beside Stop: " + hd.titleW); assert.equal(hd.small, 0, "every header button (and the Chat | Terminal segments) is a 44 px or larger target");
      assert.equal(await p.ev("[...document.querySelectorAll('.tchat .chat-head .hd-add')].filter((b) => b.offsetParent).length"), 0, "no + in the row: it is in the ... menu");
      assert.equal(hd.pageOver, false, "the page does not scroll sideways");
      assert.equal(await p.ev("document.querySelector('.chd-more').getAttribute('aria-label')"), "More: zoom (130%) and details", "the ... menu says the level");
      await p.ev("document.querySelector('.chd-more').click()");
      assert.ok(await p.waitFor("[...document.querySelectorAll('[role=menuitem]')].some((x) => /Reset to 100%/.test(x.textContent))"), "Reset to 100% is in the menu");
      assert.ok(await p.ev("[...document.querySelectorAll('[role=menuitem]')].some((x) => /Open another chat/.test(x.textContent))"), "Open another chat is in the menu (no + in the row)");
    } finally { await p.close(); }
  });
}

test("600 to 899 px (768): the header keeps zoom and the details button, Chat | Terminal is the strip under it with words only, no ... menu", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page("#/sessions/t6", 768, {}, 1024);
  try {
    await p.waitFor("!!document.querySelector('.tchat .chat-head .btn--stop')");
    const hd = await p.ev(HEAD);
    assert.ok(!hd.phone, "not the phone row"); assert.ok(hd.zoom, "the Zoom button"); assert.ok(hd.panelBtn, "the details button"); assert.ok(!hd.more, "no ... menu");
    assert.ok(hd.strip && !hd.inHead, "the strip under the row holds Chat | Terminal");
    assert.equal(hd.stripSmall, 0, "the strip's two segments are 44 px or larger targets"); assert.equal(hd.small, 0, "every header button is a 44 px or larger target");
    assert.ok(await p.ev("(() => { const b = [...document.querySelectorAll('.tchat .ctabs .seg button')].filter((x) => x.offsetParent).map((x) => Math.round(x.getBoundingClientRect().width)); return b.length === 2 && Math.abs(b[0] - b[1]) <= 1; })()"), "two equal segments");
    assert.equal(hd.segSvg, 0, "words only: no icons beside them"); assert.equal(await p.ev("document.querySelector('.ptabs') ? getComputedStyle(document.querySelector('.ptabs')).display : 'none'"), "none", "no phone strip of chats");
    assert.equal(hd.pageOver, false);
  } finally { await p.close(); }
});

test("a desktop (1280): no strip under the status bar (.app::before is iPhone and iPad only) and the desktop header", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page("#/sessions/t6", 1280, {}, 800);
  try {
    await p.waitFor("!!document.querySelector('.tchat .chat-head.chd')");
    assert.equal(await p.ev("CSS.supports('-webkit-touch-callout: none')"), false, "a desktop Chrome has no -webkit-touch-callout");
    assert.equal(await p.ev("getComputedStyle(document.querySelector('.app'), '::before').content"), "none", "no strip drawn");
    assert.equal(await p.ev("getComputedStyle(document.querySelector('.app')).paddingTop"), "0px", "no safe-area inset on a desktop");
    const hd = await p.ev(HEAD);
    assert.ok(!hd.phone && hd.strip, "the desktop header with the strip under it"); assert.equal(hd.segSvg, 0, "words only");
  } finally { await p.close(); }
});
