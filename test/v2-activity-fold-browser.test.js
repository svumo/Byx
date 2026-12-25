// The activity card's fold in a REAL headless Chrome (skipped when no Chrome or Edge is installed, or the console is not built). It serves the built public/v2 with the
// fake server (test/fixtures/v2-term/fake-server.js, BYX_FAKE_CARDS=1, chat t83), so nothing live is touched. test/v2-activity-card.test.js checks the card in the mini DOM;
// this one checks what only a browser can: a card that folds above what the person reads does not move the text, with scroll anchoring (Chrome keeps the place itself, so
// nothing may be added a second time) and without it (overflow-anchor: none, which is how Safari behaves), and the CSS that hides a folded card's rows.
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
  const tmp = os.tmpdir(), port = await free();
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_CARDS: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "activity-fold-test") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(tmp, "byx-activity-fold-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
});
test.after(() => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } try { profile && fs.rmSync(profile, { recursive: true, force: true }); } catch { /* busy */ } });

/** A fresh tab on route at width w x h. mobile: phone emulation. */
async function page(route, w, h, mobile) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile });
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; await sleep(1200); };
  await load(() => S("Page.navigate", { url: origin + "/v2/" + route }));
  await S("Runtime.evaluate", { expression: "localStorage.clear()" }); await load(() => S("Page.reload"));
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const waitFor = async (expr, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(expr); if (v) return v; await sleep(150); } return v; };
  return { ev, waitFor, S, close: () => cdp.send("Target.closeTarget", { targetId }) };
}
// The log of the chat that shows, its cards, the open card that is not the last (A), and the marker line under it
const LOG = "[...document.querySelectorAll('.tlog')].find((x) => x.getBoundingClientRect().height > 0)";
const A = "(() => { const c = " + LOG + ".querySelectorAll('.tact'); return c[c.length - 2]; })()";
const MARK = "[..." + LOG + ".querySelectorAll('.row.a .bub')].find((x) => x.textContent.startsWith('MARK-BELOW'))";
const frames = "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))";
const step = (status) => "fetch('/fake/cards-step?id=t83&step=t83g&status=" + status + "').then((r) => r.ok)";
const shut = A + ".classList.contains('tact--shut')";

/** One fold: card A open, the log scrolled so A's top is at `top` px from the log's top (negative: above it), then A's last call ends. -> how far the marker moved, and A's box before. */
async function foldAt(p, top) {
  assert.equal(await p.ev(step("running")), true); assert.equal(await p.waitFor("!" + shut), true, "the card is open while its call runs");
  await p.ev("(() => { const l = " + LOG + "; l.scrollTop += " + A + ".getBoundingClientRect().top - l.getBoundingClientRect().top - (" + top + "); })()"); await p.ev(frames); await sleep(150);
  const m = "(() => { const l = " + LOG + ".getBoundingClientRect(), a = " + A + ".getBoundingClientRect(); return { mark: " + MARK + ".getBoundingClientRect().top - l.top, top: a.top - l.top, bottom: a.bottom - l.top, left: " + LOG + ".scrollHeight - " + LOG + ".scrollTop - " + LOG + ".clientHeight }; })()";
  const before = await p.ev(m);
  assert.ok(Math.abs(before.top - top) <= 1, "the card is where the case wants it: " + JSON.stringify(before)); assert.ok(before.left > 400, "the log is not at its end: " + JSON.stringify(before));
  assert.equal(await p.ev(step("done")), true); assert.equal(await p.waitFor(shut), true, "the card folds when its work is over"); await p.ev(frames); await sleep(150);
  const after = await p.ev(m);
  return { moved: after.mark - before.mark, before, after };
}

