#!/usr/bin/env node
"use strict";
// Pictures and layout checks of the setup map (Library > My setup, web/src/ui/setupMap.js) from made-up data: the fake server with BYX_FAKE_SETUP_MAP=1
// (test/fixtures/v2-term/setup-map-fixture.js). Same recipe as scripts/shots/readme.js: a fixed clock, headless Chrome with its own profile folder, bundled fonts.
//
//   node scripts/shots/setup-map.js [--chrome <path to chrome>] [--out <folder, default .scratch/shots/setup-map>]
//
// Needs the built console (npm run web:build). For a phone (390, touch), 1280 and 1600, light and dark, it draws: before a scan (the consent callout), the map,
// the whole map on a tall screen, a picked item's detail, and the Adopt all that match dialog. At each it checks: no sideways overflow, nothing drawn past the
// right edge, no error in the page, and on the phone every control at least 44 px. Prints one line per picture. Exit code: 0; 1 when a check failed; 2 on a Chrome error.
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const PLAT = require("../../src/platform/index.ts");
const { connect } = require("../../v2/cdp");
const { withProfile } = require("../../server/chrome-profile");

const ROOT = path.join(__dirname, "..", "..");
const NOW = 1795600000000;
const VIEWS = [["phone", 390, 844, true], ["1280", 1280, 800, false], ["1600", 1600, 900, false]];
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = require("net").createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

// Runs in the page: what is wrong with the layout right now.
const CHECK = "(" + function (touch) {
  const bad = [], vw = innerWidth, vis = (el) => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
  const name = (el) => el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : "") + " '" + (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 24) + "'";
  if (document.documentElement.scrollWidth > vw + 1) bad.push("the page scrolls sideways (" + document.documentElement.scrollWidth + " > " + vw + ")");
  const roots = [...document.querySelectorAll(".page.library, .scrim, .menu")];
  for (const root of roots) for (const el of root.querySelectorAll("*")) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    if ((r.right > vw + 1 || r.left < -1) && !el.closest(".lb-tabs")) bad.push("past the edge: " + name(el));      // the tab strip scrolls sideways on purpose
  }
  for (const el of document.querySelectorAll(".smap .li, .smap .sm-sum, .smap .banner, .smap .callout, .sm-detail .sm-src, .sheet .sm-src")) if (vis(el) && el.scrollWidth > el.clientWidth + 1) bad.push("content wider than its box: " + name(el));
  for (const el of document.querySelectorAll(".smap .sm-name")) { if (!vis(el)) continue; const r = el.getBoundingClientRect(), t = el.closest(".li-t").getBoundingClientRect(); if (r.right > t.right + 1 || r.width > t.width + 1) bad.push("a name wider than its row (" + Math.round(r.width) + " in " + Math.round(t.width) + "): " + name(el)); }      // the card clips what runs over, so "past the edge" alone can miss it
  if (touch) for (const root of roots) for (const el of root.querySelectorAll("button, a[href], [role=switch]")) {
    if (!vis(el) || el.disabled) continue;
    let r = el.getBoundingClientRect(), w = r.width, h = r.height;
    if (el.classList.contains("sm-name")) { const t = el.closest(".li-t").getBoundingClientRect(); w = t.width; h = t.height; }      // its ::after covers the row's text block
    if (el.classList.contains("switch") && el.closest(".sm-only, .sm-acts--sw")) { w += 10; h += 24; }                                // its ::before reaches 5 px and 12 px past it
    if (el.closest(".hd-backrow") || el.classList.contains("only-narrow") || el.classList.contains("sheet-x")) continue;              // the shared page header and the sheet's X: not this screen's
    if (h < 43.5 || w < 43.5) bad.push("under 44 px (" + Math.round(w) + " x " + Math.round(h) + "): " + name(el));
  }
  return [...new Set(bad)].slice(0, 12);
}.toString() + ")";

