// The message box on a phone in a REAL headless Chrome (skipped when no Chrome or Edge is installed, or the console is not built): the hint is one line, a long
// text stops at about four lines while the keyboard is up, and a hidden box keeps its height. The fake server serves the built public/v2; nothing live is touched.
// Chrome has no on-screen keyboard here: the page's visual viewport is made shorter by hand.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), cp = require("child_process"), os = require("os"), net = require("net");
const { findBrowser } = require("../v2/livebrowser");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");      // the fake server's live browser never touches the real ~/.byx/chrome-profiles
const { removeProfile } = require("./helpers/remove-profile");
const { connect } = require("../v2/cdp");

const ROOT = path.join(__dirname, "..");
const CHROME = findBrowser(), BUILT = fs.existsSync(path.join(ROOT, "public", "v2", "index.html"));
const SKIP = !CHROME ? "no Chrome or Edge here" : !BUILT ? "the console is not built (npm run web:build)" : false;
const SHOTS = process.env.BYX_COMPOSER_SHOTS;      // a folder: keep the screenshots there, to look at
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

let fake, browser, cdp, origin, profile;
test.before(async () => {
  if (SKIP) return;
  const port = await free();
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_PERM: "1", BYX_CHROME_DIR: TEST_CHROME_DIR }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-phone-composer-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
});
test.after(async () => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(profile, browser); });