for (const [w, h, mobile] of [[390, 844, true], [1280, 900, false]]) {
  for (const anchoring of [true, false]) {
    test(w + " px, scroll anchoring " + (anchoring ? "on" : "off (as in Safari)") + ": a card that folds above the view, or partly in it, leaves the line under it where it was", { skip: SKIP, timeout: 150000 }, async (t) => {
      const p = await page("#/sessions/t83", w, h, mobile);
      try {
        await p.waitFor("!!(" + LOG + ") && " + LOG + ".querySelectorAll('.tact').length === 4 && !!(" + MARK + ")");
        if (!anchoring) await p.ev("document.head.append(Object.assign(document.createElement('style'), { textContent: '.tlog { overflow-anchor: none; }' }))");
        assert.equal(await p.ev("getComputedStyle(" + LOG + ").overflowAnchor"), anchoring ? "auto" : "none");
        assert.equal(await p.ev(step("running")), true); await p.waitFor("!" + shut);      // the fake server is shared: an earlier test left the call ended
        const high = await p.ev(A + ".getBoundingClientRect().height"), rows = await p.ev(A + ".querySelectorAll('.tact-row').length");
        assert.equal(rows, 5); assert.ok(high > 150, "open, the card shows its rows: " + high);
        const cases = [["wholly above, just", -high - 8], ["wholly above", -high - 100], ["wholly above, far", -high - 300], ["partly in view, the headline is out", -50], ["partly in view, half", -Math.round(high / 2)], ["partly in view, its last row only", -high + 20]];
        const got = [];
        for (const [name, top] of cases) { const r = await foldAt(p, top); got.push([name, r.moved]); t.diagnostic(w + " px, anchoring " + (anchoring ? "on" : "off") + ", " + name + " (card top " + top + "): the marker moved " + r.moved + " px"); }
        for (const [name, moved] of got) assert.ok(Math.abs(moved) <= 1, name + ": the marker moved " + moved + " px (all: " + JSON.stringify(got) + ")");
        // at the end of the log nothing is kept in place: it follows the end as before
        assert.equal(await p.ev(step("running")), true); await p.waitFor("!" + shut);
        await p.ev("(() => { const l = " + LOG + "; l.scrollTop = l.scrollHeight; })()"); await p.ev(frames); await sleep(150);
        assert.equal(await p.ev(step("done")), true); await p.waitFor(shut); await p.ev(frames);
        assert.ok(await p.ev("(() => { const l = " + LOG + "; return l.scrollHeight - l.scrollTop - l.clientHeight; })()") <= 1, "pinned to the end, the log stays at the end");
      } finally { await p.close(); }
    });
  }
}

test("a folded card hides its rows (the CSS, computed), an open one shows them, and the headline is 44 px tall on a phone", { skip: SKIP, timeout: 90000 }, async () => {
  for (const [w, h, mobile] of [[390, 844, true], [1280, 900, false]]) {
    const p = await page("#/sessions/t83", w, h, mobile);
    try {
      await p.waitFor("!!(" + LOG + ") && " + LOG + ".querySelectorAll('.tact').length === 4");
      assert.equal(await p.ev(step("running")), true); await p.waitFor("!" + shut);
      const cards = await p.ev("[..." + LOG + ".querySelectorAll('.tact')].map((c) => ({ shut: c.classList.contains('tact--shut'), rows: [...c.querySelectorAll(':scope > .tact-row')].map((r) => [getComputedStyle(r).display, r.getBoundingClientRect().height]), top: c.querySelector('.tact-top').getBoundingClientRect().height, high: c.getBoundingClientRect().height }))");
      assert.deepEqual(cards.map((c) => c.shut), [true, true, false, false], w + ": finished cards are folded, working ones are open");
      for (const c of cards) {
        assert.ok(c.rows.length > 0);
        for (const [display, high] of c.rows) { if (c.shut) { assert.equal(display, "none", w + ": a folded card's row is not drawn"); assert.equal(high, 0); } else { assert.notEqual(display, "none"); assert.ok(high >= 36, w + ": an open card's row is drawn: " + high); } }
        if (c.shut) assert.ok(c.high <= c.top + 3, w + ": folded, the card is its headline: " + JSON.stringify(c));
        if (mobile) assert.ok(c.top >= 44, w + ": the headline is a 44 px tap target: " + c.top); else assert.ok(c.top < 44, w + ": on a desktop the headline keeps its own height: " + c.top);
      }
      // a tap on the headline opens a folded card: its rows are drawn again
      await p.ev(LOG + ".querySelector('.tact--shut .tact-top').click()");
      assert.notEqual(await p.ev("getComputedStyle(" + LOG + ".querySelector('.tact > .tact-row')).display"), "none", w + ": opened by a tap, the rows show");
    } finally { await p.close(); }
  }
});
