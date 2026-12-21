#!/usr/bin/env node
"use strict";
// Visual parity (Phase 10): the same fake-server data (test/fixtures/v2-term/fake-server.js, a fixed clock) drawn by headless Chrome at 390, 768, 1280 and 1920 px,
// one screenshot per screen and width, plus a font report: which font every piece of text was really drawn with. Run it on each OS, then compare with
// scripts/parity/diff.js against the Linux baseline.
//
//   node scripts/parity/shots.js --out local/parity/<os> [--chrome <path to chrome>] [--widths 390,1280] [--screens fleet,chat]
//
// It needs the built console (npm run web:build). Chrome runs headless with its own fixed profile folder under the temp folder (a new folder per run makes
// Windows count a failed logon each time: chrome-profile.js withProfile), with font hinting and LCD text off (subpixel positioning stays on: see docs/platform-differences.md), so that what is left between two OSes is
// the rasteriser's anti-aliasing (look.textRaster in test/parity/differences.js). Exit code: 0, or 1 when any text was drawn with a font that is not bundled.
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process"), http = require("http");
const PLAT = require("../../src/platform/index.ts");
const { connect } = require("../../v2/cdp");
const { expect } = require("../../test/parity/differences");
const { withProfile } = require("../../server/chrome-profile");

const ROOT = process.env.SHOTS_ROOT || path.join(__dirname, "..", "..");
const NOW = 1795600000000;      // the fake data's clock and the page's (a fixed moment, so "2 min ago" is the same everywhere)
const BUNDLED = ["Inter", "JetBrains Mono", "Space Grotesk"];
const HEIGHT = { 390: 844, 768: 1024, 1280: 800, 1920: 1080 };
const MUX = JSON.stringify({ groups: [{ u: "t4", chats: ["t4"], active: "t4" }, { u: "t2", chats: ["t2"], active: "t2" }], focus: "t4", mode: "auto", tabs: {} });
// name: [route, localStorage, what to do after the load]
const PMUX = JSON.stringify({ groups: [{ u: "g1", chats: ["t6", "t2", "t23", "t4"], active: "t23" }], focus: "g1", mode: "auto", tabs: {} });
const TH = { "byx.v2.theme": process.env.SHOTS_THEME || "dark" };
const AMUX = JSON.stringify({ groups: [{ u: "g1", chats: ["t6", "t8", "t2", "t9"], active: "t6" }], focus: "g1", mode: "auto", tabs: {} });
const OPEN_DRAWER = "if (innerWidth < 900) document.querySelector('.app').classList.add('app--drawer');";
const SCREENS = {
  // the chat list redesign (BYX_FAKE_ACTIVITY=1 is set below): the drawer / sidebar, with the search chips open, a chat with only a monitor left, the tabs sheet
  chats: ["#/sessions/t6", { ...TH, "byx.v2.mux": AMUX }, "js:(async () => { " + OPEN_DRAWER + " await new Promise((r) => setTimeout(r, 400)); return true; })()"],
  "chats-search": ["#/sessions/t6", { ...TH, "byx.v2.mux": AMUX }, "js:(async () => { " + OPEN_DRAWER + " const sb = document.querySelector('.sb-search'); if (sb) sb.focus(); await new Promise((r) => setTimeout(r, 300)); const c = [...document.querySelectorAll('.sb-chip')].find((x) => x.textContent === 'Running'); if (c) c.click(); await new Promise((r) => setTimeout(r, 300)); return true; })()"],
  "chats-narrow": ["#/sessions/t6", { ...TH, "byx.v2.mux": AMUX }, "js:(async () => { document.querySelector('.app').style.setProperty('--sidebar-w', '200px'); await new Promise((r) => setTimeout(r, 400)); return true; })()"],
  "chats-mid": ["#/sessions/t6", { ...TH, "byx.v2.mux": AMUX }, "js:(async () => { document.querySelector('.app').style.setProperty('--sidebar-w', '264px'); await new Promise((r) => setTimeout(r, 400)); return true; })()"],
  "chats-fold": ["#/sessions/t6", { ...TH, "byx.v2.sidebar.chatGroupsClosed": JSON.stringify(["recent"]) }, "js:(async () => { " + OPEN_DRAWER + " await new Promise((r) => setTimeout(r, 400)); return true; })()"],
  "chats-head": ["#/sessions/t8", { ...TH, "byx.v2.mux": AMUX }, null],
  "chats-tabs": ["#/sessions/t6", { ...TH, "byx.v2.mux": AMUX }, "js:(() => { const b = document.querySelector('.ptab-all'); if (b) b.click(); return true; })()"],
  "chats-fleet": ["#/fleet", TH, null],
  sidebar: ["#/sessions/t1", {}, "drawer"],
  fleet: ["#/fleet", {}, null],
  "chat-needs": ["#/sessions/t2", {}, null],
  "chat-cards": ["#/sessions/t4", {}, null],
  settings: ["#/settings", {}, null],
  usage: ["#/settings/usage", {}, null],
  security: ["#/security", {}, null],
  "new-chat": ["#/new", {}, null],
  split: ["#/sessions/t4", { "byx.v2.mux": MUX }, null],
  "det-context": ["#/sessions/t4", { "byx.v2.theme": process.env.SHOTS_THEME || "dark" }, "js:(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); document.querySelector('.chd-more').click(); await w(300); const it = [...document.querySelectorAll('[role=menuitem]')].find((x) => /Details/.test(x.textContent)); if (it) it.click(); await w(600); const t = [...document.querySelectorAll('.panel-tabs .ptab, .panel [role=tab]')].find((x) => x.textContent.trim().startsWith('Context')); if (t) t.click(); await w(1200); return true; })()"],
  "det-files": ["#/sessions/t4", { "byx.v2.theme": process.env.SHOTS_THEME || "dark" }, "js:(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); document.querySelector('.chd-more').click(); await w(300); const it = [...document.querySelectorAll('[role=menuitem]')].find((x) => /Details/.test(x.textContent)); if (it) it.click(); await w(600); const t = [...document.querySelectorAll('.panel-tabs .ptab, .panel [role=tab]')].find((x) => x.textContent.trim().startsWith('Files')); if (t) t.click(); await w(1200); return true; })()"],
  "det-browser": ["#/sessions/t4", { "byx.v2.theme": process.env.SHOTS_THEME || "dark" }, "js:(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); document.querySelector('.chd-more').click(); await w(300); const it = [...document.querySelectorAll('[role=menuitem]')].find((x) => /Details/.test(x.textContent)); if (it) it.click(); await w(600); const t = [...document.querySelectorAll('.panel-tabs .ptab, .panel [role=tab]')].find((x) => x.textContent.trim().startsWith('Browser')); if (t) t.click(); await w(1200); return true; })()"],
  "det-terminals": ["#/sessions/t4", { "byx.v2.theme": process.env.SHOTS_THEME || "dark" }, "js:(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); document.querySelector('.chd-more').click(); await w(300); const it = [...document.querySelectorAll('[role=menuitem]')].find((x) => /Details/.test(x.textContent)); if (it) it.click(); await w(600); const t = [...document.querySelectorAll('.panel-tabs .ptab, .panel [role=tab]')].find((x) => x.textContent.trim().startsWith('Terminals')); if (t) t.click(); await w(1200); return true; })()"],
  "det-process": ["#/sessions/t4", { "byx.v2.theme": process.env.SHOTS_THEME || "dark" }, "js:(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); document.querySelector('.chd-more').click(); await w(300); const it = [...document.querySelectorAll('[role=menuitem]')].find((x) => /Details/.test(x.textContent)); if (it) it.click(); await w(600); const t = [...document.querySelectorAll('.panel-tabs .ptab, .panel [role=tab]')].find((x) => x.textContent.trim().startsWith('Process')); if (t) t.click(); await w(1200); return true; })()"],
  ptabs: ["#/sessions/t23", { "byx.v2.mux": PMUX, "byx.v2.theme": process.env.SHOTS_THEME || "dark" }, null],
  "ptabs-all": ["#/sessions/t23", { "byx.v2.mux": PMUX, "byx.v2.theme": process.env.SHOTS_THEME || "dark" }, "js:(() => { const b = document.querySelector('.ptab-all'); if (b) b.click(); return true; })()"],
  "ptabs-term": ["#/sessions/t23", { "byx.v2.mux": PMUX, "byx.v2.theme": process.env.SHOTS_THEME || "dark" }, "js:(() => { const b = [...document.querySelectorAll('.tchat [role=tab]')].find((x) => /Terminal/.test(x.textContent)); if (b) b.click(); return true; })()"],
};

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = require("net").createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

