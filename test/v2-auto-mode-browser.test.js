// Auto in the permission picker, in a REAL headless Chrome with real mouse and key events (skipped when no Chrome or Edge is installed, or the console is not built).
// It serves the built public/v2 with the fake server (test/fixtures/v2-term/fake-server.js, BYX_FAKE_KINDS=1: a Copilot account, a routed Claude folder, a chat on each and a Claude
// chat whose Claude Code has no Auto), so nothing live is touched. test/v2-termops.test.js checks the same rules on the pure functions; the two once agreed while the real console
// never showed Auto, because the unit tests passed "" for the account kind and every caller passes "claude".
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

let fake, browser, cdp, origin, profile;
test.before(async () => {
  if (SKIP) return;
  const port = await free();
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: "1795600000000", BYX_FAKE_KINDS: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "auto-mode-test") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-auto-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
});
test.after(async () => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(profile, browser); });

const VK = { Enter: 13, ArrowDown: 40, ArrowUp: 38, Escape: 27 };
/** A fresh tab on route at width w, every page-to-server frame kept in window.__sent. -> { ev, click, key, type, waitFor, sent, reload, goto, close } */
async function page(route, w, h = 900) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  // every page-to-server frame in window.__sent, and the type of every server-to-page message in window.__got (the page is ready once the server's list of chats and modes came)
  await S("Page.addScriptToEvaluateOnNewDocument", { source: "window.__sent=[];window.__got=[];(()=>{const o=WebSocket.prototype.send;WebSocket.prototype.send=function(d){try{window.__sent.push(String(d))}catch(e){}return o.apply(this,arguments)};const W=window.WebSocket;window.WebSocket=new Proxy(W,{construct(t,a){const w=new t(...a);w.addEventListener('message',(e)=>{try{window.__got.push(JSON.parse(e.data).type)}catch(x){}});return w}})})();" });
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const waitFor = async (expr, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(expr); if (v) return v; await sleep(100); } return v; };
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; assert.ok(await waitFor("window.__got.includes('v2_term_list') && !!document.querySelector('#app > *')", 20000), "the page loaded and the server's list came"); };
  await load(() => S("Page.navigate", { url: origin + "/v2/" + route }));
  await S("Runtime.evaluate", { expression: "localStorage.clear()" }); await load(() => S("Page.reload"));      // each test starts from the default state (the tabs share one profile)
  const mouse = (type, x, y) => S("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  const click = async (a) => { assert.ok(a, "something to click"); await S("Input.dispatchMouseEvent", { type: "mouseMoved", x: a.x, y: a.y }); await mouse("mousePressed", a.x, a.y); await mouse("mouseReleased", a.x, a.y); };      // the call returns once the page has handled the event: what it did is waited for by the caller (waitFor), never a fixed pause
  const key = async (k) => { const p = { key: k, code: k, windowsVirtualKeyCode: VK[k], nativeVirtualKeyCode: VK[k] }; await S("Input.dispatchKeyEvent", { type: k === "Enter" ? "keyDown" : "rawKeyDown", ...p, ...(k === "Enter" ? { text: "\r" } : {}) }); await S("Input.dispatchKeyEvent", { type: "keyUp", ...p }); };
  const sent = (type) => ev("window.__sent.map((s) => { try { return JSON.parse(s); } catch (e) { return null; } }).filter((m) => m && m.type === " + JSON.stringify(type) + ")");
  return { ev, click, key, waitFor, sent, type: (t) => S("Input.insertText", { text: t }), reload: () => load(() => S("Page.reload")), goto: (r) => load(() => S("Page.navigate", { url: origin + "/v2/" + r })), close: () => cdp.send("Target.closeTarget", { targetId }) };
}
// the centre of the first visible element matching sel whose text includes txt
const at = (sel, txt = "") => "(() => { const e = [...document.querySelectorAll(" + JSON.stringify(sel) + ")].find((x) => x.textContent.includes(" + JSON.stringify(txt) + ") && x.getBoundingClientRect().width > 0); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()";
// the open menu: its rows (label, hint, whether the hint is cut short) and whether it sits inside the window
const MENU = "(() => { const m = document.querySelector('.menu'); if (!m) return null; const r = m.getBoundingClientRect();"
  + " return { inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, items: [...m.querySelectorAll('[role=menuitem]')].map((b) => { const s = b.querySelector('small'); return { label: b.querySelector('.menu-l').textContent, hint: s ? s.textContent : '', cut: s ? s.scrollWidth > s.clientWidth : false, focus: document.activeElement === b }; }) }; })()";
