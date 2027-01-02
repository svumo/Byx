// A job's fold in a REAL headless Chrome (skipped when no Chrome or Edge is installed, or the console is not built). It serves the built public/v2 with the
// fake server (test/fixtures/v2-term/fake-server.js, BYX_FAKE_CARDS=1, chat t83), so nothing live is touched. test/v2-job-list.test.js checks the jobs in the mini DOM;
// this one checks what only a browser can: a job that folds above what the person reads does not move the text, with scroll anchoring (Chrome keeps the place itself, so
// nothing may be added a second time) and without it (overflow-anchor: none, which is how Safari behaves), and the CSS that hides a folded job's steps.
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
test.after(async () => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(profile, browser); });

/** A fresh tab on route at width w x h. mobile: phone emulation. split: the chats of a split view (lib/mux.js state). */
async function page(route, w, h, mobile, split = null) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile });
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; await sleep(1200); };
  await load(() => S("Page.navigate", { url: origin + "/v2/" + route }));
  await S("Runtime.evaluate", { expression: "localStorage.clear();" + (split ? "localStorage.setItem('byx.v2.mux', " + JSON.stringify(JSON.stringify({ ids: split, groups: split.map((id) => ({ u: id, chats: [id], active: id })), focus: split[0], tree: null, tabs: {} })) + ")" : "") }); await load(() => S("Page.reload"));
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const waitFor = async (expr, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(expr); if (v) return v; await sleep(150); } return v; };
  const size = async (width) => { await S("Emulation.setDeviceMetricsOverride", { width, height: h, deviceScaleFactor: 1, mobile }); await ev(frames); };
  return { ev, waitFor, S, size, reload: () => load(() => S("Page.reload")), close: () => cdp.send("Target.closeTarget", { targetId }) };
}
// The log of the chat that shows, its cards, the open card that is not the last (A), and the marker line under it
const LOG = "[...document.querySelectorAll('.tlog')].find((x) => x.getBoundingClientRect().height > 0)";
const A = "(() => { const c = " + LOG + ".querySelectorAll('.job'); return c[c.length - 2]; })()";
const MARK = "[..." + LOG + ".querySelectorAll('.row.a .bub')].find((x) => x.textContent.startsWith('MARK-BELOW'))";
const frames = "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))";
const step = (status) => "fetch('/fake/cards-step?id=t83&step=t83g&status=" + status + "').then((r) => r.ok)";
const shut = A + ".classList.contains('job--shut')";

/** One fold: card A open, the log scrolled so A's top is at `top` px from the log's top (negative: above it), then A's last call ends. -> how far the marker moved, and A's box before. */
async function foldAt(p, top) {
  assert.equal(await p.ev(step("running")), true); assert.equal(await p.waitFor("!" + shut), true, "the job is open while its call runs");
  await p.ev("(() => { const l = " + LOG + "; l.scrollTop += " + A + ".getBoundingClientRect().top - l.getBoundingClientRect().top - (" + top + "); })()"); await p.ev(frames); await sleep(150);
  const m = "(() => { const l = " + LOG + ".getBoundingClientRect(), a = " + A + ".getBoundingClientRect(); return { mark: " + MARK + ".getBoundingClientRect().top - l.top, top: a.top - l.top, bottom: a.bottom - l.top, left: " + LOG + ".scrollHeight - " + LOG + ".scrollTop - " + LOG + ".clientHeight }; })()";
  const before = await p.ev(m);
  assert.ok(Math.abs(before.top - top) <= 1, "the job is where the case wants it: " + JSON.stringify(before)); assert.ok(before.left > 400, "the log is not at its end: " + JSON.stringify(before));
  assert.equal(await p.ev(step("done")), true); assert.equal(await p.waitFor(shut), true, "the job folds when its work is over"); await p.ev(frames); await sleep(150);
  const after = await p.ev(m);
  return { moved: after.mark - before.mark, before, after };
}

