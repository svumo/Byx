// The model picker's place and calm in a REAL headless Chrome or Edge (skipped when none is installed, or the console is not built). Owner report 2026-12-22:
// pressing the model chip threw the menu to the window's top left corner. The list that arrives on opening redraws New chat's chips and a chat's chips,
// and the menu was then placed against the chip that had left the page. Here: the built console (public/v2) on the fake server with model lists, real mouse
// events, a list and a chat's state arriving while the menu is open.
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
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: "1795600000000", BYX_FAKE_MODELS: "1", BYX_FAKE_KINDS: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "model-menu-test") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-model-menu-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 60000 });
});
test.after(async () => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(profile, browser); });

async function page(route, w, h = 800) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 60000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; await sleep(800); };
  await load(() => S("Page.navigate", { url: origin + "/v2/" + route }));
  await ev("localStorage.clear()"); await load(() => S("Page.reload"));
  const waitFor = async (expr) => { const end = Date.now() + 10000; let v; while (!(v = await ev(expr)) && Date.now() < end) await sleep(100); assert.ok(v, "never true: " + expr); return v; };
  const mouse = (type, x, y) => S("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
  const rect = (find) => ev("(() => { const e = " + find + "; if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; })()");
  const click = async (find) => { await waitFor("!!(" + find + ")"); const r = await rect(find), x = (r.l + r.r) / 2, y = (r.t + r.b) / 2; await mouse("mouseMoved", x, y); await mouse("mousePressed", x, y); await mouse("mouseReleased", x, y); await sleep(500); };
  const key = (o) => S("Input.dispatchKeyEvent", o);
  const reload = () => load(() => S("Page.reload"));
  return { ev, waitFor, rect, click, mouse, key, reload, close: () => cdp.send("Target.closeTarget", { targetId }) };
}

const MENU = "document.querySelector('.mm-pop')";
/** The menu hangs from the chip (under it, or above it), lines up with one of its edges (or with the window's 8 px margin) and is wholly on screen. */
function anchored(m, c, w, h, say) {
  const at = say + " menu " + JSON.stringify(m) + " chip " + JSON.stringify(c);
  assert.ok(m, say + "the menu is open");
  assert.ok(Math.abs(m.t - c.b) <= 8 || Math.abs(c.t - m.b) <= 8, "it starts at the chip: " + at);
  assert.ok(Math.abs(m.l - c.l) <= 8 || Math.abs(m.r - c.r) <= 8 || m.l <= 8.5 || m.r >= w - 8.5, "it lines up with the chip or the window's edge: " + at);
  assert.ok(m.l < c.r && m.r > c.l, "it covers the chip's column: " + at);
  assert.ok(m.l >= 0 && m.t >= 0 && m.r <= w && m.b <= h, "it is inside the window: " + at);
}

