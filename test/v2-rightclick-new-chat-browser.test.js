// "New chat" in the sidebar's right-click menus, and New chat into a Space, driven in a REAL headless Chrome or Edge with real mouse and key events (skipped when no
// Chrome or Edge is installed, or the console is not built), so the Windows, Mac and Linux lanes each run it. It serves the built public/v2 with the fake server
// (test/fixtures/v2-term/fake-server.js, BYX_FAKE_START=1: a new chat starts, and a first message with FAILME in it is refused), so nothing live is touched.
// test/v2-redesign-newchat.test.js and test/v2-redesign-sidebar.test.js drive the same code in the mini DOM; this is the part only a browser shows (the menus
// opening where the mouse is, the folder sheet over the page, a Space picked on one visit not following the next one).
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
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: "1795600000000", BYX_FAKE_START: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "newchat-test") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-newchat-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
});
test.after(async () => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(profile, browser); });

const TAB = "\t";
// Two Spaces (Work: the fake's chat t4 in project byx; Home: t1), and chat t5 archived. The saved form is one line per entry (lib/spaces.js).
const SPACES = ["s" + TAB + "a" + TAB + "Work", "s" + TAB + "b" + TAB + "Home", "c" + TAB + "t4" + TAB + "a", "c" + TAB + "t1" + TAB + "b"];
const SEED = { "byx.v2.sidebar": JSON.stringify({ collapsed: [], order: [], spaces: SPACES, archived: ["t:t5"] }) };

/** A fresh tab on route at width w, its storage seeded. -> { ev, click, rclick, key, type, waitFor, menuItems, hash, goto, reload, close } */
async function page(route, w = 1280, h = 900, { seed = SEED, pre = "" } = {}) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  if (pre) await S("Page.addScriptToEvaluateOnNewDocument", { source: pre });
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; await sleep(1200); };
  await load(() => S("Page.navigate", { url: origin + "/v2/" + route }));
  await S("Runtime.evaluate", { expression: "localStorage.clear();" + Object.entries(seed || {}).map(([k, v]) => "localStorage.setItem(" + JSON.stringify(k) + "," + JSON.stringify(v) + ");").join("") });
  await load(() => S("Page.reload"));
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const mouse = (type, x, y, button = "left") => S("Input.dispatchMouseEvent", { type, x, y, button, buttons: type === "mouseReleased" ? 0 : button === "right" ? 2 : 1, clickCount: 1 });
  const move = (a) => { if (!a) throw new Error("no target to move to"); return S("Input.dispatchMouseEvent", { type: "mouseMoved", x: a.x, y: a.y }); };
  const press = async (a, button, ms = 300) => { if (!a) throw new Error("no target to " + button + "-click"); await S("Input.dispatchMouseEvent", { type: "mouseMoved", x: a.x, y: a.y }); await mouse("mousePressed", a.x, a.y, button); await mouse("mouseReleased", a.x, a.y, button); await sleep(ms); };
  // No nativeVirtualKeyCode: it is the PLATFORM's own code (Enter is 13 on Windows but 36 on macOS, where 13 is the W key), so the browser works it out from code and
  // windowsVirtualKeyCode. The keyUp always follows, even when the keyDown threw, so no key stays held down.
  const key = async (k, { code = k, vk = 0, text = "", modifiers = 0 } = {}) => {
    const e = { key: k, code, windowsVirtualKeyCode: vk, modifiers };
    try { await S("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...e, ...(text ? { text } : {}) }); }
    finally { await S("Input.dispatchKeyEvent", { type: "keyUp", ...e }); }
    await sleep(250);
  };
  const waitFor = async (expr, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(expr); if (v) return v; await sleep(150); } return v; };
  const menuItems = () => ev("(() => { const m = document.querySelector('.menu'); if (!m) return null; return [...m.children].filter((c) => !c.classList.contains('menu-title') && !c.classList.contains('menu-note')).map((c) => (c.querySelector('.menu-l') || c).textContent); })()");
  return {
    ev, waitFor, menuItems, key, move,
    click: (a, ms) => press(a, "left", ms), rclick: (a, ms) => press(a, "right", ms),
    type: async (text) => { await S("Input.insertText", { text }); await sleep(150); },
    esc: () => key("Escape", { code: "Escape", vk: 27 }),
    hash: () => ev("decodeURIComponent(location.hash)"),
    goto: async (r) => { await ev("location.hash = " + JSON.stringify(r)); await sleep(500); },
    reload: () => load(() => S("Page.reload")),
    close: () => cdp.send("Target.closeTarget", { targetId }),
  };
}
// the first VISIBLE element matching sel whose text includes txt: where to press
const at = (sel, txt = "") => "(() => { const e = [...document.querySelectorAll(" + JSON.stringify(sel) + ")].find((x) => x.textContent.includes(" + JSON.stringify(txt) + ") && x.getClientRects().length); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + Math.min(40, r.width / 2)), y: Math.round(r.top + r.height / 2) }; })()";
const menuAt = (label) => "(() => { const b = [...document.querySelectorAll('.menu button')].find((x) => (x.querySelector('.menu-l') || x).textContent === " + JSON.stringify(label) + "); if (!b) return null; const r = b.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()";
const CHIPS = "[...document.querySelectorAll('.hero-ctx > *')].map((s) => s.textContent.replace(/\\s*▾\\s*$/, '').trim())";
const SHEET = "!!document.querySelector('.fpl') && document.querySelector('.fpl').getClientRects().length > 0";
const SAVED = "(JSON.parse(localStorage.getItem('byx.v2.sidebar') || '{}').spaces || []).map((x) => x.replace(/\\t/g, '|'))";
const HERO_MSG = "(document.querySelector('.hero-msg') || {}).textContent || ''";
const MENU_IN_VIEW = "(() => { const m = document.querySelector('.menu'); if (!m) return false; const r = m.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()";

