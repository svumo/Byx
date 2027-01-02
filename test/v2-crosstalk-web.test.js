// Crosstalk on the screen (web/src/lib/crosstalk.js): what is said before Install, the guard in words, and "Not now".
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const WEB = path.join(__dirname, "..", "web", "src");
const load = (f) => import(pathToFileURL(path.join(WEB, f)).href);

test("the warning says who sends prompts, that the plugin is separate, and has no em dash", async () => {
  const C = await load("lib/crosstalk.js");
  assert.match(C.BRIEF, /^Works with normal Claude plans and API accounts\. .*not part of Byx: one chat can wake another and use that account without you typing\. Byx never does that itself\./);
  for (const t of [C.TITLE, C.BRIEF, ...C.DETAILS, C.BILLED, C.GUARD_TEXT]) assert.ok(!t.includes("\u2014"), t);
  const ui = fs.readFileSync(path.join(WEB, "ui", "crosstalk.js"), "utf8");
  assert.ok(ui.indexOf("byxText(BRIEF)") > 0 && ui.indexOf("byxText(BRIEF)") < ui.indexOf('"Install in all accounts"'), "the text comes before any Install button");
});

// ---- the two Try it pages in a real headless Chrome against the fake server (BYX_FAKE_CROSSTALK=1: made-up accounts, no claude)
const cp = require("child_process"), os = require("os"), net = require("net");
const { findBrowser } = require("../v2/livebrowser");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");
const { removeProfile } = require("./helpers/remove-profile");
const { connect } = require("../v2/cdp");
const ROOT = path.join(__dirname, ".."), CHROME = findBrowser();
const SKIP = !CHROME ? "no Chrome or Edge here" : !fs.existsSync(path.join(ROOT, "public", "v2", "index.html")) ? "the console is not built" : false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.BYX_CROSSTALK_SHOTS || "";