for (const [w, h, mobile] of [[390, 844, true], [1280, 900, false]]) {
  for (const anchoring of [true, false]) {
    test(w + " px, scroll anchoring " + (anchoring ? "on" : "off (as in Safari)") + ": a job that folds above the view, or partly in it, leaves the line under it where it was", { skip: SKIP, timeout: 150000 }, async (t) => {
      const p = await page("#/sessions/t83", w, h, mobile);
      try {
        await p.waitFor("!!(" + LOG + ") && " + LOG + ".querySelectorAll('.job').length === 4 && !!(" + MARK + ")");
        if (!anchoring) await p.ev("document.head.append(Object.assign(document.createElement('style'), { textContent: '.tlog { overflow-anchor: none; }' }))");
        assert.equal(await p.ev("getComputedStyle(" + LOG + ").overflowAnchor"), anchoring ? "auto" : "none");
        assert.equal(await p.ev(step("running")), true); await p.waitFor("!" + shut);      // the fake server is shared: an earlier test left the call ended
        const high = await p.ev(A + ".getBoundingClientRect().height"), rows = await p.ev(A + ".querySelectorAll('.jstep').length");
        assert.equal(rows, 5); assert.ok(high > 150, "open, the job shows its rows: " + high);
        const cases = [["wholly above, just", -high - 8], ["wholly above", -high - 100], ["wholly above, far", -high - 300], ["partly in view, the headline is out", -50], ["partly in view, half", -Math.round(high / 2)], ["partly in view, its last row only", -high + 20]];
        const got = [];
        for (const [name, top] of cases) { const r = await foldAt(p, top); got.push([name, r.moved]); t.diagnostic(w + " px, anchoring " + (anchoring ? "on" : "off") + ", " + name + " (job top " + top + "): the marker moved " + r.moved + " px"); }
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

test("a folded job hides its steps (the CSS, computed), an open one shows them, and the job line is 44 px tall on a phone", { skip: SKIP, timeout: 90000 }, async () => {
  for (const [w, h, mobile] of [[390, 844, true], [1280, 900, false]]) {
    const p = await page("#/sessions/t83", w, h, mobile);
    try {
      await p.waitFor("!!(" + LOG + ") && " + LOG + ".querySelectorAll('.job').length === 4");
      assert.equal(await p.ev(step("running")), true); await p.waitFor("!" + shut);
      const jobs = await p.ev("[..." + LOG + ".querySelectorAll('.job')].map((c) => ({ shut: c.classList.contains('job--shut'), box: getComputedStyle(c.querySelector('.job-steps')).display, top: c.querySelector('.job-top').getBoundingClientRect().height, high: c.getBoundingClientRect().height }))");
      assert.deepEqual(jobs.map((c) => c.shut), [true, true, false, false], w + ": finished jobs are folded, working ones are open");
      for (const c of jobs) {
        if (c.shut) { assert.equal(c.box, "none", w + ": a folded job's steps are not drawn"); assert.ok(c.high <= c.top + 3, w + ": folded, the job is its line: " + JSON.stringify(c)); }
        else assert.notEqual(c.box, "none");
        if (mobile) assert.ok(c.top >= 44, w + ": the line is a 44 px tap target: " + c.top); else assert.ok(c.top < 44, w + ": on a desktop the line keeps its own height: " + c.top);
      }
      await p.ev(LOG + ".querySelector('.job--shut .job-top').click()");
      assert.notEqual(await p.ev("getComputedStyle(" + LOG + ".querySelector('.job .job-steps')).display"), "none", w + ": opened by a tap, the steps show");
    } finally { await p.close(); }
  }
});

// A long title or step wraps inside its own space: the text (measured line by line) never reaches into the count, the lines changed or the arrow beside it.
const LAYOUT = `(() => {
  const log = ${LOG}, job = log.querySelector('.job'), hit = [];
  const lines = (el) => { const r = document.createRange(); r.selectNodeContents(el); const box = el.getBoundingClientRect(); return [...r.getClientRects()].filter((x) => x.width && x.top < box.bottom - 1); };
  const cross = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  const check = (row, text) => { for (const o of row.children) { if (o === text || o.classList.contains('jsr') || !o.getBoundingClientRect().width) continue; if (lines(text).some((l) => cross(l, o.getBoundingClientRect()))) hit.push(text.className + ' over ' + (o.className.baseVal ?? o.className)); } };
  const title = job.querySelector('.job-t'), steps = [...job.querySelectorAll('.jstep-top')], rows = (el) => new Set(lines(el).map((l) => Math.round(l.top))).size;
  check(job.querySelector('.job-top'), title); for (const s of steps) check(s, s.querySelector('.jstep-w'));
  return { width: Math.round(log.closest('.mwin') ? log.closest('.mwin').getBoundingClientRect().width : innerWidth), hit, title: rows(title), steps: steps.map((s) => rows(s.querySelector('.jstep-w'))), count: job.querySelector('.job-n').textContent,
    side: log.scrollWidth - log.clientWidth, page: document.documentElement.scrollWidth - innerWidth, tall: [job.querySelector('.job-top'), ...steps].map((b) => b.getBoundingClientRect().height) };
})()`;

test("a long job title and long steps wrap and stay clear of the step count, at 670 px in a split and at 390 px, with Learning off and on", { skip: SKIP, timeout: 120000 }, async () => {
  for (const [w, mobile, split] of [[1600, false, ["t84", "t81"]], [390, true, null]]) {
    const p = await page("#/sessions/t84", w, 844, mobile, split);
    try {
      assert.ok(await p.waitFor("!!(" + LOG + ") && " + LOG + ".querySelectorAll('.job').length === 2"), "the chat shows");
      if (split) { const now = await p.ev("document.querySelector('.mwin').getBoundingClientRect().width"); await p.size(Math.round(w + (670 - now) * 2)); }
      await p.ev(LOG + ".querySelector('.job-top').click()");
      for (const learning of [false, true]) {
        if (learning) { await p.ev("localStorage.setItem('byx.v2.learning', '1')"); await p.reload(); await p.waitFor("!!(" + LOG + ") && " + LOG + ".querySelectorAll('.job').length === 2"); await p.ev(LOG + ".querySelector('.job-top').click()"); }
        const m = await p.ev(LAYOUT), at = JSON.stringify(m);
        assert.ok(Math.abs(m.width - (split ? 670 : 390)) <= 2, at); assert.equal(m.count, "2 steps");
        assert.deepEqual(m.hit, [], at); assert.ok(m.title > 1, "the title wraps: " + at); assert.equal(m.steps.length, 2); assert.ok(m.steps.every((n) => n > 1), "the steps wrap: " + at);
        assert.ok(m.side <= 0 && m.page <= 0, "no sideways scroll: " + at);
        if (mobile) assert.ok(m.tall.every((x) => x >= 44), at);
      }
    } finally { await p.close(); }
  }
});

test("Learning: off at first; the header's button left of zoom, the phone's ... menu and Settings switch the same thing, for every chat, and it is there after a reload", { skip: SKIP, timeout: 180000 }, async () => {
  const BTN = "[...document.querySelectorAll('.chd-learn')].filter((b) => b.getBoundingClientRect().width)", LAST = "[...document.querySelectorAll('.tlog')].filter((l) => l.getBoundingClientRect().height).map((l) => [...l.querySelectorAll('.job-t')].pop().textContent)";
  const PLAIN = "Ran 2 commands", WORDS = "Checked which files changed, then looked at the lines that changed";
  for (const [w, split] of [[1600, ["t84", "t81"]], [1440, null], [820, null]]) {
    const p = await page("#/sessions/t84", w, 900, false, split), at = w + " px: ";
    try {
      await p.waitFor("!!(" + LOG + ") && " + LOG + ".querySelectorAll('.job').length === 2");
      assert.equal((await p.ev(LAST))[0], PLAIN, at + "off at first");
      const b = await p.ev(BTN + ".map((b) => ({ on: b.getAttribute('aria-pressed'), text: b.textContent, next: b.nextElementSibling && ((b.nextElementSibling.getAttribute('aria-label') || '') + b.nextElementSibling.title), h: b.getBoundingClientRect().height, w: b.getBoundingClientRect().width }))");
      assert.equal(b.length, split ? 2 : 1, at + JSON.stringify(b));
      for (const x of b) { assert.equal(x.on, "false"); assert.equal(x.text, "Learning"); assert.match(x.next, /zoom/i, at + "zoom is right beside it"); if (w < 900) assert.ok(x.h >= 44 && x.w >= 44, at + JSON.stringify(x)); }
      await p.ev(BTN + "[0].focus()"); await p.ev("document.activeElement.click()"); await p.ev(frames);
      assert.equal((await p.ev(LAST))[0], WORDS, at + "the words change in place");
      assert.deepEqual(await p.ev(BTN + ".map((b) => b.getAttribute('aria-pressed'))"), b.map(() => "true"), at + "every header agrees");
      assert.equal(await p.ev("document.activeElement.classList.contains('chd-learn')"), true, at + "the button keeps the focus");
      await p.reload(); await p.waitFor("!!(" + LOG + ") && " + LOG + ".querySelectorAll('.job').length === 2");
      assert.equal((await p.ev(LAST))[0], WORDS, at + "still on after a reload, although this server saved nothing");
      await p.ev("location.hash = '#/settings/general'");
      const SW = "document.querySelector('[role=switch][aria-label=Learning]')";
      assert.ok(await p.waitFor("!!" + SW), at + "the switch in Settings"); assert.equal(await p.ev(SW + ".getAttribute('aria-checked')"), "true");
      await p.ev(SW + ".click()"); await p.ev(frames); assert.equal(await p.ev(SW + ".getAttribute('aria-checked')"), "false");
      await p.ev("location.hash = '#/sessions/t84'"); await p.waitFor("!!(" + LOG + ")"); await p.ev(frames);
      assert.equal((await p.ev(LAST))[0], PLAIN, at + "off again from Settings");
    } finally { await p.close(); }
  }
  const p = await page("#/sessions/t84", 390, 844, true);
  try {
    await p.waitFor("!!(" + LOG + ") && " + LOG + ".querySelectorAll('.job').length === 2");
    assert.equal((await p.ev(BTN + ".length")), 0, "no button in the phone's header");
    const ITEM = "[...document.querySelectorAll('[role^=menuitem]')].find((x) => x.textContent.trim().startsWith('Learning'))", open = () => p.ev("document.querySelector('.chd-more').click()");
    await open(); assert.ok(await p.waitFor("!!" + ITEM)); assert.equal(await p.ev(ITEM + ".getAttribute('aria-checked')"), "false"); assert.ok(await p.ev(ITEM + ".getBoundingClientRect().height") >= 44);
    await p.ev(ITEM + ".click()"); await p.ev(frames); assert.equal((await p.ev(LAST))[0], WORDS);
    await open(); await p.waitFor("!!" + ITEM); assert.equal(await p.ev(ITEM + ".getAttribute('aria-checked')"), "true", "a ticked line");
  } finally { await p.close(); }
});

// A job with many calls: the steps that show, and where the step being read is, from the log's top
const SHOWN = "[..." + LOG + ".querySelectorAll('.jstep')].length", READ = LOG + ".querySelector('.jstep[data-read]')", READ_AT = "(" + READ + ".getBoundingClientRect().top - " + LOG + ".getBoundingClientRect().top)", LEFT = "(() => { const l = " + LOG + "; return l.scrollHeight - l.scrollTop - l.clientHeight; })()";
const steps = () => "Number(" + LOG + ".querySelector('.job-n').textContent.split(' ')[0])";
for (const [w, h, mobile] of [[390, 844, true], [1280, 900, false]]) for (const anchoring of [true, false]) {
  test(w + " px, scroll anchoring " + (anchoring ? "on" : "off") + ": a job at work shows five steps at the end of the log; the text being read stays put when a step arrives and when the job ends", { skip: SKIP, timeout: 90000 }, async () => {
    for (const opened of ["Show all", "up", false]) {
      const p = await page("#/sessions/t85", w, h, mobile), at = (opened === "up" ? "scrolled up, then a step is opened" : opened ? "a step is shown in full" : "only scrolled up") + ": ";
      const add = async () => { const n = await p.ev(steps()); assert.equal(await p.ev("fetch('/fake/cards-step?id=t85&add=1').then((r) => r.ok)"), true); assert.ok(await p.waitFor(steps() + " === " + (n + 1))); await p.ev(frames); await sleep(100); };
      try {
        await p.waitFor("!!(" + LOG + ") && " + SHOWN + " > 0");
        if (!anchoring) await p.ev("document.head.append(Object.assign(document.createElement('style'), { textContent: '.tlog { overflow-anchor: none; }' }))");
        await add(); await add();
        assert.equal(await p.ev(SHOWN), 5, at + "at its end the log shows five"); assert.ok(await p.ev(LEFT) <= 1, at + "and stays at its end");
        await p.ev("(() => { const s = " + LOG + ".querySelectorAll('.jstep')[1]; s.setAttribute('data-read', ''); " + (opened === "up" ? "const l = " + LOG + "; l.scrollTop -= 300; s.querySelector('.jstep-top').click();" : opened ? "s.querySelector('.jstep-top').click(); const a = s.querySelector('.jall'); if (a) a.click();" : "const l = " + LOG + "; l.scrollTop -= 300;") + " })()");
        await p.ev(frames); await sleep(150);
        const was = await p.ev(READ_AT), shown = await p.ev(SHOWN);
        await add(); await add();
        assert.ok(Math.abs(await p.ev(READ_AT) - was) <= 1, at + "steps arrived: " + was + " -> " + await p.ev(READ_AT)); assert.equal(await p.ev(SHOWN), shown + 2, at + "nothing leaves the list");
        if (!opened) continue;      // it folds when it ends: the tests above
        const last = await p.ev("[..." + LOG + ".querySelectorAll('.jstep')].pop().dataset.id");
        await p.ev("fetch('/fake/cards-step?id=t85&step=" + last + "&status=done').then((r) => r.ok)");
        // the chat still runs and this is the job it works in, so it is over when a new one is not: a text after it ends it
        assert.equal(await p.ev("fetch('/fake/cards-step?id=t85&text=1').then((r) => r.ok)"), true);
        assert.ok(await p.waitFor(LOG + ".querySelector('.job').dataset.state === 'done'")); await p.ev(frames); await sleep(150);
        assert.equal(await p.ev(SHOWN), await p.ev(steps()), at + "a finished job shows every step");
        assert.ok(Math.abs(await p.ev(READ_AT) - was) <= 1, at + "the job ended: " + was + " -> " + await p.ev(READ_AT));
        await p.ev("fetch('/fake/cards-step?id=t85&text=0').then((r) => r.ok)");
      } finally { await p.close(); }
    }
  });
}

for (const [w, h, mobile] of [[390, 844, true], [1280, 900, false]]) for (const anchoring of [true, false]) {
  test(w + " px, scroll anchoring " + (anchoring ? "on" : "off") + ": at the very end of the log, folding and opening the job at work again, or opening a step, keeps following new steps", { skip: SKIP, timeout: 90000 }, async () => {
    for (const what of ["the job", "a step"]) {
      const p = await page("#/sessions/t85", w, h, mobile);
      const add = async () => { const n = await p.ev(steps()); await p.ev("fetch('/fake/cards-step?id=t85&add=1').then((r) => r.ok)"); assert.ok(await p.waitFor(steps() + " === " + (n + 1))); await p.ev(frames); await sleep(150); };
      try {
        await p.waitFor("!!(" + LOG + ") && " + SHOWN + " > 0");
        if (!anchoring) await p.ev("document.head.append(Object.assign(document.createElement('style'), { textContent: '.tlog { overflow-anchor: none; }' }))");
        await add(); assert.ok(await p.ev(LEFT) <= 1);
        const press = async (sel) => { await p.ev(LOG + ".querySelector('" + sel + "').click()"); await p.ev(frames); await sleep(150); };
        if (what === "the job") { await press(".job-top"); await press(".job-top"); } else await press(".jstep:last-of-type .jstep-top");
        for (let i = 0; i < 3; i++) { await add(); assert.ok(await p.ev(LEFT) <= 1, what + ", step " + (i + 1) + ": " + await p.ev(LEFT) + " px behind"); }
        if (what === "the job") assert.equal(await p.ev(SHOWN), 5);
      } finally { await p.close(); }
    }
  });
}
