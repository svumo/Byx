// Sub-agents in a real browser (the fake server, BYX_FAKE_AGENTS): what only layout, real keys and a real history show. The strip on the message box is joined to it (and to a question's
// card above it), keeps both buttons inside it at a phone's width and a desk's, and its list stays on screen; Esc, Back, reload, the draft, and two split windows with two agents. Needs Chrome or Edge and a built console; skipped without.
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
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_AGENTS: "1", BYX_FAKE_AGENTS_MONITOR: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "sub-agents-test") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-sub-agents-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 60000 });
});
test.after(async () => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(profile, browser); });

/** A fresh tab of width w by height h on the chat with sub-agents. touch: a finger's screen. split: that window state (lib/mux.js) first. -> { ev, until, go, key, click, reload, back, sent (types of the messages the page sent), close } */
async function page(w, h, { touch = false, split = null, theme = "" } = {}) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 60000 });
  for (const d of ["Page", "Runtime", "Network"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: touch });
  if (touch) await S("Emulation.setTouchEmulationEnabled", { enabled: true });
  await S("Page.addScriptToEvaluateOnNewDocument", { source: "(() => { const real = WebSocket.prototype.send; window.__sent = []; WebSocket.prototype.send = function (d) { try { window.__sent.push(JSON.parse(d)); } catch { /* not json */ } return real.call(this, d); };" +
    (split ? " if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('byx.v2.mux', " + JSON.stringify(JSON.stringify(split)) + "); }" : " localStorage.removeItem('byx.v2.mux');") + " })()" });
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const until = async (expr) => { const end = Date.now() + 15000; while (Date.now() < end) { if (await ev(expr)) return; await sleep(100); } throw new Error("never true: " + expr); };
  await S("Page.navigate", { url: origin + "/v2/#/sessions/t90" });
  await until("!!document.querySelector('.agrow:not([hidden]) .agchip')");
  await sleep(300);
  if (theme) await ev("document.documentElement.setAttribute('data-theme', " + JSON.stringify(theme) + ")");
  const go = async (hash) => { await ev("location.hash = " + JSON.stringify(hash)); await sleep(600); };
  const KEYS = { Escape: 27, Tab: 9, Enter: 13 };
  const down = (key, repeat = false) => S("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: KEYS[key], autoRepeat: repeat, ...(key === "Enter" ? { text: "\r" } : {}) }), up = (key) => S("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: KEYS[key] });
  const click = async (sel) => { const at = await ev("(() => { const e = " + sel + "; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()"); for (const type of ["mousePressed", "mouseReleased"]) await S("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 }); };
  const sent = (type) => ev("window.__sent.filter((m) => m.type === " + JSON.stringify(type) + ").length");
  return { size: (nw, nh) => S("Emulation.setDeviceMetricsOverride", { width: nw, height: nh, deviceScaleFactor: 1, mobile: touch }), ev, until, go, down, up, click, sent, key: async (k) => { await down(k); await up(k); }, reload: async () => { await S("Page.reload"); await sleep(500); await until("!!document.querySelector('.agrow:not([hidden]) .agchip')"); }, close: () => cdp.send("Target.closeTarget", { targetId }) };
}

// The strip's two buttons, and any that is not wholly inside it.
const ROW = "(() => { const row = document.querySelector('.agrow'), r = row.getBoundingClientRect(), shown = [...row.querySelectorAll('.agchip')].filter((c) => !c.hidden);" +
  " return { shown: shown.map((c) => c.textContent), out: shown.filter((c) => { const b = c.getBoundingClientRect(); return b.left < r.left - 0.5 || b.right > r.right + 0.5 || b.width < 1; }).map((c) => c.textContent) }; })()";
const LIST = "(() => { const p = document.querySelector('.agpop'); if (!p) return null; const b = p.getBoundingClientRect(), rows = [...p.querySelectorAll('.agli')];" +
  " return { rows: rows.length, seen: rows.filter((x) => { const c = x.getBoundingClientRect(); return c.top >= b.top - 0.5 && c.bottom <= b.bottom + 0.5; }).length, inside: b.top >= 0 && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight, top: p.scrollTop }; })()";

for (const [w, h] of [[390, 844], [820, 1100], [1440, 900]]) {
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
      await p.until("document.querySelectorAll('.agpop .agli').length === 9");      // what runs; the finished one is folded
      assert.equal(await p.ev("document.querySelector('.agli-more').textContent + document.querySelector('.agli-more').getAttribute('aria-expanded')"), "1 finishedfalse");
      assert.ok(await p.ev("(() => { const b = document.querySelector('.agpop').getBoundingClientRect(), r = document.querySelector('.agrow').getBoundingClientRect(); return Math.abs(b.left - r.left) < 1 && Math.abs(b.width - r.width) < 1 && b.height <= innerHeight * 0.46 + 1 && [...document.querySelectorAll('.agpop .agli')].every((x) => x.getBoundingClientRect().right <= b.right && x.offsetHeight <= 44); })()"), "as wide as the message box, one line each, under half the screen");
      await p.ev("document.querySelector('.agli-more').click()");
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

  test("at " + w + " px a short list opens above the strip and leaves the message box free; a locked device says so, with a way to unlock", { skip: SKIP, timeout: 90000 }, async () => {
    const p = await page(w, h);
    try {
      await p.ev("window.__mode = 'one'; const was = window.fetch; window.fetch = async (u, o) => { const s = String((u && u.url) || u), json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });" +
        " if (/\\/agents$/.test(s)) return window.__mode === 'one' ? json({ ok: true, agents: [{ id: 'b1', kind: 'job', name: 'npm run watch', state: 'running', startedAt: Date.now() }] }) : json({ ok: false }, 403);" +
        " if (/\\/api\\/stepup$/.test(s)) return json({ enabled: true, unlocked: window.__mode !== 'locked' }); return was(u, o); }; 0");
      const above = "(() => { const b = document.querySelector('.agpop').getBoundingClientRect(), r = document.querySelector('.agrow').getBoundingClientRect(); return b.bottom <= r.top && b.top >= 0; })()";
      await p.ev("document.querySelector('.agrow .agwork').click()");
      await p.until("document.querySelectorAll('.agpop .agli').length === 1");
      assert.equal(await p.ev(above), true);
      await p.ev("window.__mode = 'locked'");
      await p.until("/locked on this device/.test(document.querySelector('.agpop').textContent) && !!document.querySelector('.agpop .agunlock')");
      assert.equal(await p.ev(above), true);
      await p.ev("window.__mode = 'down'");
      await p.until("/Trying again/.test(document.querySelector('.agpop').textContent)");
      await p.ev("window.__mode = 'one'");
      await p.until("document.querySelectorAll('.agpop .agli').length === 1");
    } finally { await p.close(); }
  });
}

const fakeDo = (q) => fetch(origin + "/fake/agents?" + new URLSearchParams(q));
const calm = () => fakeDo({ status: "idle" });
// How the strip stands in the dock. gap: from what is above it; tap: what a finger 5 px over each button hits; lines: the colours of the sides of the block.
const DOCK = "(() => { const root = document.querySelector('.mwin--focus') || document, row = root.querySelector('.agrow'), r = row.getBoundingClientRect(), s = getComputedStyle(row);" +
  " const box = [...root.querySelectorAll('.agrow ~ .composer')].find((x) => x.offsetHeight), b = box.getBoundingClientRect(), bs = getComputedStyle(box);" +
  " const over = [...root.querySelectorAll('.tneeds-host > *, .tflash, .tqueue')].filter((x) => x.offsetHeight).map((x) => x.getBoundingClientRect()).filter((x) => x.bottom <= r.top + 0.5).sort((x, y) => y.bottom - x.bottom)[0];" +
  " return { under: Math.abs(r.bottom - b.top) < 1 && Math.abs(r.width - b.width) < 1, gap: over ? Math.round(r.top - over.bottom) : null, round: parseFloat(s.borderTopLeftRadius), boxRound: parseFloat(bs.borderTopLeftRadius), same: s.borderLeftColor === bs.borderLeftColor && s.borderLeftStyle === bs.borderLeftStyle," +
  " tap: [...row.querySelectorAll('.agchip')].map((c) => { const x = c.getBoundingClientRect(), hit = document.elementFromPoint(x.left + x.width / 2, x.top - 5); return { high: Math.round(x.height), wide: Math.round(x.width), over: !!hit && (hit === c || c.contains(hit)) }; }) }; })()";
const FLASH = (on) => "(() => { const f = document.querySelector('.tflash'); f.textContent = 'A notice'; f.hidden = " + !on + "; })()";

for (const [w, h, touch, theme] of [[390, 844, true, "light"], [820, 1100, true, "dark"], [1440, 900, false, "light"], [280, 700, true, "dark"]]) {
  test("at " + w + " px (" + theme + ") the strip joins a question's card, stands apart under a notice, and " + (touch ? "gives a finger 44 px" : "keeps its place"), { skip: SKIP, timeout: 90000 }, async () => {
    const p = await page(w, h, { touch, theme });
    try {
      const look = async (what, joined) => {
        const d = await p.ev(DOCK), say = what + " " + JSON.stringify(d);
        assert.ok(d.under, "on the message box: " + say); assert.equal(d.boxRound, 0, say); assert.ok(d.same, "one outline: " + say);
        if (joined) { assert.equal(d.gap, 0, say); assert.equal(d.round, 0, say); } else { assert.ok(d.gap === null || d.gap >= 6, say); assert.equal(d.round, 14, say); }
        if (touch) for (const t of d.tap) assert.ok(t.high >= 34 && t.wide >= 44 && t.over, say);
        assert.ok(await p.ev("document.documentElement.scrollWidth <= innerWidth"), "no sideways scroll: " + what);
      };
      await look("alone", false);
      await p.ev(FLASH(true)); await look("a notice", false); await p.ev(FLASH(false));
      for (const needs of ["form", "plan", "perm"]) {
        await fakeDo({ needs }); await p.until("!!document.querySelector('.tneeds')"); await sleep(200);
        await look(needs, true);
        await p.go("#/sessions/t90?agent=a1"); await look(needs + " behind a sub-agent", false);
        assert.ok(await p.ev("document.querySelector('.agneed').offsetHeight > 0"), "The main chat needs you");
        await p.ev("document.querySelector('.agneed .btn').click()"); await p.until("document.querySelector('.tneeds') && document.querySelector('.tneeds').offsetHeight > 0");
        if (needs === "form") { await p.ev(FLASH(true)); await look("a form and a notice", false); await p.ev(FLASH(false)); }
        await calm(); await p.until("!document.querySelector('.tneeds')");
      }
    } finally { await calm(); await p.close(); }
  });
}

test("a queued message stands apart above the strip", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page(390, 844, { touch: true });
  try {
    await fakeDo({ status: "running" }); await p.until("!!document.querySelector('.btn--stop')");
    await p.ev("(() => { const t = document.querySelector('.dock .ta'); t.focus(); document.execCommand('insertText', false, 'Then run the tests'); })()");
    await p.ev("document.querySelector('.dock .sendbtn').click()"); await p.until("!!document.querySelector('.tqueue')");
    const d = await p.ev(DOCK); assert.ok(d.under && d.gap >= 6 && d.round === 14 && d.tap.every((t) => t.over), JSON.stringify(d));
    assert.equal(await p.sent("v2_term_send"), 0, "still queued");
    await p.go("#/sessions/t90?agent=a1"); assert.equal(await p.ev("document.querySelector('.tqueue-host').offsetHeight"), 0);
    await p.go("#/sessions/t90"); assert.match(await p.ev("document.querySelector('.tqueue').textContent"), /Then run the tests/);
    await p.ev("document.querySelector('.tqueue-clr').click()");
  } finally { await calm(); await p.close(); }
});