/** Right-click the first visible element matching sel. Under load the sidebar can still be drawing (or draw again) after the page says it is loaded, so the row is waited for,
 *  only believed once it reads at the same spot twice 200 ms apart, and the click is repeated (up to 3 times, the menu waited for each time) when it hit a row that was
 *  replaced at that moment. A menu that is open when the click lands is closed first. */
const openMenu = async (p, sel, txt = "") => {
  for (let tries = 0; tries < 3; tries++) {
    await p.esc();
    assert.ok(await p.waitFor(at(sel, txt), 8000), "found " + sel + " " + txt);
    let a = await p.ev(at(sel, txt)), b = null;
    for (let i = 0; i < 20 && !(b && a && a.x === b.x && a.y === b.y); i++) { await sleep(200); b = a; a = await p.ev(at(sel, txt)); }
    if (!a) continue;
    await p.rclick(a, 100);
    if (await p.waitFor("!!document.querySelector('.menu')", 2500)) return p.menuItems();
  }
  assert.fail("a menu opened on " + sel + " " + txt);
};
// The item is waited for (a submenu opens just after the item above it is pressed) and pressed with no fixed pause after it: what each caller expects next
// (the hash, the chip, the saved Spaces) is waited for by hashIs, chipIs and savedHas.
const pick = async (p, label) => { const a = await p.waitFor(menuAt(label), 5000); assert.ok(a, "menu item " + label); await p.click(a, 0); };
/** Wait for the address to match re (its decoded form), then check it. */
const hashIs = async (p, re, why) => { await p.waitFor("new RegExp(" + JSON.stringify(re.source) + ", " + JSON.stringify(re.flags) + ").test(decodeURIComponent(location.hash))", 5000); assert.match(await p.hash(), re, why); };
/** Type a first message and press Send. -> the hash and the saved Spaces once it has answered (or the error showing) */
async function send(p, text) {
  await p.click(await p.ev(at(".composer textarea")));
  await p.type(text); await p.click(await p.ev(at(".composer .send")), 200);
  await p.waitFor("!location.hash.startsWith('#/new') || (" + HERO_MSG + ").length > 12", 8000);      // the answer: the chat opened, or the refusal is showing
  return { hash: await p.hash(), msg: await p.ev(HERO_MSG), spaces: await p.ev(SAVED) };
}
/** Right-click a chat inside the Work Space (the Chats list cuts off at 8, and the shared fake server has more chats by now). */
const WORK_OPEN = "(() => { const b = document.querySelector('.ph--space .ph-name'); return !!b && b.getAttribute('aria-expanded') === 'true'; })()";
const workRow = (id) => ".sb-block--spaces .srow" + (id ? "[href='#/sessions/" + id + "']" : "");
/** Fold Work open if it is not (and wait for it to show). Polled, so a slow machine is waited for rather than raced. Straight after a page load or a hash change the sidebar
 *  may still be drawing and Work's saved open state not yet applied, so the state is only believed once it has read the same twice; and a click is only repeated after
 *  the state is read again, so a late render that opened Work on its own is never undone by a second click. */
