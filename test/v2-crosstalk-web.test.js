// Crosstalk on the screen (web/src/lib/crosstalk.js): what is said before Install, the guard in words, and "Not now".
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const WEB = path.join(__dirname, "..", "web", "src");
const load = (f) => import(pathToFileURL(path.join(WEB, f)).href);

test("the warning says who sends prompts, that the plugin is separate, and has no em dash", async () => {
  const C = await load("lib/crosstalk.js"), all = C.WARNING.join(" ");
  assert.match(all, /Byx itself never sends a prompt on its own\. Crosstalk does/);
  assert.match(all, /separate plugin, not part of Byx/);
  for (const t of [...C.WARNING, C.BILLED, C.GUARD_TEXT, C.SHARED_GUARD]) assert.ok(!t.includes("\u2014"), t);
  const ui = fs.readFileSync(path.join(WEB, "ui", "crosstalk.js"), "utf8");
  assert.ok(ui.indexOf("...WARNING.map") < ui.indexOf('"Install in all accounts"'), "the text comes before any Install button");
});

// ---- the two Try it pages in a real headless Chrome against the fake server (BYX_FAKE_CROSSTALK=1: made-up accounts, no claude)
const cp = require("child_process"), os = require("os"), net = require("net");
const { findBrowser } = require("../v2/livebrowser");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");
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
  t.after(() => { try { cdp.close(); } catch { /* gone */ } try { browser.kill(); } catch { /* gone */ } fake.kill(); try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* busy */ } });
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
      if (w < 900) assert.ok(m.h.every((h) => h >= 44), name + " " + w + ": buttons " + m.h.join(","));
      if (SHOTS) fs.writeFileSync(path.join(SHOTS, name + "-" + w + "-" + theme + ".png"), Buffer.from((await S("Page.captureScreenshot", { format: "png" })).data, "base64"));
    }
  }
  for (const w of [360, 768, 1280]) {
    await S("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
    await S("Page.navigate", { url: origin + "/v2/first-run.html?reset=1" });
    await waitFor("!!document.querySelector('.ct [data-ct=\"check\"]')");
    assert.ok(await ev("document.querySelector('.ct').textContent.includes('can wake a chat and use that account')"), "the two lines come before Install");
    assert.ok(!(await ev("document.querySelector('.ct').textContent.includes('do not send passwords')")), "the rest is behind More");
    await press("more");
    assert.ok(await ev("document.querySelector('.ct').textContent.includes('do not send passwords')"));
    await press("more");
    await press("check");
    await waitFor("!!document.querySelector('[data-ct=\"install:default\"]')");
    await look("first-run", w);
    await press("later");
    await S("Page.reload"); await sleep(1500);
    assert.equal(await ev("!!document.querySelector('.ct .card')"), false, "Not now stays after a reload");
    await S("Page.navigate", { url: origin + "/v2/#/settings/crosstalk" });
    await waitFor("!!document.querySelector('.ct [data-ct=\"check\"]')");
    await press("check");
    await waitFor("document.querySelector('.ct').textContent.includes('Checked just now') && !!document.querySelector('[data-ct=\"all\"]')");
    assert.equal(await focused(), "check", "the focus stays after Check");
    await press("install:default");
    await waitFor("!!document.querySelector('[data-ct=\"update:default\"]:not([disabled])')");
    assert.equal(await focused(), "update:default", "Install is gone: the same account's row keeps the focus");
    await press("all");
    await waitFor("document.querySelectorAll('.ct-bad').length === 1 && !!document.querySelector('[data-ct=\"guard:default\"]')");
    await press("guard:work");
    await waitFor("document.querySelector('[data-ct=\"guard:work\"]').getAttribute('aria-checked') === 'false'");
    assert.equal(await ev("document.querySelector('[data-ct=\"guard:default\"]').getAttribute('aria-checked')"), "true");
    assert.equal(await focused(), "guard:work", "the focus stays on the guard switch");
    await look("settings", w);
    await fetch(origin + "/fake/crosstalk?reset=1");
  }
});

test("the guard in words, and Not now is remembered", async () => {
  const C = await load("lib/crosstalk.js");
  assert.equal(C.guardLine({ state: "off", stop: 0, large: null }), "Usage guard: Off.");
  assert.equal(C.guardLine({ state: "on", stop: 93, large: { stop: 85, context: 60 } }), "Usage guard: On.");
  assert.match(C.guardLine({ state: "partly", stop: 0, large: { stop: 85, context: 60 } }), /Partly on\. Large sessions still stop at 85%/);
  assert.match(C.guardLine({ state: "on", stop: 93, large: null }), /No earlier stop for large sessions/);
  const m = new Map(), store = { getItem: (k) => m.get(k) || null, setItem: (k, v) => m.set(k, v) };
  assert.equal(C.isLater(store), false); C.setLater(store); assert.equal(C.isLater(store), true);
});