test("a long name is cut inside the strip and the bar, and the way back stands beside the title where it fits", { skip: SKIP, timeout: 90000 }, async () => {
  await fakeDo({ name: "a2", to: "Look through every file of the checkout and the cart for a rounding step that was left out" });
  try {
    for (const [w, beside] of [[280, false], [390, true], [1440, true]]) {
      const p = await page(w, 800, { touch: w < 900 });
      try {
        await p.go("#/sessions/t90?agent=a2"); await p.until("/Running/.test(document.querySelector('.agbar-s').textContent)");
        assert.deepEqual((await p.ev(ROW)).out, []);
        const bar = await p.ev("(() => { const r = (q) => document.querySelector(q).getBoundingClientRect(), b = r('.agbar'), n = r('.agbar-n'), d = r('.agbar-d'), k = r('.agback'); return { beside: k.left >= d.right && Math.abs((k.top + k.bottom) / 2 - (n.top + n.bottom) / 2) < 4, inside: d.right <= b.right + 0.5 && k.right <= b.right + 0.5, name: n.width, over: document.documentElement.scrollWidth > innerWidth }; })()");
        assert.equal(bar.beside, beside, w + " " + JSON.stringify(bar)); assert.ok(bar.inside && !bar.over && bar.name >= 24, w + " " + JSON.stringify(bar));
        assert.ok(await p.ev("document.querySelector('.agwork').title.includes('rounding step')"), "the whole name is in the tooltip");
      } finally { await p.close(); }
    }
  } finally { await fakeDo({ name: "a2", to: "Read the failing test" }); }
});

