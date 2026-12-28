// Sub-agents in a real browser (the fake server, BYX_FAKE_AGENTS): what only layout shows. The strip on the message box is joined to it and keeps both buttons inside it at a phone's
// width and a desk's, and its list opens at its full height and stays on screen. Needs Chrome or Edge and a built console; skipped without.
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

let fake, browser, cdp, origin, profile;
test.before(async () => {
  if (SKIP) return;
  const port = await free();
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_AGENTS: "1", BYX_FAKE_AGENTS_MONITOR: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "sub-agents-test") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-sub-agents-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 60000 });
});
test.after(() => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } try { profile && fs.rmSync(profile, { recursive: true, force: true }); } catch { /* busy */ } });

/** A fresh tab of width w by height h on the chat with sub-agents. -> { ev, until, go, close } */
async function page(w, h) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 60000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const until = async (expr) => { const end = Date.now() + 15000; while (Date.now() < end) { if (await ev(expr)) return; await sleep(100); } throw new Error("never true: " + expr); };
  await S("Page.navigate", { url: origin + "/v2/#/sessions/t90" });
  await until("!!document.querySelector('.agrow:not([hidden]) .agchip')");
  await sleep(300);
  const go = async (hash) => { await ev("location.hash = " + JSON.stringify(hash)); await sleep(600); };
  return { ev, until, go, close: () => cdp.send("Target.closeTarget", { targetId }) };
}

// The row's visible chips, any that is not wholly inside it, and what "+N more" counts.
const ROW = "(() => { const row = document.querySelector('.agrow'), r = row.getBoundingClientRect(), shown = [...row.querySelectorAll('.agchip')].filter((c) => !c.hidden);" +
  " return { shown: shown.map((c) => c.textContent), out: shown.filter((c) => { const b = c.getBoundingClientRect(); return b.left < r.left - 0.5 || b.right > r.right + 0.5 || b.width < 1; }).map((c) => c.textContent) }; })()";
const LIST = "(() => { const p = document.querySelector('.agpop'); if (!p) return null; const b = p.getBoundingClientRect(), rows = [...p.querySelectorAll('.agli')];" +
  " return { rows: rows.length, seen: rows.filter((x) => { const c = x.getBoundingClientRect(); return c.top >= b.top - 0.5 && c.bottom <= b.bottom + 0.5; }).length, inside: b.top >= 0 && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight, top: p.scrollTop }; })()";

for (const [w, h] of [[390, 844], [1440, 900]]) {
  test("at " + w + " px both buttons of the strip are inside it, with and without a sub-agent open", { skip: SKIP, timeout: 90000 }, async () => {
    const p = await page(w, h);
    try {
      for (const hash of ["#/sessions/t90", "#/sessions/t90?agent=a5", "#/sessions/t90?agent=a1"]) {
        await p.go(hash);
        const row = await p.ev(ROW);
        assert.deepEqual(row.out, [], hash + " " + JSON.stringify(row.shown));
        assert.ok(row.shown.includes("Main chat"));
        assert.equal(row.shown.length, 2, JSON.stringify(row.shown));
        assert.ok(await p.ev("(() => { const r = document.querySelector('.agrow').getBoundingClientRect(), c = [...document.querySelectorAll('.agrow ~ .composer')].find((x) => !x.hidden).getBoundingClientRect(); return Math.abs(r.bottom - c.top) < 1 && Math.abs(r.width - c.width) < 1; })()"), "joined to the message box");
      }
    } finally { await p.close(); }
  });

  test("at " + w + " px the list opens with several rows in view and on screen, and stays where it was scrolled", { skip: SKIP, timeout: 90000 }, async () => {
    const p = await page(w, h);
    try {
      await p.ev("document.querySelector('.agrow .agwork').click()");
      await p.until("document.querySelectorAll('.agpop .agli').length === 10");
      await sleep(200);
      const list = await p.ev(LIST);
      assert.ok(list.seen >= 6 && list.inside, JSON.stringify(list));
      await p.ev("document.querySelector('.agpop').scrollTop = 1e4");
      const at = await p.ev("document.querySelector('.agpop').scrollTop");
      await sleep(3600);      // the next refresh
      assert.equal(await p.ev("document.querySelector('.agpop').scrollTop"), at);
    } finally { await p.close(); }
  });
}