const ROWS = "[...document.querySelectorAll('.mm-rows .mm-row')].map((n) => (n.dataset.group ? n.dataset.group + ' (' + n.querySelector('.mm-n').textContent + ')' : n.dataset.id) + (n.getAttribute('aria-selected') === 'true' ? ' *' : ''))";
const group = (name) => "document.querySelector('.mm-group[data-group=\"" + name + "\"]')";
const OLDER = group("Older versions");
const key = async (p, k, code) => { for (const type of ["keyDown", "keyUp"]) await p.key({ type, key: k, code: k, windowsVirtualKeyCode: code, ...(k === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }); await sleep(200); };
/** The edge next to the chip and the sides are where they were: the menu only grew or shrank away from the chip. */
async function unmoved(p, first, side, w, say) {
  const m = await p.rect(MENU);
  assert.deepEqual([m.l, m.r, side === "top" ? m.b : m.t], [first.l, first.r, side === "top" ? first.b : first.t], say + "the anchored edge did not move");
  assert.ok(m.t >= 0 && m.b <= 800 && m.l >= 0 && m.r <= w, say + "inside the window: " + JSON.stringify(m));
}

/** Open the menu from the chip, open and close "Older versions", then let lists and a chat's state arrive: nothing may move, be replaced or close. -> the page is left with the menu closed by a second press */
async function check(p, chip, w, say, push = "") {
  await p.click(chip);
  await p.waitFor("!!" + OLDER);
  assert.deepEqual((await p.ev(ROWS)).map((r) => r.replace(" *", "")), ["sonnet", "fable", "opus", "haiku", "Older versions (24)"], say + "older versions are collapsed");
  assert.equal(await p.ev(OLDER + ".getAttribute('aria-expanded')"), "false");
  const first = await p.rect(MENU), side = await p.ev(MENU + ".dataset.side");
  anchored(first, await p.rect(chip), w, 800, say);
  if (w < 900) assert.ok(await p.ev("[...document.querySelectorAll('.mm-rows .mm-row')].every((n) => n.getBoundingClientRect().height >= 44)"), say + "rows are 44px on a phone");
  assert.equal(await p.ev("getComputedStyle(document.querySelector('.mm-rows')).scrollbarWidth"), "auto", say + "the styled bar with no arrows, not the browser's thin one");
  await p.click(OLDER);
  assert.equal(await p.ev(OLDER + ".getAttribute('aria-expanded')"), "true");
  assert.ok(await p.ev(OLDER + ".nextElementSibling.getBoundingClientRect().bottom <= document.querySelector('.mm-rows').getBoundingClientRect().bottom + 1"), say + "the first older model is in sight");
  await unmoved(p, first, side, w, say + "open: ");
  await p.click(OLDER);
  assert.equal(await p.ev("document.querySelectorAll('.mm-rows .mm-row').length"), 5, say + "a second press closes the group");
  await unmoved(p, first, side, w, say + "closed: ");
  await p.ev(OLDER + ".focus()"); await key(p, "ArrowRight", 39);
  assert.equal(await p.ev(OLDER + ".getAttribute('aria-expanded')"), "true", say + "Right arrow opens it");
  await key(p, "Enter", 13);
  assert.equal(await p.ev(OLDER + ".getAttribute('aria-expanded')"), "false", say + "Enter closes it");
  await key(p, "Enter", 13);
  await p.waitFor("document.querySelectorAll('.mm-pop .mm-row').length > 20");
  const grown = await p.rect(MENU);
  await p.ev("(() => { const rows = document.querySelector('.mm-rows'); rows.scrollTop = 150; window.__menu = " + MENU + "; window.__row = [...rows.querySelectorAll('.mm-row')][8]; return true; })()");
  const at = await p.rect("window.__row"), top = await p.ev("document.querySelector('.mm-rows').scrollTop");
  assert.ok(top > 0, say + "the list scrolls");
  await p.mouse("mouseMoved", (at.l + at.r) / 2, (at.t + at.b) / 2);
  await p.ev("fetch('/fake/models-push" + push + "').then((r) => r.ok)"); await sleep(500);
  assert.deepEqual(await p.rect(MENU), grown, say + "the menu did not move");
  assert.equal(await p.ev(OLDER + ".getAttribute('aria-expanded')"), "true", say + "a refresh keeps the group open");
  assert.equal(await p.ev("document.querySelector('.mm-rows').scrollTop"), top, say + "the list did not scroll");
  assert.ok(await p.ev("window.__menu === " + MENU + " && window.__row.isConnected && window.__row.matches(':hover')"), say + "the same menu, and the row under the pointer is the same element");
  await p.click(chip);
  assert.equal(await p.ev("!!" + MENU), false, say + "a second press on the chip closes it");
}

const CHIP = "document.querySelector('.composer .chip[title=\"Model\"]')";
const type = (text) => "(() => { const s = document.querySelector('.mm-search'); s.value = " + JSON.stringify(text) + "; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()";
const shows = (name) => CHIP + "?.innerText.trim() === " + JSON.stringify(name);
/** New chat with these localStorage values. */
async function newChat(w, store, h = 800) {
  const p = await page("#/new", w, h);
  await p.ev("(() => { for (const [k, v] of Object.entries(" + JSON.stringify(store) + ")) localStorage.setItem(k, v); return true; })()");
  await p.reload();
  return p;
}

for (const w of [1280, 400]) {
  test("At " + w + " px a selected older model shows while its group is closed, and search finds a collapsed one", { skip: SKIP, timeout: 120000 }, async () => {
    const p = await newChat(w, { "byx.v2.model.account.default": "claude-old-5" });
    try {
      await p.waitFor(shows("Older model 6"));      // the list arrives after the page: a menu opened before it ticks the built-in sonnet
      await p.click(CHIP);
      await p.waitFor("!!" + OLDER);
      assert.deepEqual(await p.ev(ROWS), ["sonnet", "fable", "opus", "haiku", "claude-old-5 *", "Older versions (24)"]);
      await p.ev(type("model 24"));
      assert.deepEqual(await p.ev(ROWS), ["claude-old-23"]);
      await p.ev(type(""));
      assert.equal(await p.ev("document.querySelectorAll('.mm-rows .mm-row').length"), 6, "back to the collapsed view");
    } finally { await p.close(); }
  });
  test("At " + w + " px a new Copilot chat starts on Auto, makers are collapsed, and a saved choice is kept", { skip: SKIP, timeout: 120000 }, async () => {
    let p = await newChat(w, { "byx.v2.accountPref": "cop" });
    try {
      await p.waitFor(shows("Auto"));      // the accounts arrive after the page: until then the chip is the default account's
      await p.click(CHIP);
      await p.waitFor("!!" + group("GPT"));
      assert.deepEqual(await p.ev(ROWS), ["auto *", "Claude (6)", "GPT (6)", "Gemini (3)", "Other (1)"]);
      assert.equal(await p.ev("document.querySelector('.mm-row[data-id=auto] small').textContent"), "Copilot picks the model");
      const first = await p.rect(MENU), side = await p.ev(MENU + ".dataset.side");
      const auto = "document.querySelector('.mm-row[data-id=auto]')", tall = (await p.rect(auto)).b - (await p.rect(auto)).t;
      await p.click(group("GPT")); await unmoved(p, first, side, w, "Copilot open: ");
      const a = await p.rect(auto); assert.equal(a.b - a.t, tall, "a full list does not squash the two-line row");
      await p.click(group("GPT")); await unmoved(p, first, side, w, "Copilot closed: ");
      await p.ev(type("sol"));
      assert.deepEqual(await p.ev("[...document.querySelectorAll('.mm-rows .mm-l')].map((n) => n.innerText.replace(/\\s+/g, ' '))"), ["gpt-6.2-sol GPT"], "search shows the maker");
    } finally { await p.close(); }
    p = await newChat(w, { "byx.v2.accountPref": "cop", "byx.v2.model.account.cop": "gpt-6" });
    try {
      await p.waitFor(shows("gpt-6"));
      await p.click(CHIP);
      await p.waitFor("!!" + group("GPT"));
      assert.deepEqual(await p.ev(ROWS), ["auto", "gpt-6 *", "Claude (6)", "GPT (6)", "Gemini (3)", "Other (1)"]);
      assert.equal(await p.ev("localStorage.getItem('byx.v2.model.account.cop')"), "gpt-6", "the saved choice is not overwritten");
    } finally { await p.close(); }
  });
}

test("The keyboard alone: Enter opens the menu, typing searches, Down and Enter pick, Escape closes and changes nothing", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await newChat(1280, { "byx.v2.accountPref": "cop" });
  const typed = async (s) => { for (const c of s) await p.key({ type: "char", text: c, key: c }); };
  try {
    await p.waitFor(shows("Auto"));
    // the list can arrive between the focus and the key on a slow machine, and that redraw takes the focus off the chip: press again until the menu is there
    for (let i = 0; i < 10 && !(await p.ev("!!" + MENU)); i++) { await p.ev("(() => { " + CHIP + ".focus(); return true; })()"); await key(p, "Enter", 13); }
    await p.waitFor("!!" + group("GPT"));
    assert.equal(await p.ev("document.activeElement.dataset.id"), "auto", "the current model has the focus");
    await p.key({ type: "keyDown", key: "g", code: "KeyG", windowsVirtualKeyCode: 71, text: "g" }); await p.key({ type: "keyUp", key: "g", code: "KeyG", windowsVirtualKeyCode: 71 });
    await typed("pt-6.2"); await sleep(200);
    assert.equal(await p.ev("document.activeElement.className + ':' + document.activeElement.value"), "mm-search:gpt-6.2");
    assert.deepEqual(await p.ev(ROWS), ["gpt-6.2", "gpt-6.2-sol"]);
    await key(p, "ArrowDown", 40); await key(p, "ArrowDown", 40); await key(p, "Enter", 13);
    assert.equal(await p.ev("!!" + MENU), false); await p.waitFor(shows("gpt-6.2-sol"));
    assert.equal(await p.ev("localStorage.getItem('byx.v2.model.account.cop')"), "gpt-6.2-sol");
    await p.ev("(() => { " + CHIP + ".focus(); return true; })()"); await key(p, "Enter", 13); await p.waitFor("!!" + MENU);
    await key(p, "Escape", 27); assert.equal(await p.ev("!!" + MENU), false); assert.ok(await p.ev(shows("gpt-6.2-sol")));
  } finally { await p.close(); }
});