test("Esc goes back and sends no stop, also held; with the list open it closes only the list; the draft and the scroll are kept; Back and reload show the right view", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page(1440, 420);
  const shown = "document.querySelector('.agview') && document.querySelector('.agview').offsetHeight > 0", main = "!(" + shown + ")";
  try {
    await fakeDo({ status: "running" }); await p.until("!!document.querySelector('.btn--stop')");
    await p.ev("(() => { const t = document.querySelector('.dock .ta'); t.focus(); document.execCommand('insertText', false, 'half a thought'); document.querySelector('.tpane .log').scrollTop = 7; })()"); await sleep(200);
    const at = await p.ev("document.querySelector('.tpane .log').scrollTop"); assert.equal(at, 7, "not at an end");
    // the keyboard alone: from the strip into the list, to a sub-agent, and back
    await p.ev("document.querySelector('.agwork').focus()"); await p.key("Enter");
    await p.until("document.activeElement.classList.contains('agli')"); await p.key("Escape");
    await p.until("!document.querySelector('.agpop')"); assert.ok(await p.ev("document.activeElement.classList.contains('agwork')")); assert.equal(await p.sent("v2_term_interrupt"), 0);
    await p.key("Enter"); await p.until("document.activeElement.classList.contains('agli')"); await p.key("Enter"); await p.until(shown);
    assert.ok(await p.ev("document.activeElement.classList.contains('agback')"), "the focus is on the way back");
    assert.equal(await p.ev("document.querySelector('.btn--stop')"), null, "no Stop in this view");
    await p.ev("document.querySelector('.agwork').click()"); await p.until("!!document.querySelector('.agpop')"); await p.key("Escape"); await sleep(200);
    assert.ok(await p.ev(shown), "Esc closed the list and nothing else");
    await p.down("Escape"); await p.until(main); for (let i = 0; i < 5; i++) await p.down("Escape", i % 2 === 0); await p.up("Escape"); await sleep(200);
    assert.equal(await p.sent("v2_term_interrupt"), 0, "a held Esc does not stop Claude");
    assert.ok(await p.ev("document.activeElement.classList.contains('agwork')"), "the focus is back on the strip");
    assert.equal(await p.ev("document.querySelector('.dock .ta').value"), "half a thought"); assert.equal(await p.ev("document.querySelector('.tpane .log').scrollTop"), at);
    await p.go("#/sessions/t90?agent=a3"); await p.reload(); await p.until(shown); assert.match(await p.ev("document.querySelector('.agbar').textContent"), /Check the price rounding/);
    await p.go("#/sessions/t90?agent=a1"); await p.until("/Search the cart/.test(document.querySelector('.agbar').textContent)");
    await p.ev("history.back()"); await p.until("/Check the price/.test(document.querySelector('.agbar').textContent)");
  } finally { await calm(); await p.close(); }
});

