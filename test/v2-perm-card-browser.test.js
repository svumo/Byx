// The permission card's layout in a REAL headless Chrome (skipped when no Chrome or Edge is installed, or the console is not built). It serves the built
// public/v2 with the fake server (BYX_FAKE_PERM=1: one chat for each shape of the card), so nothing live is touched.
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
const SHOTS = process.env.BYX_PERM_SHOTS;      // a folder: keep a screenshot of every card there, to look at
const CHATS = { t51: "run", t52: "edit", t53: "write", t54: "mcp", t55: "four", t56: "cut", t57: "search" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

let fake, browser, cdp, origin, profile;
test.before(async () => {
  if (SKIP) return;
  const port = await free();
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_PERM: "1", BYX_CHROME_DIR: TEST_CHROME_DIR }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-perm-card-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
});
test.after(async () => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(profile, browser); });

// what is wrong with the card on screen: a control that is off screen or covered, a clipped card, sideways overflow. And the sizes the checks below read.
const MEASURE = `(() => {
  const card = document.querySelector('.tneeds.perm'), bad = [];
  const controls = [...card.querySelectorAll('.perm-b button, .perm-termi')].filter((el) => el.getClientRects().length);
  const comp = document.querySelector('.composer'), ta = comp.querySelector('textarea'), send = comp.querySelector('.sendbtn');
  const top = comp.getBoundingClientRect().top;
  for (const el of controls) {
    const r = el.getBoundingClientRect(), name = el.textContent.trim() || el.className;
    if (r.top < 0 || r.left < 0 || r.right > innerWidth + .5 || r.bottom > innerHeight + .5) bad.push(name + ' is off screen');
    if (r.bottom > top + .5) bad.push(name + ' is under the composer');
    for (const y of [r.top + 3, r.bottom - 3]) { const hit = document.elementFromPoint(r.left + r.width / 2, y); if (!hit || !(el === hit || el.contains(hit))) bad.push(name + ' is covered'); }
  }
  for (const el of [ta, send].filter((x) => x.getClientRects().length)) { const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (r.right > innerWidth + .5 || r.bottom > innerHeight + .5 || !(el === hit || el.contains(hit))) bad.push(el.className + ' is off screen or covered'); }
  for (const el of card.querySelectorAll('.perm-l')) if (el.scrollWidth > el.clientWidth + 1 || getComputedStyle(el).textOverflow === 'ellipsis') bad.push(el.textContent + ' is cut');
  if (ta.scrollHeight > ta.clientHeight + 1) bad.push('the placeholder is cut');
  const strip = comp.querySelector('.cbar .chips'), sr = send.getBoundingClientRect();
  for (const chip of strip ? strip.querySelectorAll('.chip') : []) { const r = chip.getBoundingClientRect(), box = strip.getBoundingClientRect(); if (r.width && (r.right > box.right + .5 || (r.right > sr.left + .5 && r.left < sr.right - .5 && r.top < sr.bottom - .5 && r.bottom > sr.top + .5))) bad.push(chip.textContent + ' chip is cut off'); }
  const fields = document.querySelectorAll('.dock input:not([type=file]), .dock textarea').length;
  if (fields !== 1) bad.push(fields + ' text fields');
  const cr = card.getBoundingClientRect(), gap = top - cr.bottom;
  if (Math.abs(gap) > 1 || Math.abs(cr.left - comp.getBoundingClientRect().left) > 1) bad.push('the card and the composer are not one block: gap ' + gap);
  if (card.scrollHeight > card.clientHeight + 1) bad.push('the card scrolls or clips: ' + card.scrollHeight + ' in ' + card.clientHeight);
  if (document.documentElement.scrollWidth > innerWidth || card.scrollWidth > card.clientWidth + 1) bad.push('sideways overflow');
  const row = card.querySelector('.perm-b'), btns = [...row.querySelectorAll('.btn')].map((b) => b.getBoundingClientRect()), link = row.querySelector('.perm-term').getBoundingClientRect(), rr = row.getBoundingClientRect(), shows = (el) => !!el && el.getClientRects().length > 0;
  const icon = card.querySelector('.perm-termi'), ir = icon.getBoundingClientRect(), box = card.querySelector('.perm-box'), wrap = card.querySelector('.perm-boxw'), pr = comp.getBoundingClientRect();
  const phone = { icon: shows(icon) && [ir.width, ir.height, icon.getAttribute('aria-label')], keys: [...card.querySelectorAll('.nkey')].filter(shows).length, chips: [...comp.querySelectorAll('.chips .chip')].filter(shows).length, send: shows(send), taH: ta.getBoundingClientRect().height, attTop: comp.querySelector('.c-att').getBoundingClientRect().bottom - ta.getBoundingClientRect().bottom,
    share: (pr.bottom - cr.top) / innerHeight, boxH: box ? box.clientHeight : 0, more: !!box && box.scrollHeight - box.clientHeight > 2, cue: shows(card.querySelector('.perm-more')) };
  return { bad, phone, long: [...row.querySelectorAll('.btn')].map((b) => b.classList.contains('is-long')), sendText: send.textContent, sendH: send.getBoundingClientRect().height, placeholder: ta.placeholder, labels: [...card.querySelectorAll('.perm-l')].map((l) => l.textContent), heights: btns.map((r) => r.height), tops: btns.map((r) => Math.round(r.top)), widths: btns.map((r) => r.width), rowWidth: rr.width, linkGap: rr.right - link.right, linkTop: link.top, linkMid: link.left + link.width / 2 - (rr.left + rr.width / 2), rowMid: rr.top + rr.height / 2, linkH: link.height };
})()`;