// Owner report 2026-12-22: on a phone the folded list with the selected model above its groups scrolled by 6px. It fits, whichever side of the chip it opens on; an open group scrolls.
for (const [w, h] of [[1280, 800], [400, 800], [412, 732], [360, 640]]) {
  test("At " + w + "x" + h + " the folded list with a selected older model does not scroll, down or sideways", { skip: SKIP, timeout: 120000 }, async () => {
    for (const store of [{ "byx.v2.model.account.default": "claude-old-5" }, { "byx.v2.accountPref": "cop", "byx.v2.model.account.cop": "gpt-6" }]) {
      const p = await newChat(w, store, h);
      try {
        await p.waitFor(shows(store["byx.v2.accountPref"] ? "gpt-6" : "Older model 6"));
        await p.click(CHIP);
        await p.waitFor("document.querySelectorAll('.mm-group').length > 0");
        const m = await p.ev("(() => { const r = document.querySelector('.mm-rows'), box = " + MENU + ", s = box.getBoundingClientRect(); return { rows: [r.scrollHeight, r.clientHeight], side: r.scrollWidth - r.clientWidth, page: document.documentElement.scrollWidth - innerWidth, box: box.scrollWidth - box.clientWidth, out: s.left < 0 || s.right > innerWidth || s.top < 0 || s.bottom > innerHeight }; })()");
        assert.ok(m.rows[0] <= m.rows[1], "the folded list fits: " + JSON.stringify(m));
        assert.ok(m.side <= 0 && m.page <= 0 && m.box <= 0 && !m.out, "nothing sideways, wholly on screen: " + JSON.stringify(m));
        if (w < 900) assert.ok(await p.ev("[...document.querySelectorAll('.mm-pop .mm-row, .mm-search')].every((n) => n.getBoundingClientRect().height >= 44)"), "44px rows");
      } finally { await p.close(); }
    }
  });
}