// A file pasted on the page, and one dropped on the view and on the box under it: "taken" says whether the page kept the browser from opening it.
const FILES = "(() => { const d = new DataTransfer(); d.items.add(new File(['x'], 'note.txt', { type: 'text/plain' })); document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));" +
  " return ['.agview', '.agoff'].map((q) => [...document.querySelectorAll(q)].find((x) => x.offsetHeight)).map((x) => ['dragover', 'drop'].every((k) => !x.dispatchEvent(new DragEvent(k, { dataTransfer: d, bubbles: true, cancelable: true })))); })()";
const ATTACHED = "[...document.querySelectorAll('.dock .fchips, .dock .previews')].filter((x) => x.children.length).length";

test("a file pasted or dropped while a sub-agent is open is not attached anywhere, and the page stays", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page(1440, 900);
  try {
    await p.go("#/sessions/t90?agent=a1"); assert.deepEqual(await p.ev(FILES), [true, true]);
    await p.go("#/sessions/t90"); await sleep(300); assert.equal(await p.ev(ATTACHED), 0);
    await p.ev("(() => { const d = new DataTransfer(); d.items.add(new File(['x'], 'note.txt', { type: 'text/plain' })); document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); })()"); await p.until(ATTACHED + " > 0");      // the main chat takes it as before
  } finally { await p.close(); }
});