/** A page on chat id at this size, with its permission card up. */
async function withPage(id, w, h, mobile, fn) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  const ev = async (expression) => { const r = await S("Runtime.evaluate", { expression, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  try {
    for (const d of ["Page", "Runtime"]) await S(d + ".enable");
    await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile });
    await S("Page.navigate", { url: origin + "/v2/#/sessions/" + id });
    let up = false; for (let i = 0; i < 100 && !up; i++) { await sleep(100); up = await ev("!!document.querySelector('.tneeds.perm') && !!document.querySelector('.composer')"); }
    assert.ok(up, id + ": the card is there");
    await sleep(600);
    return await fn(ev, S);
  } finally { await cdp.send("Target.closeTarget", { targetId }); }
}

const measure = (id, w, h, mobile) => withPage(id, w, h, mobile, async (ev, S) => {
  const m = await ev(MEASURE);
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, CHATS[id] + "-" + w + "x" + h + ".png"), Buffer.from((await S("Page.captureScreenshot", { format: "png" })).data, "base64"));
  return m;
});

for (const [w, h, mobile] of [[1280, 800, false], [393, 740, true], [360, 640, true]]) {
  test("permission cards at " + w + "x" + h + ": the answers, in full, and the composer are whole and uncovered", { skip: SKIP, timeout: 120000 }, async () => {
    for (const [id, name] of Object.entries(CHATS)) {
      const m = await measure(id, w, h, mobile), at = name + " at " + w + "x" + h + ": " + JSON.stringify(m);
      assert.deepEqual(m.bad, [], at);
      assert.equal(m.sendText, "Deny and send", at); assert.match(m.placeholder, /^Or tell \w+ what to do instead$/, at);
      if (name === "four") assert.ok(m.labels.some((l) => /switch to auto mode/.test(l)), at);
      if (w === 1280) {
        if (name !== "four") assert.equal(new Set(m.tops).size, 1, "one row of answers: " + at);
        assert.ok(m.heights.every((x) => Math.round(x) === 36), "36px buttons: " + at);
        assert.ok(m.linkGap >= -0.5 && m.linkGap <= 16, "the link ends the row: " + at);
        if (name !== "four" && name !== "search") assert.ok(Math.abs(m.linkTop + m.linkH / 2 - m.rowMid) < 2, "the link is on the answers' row: " + at);
      } else {
        assert.ok(m.heights.every((x) => x >= 43.5), "44px buttons: " + at);
        const p = m.phone, short = m.tops.filter((_, i) => !m.long[i]), under = m.tops.filter((_, i) => m.long[i]);
        assert.ok(p.icon && p.icon[0] >= 44 && p.icon[1] >= 44 && p.icon[2] === "Answer in the terminal" && m.linkH === 0, "the way to the terminal is an icon in the title row: " + at);
        assert.ok(p.keys === 0 && p.chips === 0 && !p.send, "no number badges, no chips, no button until there is text: " + at);
        assert.ok(p.taH <= 46 && Math.abs(p.attTop) < 2, "one line, with + beside it: " + at);
        assert.equal(short.length, 2, at); assert.equal(short[0], short[1], "the short answers share a row: " + at);
        assert.ok(Math.abs(m.widths[m.long.indexOf(false)] - m.widths[m.long.lastIndexOf(false)]) < 1, "at equal width: " + at);
        assert.ok(under.every((y) => y > short[0]) && new Set(under).size === under.length && m.widths.every((x, i) => !m.long[i] || x >= m.rowWidth - 1), "a long one has a row under them: " + at);
        assert.ok(p.boxH <= 6 * 19 + 8 && p.cue === p.more, "at most about five lines, with a cue when there is more: " + at);
        if (name === "write") assert.ok(p.cue, at);
        if (name === "search" && h === 740) assert.ok(p.share <= 0.45, "most of the screen is the chat's: " + at);
      }
    }
  });
}