test("Refresh that is refused, or pressed with the connection down, stops saying Refreshing and says why; the next one works; the menu stays put", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await newChat(400, {}), R = "document.querySelector('.mm-refresh')", text = R + ".innerText.replace(/\\s+/g, ' ').trim()";
  try {
    await p.click(CHIP); await p.waitFor("!!" + OLDER); const first = await p.rect(MENU), side = await p.ev(MENU + ".dataset.side");
    // the Server's gate answers v2_denied with the request's id; "hold" never answers
    await p.ev("(() => { const send = WebSocket.prototype.send; window.__refresh = 'hold'; WebSocket.prototype.send = function (s) { const m = JSON.parse(s); if (m.type !== 'v2_models_refresh' || !window.__refresh) return send.call(this, s); window.__deny = () => this.onmessage({ data: JSON.stringify({ type: 'v2_denied', rid: m.rid, ok: false, error: 'read only' }) }); }; return true; })()");
    await p.click(R); assert.match(await p.ev(text), /^Refreshing…/);
    await p.ev("(window.__deny(), true)"); assert.match(await p.ev(text), /^Refresh Refresh was refused · Updated /); await unmoved(p, first, side, 400, "refused: ");
    await p.ev("(Object.defineProperty(WebSocket.prototype, 'readyState', { configurable: true, get: () => 3 }), true)");
    await p.click(R); assert.match(await p.ev(text), /^Refresh Not connected · Updated /);
    await p.ev("(delete WebSocket.prototype.readyState, window.__refresh = '', true)");
  } finally { await p.close(); }
});