test("the Try it pages: the first run's card, Not now, and Settings with install and the guard, at 360, 768 and 1280 px in light and dark", { skip: SKIP, timeout: 170000 }, async (t) => {
  const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_CROSSTALK: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "crosstalk") }, stdio: ["ignore", "pipe", "ignore"] });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-ct-"));
  let browser, cdp;
  t.after(async () => { try { cdp.close(); } catch { /* gone */ } try { browser.kill(); } catch { /* gone */ } fake.kill(); await removeProfile(profile, browser); });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  cdp = await connect(ws, { timeoutMs: 30000 });
  const origin = "http://127.0.0.1:" + port;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  await S("Page.enable"); await S("Runtime.enable");
  const ev = async (expr) => (await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result.value;
  const waitFor = async (expr) => { for (let i = 0; i < 100; i++) { if (await ev(expr)) return; await sleep(100); } assert.fail("never: " + expr + " :: " + String(await ev("document.querySelector('.ct') && document.querySelector('.ct').innerText")).slice(0, 3000)); };
  const press = (name) => ev("(() => { const b = document.querySelector('[data-ct=\"" + name + "\"]'); b.focus(); b.click(); return true; })()");
  const focused = () => ev("document.activeElement.dataset.ct || document.activeElement.tagName");
  async function look(name, w) {
    for (const theme of ["light", "dark"]) {
      await ev("document.documentElement.setAttribute('data-theme', '" + theme + "'); document.querySelector('.ct').scrollIntoView(); true");
      await sleep(150);
      const m = await ev("(() => ({ sw: document.documentElement.scrollWidth, vw: innerWidth, h: [...document.querySelectorAll('.ct .btn')].map((b) => Math.round(b.getBoundingClientRect().height)) }))()");
      assert.ok(m.sw <= m.vw, name + " " + w + " " + theme + ": no sideways scroll (" + m.sw + ")");
      assert.equal(await ev("[...document.querySelectorAll('.ct small')].filter((s) => s.scrollWidth > s.clientWidth + 1).length"), 0, name + " " + w + ": no words cut off");
      if (w < 900) assert.ok(m.h.every((h) => h >= 44), name + " " + w + ": buttons " + m.h.join(","));
      assert.deepEqual(await ev("(() => { const hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1; const words = [...document.querySelectorAll('.ct small, .ct b, .ct .ct-more')]; return [...document.querySelectorAll('.ct button')].filter((b) => words.some((s) => !s.contains(b) && hit(b.getBoundingClientRect(), s.getBoundingClientRect()))).map((b) => b.textContent); })()"), [], name + " " + w + ": no button over the words");
      if (SHOTS) fs.writeFileSync(path.join(SHOTS, name + "-" + w + "-" + theme + ".png"), Buffer.from((await S("Page.captureScreenshot", { format: "png" })).data, "base64"));
    }
  }
  for (const w of [360, 768, 1280]) {
    await S("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
    await S("Page.navigate", { url: origin + "/v2/first-run.html?reset=1" });
    await waitFor("!!document.querySelector('.ct [data-ct=\"check\"]')");
    assert.ok(await ev("document.querySelector('.ct').textContent.includes('can wake another and use that account')"), "the line comes before Install");
    assert.ok(!(await ev("document.querySelector('.ct').textContent.includes('leave passwords out')")), "the rest is behind More");
    await press("more");
    assert.ok(await ev("document.querySelector('.ct').textContent.includes('leave passwords out')"));
    const at = await ev("(() => { const b = document.querySelector('[data-ct=\"more\"]'); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
    await S("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    await look("start", w);
    await press("more");
    await press("check");
    await waitFor("!!document.querySelector('[data-ct=\"install:default\"]')");
    await look("first-run", w);
    await press("later");
    await S("Page.reload"); await sleep(1500);
    assert.equal(await ev("!!document.querySelector('.ct .card')"), false, "Not now stays after a reload");
    await fetch(origin + "/fake/crosstalk?reset=1&fail=1");
    await S("Page.navigate", { url: origin + "/v2/#/settings/crosstalk" });
    await waitFor("!!document.querySelector('.ct [data-ct=\"check\"]')");
    await press("check");
    await waitFor("document.querySelector('.ct').textContent.includes('Check again') && !!document.querySelector('[data-ct=\"all\"]')");
    assert.equal(await focused(), "check", "the focus stays after Check");
    await press("install:default");
    await waitFor("!!document.querySelector('[data-ct=\"menu:default\"]:not([disabled])')");
    assert.equal(await focused(), "guard:default", "Install is gone: the same account's row keeps the focus");
    await press("all");
    await waitFor("document.querySelectorAll('.ct-bad').length === 1 && !!document.querySelector('[data-ct=\"guard:default\"]')");
    await press("guard:work");
    await waitFor("document.querySelector('[data-ct=\"guard:work\"]').getAttribute('aria-checked') === 'false'");
    assert.equal(await ev("document.querySelector('[data-ct=\"guard:default\"]').getAttribute('aria-checked')"), "true");
    assert.equal(await focused(), "guard:work", "the focus stays on the guard switch");
    await look("settings", w);
    await press("menu:default");
    assert.deepEqual(await ev("[...document.querySelectorAll('.menu [role=\"menuitem\"]')].map((b) => b.textContent)"), ["Update", "Remove"]);
    await ev("document.querySelectorAll('.menu [role=\"menuitem\"]')[1].click()");
    await waitFor("[...document.querySelectorAll('[role=\"dialog\"] button, [role=\"alertdialog\"] button')].some((b) => b.textContent === 'Remove')");
    await ev("[...document.querySelectorAll('[role=\"dialog\"] button, [role=\"alertdialog\"] button')].find((b) => b.textContent === 'Remove').click()");
    await waitFor("!!document.querySelector('[data-ct=\"install:default\"]:not([disabled])')");
    await fetch(origin + "/fake/crosstalk?reset=1");
  }
});

test("the guard in words, and Not now is remembered", async () => {
  const C = await load("lib/crosstalk.js");
  assert.equal(C.guardNote({ state: "off", stop: 0, large: null }), "");
  assert.equal(C.guardNote({ state: "on", stop: 93, large: { stop: 85, context: 60 } }), "");
  assert.match(C.guardNote({ state: "partly", stop: 0, large: { stop: 85, context: 60 } }), /large chats stop at 85%/);
  assert.match(C.guardNote({ state: "on", stop: 93, large: null }), /no earlier stop for large chats/);
  assert.match(C.guardNote({ scope: "shared", state: "on", stop: 93, large: null }), /needs an update/);
  const m = new Map(), store = { getItem: (k) => m.get(k) || null, setItem: (k, v) => m.set(k, v) };
  assert.equal(C.isLater(store), false); C.setLater(store); assert.equal(C.isLater(store), true);
});

// ---- in the mini DOM: where the offer is shown, when it is not, and My setup's link
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const VIEW = { ok: true, accounts: [{ id: "default", label: "Personal", state: "unchecked", billed: false, version: "", enabled: false, guard: null, change: null }], checkedAt: 0, folder: "~/.claude-crosstalk", setup: "" };
function page(t, crosstalk) {
  const restore = require("./helpers/mini-dom").install(), real = globalThis.fetch, had = Object.getOwnPropertyDescriptor(globalThis, "localStorage"), m = new Map(), asked = [];
  const store = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true, writable: true });
  globalThis.fetch = async (url, o) => {
    const p = String(url).replace(/^https?:\/\/[^/]+/, "").split("?")[0], say = (a) => ({ ok: !!a, status: a ? 200 : 404, json: async () => a, headers: { get: () => "" } });
    if (p === "/api/v2/crosstalk") { asked.push((o && o.method) || "GET"); return say(crosstalk); }
    if (p === "/api/v2/clis") return say({ ok: true, os: "unix", clis: [{ kind: "claude", found: true, version: "2.4.1" }] });
    if (p === "/api/v2/setup") return say({ ok: true, consent: { granted: false, at: 0, who: "" }, scannedAt: 0, inventory: null });
    return say({ ok: true, csrf: "c", found: [], candidates: [], accounts: [], projects: [] });
  };
  t.after(() => { globalThis.fetch = real; if (had) Object.defineProperty(globalThis, "localStorage", had); else delete globalThis.localStorage; restore(); });
  return { asked, store };
}
async function firstRun(o) {
  const { createFirstRun } = await load("ui/firstRun.js");
  const f = createFirstRun(o); document.body.append(f.el); await tick(60);
  return f.el;
}
const buttons = (el) => [...el.querySelectorAll("button")], named = (el, s) => buttons(el).find((b) => b.textContent === s);