test("a sub-agent that ends while it is read says how; one that does not exist says so, with the way back", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page(1440, 900);
  try {
    await p.go("#/sessions/t90?agent=a4"); await p.until("/ · Running/.test(document.querySelector('.agbar').textContent)");
    await fakeDo({ end: "a4", state: "failed" }); await p.until("/ · Failed/.test(document.querySelector('.agbar').textContent)");
    await p.go("#/sessions/t90?agent=gone"); await p.until("/can't be shown any more/.test(document.querySelector('.agempty').textContent)");
    await p.click("document.querySelector('.agback')"); await p.until("document.querySelector('.agview').offsetHeight === 0");
  } finally { await p.close(); }
});

test("two split windows show two sub-agents: focus changes neither, Esc goes back only in the window with the focus, a reload keeps both", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page(1600, 900, { split: { ids: ["t90", "t91"], groups: [{ u: "t90", chats: ["t90"], active: "t90" }, { u: "t91", chats: ["t91"], active: "t91" }], focus: "t90", tree: null, tabs: {} } });
  const win = (id) => "[...document.querySelectorAll('.mwin')].find((w) => w.querySelector('.ctab[data-id=\"" + id + "\"]'))";
  const bars = "[...document.querySelectorAll('.mwin')].map((w) => { const v = w.querySelector('.agview'); return v && v.offsetHeight ? v.querySelector('.agbar-n').textContent : 'main'; }).join('|')";
  const both = "Sub-agent: Search the cart code|Sub-agent: Compare the two layouts";
  const wait = async (want) => { try { await p.until(bars + " === " + JSON.stringify(want)); } catch { assert.equal(await p.ev(bars), want); } };
  try {
    await p.until("document.querySelectorAll('.mwin .agrow:not([hidden])').length === 2");
    for (const id of ["t90", "t91"]) { const d = await p.ev("(() => { const w = " + win(id) + ", r = w.querySelector('.agrow').getBoundingClientRect(), b = w.getBoundingClientRect(); return r.left >= b.left && r.right <= b.right && r.height < 48; })()"); assert.ok(d, id + ": one row inside its window"); }
    await p.go("#/sessions/t90?agent=a1"); await wait("Sub-agent: Search the cart code|main");
    await p.ev(FILES); await sleep(300); assert.equal(await p.ev(ATTACHED), 0, "nor to the chat beside it");
    await p.click(win("t91") + ".querySelector('.agwork')"); await p.until("document.querySelectorAll('.agpop button.agli').length === 2");
    await p.click("document.querySelector('.agpop button.agli')"); await wait(both);
    await p.click(win("t90") + ".querySelector('.agbar-n')"); await p.until("/t90/.test(location.hash)"); await wait(both);
    await p.reload(); await wait(both);
    await p.key("Escape"); await wait("main|Sub-agent: Compare the two layouts");
    assert.equal(await p.sent("v2_term_interrupt"), 0);
  } finally { await p.close(); }
});

test("the sidebar folds 7 sub-agents into one line and each opens its own; the step that started some opens them", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page(1440, 900);
  try {
    const fold = "[...document.querySelectorAll('.sagent-fold')].find((b) => /^\\d sub-agents$/.test(b.textContent))";
    await p.until("!!(" + fold + ")"); await p.click(fold);
    await p.click("[...document.querySelectorAll('a.sagent')].find((a) => /coupon rules/.test(a.textContent))"); await p.until("/Review the coupon rules/.test((document.querySelector('.agbar') || {}).textContent)");
    assert.equal(await p.ev("location.hash"), "#/sessions/t90?agent=a5");
    await p.go("#/sessions/t90"); await p.until("document.querySelectorAll('.jagent').length === 2");
    assert.match(await p.ev("[...document.querySelectorAll('.jagent')].map((b) => b.textContent).join('|')"), /^Show 7 sub-agents\|Open sub-agent$/);
    await p.click("[...document.querySelectorAll('.jagent')][1]"); await p.until("/Write the release note/.test((document.querySelector('.agbar') || {}).textContent)");
  } finally { await p.close(); }
});