const page = async (id, w, h, mobile, fn) => {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  const ev = async (expression) => { const r = await S("Runtime.evaluate", { expression, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  try {
    for (const d of ["Page", "Runtime"]) await S(d + ".enable");
    await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile });
    await S("Page.navigate", { url: origin + "/v2/#/sessions/" + id });
    let up = false; for (let i = 0; i < 100 && !up; i++) { await sleep(100); up = await ev("!!(document.querySelector('.tchat .composer .ta') || {}).clientWidth"); }      // laid out, not only in the page: a box with no width has no hint to measure
    assert.ok(up, id + ": the message box is there"); await sleep(600);
    return await fn(ev, async (name) => { if (SHOTS) fs.writeFileSync(path.join(SHOTS, name + ".png"), Buffer.from((await S("Page.captureScreenshot", { format: "png" })).data, "base64")); });
  } finally { await cdp.send("Target.closeTarget", { targetId }); }
};
const BOX = "(() => { const t = document.querySelector('.tchat .composer .ta'), c = document.createElement('canvas').getContext('2d'), s = getComputedStyle(t); c.font = s.font; return { h: t.offsetHeight, hint: t.placeholder, room: t.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight), need: c.measureText(t.placeholder).width, top: t.scrollTop, over: t.scrollHeight - t.clientHeight }; })()";
const TYPE = "(() => { const t = document.querySelector('.tchat .composer .ta'); t.focus(); t.value = Array(12).fill('a line of text').join('\\n'); t.selectionStart = t.selectionEnd = t.value.length; t.dispatchEvent(new Event('input', { bubbles: true })); })()";
const keyboard = (px) => "(() => { const v = window.visualViewport; Object.defineProperty(v, 'height', { configurable: true, get: () => innerHeight - " + px + " }); v.dispatchEvent(new Event('resize')); })()";

for (const w of [393, 360]) test("the hint in an empty message box is whole and on one line at " + w + " px", { skip: SKIP, timeout: 60000 }, async () => {
  for (const id of ["t5", "t6", "t4"]) await page(id, w, 740, true, async (ev, shot) => {
    const b = await ev(BOX), at = id + ": " + JSON.stringify(b); await shot(id + "-" + w);
    assert.ok(b.h <= 46, "one line: " + at); assert.ok(b.need <= b.room, "not cut: " + at);
  });
});

test("while the keyboard is up a long text stops at about four lines with its end in view, and grows back when the keyboard goes", { skip: SKIP, timeout: 60000 }, () => page("t4", 393, 740, true, async (ev, shot) => {
  await ev(TYPE); const full = (await ev(BOX)).h; assert.ok(full > 150, "" + full);
  await ev(keyboard(300)); const up = await ev(BOX); await shot("keyboard");
  assert.equal(up.h, 110, "a quarter of the 440 px that show: " + JSON.stringify(up)); assert.ok(up.over > 0 && Math.abs(up.top - up.over) <= 2, "the end is in view: " + JSON.stringify(up));
  await ev(keyboard(340)); assert.equal((await ev(BOX)).h, 100, "a taller keyboard, without closing in between");
  await ev(keyboard(120)); assert.equal((await ev(BOX)).h, full, "a browser's own bars are no keyboard");
  await ev(keyboard(200)); assert.equal((await ev(BOX)).h, 120, "never more than 120 px");
  await ev(keyboard(0)); assert.equal((await ev(BOX)).h, full);
}));

test("the keyboard opens and closes: a chat at its newest line stays there, one that is being read stays where it is, and the row of model and permission makes room", { skip: SKIP, timeout: 60000 }, () => page("t4", 393, 740, true, async (ev) => {
  const LOG = "document.querySelector('.tchat .log')", end = () => ev("Math.round(" + LOG + ".scrollHeight - " + LOG + ".scrollTop - " + LOG + ".clientHeight)"), chips = () => ev("getComputedStyle(document.querySelector('.tchat .composer .chips')).display");
  await ev("(() => { const l = " + LOG + ", d = document.createElement('div'); d.style.cssText = 'height:3000px;flex:none'; l.prepend(d); l.scrollTop = l.scrollHeight; })()"); await sleep(300);
  assert.ok((await end()) <= 2); const tall = await ev(LOG + ".clientHeight"), row = await chips(); assert.notEqual(row, "none");
  await ev(keyboard(300)); await sleep(300); assert.ok((await ev(LOG + ".clientHeight")) < tall - 150, "less room"); assert.ok((await end()) <= 2, "at its end, keyboard up: " + (await end())); assert.equal(await chips(), "none");
  await ev(keyboard(0)); await sleep(300); assert.ok((await end()) <= 2, "at its end, keyboard gone: " + (await end())); assert.equal(await chips(), row);
  await ev(LOG + ".scrollTop = 900"); await sleep(300); await ev(keyboard(300)); await sleep(300); assert.equal(await ev(LOG + ".scrollTop"), 900, "being read"); await ev(keyboard(0)); await sleep(300); assert.equal(await ev(LOG + ".scrollTop"), 900);
}));

test("a long text keeps its height after a visit to the Terminal tab", { skip: SKIP, timeout: 60000 }, async () => {
  for (const [w, h, mobile] of [[1280, 800, false], [393, 740, true]]) await page("t4", w, h, mobile, async (ev) => {
    await ev(TYPE); const was = (await ev(BOX)).h;
    const go = (t) => ev("(() => { const b = [...document.querySelectorAll('.tchat button')].find((x) => x.getClientRects().length && (x.textContent.trim() === '" + t + "' || x.getAttribute('aria-label') === '" + t + "')); if (!b) throw new Error('no " + t + "'); b.click(); })()");
    await go("Terminal"); await sleep(900); assert.equal((await ev(BOX)).h, 0, "hidden"); await go("Chat"); await sleep(300);
    assert.equal((await ev(BOX)).h, was, w + " px");
  });
});

test("the keyboard goes while the Terminal tab shows: back in Chat a long text has its full height", { skip: SKIP, timeout: 60000 }, () => page("t4", 393, 740, true, async (ev) => {
  await ev(TYPE); const full = (await ev(BOX)).h; await ev(keyboard(300)); assert.equal((await ev(BOX)).h, 110);
  const go = (t) => ev("[...document.querySelectorAll('.tchat button')].find((x) => x.getClientRects().length && (x.textContent.trim() === '" + t + "' || x.getAttribute('aria-label') === '" + t + "')).click()");
  await go("Terminal"); await sleep(300); await ev(keyboard(0)); await go("Chat"); await sleep(300);
  assert.equal((await ev(BOX)).h, full);
}));

test("New chat: the keyboard goes while another screen shows: back in New chat a long text has its full height", { skip: SKIP, timeout: 60000 }, () => page("t4", 393, 740, true, async (ev) => {
  const at = (hash) => ev("location.hash = '" + hash + "'"), BOX2 = "(() => { const t = document.querySelector('.nc-comp .ta'); return t ? t.offsetHeight : -1; })()";
  await at("#/new"); for (let i = 0; i < 50 && (await ev(BOX2)) <= 0; i++) await sleep(100);
  await ev(TYPE.replace(".tchat .composer .ta", ".nc-comp .ta")); const full = await ev(BOX2); assert.ok(full > 150, "" + full); await ev(keyboard(300)); assert.equal(await ev(BOX2), 110);
  await at("#/sessions/t4"); await sleep(400); await ev(keyboard(0)); await at("#/new"); await sleep(400);
  assert.equal(await ev(BOX2), full);
}));

test("a sheet with fields stays above the keyboard and scrolls inside", { skip: SKIP, timeout: 60000 }, () => page("t4", 393, 740, true, async (ev, shot) => {
  await ev("(() => { const o = document.createElement('div'); o.className = 'ovl'; o.innerHTML = '<div class=\"sheet\" style=\"height:600px\"></div>'; document.body.append(o); })()");
  const at = () => ev("(() => { const o = document.querySelector('.ovl').getBoundingClientRect(), s = document.querySelector('.ovl .sheet').getBoundingClientRect(); return { top: o.top, bottom: o.bottom, sheet: s.bottom }; })()");
  assert.equal((await at()).bottom, 740); await ev(keyboard(336)); await shot("sheet");
  const k = await at(); assert.equal(k.bottom, 404, JSON.stringify(k)); assert.ok(k.top === 0 && k.sheet <= 404 - 15, JSON.stringify(k));
}));

// The page's sends are held back by hand here, so a test can fail one when it likes.
const HOLD = "(() => { window.__sent = []; window.__held = []; const send = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { let m = null; try { m = JSON.parse(d); } catch { /* not ours */ } if (m && /^v2_term_(send|interrupt)$/.test(m.type)) { __sent.push(m); if (m.type === 'v2_term_send') { __held.push({ ws: this, m }); return; } } return send.call(this, d); };"
  + " window.__fail = () => { const { ws, m } = __held.shift(); ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'v2_term_error', id: m.id, op: 'send', error: 'no room', code: 'failed', rid: m.rid }) })); };"
  + " window.__box = () => [...document.querySelectorAll('.tchat .composer .ta')].find((x) => x.clientWidth); window.__type = (t) => { const b = __box(); b.focus(); b.value = t; b.dispatchEvent(new Event('input', { bubbles: true })); }; window.__enter = () => __box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()";
const NOTE = "(() => { const n = document.querySelector('.mtoast--note'), b = __box(), d = b && b.closest('.dock'), s = b && [...b.closest('.composer').querySelectorAll('.sendbtn')].find((x) => x.clientWidth); if (!n) return null; const r = n.getBoundingClientRect(), q = s.getBoundingClientRect(), at = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2); return { text: n.textContent, top: r.top, bottom: r.bottom, dock: d.getBoundingClientRect().top, send: !!at && s.contains(at) }; })()";
for (const [w, h, mobile] of [[390, 844, true], [1280, 800, false]]) test("a message that was not sent, its chat off screen: the notice leaves the message box free and goes when the chat is opened (" + w + " px)", { skip: SKIP, timeout: 60000 }, () => page("t4", w, h, mobile, async (ev, shot) => {
  await ev(HOLD); await ev("__type('hello')"); await ev("__enter()"); await sleep(200); await ev("location.hash = '#/sessions/t1'"); await sleep(700); await ev("__fail()"); await sleep(400);
  let n = await ev(NOTE); await shot("notice-" + w); assert.ok(n && /A message was not sent/.test(n.text), JSON.stringify(n)); assert.ok(n.send, "Send can be pressed: " + JSON.stringify(n));
  if (mobile) {
    assert.ok(n.bottom <= n.dock, "over the box: " + JSON.stringify(n)); await ev(TYPE.replace(/\.tchat \.composer \.ta/, ".tchat .composer .ta")); await sleep(300); n = await ev(NOTE); assert.ok(n.bottom <= n.dock && n.top >= 0, "also when the text grows: " + JSON.stringify(n));
    await ev(keyboard(300)); await sleep(300); n = await ev(NOTE); assert.ok(n.bottom <= n.dock && n.top >= 0, "and with the keyboard up: " + JSON.stringify(n)); await ev(keyboard(0));
  }
  await ev("location.hash = '#/sessions/t4'"); await sleep(700); assert.equal(await ev(NOTE), null, "its chat is open"); assert.equal(await ev("__box().value"), "hello");
}));
// How often the page works out where the notice goes (it asks for the message boxes each time), and how often it writes the place.
const COUNT = "(() => { const all = document.querySelectorAll.bind(document); window.__asked = window.__wrote = 0; document.querySelectorAll = (q) => { if (q === '.dock') __asked++; return all(q); }; new MutationObserver((l) => { __wrote += l.length; }).observe(document.querySelector('.mtoasts'), { attributes: true, attributeFilter: ['style'] }); })()";
for (const [w, h, mobile] of [[390, 844, true], [1280, 800, false]]) test("a notice that is up costs nothing while nothing moves, and follows the message box when it does (" + w + " px)", { skip: SKIP, timeout: 60000 }, () => page("t4", w, h, mobile, async (ev) => {
  await ev(HOLD); await ev(COUNT); await ev("__type('hello')"); await ev("__enter()"); await sleep(200); await ev("location.hash = '#/settings'"); await sleep(700); await ev("__fail()"); await sleep(300); assert.ok(await ev("!!document.querySelector('.mtoast--note')"));
  await ev("location.hash = '#/sessions/t1'"); await sleep(1500);
  const gap = async (at) => { if (!mobile) return; const n = await ev(NOTE); assert.ok(n && n.dock - n.bottom >= 0 && n.dock - n.bottom <= 12 && n.top >= 0, at + ": just over the box: " + JSON.stringify(n)); };
  const calm = async (at) => { await ev("__asked = __wrote = 0"); await sleep(1000); assert.deepEqual(await ev("[__asked, __wrote]"), [0, 0], at + ": nothing in a second"); };
  await gap("opened from a page with no box"); await calm("at rest");
  await ev("__type(Array(6).fill('a line of text').join('\\n'))"); await sleep(300); assert.ok(await ev("__asked > 0"), "the box grew: worked out again"); await gap("the box grew"); await calm("after it grew");
  if (mobile) { await ev(keyboard(300)); await sleep(300); await gap("keyboard up"); await calm("keyboard up"); await ev(keyboard(0)); await sleep(300); await gap("keyboard gone"); }
  await ev("location.hash = '#/sessions/t6'"); await sleep(700); await gap("another chat"); await calm("another chat");
}));
test("Esc stops the turn like the Stop button: a failed message sent again unchanged after it is a new one", { skip: SKIP, timeout: 60000 }, () => page("t6", 1280, 800, false, async (ev) => {
  await ev(HOLD); await ev("__type('/btw what is this?')"); await ev("__enter()"); await sleep(200); await ev("__fail()"); await sleep(200); await ev("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))"); await sleep(800); await ev("__enter()"); await sleep(200);
  const sent = await ev("__sent.map((m) => [m.type, m.mid])"); assert.deepEqual(sent.map((x) => x[0]), ["v2_term_send", "v2_term_interrupt", "v2_term_send"]); assert.notEqual(sent[2][1], sent[0][1]);
}));
// Last: the split stays saved in this Chrome for the page after it.
test("a message that was not sent from the full-size chat, its chat opened in a split window: the window says why", { skip: SKIP, timeout: 60000 }, () => page("t4", 1280, 800, false, async (ev, shot) => {
  await ev(HOLD); await ev("__type('hello')"); await ev("__enter()"); await sleep(200); await ev("location.hash = '#/sessions/t1'"); await sleep(700); await ev("__fail()"); await sleep(300); assert.ok(await ev(NOTE));
  await ev("[...document.querySelectorAll('.chat-head button')].find((b) => b.clientWidth && (b.textContent === 'Split' || b.getAttribute('aria-label') === 'Split')).click()"); await sleep(400);
  await ev("[...document.querySelectorAll('.tp-row[data-row=t7] button')].find((b) => b.textContent === 'Beside').click()"); await sleep(700); assert.ok(await ev("!!document.querySelector('.mtoast--note')"), "still up beside other chats"); await ev("location.hash = '#/sessions/t4'"); await sleep(700); await shot("split-reason");
  assert.deepEqual(await ev("[document.querySelectorAll('.mwin').length, [...document.querySelectorAll('.mwin .tflash')].filter((x) => x.clientWidth).map((x) => x.textContent), !!document.querySelector('.mtoast--note')]"), [2, ["A message was not sent: no room"], false]);
}));