test("the first run: the card comes right after Scan my setup, is only read, and Not now takes it away for this browser", async (t) => {
  const p = page(t, VIEW), el = await firstRun({ compact: () => false });
  const kids = [...el.children].map((c) => c.className), at = kids.findIndex((c) => /\bct--short\b/.test(c));
  assert.equal(at, kids.indexOf("fr-setup") + 1, kids.join(" | "));
  const words = el.children[at].textContent;
  assert.ok(words.includes("Byx never does that itself"), words);
  assert.ok(!named(el, "Install"), "no Install before Set up is pressed");
  assert.deepEqual([...new Set(p.asked)], ["GET"]);
  named(el.children[at], "Not now").click(); await tick();
  assert.ok(!el.querySelector(".ct .card"));
  assert.equal(p.store.getItem("byx.v2.crosstalk.later"), "1");
  assert.ok(!(await firstRun({ compact: () => false })).querySelector(".ct .card"), "and it stays away");
});

test("a Server's console: one row in the short list, not while the chat list is still loading", async (t) => {
  page(t, VIEW);
  let ready = false;
  const { createFirstRun } = await load("ui/firstRun.js");
  const f = createFirstRun({ compact: () => true, where: "this Server", loaded: () => ready }); document.body.append(f.el); await tick(60);
  assert.ok(!f.el.querySelector(".ct"), "nothing while the chats load");
  ready = true; f.redraw(); await tick(40);
  assert.equal(f.el.querySelectorAll(".ct .li").length, 1);
  assert.ok(named(f.el, "Look at Crosstalk"));
  assert.deepEqual(buttons(f.el.querySelector(".ct")).map((b) => b.textContent), ["Look at Crosstalk"], "nothing can be installed from the row itself");
});

test("an older result is not shown again once the account was checked", async (t) => {
  const { createCrosstalkPanel } = await load("ui/crosstalk.js");
  for (const replaced of [undefined, true]) {
    page(t, { ...VIEW, checkedAt: 1, accounts: [{ ...VIEW.accounts[0], state: "not_installed", change: { seq: 5, op: "install", running: false, ok: false, error: "could not reach the marketplace", already: false, replaced } }] });
    const c = createCrosstalkPanel({}); document.body.append(c.el); c.update(); await tick(60);
    assert.ok(c.el.textContent.includes("Personal"), c.el.textContent);
    assert.equal(c.el.textContent.includes("could not reach the marketplace"), !replaced);
  }
});

test("no offer on a Read only device or an older engine", async (t) => {
  for (const answer of [{ ok: true, device: true, access: "read", accounts: [{ id: "default", label: "Personal", state: "installed" }] }, null]) {
    page(t, answer);
    assert.ok(!(await firstRun({ compact: () => false })).querySelector(".ct .card"));
  }
});

test("My setup links to Settings > Crosstalk and asks nothing of it", async (t) => {
  const p = page(t, VIEW);
  const { createSetupMap } = await load("ui/setupMap.js");
  const m = createSetupMap({}); document.body.append(m.el); m.show(""); await tick(60);
  const a = m.el.querySelectorAll(".ct-mapline a");
  assert.deepEqual([...a].map((x) => x.getAttribute("href")), ["#/settings/crosstalk"]);
  assert.deepEqual(p.asked, []);
  const ui = fs.readFileSync(path.join(WEB, "ui", "setupMap.js"), "utf8");
  assert.ok(!/api\/v2\/crosstalk|ui\/crosstalk|\.\/crosstalk/.test(ui));
});

test("the screen's source: text goes in as text, and the stub shell is in no file the engine serves", () => {
  for (const f of ["ui/crosstalk.js", "lib/crosstalk.js"]) { const s = fs.readFileSync(path.join(WEB, f), "utf8"); assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(s) && !s.includes("\u2014"), f); }
  assert.ok(!fs.existsSync(path.join(ROOT, "public", "v2", "first-run.html")));
  const engine = ["server/server.js", "v2/index.js", "v2/crosstalk.js"].map((f) => fs.readFileSync(path.join(ROOT, f), "utf8")).join("");
  assert.ok(!/crosstalk-fixture|BYX_FAKE_CROSSTALK|first-run\.html/.test(engine));
});