// ---- where the list is opened from, and what moves under it
const SPLIT = { ids: ["t90", "t91"], groups: [{ u: "t90", chats: ["t90"], active: "t90" }, { u: "t91", chats: ["t91"], active: "t91" }], focus: "t90", tree: null, tabs: {} };
const IN_SIGHT = "(() => { const b = [...document.querySelectorAll('.agback')].find((x) => x.offsetHeight); if (!b) return false; const r = b.getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!e && (e === b || b.contains(e)); })()";

test("a sub-agent picked in Details is in sight: the slide-over closes, and a split window leaves its Overview tab", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page(390, 844, { touch: true });
  try {
    await p.ev("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', ctrlKey: true, altKey: true, bubbles: true }))");
    await p.until("!!document.querySelector('.app--sheet .ov-press')"); await sleep(400);
    await p.ev("document.querySelector('.app--sheet .ov-press').click()"); await p.until("!!document.querySelector('.agpop button.agli')");
    await p.click("document.querySelector('.agpop button.agli')"); await p.until(IN_SIGHT);
    assert.equal(await p.ev("!!document.querySelector('.app--sheet')"), false);
  } finally { await p.close(); }
  const q = await page(1600, 900, { split: SPLIT });
  try {
    await q.click("document.querySelector('.mwin--focus .mtab[data-tab=context]')"); await q.until("!!document.querySelector('.mwin--focus .mwin-tab .ov-press')");
    await q.ev("document.querySelector('.mwin--focus .mwin-tab .ov-press').click()"); await q.until("!!document.querySelector('.agpop button.agli')");
    await q.click("document.querySelector('.agpop button.agli')"); await q.until(IN_SIGHT);
    assert.equal(await q.ev("document.querySelector('.mwin--focus .mtab.on').dataset.tab"), "chat");
    // the same agent again from the sidebar, with the window on Files
    await q.click("document.querySelector('.mwin--focus .mtab[data-tab=files]')"); await q.until("!" + IN_SIGHT);
    const fold = "[...document.querySelectorAll('.sagent-fold')].find((b) => /^\\d sub-agents$/.test(b.textContent))";
    await q.until("!!(" + fold + ")"); await q.click(fold); await q.click("[...document.querySelectorAll('a.sagent')].find((a) => /agent=a1$/.test(a.getAttribute('href')))"); await q.until(IN_SIGHT);
  } finally { await q.close(); }
});

test("a sub-agent opened from the Terminal tab gives the main chat's place back, and a file dropped on the strip is not opened", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page(1440, 420);
  try {
    await p.ev("document.querySelector('.tpane .log').scrollTop = 7"); await sleep(300);
    await p.ev("[...document.querySelectorAll('[role=tab]')].find((b) => b.offsetHeight && b.textContent.trim() === 'Terminal').click()"); await sleep(400);
    await p.go("#/sessions/t90?agent=a1"); await p.until(IN_SIGHT);
    // the same one again, from the Terminal tab: the address stays as it is
    const same = "[...document.querySelectorAll('a.sagent')].find((a) => /agent=a1$/.test(a.getAttribute('href')))", fold = "[...document.querySelectorAll('.sagent-fold')].find((b) => /^\\d sub-agents$/.test(b.textContent))";
    await p.until("!!(" + fold + ")"); await p.click(fold);
    await p.ev("[...document.querySelectorAll('[role=tab]')].find((b) => b.offsetHeight && b.textContent.trim() === 'Terminal').click()"); await p.until("!" + IN_SIGHT);
    await p.click(same); await p.until(IN_SIGHT);
    await p.key("Escape"); await p.until("!" + IN_SIGHT); await sleep(300);
    assert.equal(await p.ev("document.querySelector('.tpane .log').scrollTop"), 7);
    assert.ok(await p.ev("(() => { const d = new DataTransfer(); d.items.add(new File(['x'], 'n.txt')); const x = document.querySelector('.agrow .agwork'); return ['dragover', 'drop'].every((k) => !x.dispatchEvent(new DragEvent(k, { dataTransfer: d, bubbles: true, cancelable: true }))); })()"));
  } finally { await p.close(); }
});

