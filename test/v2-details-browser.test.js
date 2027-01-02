// The details panel (Overview, Files, Browser, Chats) in a REAL headless Chrome against the fake server (skipped when no Chrome or Edge is installed, or the
// console is not built): the four tabs, the Overview's cards, the Files tab's "Changed in this folder" and its coloured diff, the Browser tab's empty card and
// the Chats tab's rows, at 1280 px with a mouse and at 390 px as a phone (the panel is a drawer there, opened from the header's menu). Nothing overflows sideways.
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
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: "1795600000000", BYX_FAKE_FULL: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "details-browser-test") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-details-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 60000 });
});
test.after(async () => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(profile, browser); });

/** A fresh tab at width w on chat t4 with its details panel open. -> { ev, until, close } */
async function detailsPage(w, phone) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 60000 });
  const errors = [];
  cdp.onAny((m) => { if (m.sessionId === sessionId && m.method === "Runtime.exceptionThrown") errors.push(((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text).slice(0, 300)); });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: phone ? 844 : 800, deviceScaleFactor: 1, mobile: !!phone });
  if (phone) await S("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const until = async (expr, what, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ev(expr)) return; await sleep(120); } throw new Error("timed out waiting for " + what); };
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; };
  await load(() => S("Page.navigate", { url: origin + "/v2/" }));
  await ev("localStorage.clear(); localStorage.setItem('byx.v2.panel', '1'); true");
  await load(() => S("Page.reload"));      // the same page with a new hash would be a same-document move (no load event)
  await ev("location.hash = '#/sessions/t4', true");
  await until("!!document.querySelector('.chat-title')", "the chat header");
  if (phone) {
    await until("!!document.querySelector('.chd-more')", "the header's menu button");
    await ev("document.querySelector('.chd-more').click(), true");
    await until("[...document.querySelectorAll('[role=menuitem]')].some((x) => /Details/.test(x.textContent))", "the header menu");
    await ev("[...document.querySelectorAll('[role=menuitem]')].find((x) => /Details/.test(x.textContent)).click(), true");
  }
  await until("(() => { const p = document.querySelector('.panel'); return !!p && p.getBoundingClientRect().width > 200 && !!p.querySelector('.pane--tl [role=tab]'); })()", "the details panel");
  return { ev, until, errors, close: () => cdp.send("Target.closeTarget", { targetId }) };
}
const TABS = "[...document.querySelectorAll('.panel .pane--tl [role=tab]')]";
const BODY = "document.querySelector('.panel .pane--tl .panel-body')";
const tab = (name) => TABS + ".find((b) => b.textContent.trim() === " + JSON.stringify(name) + ").click(), true";
const bodyText = BODY + ".innerText";
const sideways = "(() => { const p = document.querySelector('.panel'), out = { page: document.documentElement.scrollWidth > innerWidth + 1, panel: false }; for (const b of p.querySelectorAll('.panel-body')) if (b.scrollWidth > b.clientWidth + 1) { const r = b.getBoundingClientRect(), wide = [...b.querySelectorAll('*')].find((x) => x.getBoundingClientRect().right > r.right + 1); out.panel = wide ? (wide.className || wide.tagName) + ': ' + wide.textContent.slice(0, 60) : true; } return out; })()";