const labels = (m) => (m ? m.items.map((i) => i.label) : null);
const itemAt = (label) => "(() => { const e = [...document.querySelectorAll('.menu [role=menuitem]')].find((x) => x.querySelector('.menu-l').textContent === " + JSON.stringify(label) + "); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()";
const MODE_LABELS = ["Plan only", "Asks first", "Edits allowed", "Auto", "Bypass perms"];
const modeChip = "(() => { const e = [...document.querySelectorAll('button.chip')].filter((x) => x.getBoundingClientRect().width > 0 && " + JSON.stringify(MODE_LABELS) + ".includes(x.textContent.trim())).pop(); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), text: e.textContent.trim() }; })()";
const permTag = "(() => { const t = [...document.querySelectorAll('.tag')].find((x) => x.textContent.includes('Permissions')); return t ? t.textContent.replace(/\\s*[^\\w\\s]+$/, '') : null; })()";
const FLASH = "(() => { const f = document.querySelector('.tflash'); return f && !f.hidden ? f.textContent : ''; })()";
const ACCOUNT_CHIP = "button.chip[title^='The login for this chat']";
// the value of expr once it is want (polled, 8 s), then the assertion with its message
const eq = async (p, expr, want, msg) => { await p.waitFor("(" + expr + ") === " + JSON.stringify(want), 8000); assert.equal(await p.ev(expr), want, msg); };
const frames = (p, type, n) => p.waitFor("window.__sent.filter((s) => s.includes(" + JSON.stringify('"type":"' + type + '"') + ")).length >= " + n, 8000);
const AUTO_HINT = "runs what is safe";      // short on purpose: a menu row gives its hint 45% of the row (about 117px), and the first wording ("Claude decides what is safe to run without asking") was cut to "Claude decides what i…"

async function openPermMenu(p) { await p.waitFor("!!" + at(".tag", "Permissions:")); await p.click(await p.ev(at(".tag", "Permissions:"))); return p.waitFor(MENU); }
async function openModeMenu(p) { await p.click(await p.waitFor(modeChip)); return p.waitFor(MENU); }
async function pickAccount(p, id) { await p.click(await p.waitFor(at(ACCOUNT_CHIP, ""))); assert.ok(labels(await p.waitFor(MENU)).includes(id), "the account menu offers " + id); await p.click(await p.ev(itemAt(id))); }
// types the text, presses Enter, and waits for the create frame to leave the page (then every frame there is has been sent: the caller counts them)
async function sendFirstMessage(p, text) {
  await p.click(await p.waitFor(at("textarea", ""))); await p.type(text);
  assert.ok(await p.waitFor("[...document.querySelectorAll('textarea')].some((x) => x.value.includes(" + JSON.stringify(text) + "))"), "the text is in the box");
  await p.key("Enter"); await frames(p, "v2_term_create", 1);
}

test("New chat on a Claude account: Permissions offers Auto after Edits allowed, its hint fits (desktop and phone), and a chat started with it sends auto", { skip: SKIP, timeout: 90000 }, async () => {
  for (const width of [1280, 390]) {
    const p = await page("#/new", width, 900);
    try {
      const m = await openPermMenu(p);
      assert.deepEqual(labels(m), ["Asks first", "Edits allowed", "Auto"], "no Plan here and no Bypass without the host's say-so, at " + width + ": " + labels(m));
      const auto = m.items.find((i) => i.label === "Auto");
      assert.equal(auto.hint, AUTO_HINT); assert.equal(auto.cut, false, "the hint is not cut short at " + width); assert.ok(m.inside, "the menu is inside the window at " + width);
      if (width !== 1280) { await p.key("Escape"); continue; }
      await p.click(await p.ev(itemAt("Auto")));
      await eq(p, permTag, "Permissions: Auto"); await eq(p, "localStorage.getItem('byx.v2.newChatPerm')", "auto", "remembered on this device");
      await sendFirstMessage(p, "hello from the auto check");
      const sent = await p.sent("v2_term_create");
      assert.equal(sent.length, 1, "one create frame"); assert.equal(sent[0].permissionMode, "auto"); assert.equal(sent[0].account, "default");
    } finally { await p.close(); }
  }
});