for (const w of [1280, 400]) {
  test("New chat at " + w + " px: the model menu opens at its chip and stays put", { skip: SKIP, timeout: 120000 }, async () => {
    const p = await page("#/new", w);
    try { await check(p, "document.querySelector('.composer .chip[title=\"Model\"]')", w, "New chat: "); } finally { await p.close(); }
  });
  test("A chat at " + w + " px: the model menu opens at its chip and stays put while the chat changes", { skip: SKIP, timeout: 120000 }, async () => {
    const p = await page("#/sessions/t4", w);
    try { await check(p, "document.querySelector('.composer .chip[title^=\"Change the model\"]')", w, "chat: ", "?id=t4&status=running"); }
    finally { await p.ev("fetch('/fake/models-push?id=t4&status=idle').then((r) => r.ok)"); await p.close(); }
  });
}
test("The quick window's model field: the menu opens at it, stays put, and the quick window stays open", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page("#/sessions/t4", 1280);
  try {
    await p.click("document.querySelector('.chd-split')");
    await p.click("document.querySelector('.tp-new')");
    await check(p, "document.querySelector('.tpop .pkb[aria-haspopup=\"dialog\"]')", 1280, "quick window: ");
    assert.ok(await p.ev("!!document.querySelector('.tpop')"), "the quick window is still open");
  } finally { await p.close(); }
});

test("a Copilot chat on Auto: the chip names the model that answers, the menu ticks Auto and shows the running model above the groups", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await page("#/sessions/t31", 1280);
  try {
    const chip = "[...document.querySelectorAll('.composer .chip')].find((n) => /^Change the model/.test(n.title))";
    await p.waitFor(chip + "?.innerText.trim() === 'Auto · GPT-6.2'");
    await p.waitFor("/ · Auto · GPT-6\\.2$/.test([...document.querySelectorAll('.ov-chips .ovc')].map((n) => n.innerText.trim()).find((x) => /Copilot/.test(x)) || '')");      // Details, drawn before the list arrived
    await p.click(chip); await p.waitFor("!!" + group("GPT"));
    assert.deepEqual(await p.ev(ROWS), ["auto *", "gpt-6.2", "Claude (6)", "GPT (6)", "Gemini (3)", "Other (1)"]);
    assert.equal(await p.ev("document.querySelector('.mm-row[data-id=\"gpt-6.2\"] small').innerText"), "running now");
    anchored(await p.rect(MENU), await p.rect(chip), 1280, 800, "Auto chat: ");
  } finally { await p.close(); }
});