async function main() {
  const out = path.resolve(arg("out", path.join(ROOT, ".scratch", "shots", "setup-map")));
  if (!fs.existsSync(path.join(ROOT, "public", "v2", "index.html"))) throw new Error("no built console: run npm run web:build first");
  const chrome = arg("chrome", process.env.BYX_PARITY_CHROME || PLAT.chromeCandidates().find((p) => fs.existsSync(p)));
  if (!chrome) throw new Error("no Chrome found: pass --chrome <path>");
  fs.mkdirSync(out, { recursive: true });
  const uid = typeof process.getuid === "function" ? "-" + process.getuid() : "";
  let failed = 0; const wrote = [];
  for (const touch of [true, false]) {
    const port = await free();
    const fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { env: { ...process.env, BYX_FAKE_SETUP_MAP: "1", BYX_FAKE_NOW: String(NOW), BYX_CHROME_DIR: path.join(os.tmpdir(), "byx-setupmap-fake-chrome" + uid) }, stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("the fake server exited " + c))); });
    const origin = "http://127.0.0.1:" + port;
    try {
      await withProfile("shots", async (profile) => {
        await PLAT.killProfileHolders(profile).catch(() => {});
        try { fs.unlinkSync(path.join(profile, "DevToolsActivePort")); } catch { /* none */ }
        const input = touch ? "primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2" : "primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4";
        const flags = ["--blink-settings=" + input, "--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-background-networking",
          "--disable-component-update", "--password-store=basic", "--use-mock-keychain", "--hide-scrollbars", "--mute-audio", "--force-device-scale-factor=1", "--force-color-profile=srgb", "--font-render-hinting=none",
          "--disable-lcd-text", "--disable-gpu", "--disable-features=Translate,MediaRouter,OptimizationHints", ...PLAT.chromeArgs(), "about:blank"];
        const browser = cp.spawn(chrome, flags, { stdio: "ignore" });
        try {
          let wsPath = null; for (let i = 0; i < 200 && !wsPath; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) wsPath = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
          if (!wsPath) throw new Error("Chrome did not start (no DevToolsActivePort)");
          const cdp = await connect(wsPath, { timeoutMs: 30000 });
          const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
          const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
          const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
          const errors = [];
          cdp.onAny((m) => {
            if (m.sessionId !== sessionId) return;
            if (m.method === "Runtime.exceptionThrown") errors.push("exception: " + ((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text).slice(0, 200));
            if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push("console.error: " + m.params.args.map((a) => a.value || a.description || "").join(" ").slice(0, 200));
          });
          for (const d of ["Page", "Runtime"]) await S(d + ".enable");
          await S("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
          await S("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
          await S("Page.addScriptToEvaluateOnNewDocument", { source: "(() => { const N = " + NOW + ", D = Date; class F extends D { constructor(...a) { if (a.length) super(...a); else super(N); } static now() { return N; } } F.UTC = D.UTC; F.parse = D.parse; globalThis.Date = F;"
            + " document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }'; document.head.appendChild(s); }); })();" });
          const evaluate = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + expr.slice(0, 120)); return r.result.value; };
          const load = async (url) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await S("Page.navigate", { url }); await fired; };
          const press = (sel, text) => evaluate("(() => { const b = [...document.querySelectorAll(" + JSON.stringify(sel) + ")].find((x) => !" + JSON.stringify(text || "") + " || x.textContent.trim().startsWith(" + JSON.stringify(text || "") + ")); if (!b) return false; b.click(); return true; })()");
          const shot = async (view, theme, state, w, h) => {
            await sleep(350);
            const bad = await evaluate(CHECK + "(" + touch + ")");
            const png = await S("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
            const file = path.join(out, [state, view, theme].join("-") + ".png");
            fs.writeFileSync(file, Buffer.from(png.data, "base64")); wrote.push(file);
            const problems = [...bad, ...errors.splice(0)];
            if (problems.length) failed++;
            console.log((problems.length ? "FAIL " : "ok   ") + path.relative(ROOT, file) + "  " + w + "x" + h + (problems.length ? "\n       " + problems.join("\n       ") : ""));
          };
          const open = async (w, h, theme, tall) => {
            await S("Emulation.setDeviceMetricsOverride", { width: w, height: tall || h, deviceScaleFactor: 1, mobile: touch });
            if (touch) await S("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
            await load(origin + "/v2/"); await evaluate("localStorage.clear(); localStorage.setItem('byx.v2.theme', " + JSON.stringify(theme) + "); true");
            await load("about:blank"); errors.length = 0;
            await load(origin + "/v2/#/library/map");
            await evaluate("document.fonts.ready.then(() => true)"); await sleep(1200);
          };
          const views = VIEWS.filter((v) => v[3] === touch);
          for (const scanned of [false, true]) {
            for (const [view, w, h] of views) for (const theme of ["light", "dark"]) {
              await open(w, h, theme, 0);
              if (!scanned) { await shot(view, theme, "1-before-scan", w, h); continue; }
              if (!(await evaluate("!!document.querySelector('.sm-sumline')"))) { if (!(await press(".smap .btn", "Scan my setup"))) throw new Error("no Scan my setup button"); await sleep(900); await open(w, h, theme, 0); }
              await shot(view, theme, "2-map", w, h);
              await open(w, h, theme, touch ? 4400 : 2300); await shot(view, theme, "3-map-whole", w, touch ? 4400 : 2300);
              await open(w, h, theme, 0);
              if (!(await press(".sm-row .sm-name", "release-notes"))) throw new Error("no release-notes row"); await shot(view, theme, "4-detail", w, h);
              await open(w, h, theme, 0);
              if (!(await press(".sm-row .sm-name", "tracker"))) throw new Error("no tracker row"); await shot(view, theme, "5-detail-mcp", w, h);
              await open(w, h, theme, 0);
              if (!(await press(".smap .btn", "Adopt all that match"))) throw new Error("no Adopt all that match button"); await shot(view, theme, "6-confirm", w, h);
              await open(w, h, theme, 0);
              if (!(await press(".sm-row .sm-acts .btn[aria-haspopup=menu]", ""))) throw new Error("no adopt menu"); await shot(view, theme, "7-menu", w, h);
            }
          }
          cdp.close();
        } finally { try { browser.kill(); } catch { /* gone */ } await PLAT.killProfileHolders(profile).catch(() => {}); }
      }, { base: path.join(os.tmpdir(), "byx-setupmap-chrome" + uid) });
    } finally { try { fake.kill(); } catch { /* gone */ } }
  }
  console.log("wrote " + wrote.length + " pictures to " + path.relative(ROOT, out) + (failed ? "; " + failed + " with a failed check" : "; every check passed"));
  return failed ? 1 : 0;
}

main().then((code) => process.exit(code), (e) => { console.error("setup map shots: " + ((e && e.stack) || e)); process.exit(2); });