test("New chat by keyboard: arrows move to Auto and Enter picks it", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await page("#/new", 1280);
  try {
    await p.waitFor("!!" + at(".tag", "Permissions:"));
    await p.ev("[...document.querySelectorAll('button.tag')].find((x) => x.textContent.includes('Permissions:')).focus()");
    await p.key("Enter"); const m = await p.waitFor(MENU); assert.deepEqual(labels(m), ["Asks first", "Edits allowed", "Auto"]);
    const from = m.items.findIndex((i) => i.focus), to = m.items.findIndex((i) => i.label === "Auto"); assert.ok(from >= 0 && to > from, "focus starts above Auto: " + JSON.stringify(m.items));
    for (let k = 0; k < to - from; k++) await p.key("ArrowDown");
    const focused = "(() => { const m = " + MENU + "; const f = m && m.items.find((i) => i.focus); return f ? f.label : ''; })()";
    await eq(p, focused, "Auto"); await p.key("Enter");
    await eq(p, permTag, "Permissions: Auto");
  } finally { await p.close(); }
});

test("New chat: a remembered Auto does not follow the person to a Copilot or routed Claude account (the tag and the frame say Asks first), and comes back on a Claude account", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page("#/new", 1280);
  try {
    for (const id of ["cop", "rt"]) {
      await p.ev("localStorage.setItem('byx.v2.newChatPerm', 'auto')"); await p.reload();
      await eq(p, permTag, "Permissions: Auto", "a Claude account keeps the remembered Auto");
      await pickAccount(p, id);
      await eq(p, permTag, "Permissions: Asks first", id + ": the tag");
      const m = await openPermMenu(p); assert.ok(!labels(m).includes("Auto"), id + " has no Auto in its menu: " + labels(m)); await p.key("Escape");
      await p.ev("window.__sent.length = 0"); await sendFirstMessage(p, "hello " + id);
      const sent = await p.sent("v2_term_create");
      assert.equal(sent.length, 1, id + ": one create frame"); assert.equal(sent[0].account, id); assert.equal(sent[0].permissionMode, "default", id + ": the frame");
      assert.equal(await p.ev("localStorage.getItem('byx.v2.newChatPerm')"), "auto", "the choice itself is kept for the next Claude chat");
      await pickAccount(p, "default"); await eq(p, permTag, "Permissions: Auto", "back on a Claude account");
    }
  } finally { await p.close(); }
});

test("a running Claude chat: the mode chip offers Auto, picking it sends v2_term_mode auto and the chip says Auto; Copilot and routed chats have none", { skip: SKIP, timeout: 120000 }, async () => {
  for (const width of [1280, 390]) {
    const p = await page("#/sessions/t1", width);
    try {
      let m = await openModeMenu(p);
      assert.deepEqual(labels(m), ["Plan only", "Asks first", "Edits allowed", "Auto"], "at " + width + ": " + labels(m));
      const auto = m.items.find((i) => i.label === "Auto"); assert.equal(auto.hint, AUTO_HINT); assert.equal(auto.cut, false, "the hint is not cut short at " + width); assert.ok(m.inside);
      if (width !== 1280) { await p.key("Escape"); continue; }
      await p.click(await p.ev(itemAt("Auto")));
      assert.ok(await p.waitFor("(" + modeChip + " || {}).text === 'Auto'", 8000), "the chip says Auto");
      const sentModes = await p.sent("v2_term_mode"); assert.equal(sentModes.length, 1); assert.equal(sentModes[0].id, "t1"); assert.equal(sentModes[0].mode, "auto");
      assert.match(await p.waitFor(FLASH), /Restarted in Auto mode/);
      m = await openModeMenu(p); assert.equal(m.items.filter((i) => ({}).hasOwnProperty.call(i, "label") && i.label === "Auto").length, 1); await p.key("Escape");
    } finally { await p.close(); }
  }
  for (const [id, why] of [["t31", "Copilot"], ["t32", "a routed Claude folder"]]) {
    const p = await page("#/sessions/" + id, 1280);
    try { const m = await openModeMenu(p); assert.ok(!labels(m).includes("Auto"), why + " has no Auto: " + labels(m)); assert.ok(labels(m).includes("Asks first")); await p.key("Escape"); } finally { await p.close(); }
  }
});

test("a Claude chat whose account or Claude Code has no Auto: the chip stays where it was and the note says so", { skip: SKIP, timeout: 60000 }, async () => {
  const p = await page("#/sessions/t33", 1280);
  try {
    assert.equal((await p.waitFor(modeChip)).text, "Asks first");
    await openModeMenu(p); await p.click(await p.ev(itemAt("Auto")));
    const note = await p.waitFor("(() => { const t = " + FLASH.replace(/^\(\(\) => /, "(() => ") + "; return /not available/.test(t) ? t : ''; })()", 8000);
    assert.equal(note, "Auto is not available on this account or Claude Code version. It is in Asks first.");
    assert.equal((await p.ev(modeChip)).text, "Asks first", "the chip did not move to Auto");
    assert.equal((await p.sent("v2_term_mode")).length, 1, "it was asked once");
  } finally { await p.close(); }
});