const openWork = async (p) => {
  assert.ok(await p.waitFor(at(".ph--space .ph-name", "Work"), 8000), "the Work heading shows");
  for (let tries = 0; tries < 3; tries++) {
    let a = await p.ev(WORK_OPEN), b = !a;
    for (let i = 0; i < 20 && a !== b; i++) { await sleep(200); b = a; a = await p.ev(WORK_OPEN); }
    if (a) return;
    await p.click(await p.ev(at(".ph--space .ph-name", "Work")), 100);
    if (await p.waitFor(WORK_OPEN, 2500)) return;
  }
  assert.ok(await p.ev(WORK_OPEN), "Work is open");
};
const workChat = async (p, id) => {
  await openWork(p);
  assert.ok(await p.waitFor(at(workRow(id)), 5000), "the row of " + id + " shows in Work");
  return openMenu(p, workRow(id));
};
/** Poll the saved Spaces for an entry (the save follows the answer by a moment). */
const savedHas = (p, entry) => p.waitFor(SAVED + ".includes(" + JSON.stringify(entry) + ")", 5000);
const chooseFolder = async (p, name) => { assert.ok(await p.waitFor(SHEET), "the folder sheet is open"); await p.click(await p.ev(at(".fpr", name))); await p.click(await p.ev(at("button", "Use " + name)), 0); assert.ok(await p.waitFor("!(" + SHEET + ")", 5000), "the folder sheet closed"); };
const spaceChip = async (p) => (await p.ev(CHIPS)).find((c) => c.startsWith("Space:"));
/** Wait for the Space chip to read want, then check it. */
const chipIs = async (p, want, why) => { await p.waitFor("(" + CHIPS + ").includes(" + JSON.stringify(want) + ")", 5000); assert.equal(await spaceChip(p), want, why); };
const chooseSpace = async (p, label) => { await p.click(await p.ev(at(".hero-ctx button", "Space:")), 0); await pick(p, label); await chipIs(p, label === "No space" ? "Space: none" : "Space: " + label); };

test("a chat and a Space start with New chat, a project with New chat here, and a section heading with its own actions then Collapse all and Expand all", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page("#/sessions/t6");
  try {
    const chat = await openMenu(p, ".sb-block--recent .srow", "Create probe");
    assert.equal(chat[0], "New chat"); assert.ok(chat.includes("Open beside") && chat.includes("Rename") && chat.includes("Copy session id"), "the old entries stay: " + chat);
    await p.esc(); await openWork(p);      // opens Work: its chat rows have the same menu
    assert.ok(await p.waitFor(at(workRow()), 5000), "a chat row shows in Work");
    assert.equal((await openMenu(p, workRow()))[0], "New chat");
    const head = await openMenu(p, ".sb-block--projects .ph .ph-t", "byx");
    assert.deepEqual(head, ["New chat here", "Colour"], "a project's menu is short; Colour opens the colours as their own menu");
    assert.deepEqual(await openMenu(p, ".ph--space .ph-t", "Work"), ["New chat", "Colour", "Rename", "Delete"]);
    const secs = await p.ev("[...document.querySelectorAll('.sb-sec:not(.sb-sec--bare)')].map((s) => s.className.split(' ').pop())");      // the chat list on top has no heading of its own (the redesign)
    assert.ok(secs.length >= 3, "several section headings: " + secs);
    for (const s of secs) { const m = await openMenu(p, "." + s + " .sec-title"); assert.deepEqual(m.slice(-2), ["Collapse all", "Expand all"], s); assert.ok(!m.includes("New chat"), s + ": " + m); }      // a head's own actions (New space, New project, Live only, Reorder) come first
    assert.ok(await p.ev(MENU_IN_VIEW), "the menu is on screen");
    // the old entries still work
    await pick(p, "Collapse all");
    assert.ok(await p.waitFor("(" + "[...document.querySelectorAll('.sb-sec .sec-toggle')].map((x) => x.getAttribute('aria-expanded'))" + ").every((v) => v === 'false')", 5000), "Collapse all folds every section");
    await openMenu(p, ".sb-sec--projects .sec-title"); await pick(p, "Expand all");
    assert.ok(await p.waitFor("(" + "[...document.querySelectorAll('.sb-sec .sec-toggle')].map((x) => x.getAttribute('aria-expanded'))" + ").every((v) => v === 'true')", 5000), "Expand all opens them");
  } finally { await p.close(); }
});