test("the open list stays on the strip when the strip moves", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page(390, 500, { touch: true });
  const gap = "(() => { const b = document.querySelector('.agpop').getBoundingClientRect(), r = document.querySelector('.agrow').getBoundingClientRect(); return Math.round(r.top - b.bottom); })()";
  try {
    await p.ev("document.querySelector('.agwork').click()"); await p.until("!!document.querySelector('.agpop button.agli')"); await sleep(300);
    const before = await p.ev(gap); assert.ok(before >= 0 && before <= 12, "gap " + before);
    await p.size(390, 844); await sleep(600);
    assert.equal(await p.ev(gap), before, "after the keyboard closed");
  } finally { await p.close(); }
});

test("the focus stays in the open list when the sub-agent that had it ends", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page(1440, 900);
  try {
    await p.ev("document.querySelector('.agwork').focus()"); await p.key("Enter"); await p.until("!!document.querySelector('.agpop button.agli[data-agent=a3]')");
    await p.ev("document.querySelector('.agpop button.agli[data-agent=a3]').focus()");
    await fakeDo({ end: "a3", state: "finished" }); await p.until("!document.querySelector('.agpop button.agli[data-agent=a3]')"); await sleep(200);
    assert.ok(await p.ev("document.activeElement.classList.contains('agli-more')"));
  } finally { await p.close(); }
});

test("an Overview window opens a sub-agent although its chat stands behind another tab", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page(1600, 900, { split: { ids: ["t91", "t90:context"], groups: [{ u: "t91", chats: ["t91", "t90"], active: "t91" }, { u: "t90:context", chats: ["t90:context"], active: "t90:context" }], focus: "t90:context", tree: null, tabs: {} } });
  try {
    await p.until("!!document.querySelector('.mwin .ov-press')"); await p.ev("[...document.querySelectorAll('.mwin .ov-press')].find((x) => x.offsetHeight).click()");
    await p.until("!!document.querySelector('.agpop button.agli')"); await p.click("document.querySelector('.agpop button.agli')"); await p.until(IN_SIGHT);
    assert.equal(await p.ev("location.hash"), "#/sessions/t90?agent=a1");
  } finally { await p.close(); }
});

test("Use in chat while a sub-agent is open brings the main chat back, with the whole draft in sight", { skip: SKIP, timeout: 90000 }, async () => {
  const p = await page(1440, 900);
  try {
    await p.ev("(() => { const t = document.querySelector('.dock .ta'); t.focus(); document.execCommand('insertText', false, 'one\\ntwo\\nthree\\nfour\\nfive '); })()");
    const high = await p.ev("document.querySelector('.dock .ta').offsetHeight");
    if (!(await p.ev("document.querySelector('.app').classList.contains('app--panel')"))) await p.ev("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', ctrlKey: true, altKey: true, bubbles: true }))");
    await p.until("[...document.querySelectorAll('.panel [role=tab]')].some((x) => x.offsetHeight)");
    await p.go("#/sessions/t90?agent=a1"); await p.until(IN_SIGHT);
    await p.ev("[...document.querySelectorAll('.panel [role=tab]')].find((x) => /Files/.test(x.textContent + x.title + x.getAttribute('aria-label'))).click()");
    const file = "[...document.querySelectorAll('.panel *')].reverse().find((x) => x.offsetHeight && /^README\\.md/.test(x.textContent.trim()))";
    await p.until("!!(" + file + ")"); await p.ev(file + ".click()");
    const use = "[...document.querySelectorAll('.panel button')].find((b) => b.offsetHeight && b.textContent === 'Use in chat')";
    await p.until("!!(" + use + ")"); await p.ev(use + ".click()"); await p.until("!" + IN_SIGHT);      // one step: the panel redraws by itself, and a press and a release could land on two buttons
    assert.match(await p.ev("document.querySelector('.dock .ta').value"), /five .*@README\.md/s);
    assert.ok(await p.ev("document.querySelector('.dock .ta').offsetHeight") >= high, "as high as before");
    assert.ok(await p.ev("document.activeElement === document.querySelector('.dock .ta')"));
  } finally { await p.close(); }
});