test("a phone: the button comes with the text, on the same row; the cue goes at the end of the box; the chips are back after the answer", { skip: SKIP, timeout: 120000 }, async () => {
  await withPage("t53", 393, 740, true, async (ev, S) => {
    const cue = () => ev("document.querySelector('.perm-more').getClientRects().length > 0");
    assert.equal(await cue(), true); await ev("(() => { const b = document.querySelector('.perm-box'); b.scrollTop = b.scrollHeight; })()"); await sleep(300); assert.equal(await cue(), false, "the end is in sight");
    await ev("document.querySelector('.composer textarea').focus()"); await S("Input.insertText", { text: "Shorter" }); await sleep(200);
    const r = await ev("(() => { const q = (s) => document.querySelector('.composer ' + s).getBoundingClientRect(), t = q('textarea'), s = q('.sendbtn'), a = q('.c-att'); return { order: a.right <= t.left + 1 && t.right <= s.left + 1, h: s.height, w: s.width, same: Math.abs(s.bottom - t.bottom) < 2, ta: t.height, in: s.right <= innerWidth }; })()");
    assert.ok(r.order && r.same && r.in && r.h >= 44 && r.w < 130 && r.ta <= 46, JSON.stringify(r));
    await ev("document.querySelector('.tneeds.perm .perm-b .btn').click()");
    let back = false; for (let i = 0; i < 60 && !back; i++) { await sleep(100); back = await ev("[...document.querySelectorAll('.composer .chips .chip')].some((c) => c.getClientRects().length > 0)"); }
    assert.ok(back, "the chips are back");
  });
});

// Last: these answer prompts of the fake server, so the cards are gone afterwards.
test("an old draft is not sent by Enter and is still there after Allow; a number typed in the composer answers nothing", { skip: SKIP, timeout: 120000 }, async () => {
  await withPage("t51", 1280, 800, false, async (ev, S) => {
    const press = async (key, code, vk, text) => { await S("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, text }); await S("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk }); await sleep(400); };
    const until = async (expression, what) => { for (let i = 0; i < 100; i++) { if (await ev(expression)) return; await sleep(100); } assert.fail(what); };
    const state = () => ev("({ card: !!document.querySelector('.tneeds.perm:not(.tneeds--done)'), text: document.querySelector('.composer textarea').value, send: document.querySelector('.composer .sendbtn').textContent })");
    const go = async (id) => { await ev("location.hash = '#/sessions/" + id + "'"); await sleep(700); await until("!!document.querySelector('.tneeds.perm')", id + ": the card is there"); };
    const focus = () => ev("document.querySelector('.composer textarea').focus()");

    await focus(); await S("Input.insertText", { text: "half a message" });
    await go("t52"); await go("t51");      // the question comes up over text that was already there
    await focus(); await press("Enter", "Enter", 13, "\r");
    assert.deepEqual(await state(), { card: true, text: "half a message", send: "Deny and send" });
    await press("1", "Digit1", 49, "1");
    const typed = await state(); assert.equal(typed.card, true, "a number typed in the composer answers nothing"); assert.ok(typed.text.includes("1"), typed.text);
    await ev("[...document.querySelectorAll('.tneeds.perm .perm-b .btn')][0].click()");
    await until("!document.querySelector('.tneeds.perm:not(.tneeds--done)')", "answered");
    assert.deepEqual(await state(), { card: false, text: typed.text, send: "" });

  });
});

test("a number key pressed with nothing focused answers nothing: the numbers are labels", { skip: SKIP, timeout: 120000 }, async () => {
  await withPage("t52", 1280, 800, false, async (ev, S) => {
    await ev("document.activeElement.blur()");
    for (const n of [1, 2]) await S("Input.dispatchKeyEvent", { type: "keyDown", key: String(n), code: "Digit" + n, windowsVirtualKeyCode: 48 + n, text: String(n) });
    await sleep(800);
    assert.equal(await ev("!!document.querySelector('.tneeds.perm:not(.tneeds--done)')"), true);
  });
});