test("Space > New chat opens the folder list at once, and the chat lands in that Space; a failed start saves nothing", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page("#/sessions/t6");
  try {
    await openMenu(p, ".ph--space .ph-t", "Work"); await pick(p, "New chat");
    await hashIs(p, /^#\/new\?fresh=[^&]+&space=a$/);
    await chooseFolder(p, "byx");
    assert.ok(!(await p.ev(SHEET)), "the sheet closed");
    await chipIs(p, "Space: Work");
    // a start that is refused: nothing saved, the screen and the text stay, the Space stays chosen
    const before = await p.ev(SAVED);
    const bad = await send(p, "FAILME please");
    assert.ok(bad.hash.startsWith("#/new"), "still on New chat: " + bad.hash); assert.ok(bad.msg.length > 12, "the refusal shows: " + bad.msg);
    assert.deepEqual(bad.spaces, before, "a failed start saves nothing");
    await chipIs(p, "Space: Work");
    // the retry works from the same screen
    await p.ev("document.querySelector('.composer textarea').value = ''");
    const ok = await send(p, "from the Work space");
    const id = (ok.hash.match(/^#\/sessions\/([^?]+)/) || [])[1];
    assert.ok(id, "the chat opened: " + ok.hash);
    assert.ok(await savedHas(p, "c|" + id + "|a"), "saved in Work: " + (await p.ev(SAVED)));
    await p.reload(); assert.ok(await savedHas(p, "c|" + id + "|a"), "kept after a reload");
    await openWork(p);
    assert.ok(await p.waitFor(at(workRow(id)), 5000), "the sidebar lists it under Work");
  } finally { await p.close(); }
});

test("a Space picked on one visit does not follow the next: the link's Space is read each time, and a started chat leaves the chip clear", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page("#/sessions/t6");
  try {
    // (1) a project's New chat, Work chosen on the chip, started; the project's New chat again reads none and saves nothing
    await openMenu(p, ".sb-block--projects .ph .ph-t", "byx"); await pick(p, "New chat here");
    await hashIs(p, /^#\/new\?project=/); await chipIs(p, "Space: none");
    await chooseSpace(p, "Work");
    const first = await send(p, "into Work by the chip"); assert.ok(first.hash.startsWith("#/sessions/"), first.hash);
    await openMenu(p, ".sb-block--projects .ph .ph-t", "byx"); await pick(p, "New chat here");
    await chipIs(p, "Space: none", "the second visit by the same link reads the link, which has no Space");
    const second = await send(p, "no Space asked for"); const id2 = (second.hash.match(/^#\/sessions\/([^?]+)/) || [])[1];
    assert.ok(id2 && !second.spaces.some((x) => x.startsWith("c|" + id2 + "|")), "the second chat is in no Space: " + second.spaces);
  } finally { await p.close(); }
  const q = await page("#/sessions/t6");
  try {
    // (2) the reverse: a chat in Work > New chat, No space on the chip, leave, the same chat > New chat again
    const p = q;
    await workChat(p, "t4"); await pick(p, "New chat");
    await hashIs(p, /&space=a$/, "t4 is in Work"); await chipIs(p, "Space: Work");
    await chooseSpace(p, "No space"); await chipIs(p, "Space: none");
    await p.goto("#/sessions/t6");
    await workChat(p, "t4"); await pick(p, "New chat");
    await hashIs(p, /&space=a$/); await chipIs(p, "Space: Work", "the link says Work, so the chip says Work");
  } finally { await q.close(); }
});

test("New chat screen: the Space chip needs a Space; an unknown or deleted Space in the link reads none; the chip menu lists No space and each Space", { skip: SKIP, timeout: 90000 }, async () => {
  const none = await page("#/new", 1280, 900, { seed: {} });
  try { assert.ok(!(await spaceChip(none)), "no Spaces, no chip: " + (await none.ev(CHIPS))); } finally { await none.close(); }
  const p = await page("#/new?space=nope");
  try {
    await chipIs(p, "Space: none", "an unknown Space is ignored"); assert.ok(!(await p.ev(SHEET)), "and does not open the folder sheet");
    await p.goto("#/new?fresh=k1&space=b"); await chipIs(p, "Space: Home");
    await p.esc(); await p.click(await p.ev(at(".hero-ctx button", "Space:")));
    assert.deepEqual(await p.menuItems(), ["No space", "Work", "Home"]);
    await pick(p, "Work"); await chipIs(p, "Space: Work");
  } finally { await p.close(); }
});

const NAME = ".ph--space .ph-name", DOTS = ".ph--space .pl";
const SHOWN = (sel) => "(() => { const b = document.querySelector(" + JSON.stringify(sel) + "); return !!b && b.getClientRects().length > 0; })()";
/** Wait for the first element matching sel (whose text includes txt) to exist with a non-zero box, then -> its centre and height. A phone-wide window draws its narrow
 *  layout a moment after the resize, so a single read straight after it can find nothing (or a box of 0) on a loaded machine. */
const boxOf = async (p, sel, txt = "", ms = 8000) => {
  const expr = "(() => { const e = [...document.querySelectorAll(" + JSON.stringify(sel) + ")].find((x) => x.textContent.includes(" + JSON.stringify(txt) + ")); if (!e) return null; const r = e.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) return null; return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), h: Math.round(r.height) }; })()";
  const a = await p.waitFor(expr, ms); assert.ok(a, sel + " " + txt + " is drawn with a non-zero box"); return a;
};
const CENTRE = (sel) => "(() => { const b = document.querySelector(" + JSON.stringify(sel) + "); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), h: Math.round(r.height) }; })()";
/** The context-menu key from the Space row's own name button, as a keyboard user does it: Shift+F10 (the ... button is hidden until the row is hovered or focused inside, so it is no way in).
 *  Chrome on Windows and Linux turns that key into a contextmenu event; on macOS it turns no key into one, so there the event is delivered the way the system would. */
async function menuByKey(p) {
  // Under load the sidebar can still be drawing, and a redraw drops the focus: so the focus is waited for (set again on each look), and the whole step is repeated if no menu came.
  const FOCUS = "(() => { const b = document.querySelector(" + JSON.stringify(NAME) + "); if (!b) return false; if (document.activeElement !== b) b.focus(); return document.activeElement === b; })()";
  for (let tries = 0; tries < 3; tries++) {
    await p.esc();
    assert.ok(await p.waitFor(FOCUS, 8000), "the Space's name button has the focus");
    await sleep(200);      // a redraw just after the focus would take it away again: look once more
    if (!(await p.ev(FOCUS))) continue;
    await p.key("F10", { code: "F10", vk: 121, modifiers: 8 });
    if (await p.waitFor("!!document.querySelector('.menu')", process.platform === "darwin" ? 1500 : 4000)) return;
    if (process.platform === "darwin") {
      await p.ev("document.activeElement.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true }))");
      if (await p.waitFor("!!document.querySelector('.menu')", 4000)) return;
    }
  }
  assert.ok(await p.ev("!!document.querySelector('.menu')"), "the context-menu key opened a menu");
}

test("keyboard, mouse and a phone-wide window: the menu opens from the Space's name button by key and from the ... button after a real mouse move, New chat first, Enter takes it, and the menu stays on screen", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page("#/sessions/t6");
  try {
    await menuByKey(p);
    assert.deepEqual(await p.menuItems(), ["New chat", "Colour", "Rename", "Delete"]);
    assert.ok(await p.waitFor("document.activeElement && document.activeElement.textContent === 'New chat'", 3000), "the first item has the focus: " + (await p.ev("document.activeElement && document.activeElement.textContent")));
    await p.key("Enter", { code: "Enter", vk: 13, text: "\r" });
    await hashIs(p, /^#\/new\?fresh=[^&]+&space=a$/); assert.ok(await p.waitFor(SHEET), "the folder sheet opens");
  } finally { await p.close(); }
  const d = await page("#/sessions/t6");
  try {
    // the ... button shows when the pointer is on the row: move there for real, then press it
    await d.move({ x: 1200, y: 850 });      // the pointer of an earlier tab may still rest over the row: take it away first
    // a browser with no hover (a touch profile, or this headless build) shows the ... button always (sidebar.css), so only a hovering one is asked to hide it
    if (await d.ev("matchMedia('(hover: hover)').matches")) assert.ok(await d.waitFor("!(" + SHOWN(DOTS) + ")", 5000), "the ... button is hidden until the row is hovered");
    await d.move(await d.ev(at(NAME, "Work")));
    assert.ok(await d.waitFor(SHOWN(DOTS), 5000), "the ... button shows on hover");
    await d.click(await d.ev(CENTRE(DOTS)), 300);
    assert.deepEqual(await d.menuItems(), ["New chat", "Colour", "Rename", "Delete"]);
    await pick(d, "New chat");
    await hashIs(d, /^#\/new\?fresh=[^&]+&space=a$/); assert.ok(await d.waitFor(SHEET), "the folder sheet opens");
  } finally { await d.close(); }
  const m = await page("#/sessions/t6", 390, 844);
  try {
    // every read after the resize waits for its element to be drawn (boxOf), as the narrow layout comes a moment after the window size
    await m.click(await boxOf(m, ".sb-toggle"), 500);
    await m.move(await boxOf(m, NAME, "Work"));
    assert.ok(await m.waitFor(SHOWN(DOTS), 5000), "the ... button shows");
    await boxOf(m, DOTS); const dots = await m.ev(CENTRE(DOTS));
    assert.ok(dots.h >= 40, "a tap target: " + dots.h + " px");
    await m.click(dots); assert.ok(await m.waitFor("!!document.querySelector('.menu')", 5000), "the menu opens on a phone");
    assert.deepEqual(await m.menuItems(), ["New chat", "Colour", "Rename", "Delete"]); assert.ok(await m.ev(MENU_IN_VIEW), "the menu is inside the phone's window");
    await pick(m, "New chat");
    await hashIs(m, /&space=a$/); assert.ok(await m.waitFor(SHEET), "the folder sheet opens on a phone too");
  } finally { await m.close(); }
});

test("a chat on a Linked Server: its New chat starts on that Server, in its Space", { skip: SKIP, timeout: 120000 }, async () => {
  // Byx Desktop mode with the made-up Servers (lib/machinesMock.js): Studio has chats of its own, listed in the sidebar
  const pre = "window.__BYX_DESKTOP__ = { baseUrl: " + JSON.stringify(origin) + ", headers: { 'X-Byx-Launch': 'abcdefghijklmnopqrstuvwxyz0123456789ABCD' } };";
  const p = await page("#/new", 1280, 900, { seed: { ...SEED, "byx.v2.serverSwitching": "1", "byx.dev.mockServers": "1" }, pre });
  try {
    const row = await p.ev("(() => { const e = [...document.querySelectorAll('.sidebar .srow')].find((x) => (x.getAttribute('href') || '').startsWith('#/sessions/studio~') && x.getClientRects().length); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + 40), y: Math.round(r.top + r.height / 2), href: e.getAttribute('href') }; })()");
    assert.ok(row, "Studio's chats are in the sidebar");
    await p.rclick(row); await pick(p, "Move to space"); await pick(p, "Work");
    await p.waitFor(SAVED + ".some((x) => x.startsWith('c|studio/') && x.endsWith('|a'))", 5000);
    assert.ok((await p.ev(SAVED)).some((x) => x.startsWith("c|studio/") && x.endsWith("|a")), "the Linked Server chat is in Work, saved as Server/id: " + (await p.ev(SAVED)));
    const again = await p.ev("(() => { const e = [...document.querySelectorAll('.sidebar .srow')].find((x) => x.getAttribute('href') === " + JSON.stringify(row.href) + " && x.getClientRects().length); e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + 40), y: Math.round(r.top + r.height / 2) }; })()");
    await p.rclick(again); await pick(p, "New chat");
    await hashIs(p, /^#\/new\?(fresh=[^&]+|project=[^&]+)&on=studio&space=a$/, "on the Server, with the Space");
    // the chips draw a moment after the address changes (the Server list comes first), so wait for them rather than read once
    await p.waitFor("(() => { const c = " + CHIPS + "; return c[0] === 'Studio' && c.includes('Space: Work'); })()", 8000);
    const chips = await p.ev(CHIPS);
    assert.equal(chips[0], "Studio", "the chat will start on Studio: " + chips); assert.ok(chips.includes("Space: Work"), chips.join(" | "));
    assert.ok(!(await p.ev(SHEET)), "no folder sheet of this computer: a Linked Server has its own folders");
  } finally { await p.close(); }
});