async function main() {
  const out = path.resolve(arg("out", path.join(ROOT, "local", "parity", process.platform)));
  const widths = String(arg("widths", "390,768,1280,1920")).split(",").map(Number);
  const only = arg("screens", "") ? arg("screens").split(",") : Object.keys(SCREENS);
  if (!fs.existsSync(path.join(ROOT, "public", "v2", "index.html"))) throw new Error("no built console: run npm run web:build first");
  const chrome = arg("chrome", process.env.BYX_PARITY_CHROME || PLAT.chromeCandidates().find((p) => fs.existsSync(p)));
  if (!chrome) throw new Error("no Chrome found: pass --chrome <path>");
  fs.mkdirSync(out, { recursive: true });

  // the fake server, with the fixed clock and a Chrome folder of its own (its live browser is never started here)
  const port = await free(), uid = typeof process.getuid === "function" ? "-" + process.getuid() : "";
  const fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { env: { ...process.env, BYX_FAKE_ACTIVITY: process.env.BYX_FAKE_ACTIVITY || "1", BYX_FAKE_NOW: String(NOW), BYX_CHROME_DIR: path.join(os.tmpdir(), "byx-parity-fake-chrome" + uid) }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("the fake server exited " + c))); });

  const origin = "http://127.0.0.1:" + port;
  const report = { os: process.platform, raster: expect("look.textRaster"), chrome: "", now: NOW, screens: {} };
  let bad = 0;
  // Two Chrome runs: the phone width with touch (no hover, a coarse pointer), the others with a mouse. Both are pinned with --blink-settings, since a headless
  // Chrome otherwise takes them from the machine (a Linux container has no mouse, so it said "no hover" and the sidebar drew its touch buttons).
  const profileBase = path.join(os.tmpdir(), "byx-parity-chrome" + uid);
  for (const group of [{ touch: true, widths: widths.filter((w) => w < 500) }, { touch: false, widths: widths.filter((w) => w >= 500) }]) {
  if (!group.widths.length) continue;
  await withProfile("shots", async (profile) => {
  // Chrome: a fixed profile folder (see the header), headless, text rendering made as plain as Chrome allows
  await PLAT.killProfileHolders(profile).catch(() => {});
  try { fs.unlinkSync(path.join(profile, "DevToolsActivePort")); } catch { /* none */ }
  const input = group.touch ? "primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2" : "primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4";
  const flags = ["--blink-settings=" + input, "--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-background-networking",
    "--disable-component-update", "--password-store=basic", "--use-mock-keychain", "--hide-scrollbars", "--mute-audio", "--force-device-scale-factor=1", "--force-color-profile=srgb", "--font-render-hinting=none",
    "--disable-lcd-text", "--disable-gpu", "--disable-features=Translate,MediaRouter,OptimizationHints", ...PLAT.chromeArgs(), ...String(process.env.BYX_PARITY_CHROME_ARGS || "").split(" ").filter(Boolean), "about:blank"].filter((f) => !String(process.env.BYX_PARITY_CHROME_DROP || "").split(" ").includes(f));
  const browser = cp.spawn(chrome, flags, { stdio: "ignore" });
  const portFile = path.join(profile, "DevToolsActivePort");
  let wsPath = null; for (let i = 0; i < 200 && !wsPath; i++) { await sleep(100); try { const l = fs.readFileSync(portFile, "utf8").split("\n"); if (l[1]) wsPath = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!wsPath) throw new Error("Chrome did not start (no DevToolsActivePort)");
  const cdp = await connect(wsPath, { timeoutMs: 30000 });
  const version = (await cdp.send("Browser.getVersion")).product; report.chrome = version;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  const errors = [];
  cdp.onAny((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Runtime.exceptionThrown") errors.push("exception: " + ((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text).slice(0, 200));
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push("console.error: " + m.params.args.map((a) => a.value || a.description || "").join(" ").slice(0, 200));
  });
  for (const d of ["Page", "Runtime", "DOM", "CSS"]) await S(d + ".enable");
  await S("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: process.env.SHOTS_SCHEME || "dark" }, { name: "prefers-reduced-motion", value: "reduce" }] });
  await S("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
  await S("Emulation.setLocaleOverride", { locale: "en-US" });
  // the page's clock stands still at NOW; no animation, no transition, no caret
  await S("Page.addScriptToEvaluateOnNewDocument", { source: "(() => { const N = " + NOW + ", D = Date; class F extends D { constructor(...a) { if (a.length) super(...a); else super(N); } static now() { return N; } } F.UTC = D.UTC; F.parse = D.parse; globalThis.Date = F;"
    + " document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }'; document.head.appendChild(s); }); })();" });

  const evaluate = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + expr.slice(0, 80)); return r.result.value; };
  const load = async (url) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await S("Page.navigate", { url }); await fired; };
  // the line metrics Chrome uses for each bundled font at the sizes the console uses: ascent and descent as laid out (a zero-height inline-block marks the baseline)
  if (!report.metrics) {
    await load(origin + "/v2/"); await evaluate("document.fonts.ready.then(() => true)"); await sleep(500);
    report.metrics = await evaluate("(() => { const out = {}; for (const fam of ['Inter', 'JetBrains Mono', 'Space Grotesk']) for (const px of [11, 11.5, 12, 12.5, 13, 13.5, 14, 15, 16, 18, 20, 22, 24]) { const d = document.createElement('div'); d.style.cssText = 'position:absolute;left:0;top:0;line-height:normal;white-space:nowrap;font-family:\"' + fam + '\";font-size:' + px + 'px'; const s = document.createElement('span'); s.textContent = 'Hxgy'; const m = document.createElement('span'); m.style.cssText = 'display:inline-block;width:1px;height:0'; d.append(s, m); document.body.appendChild(d); const a = s.getBoundingClientRect(), b = m.getBoundingClientRect(), dv = d.getBoundingClientRect(); out[fam + ' ' + px] = { ascent: Math.round((b.top - a.top) * 100) / 100, height: Math.round(a.height * 100) / 100, line: Math.round(dv.height * 100) / 100, width: Math.round(a.width * 100) / 100 }; d.remove(); } return out; })()");
  }
  for (const w of group.widths) {
    await S("Emulation.setDeviceMetricsOverride", { width: w, height: HEIGHT[w] || 900, deviceScaleFactor: 1, mobile: group.touch });
    if (group.touch) await S("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const media = await evaluate("({ hover: matchMedia('(hover: hover)').matches, fine: matchMedia('(pointer: fine)').matches })");
    if (media.hover === group.touch || media.fine === group.touch) throw new Error("Chrome did not take the pinned input type at " + w + " px: " + JSON.stringify(media));
    for (const name of only) {
      const [route, storage, after] = SCREENS[name];
      await load(origin + "/v2/"); await evaluate("localStorage.clear(); " + Object.entries(storage).map(([k, v]) => "localStorage.setItem(" + JSON.stringify(k) + ", " + JSON.stringify(v) + ");").join(" ") + " true");
      await load("about:blank"); errors.length = 0;
      await load(origin + "/v2/" + route);
      await evaluate("document.fonts.ready.then(() => true)");
      await sleep(1500);
      if (after && after.startsWith("js:")) await evaluate(after.slice(3));
      if (after === "drawer") await evaluate("(() => { if (matchMedia('(max-width: 760px)').matches || innerWidth < 760) document.querySelector('.app').classList.add('app--drawer'); return true; })()");
      await sleep(400);
      // fonts, two ways: the computed first family of every element with text of its own, and the font Chrome really drew each run of text with
      const computed = await evaluate("(() => { const B = " + JSON.stringify(BUNDLED) + ", bad = [], used = {}; for (const el of document.querySelectorAll('body *')) { if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue; const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') continue; const first = cs.fontFamily.split(',')[0].trim().replace(/^[\"']|[\"']$/g, ''); used[first] = (used[first] || 0) + 1; if (!B.includes(first)) bad.push({ el: el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ').join('.') : ''), family: cs.fontFamily, text: el.textContent.trim().slice(0, 40) }); } return { used, bad: bad.slice(0, 40), badCount: bad.length }; })()");
      // the layout, for comparing two OSes without pictures: every element with text of its own (its box and the box of its text), and every text run's rectangles
      const layout = await evaluate("(() => { const r = (b) => [Math.round(b.left * 100) / 100, Math.round(b.top * 100) / 100, Math.round(b.width * 100) / 100, Math.round(b.height * 100) / 100]; const out = []; for (const el of document.querySelectorAll('body *')) { const t = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()); if (!t.length) continue; const b = el.getBoundingClientRect(); if (!b.width || b.bottom < 0 || b.top > innerHeight || !el.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })) continue; const runs = []; for (const n of t) { const rg = document.createRange(); rg.selectNodeContents(n); runs.push(...[...rg.getClientRects()].map(r)); } out.push({ tag: el.tagName.toLowerCase(), cls: typeof el.className === 'string' ? el.className : '', text: t[0].textContent.trim().slice(0, 30), fs: getComputedStyle(el).fontSize, box: r(b), runs }); } for (const el of document.querySelectorAll('input, textarea, select')) { const b = el.getBoundingClientRect(); if (!b.width || !el.checkVisibility() || !(el.placeholder || el.value)) continue; out.push({ tag: el.tagName.toLowerCase(), cls: typeof el.className === 'string' ? el.className : '', text: (el.value || el.placeholder).slice(0, 30), fs: getComputedStyle(el).fontSize, box: r(b), runs: [r(b)] }); } return out; })()");
      const doc = await S("DOM.getDocument", { depth: -1 });
      const withText = []; (function walk(n) { if (n.nodeType === 1 && (n.children || []).some((c) => c.nodeType === 3 && c.nodeValue.trim())) withText.push({ id: n.nodeId, text: n.children.filter((c) => c.nodeType === 3).map((c) => c.nodeValue).join("").trim().slice(0, 40), tag: n.localName }); for (const c of n.children || []) walk(c); for (const c of n.shadowRoots || []) walk(c); })(doc.root);
      const drawn = {}, system = [];
      for (const n of withText.slice(0, 2500)) {
        let r; try { r = await S("CSS.getPlatformFontsForNode", { nodeId: n.id }); } catch { continue; }
        for (const f of r.fonts) { drawn[f.familyName] = (drawn[f.familyName] || 0) + f.glyphCount; if (!f.isCustomFont) system.push({ family: f.familyName, glyphs: f.glyphCount, tag: n.tag, text: n.text }); }
      }
      const shot = await S("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      const file = name + "-" + w + ".png"; fs.writeFileSync(path.join(out, file), Buffer.from(shot.data, "base64"));
      const overflow = await evaluate("document.documentElement.scrollWidth > innerWidth + 1");
      report.screens[name + "-" + w] = { file, route, fontsDrawn: drawn, systemFonts: system.slice(0, 40), systemFontRuns: system.length, computedFirstFamily: computed.used, computedNotBundled: computed.bad, computedNotBundledCount: computed.badCount, horizontalOverflow: overflow, errors: errors.slice(), layout };
      const problem = system.length || computed.badCount;
      if (problem) bad++;
      console.log((problem ? "FONT " : "ok   ") + file + "  drawn: " + Object.entries(drawn).map(([k, v]) => k + " " + v).join(", ") + (system.length ? "  SYSTEM: " + [...new Set(system.map((s) => s.family + " (" + s.text + ")"))].slice(0, 6).join("; ") : "") + (computed.badCount ? "  computed not bundled: " + computed.badCount : "") + (errors.length ? "  errors: " + errors.length : ""));
    }
  }
  cdp.close(); try { browser.kill(); } catch { /* gone */ }
  await PLAT.killProfileHolders(profile).catch(() => {});
  }, { base: profileBase });
  }
  fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 1) + "\n");
  console.log("chrome " + report.chrome + ", " + Object.keys(report.screens).length + " screenshots in " + out + (bad ? ", " + bad + " with a font that is not bundled" : ", every text run drawn with a bundled font"));
  try { fake.kill(); } catch { /* gone */ }
  return bad ? 1 : 0;
}

main().then((code) => process.exit(code), (e) => { console.error("parity shots: " + (e && e.stack || e)); process.exit(2); });