for (const [label, w, phone] of [["1280 px, mouse", 1280, false], ["390 px, phone drawer", 390, true]]) {
  test("details panel at " + label + ": four tabs, the Overview's cards, Files with its diff, Browser and Chats, nothing overflowing", { skip: SKIP, timeout: 120000 }, async () => {
    const p = await detailsPage(w, phone);
    try {
      assert.deepEqual(await p.ev(TABS + ".map((b) => b.textContent.trim())"), ["Overview", "Files", "Browser", "Chats"]);
      if (phone) {
        assert.equal(await p.ev("getComputedStyle(document.querySelector('.panel .pane--tl .pane-mv')).display"), "none", "no overflow button on a phone");
        const r = await p.ev("(() => { const t = " + TABS + ".map((b) => b.getBoundingClientRect()), pn = document.querySelector('.panel').getBoundingClientRect(); return { minW: Math.min(...t.map((x) => x.width)), right: Math.max(...t.map((x) => x.right)), pr: pn.right, h: Math.min(...t.map((x) => x.height)) }; })()");
        assert.ok(r.right <= r.pr + 1, "the four tabs fit across the drawer: " + JSON.stringify(r));
        assert.ok(r.h >= 40, "the tabs are easy to tap: " + JSON.stringify(r));
      }
      // Overview: the context card (BYX_FAKE_FULL: the red full state), cost line, Running now with what runs beside the main turn, project, Process and Stop chat
      await p.until(bodyText + ".includes('Running now')", "the Overview");
      const ov = await p.ev(bodyText);
      for (const k of ["Context is full", "Carry on in a new chat", "Compact now", "Running now", "Main turn", "Sub-agents", "Project", "Attach to this chat", "Process", "PID", "Stop chat"]) assert.ok(ov.includes(k), "the Overview has " + k);
      assert.deepEqual(await p.ev(sideways), { page: false, panel: false }, "the Overview");
      // Files: Changed in this folder (the fake server's four files), a changed file opens a coloured diff with Back, Use in chat and Open file
      await p.ev(tab("Files"));
      await p.until(BODY + ".querySelectorAll('button.fchg').length === 4", "the changed files");
      assert.ok((await p.ev(bodyText)).includes("Changed in this folder"));
      if (phone) assert.ok(await p.ev(BODY + ".querySelector('.ffind-r').getBoundingClientRect().height") >= 44, "Refresh is 44 px tall on a phone");
      await p.ev("[..." + BODY + ".querySelectorAll('button.fchg')].find((b) => b.title === 'web/src/ui/phoneTabs.js').click(), true");
      await p.until("!!" + BODY + ".querySelector('.fdiff .fdl--add')", "the diff");
      const d = await p.ev("(() => { const b = " + BODY + ", add = b.querySelector('.fdl--add'), del = b.querySelector('.fdl--del'); return { add: getComputedStyle(add).backgroundColor, del: del && getComputedStyle(del).backgroundColor, ctx: getComputedStyle(b.querySelector('.fdl--ctx')).backgroundColor, btns: [...b.querySelectorAll('button')].map((x) => x.textContent.trim()) }; })()");
      assert.ok(d.del, "a removed line"); assert.notEqual(d.add, d.ctx, "an added line is coloured"); assert.notEqual(d.del, d.ctx, "a removed line is coloured"); assert.notEqual(d.add, d.del);
      for (const k of ["Files", "Use in chat", "Open file"]) assert.ok(d.btns.includes(k), "the diff has " + k + ": " + d.btns);
      assert.deepEqual(await p.ev(sideways), { page: false, panel: false }, "the diff");
      await p.ev(BODY + ".querySelector('.fback').click(), true");
      await p.until(BODY + ".querySelectorAll('button.fchg').length === 4", "back to the tree");
      // Browser: no page open is one card with the address box and Open, and the sign-in line
      await p.ev(tab("Browser"));
      await p.until(bodyText + ".includes('No browser open')", "the Browser tab");
      assert.ok((await p.ev(bodyText)).includes("Starts signed out"));
      assert.equal(await p.ev(BODY + ".querySelector('.web-start button[type=submit]').textContent.trim()"), "Open");
      // Chats: the other chats in the folder as whole-row links, and New chat in this folder
      await p.ev(tab("Chats"));
      await p.until(bodyText + ".includes('Other chats in this folder')", "the Chats tab");
      const rows = await p.ev("[..." + BODY + ".querySelectorAll('a.chrow')].map((a) => ({ href: a.getAttribute('href'), h: a.getBoundingClientRect().height }))");
      assert.ok(rows.length >= 1, "at least one other chat in the folder");
      assert.ok(rows.every((r) => /^#\/sessions\/t\d+$/.test(r.href) && r.href !== "#/sessions/t4"), "rows open other chats: " + JSON.stringify(rows));
      if (phone) assert.ok(rows.every((r) => r.h >= 44), "rows are at least 44 px tall: " + JSON.stringify(rows));
      assert.ok((await p.ev(bodyText)).includes("New chat in this folder"));
      assert.deepEqual(await p.ev(sideways), { page: false, panel: false }, "the Chats tab");
      assert.deepEqual(p.errors, [], "no script error on the page");
    } finally { await p.close(); }
  });
}
