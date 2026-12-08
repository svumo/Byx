#!/usr/bin/env node
"use strict";
// The README pictures from the demo data (BYX_FAKE_DEMO=1 on test/fixtures/v2-term/fake-server.js: three made-up projects, no usage or limit bars, placeholder names only).
// Same recipe as scripts/parity/shots.js: a fixed clock (BYX_FAKE_NOW), headless Chrome with its own fixed profile folder (chrome-profile.js withProfile), the dark theme, hinting and
// LCD text off, the phone width with touch pinned, and a font report (which font every piece of text was really drawn with: only the bundled ones are allowed).
//
//   node scripts/shots/readme.js [--chrome <path to chrome>] [--out <folder for the pictures, default docs/images>]
//
// Needs the built console (npm run web:build). Writes <out>/fleet.png (1280 wide) and <out>/phone.png (390x844, touch, a permission card open), and a render of the three-pane
// split to .scratch/readme-split.png (not committed: the reference for the real Byx Desktop window shot, see CONTRIBUTING.md "Remaking the screenshots").
// Prints every path it wrote. Exit code: 0; 1 when any text was drawn with a font that is not bundled; 2 on a Chrome or DevTools error.
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const PLAT = require("../../src/platform/index.ts");
const { connect } = require("../../v2/cdp");
const { withProfile } = require("../../server/chrome-profile");

const ROOT = path.join(__dirname, "..", "..");
const NOW = 1795600000000;      // the fake data's clock and the page's (a fixed moment, so "2 min ago" is the same on every run)
const BUNDLED = ["Inter", "JetBrains Mono", "Space Grotesk"];
const split = (ids) => JSON.stringify({ groups: ids.map((u) => ({ u, chats: [u], active: u })), focus: ids[0], mode: "auto", tabs: {} });
// name: [file (relative to the out folder, or null for .scratch), width, height, touch, route, localStorage]
const SHOTS = [
  ["fleet", "fleet.png", 1280, 800, false, "#/fleet", {}],
  ["phone", "phone.png", 390, 844, true, "#/sessions/t2", {}],
  ["split", null, 1600, 900, false, "#/sessions/t1", { "byx.v2.mux": split(["t1", "t2", "t3"]) }],
];

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = require("net").createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

async function main() {
  const out = path.resolve(arg("out", path.join(ROOT, "docs", "images")));
  if (!fs.existsSync(path.join(ROOT, "public", "v2", "index.html"))) throw new Error("no built console: run npm run web:build first");
  const chrome = arg("chrome", process.env.BYX_PARITY_CHROME || PLAT.chromeCandidates().find((p) => fs.existsSync(p)));
  if (!chrome) throw new Error("no Chrome found: pass --chrome <path>");
  fs.mkdirSync(out, { recursive: true }); fs.mkdirSync(path.join(ROOT, ".scratch"), { recursive: true });

  const port = await free(), uid = typeof process.getuid === "function" ? "-" + process.getuid() : "";
  const fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { env: { ...process.env, BYX_FAKE_DEMO: "1", BYX_FAKE_NOW: String(NOW), BYX_CHROME_DIR: path.join(os.tmpdir(), "byx-readme-fake-chrome" + uid) }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("the fake server exited " + c))); });
  const origin = "http://127.0.0.1:" + port, wrote = [];
  let bad = 0;
  try {
    // two Chrome runs, as in parity/shots.js: the phone with touch (no hover, a coarse pointer), the others with a mouse, both pinned with --blink-settings
    for (const touch of [true, false]) {
      const jobs = SHOTS.filter((s) => s[4] === touch);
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
          for (const d of ["Page", "Runtime", "DOM", "CSS"]) await S(d + ".enable");
          await S("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }, { name: "prefers-reduced-motion", value: "reduce" }] });
          await S("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
          await S("Emulation.setLocaleOverride", { locale: "en-US" });
          // the page's clock stands still at NOW; no animation, no transition, no caret
          await S("Page.addScriptToEvaluateOnNewDocument", { source: "(() => { const N = " + NOW + ", D = Date; class F extends D { constructor(...a) { if (a.length) super(...a); else super(N); } static now() { return N; } } F.UTC = D.UTC; F.parse = D.parse; globalThis.Date = F;"
            + " document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }'; document.head.appendChild(s); }); })();" });
          const evaluate = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + expr.slice(0, 80)); return r.result.value; };
          const load = async (url) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await S("Page.navigate", { url }); await fired; };
          for (const [name, file, w, h, , route, storage] of jobs) {
            await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: touch });
            if (touch) await S("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
            const media = await evaluate("({ hover: matchMedia('(hover: hover)').matches, fine: matchMedia('(pointer: fine)').matches })");
            if (media.hover === touch || media.fine === touch) throw new Error("Chrome did not take the pinned input type at " + w + " px: " + JSON.stringify(media));
            await load(origin + "/v2/"); await evaluate("localStorage.clear(); " + Object.entries(storage).map(([k, v]) => "localStorage.setItem(" + JSON.stringify(k) + ", " + JSON.stringify(v) + ");").join(" ") + " true");
            await load("about:blank"); errors.length = 0;
            await load(origin + "/v2/" + route);
            await evaluate("document.fonts.ready.then(() => true)");
            await sleep(2500);      // the chat opens, the transcript arrives, the Terminal tab (if shown) plays its screen
            // fonts, two ways: the computed first family of every element with text of its own, and the font Chrome really drew each run of text with
            const computed = await evaluate("(() => { const B = " + JSON.stringify(BUNDLED) + ", bad = []; for (const el of document.querySelectorAll('body *')) { if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue; const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') continue; const first = cs.fontFamily.split(',')[0].trim().replace(/^[\"']|[\"']$/g, ''); if (!B.includes(first)) bad.push(el.tagName.toLowerCase() + ': ' + first + ' (' + el.textContent.trim().slice(0, 30) + ')'); } return bad; })()");
            const doc = await S("DOM.getDocument", { depth: -1 });
            const withText = []; (function walk(n) { if (n.nodeType === 1 && (n.children || []).some((c) => c.nodeType === 3 && c.nodeValue.trim())) withText.push({ id: n.nodeId, text: n.children.filter((c) => c.nodeType === 3).map((c) => c.nodeValue).join("").trim().slice(0, 40) }); for (const c of n.children || []) walk(c); for (const c of n.shadowRoots || []) walk(c); })(doc.root);
            const drawn = {}, system = [];
            for (const n of withText.slice(0, 2500)) {
              let r; try { r = await S("CSS.getPlatformFontsForNode", { nodeId: n.id }); } catch { continue; }
              for (const f of r.fonts) { drawn[f.familyName] = (drawn[f.familyName] || 0) + f.glyphCount; if (!f.isCustomFont) system.push(f.familyName + " (" + n.text + ")"); }
            }
            const shot = await S("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
            const target = file ? path.join(out, file) : path.join(ROOT, ".scratch", "readme-" + name + ".png");
            fs.writeFileSync(target, Buffer.from(shot.data, "base64")); wrote.push(target);
            const problem = system.length || computed.length; if (problem) bad++;
            console.log((problem ? "FONT " : "ok   ") + path.relative(ROOT, target) + "  drawn: " + Object.entries(drawn).map(([k, v]) => k + " " + v).join(", ") + (system.length ? "  SYSTEM: " + [...new Set(system)].slice(0, 6).join("; ") : "") + (computed.length ? "  not bundled: " + computed.slice(0, 4).join("; ") : "") + (errors.length ? "  errors: " + errors.join(" | ") : ""));
          }
          cdp.close();
        } finally { try { browser.kill(); } catch { /* gone */ } await PLAT.killProfileHolders(profile).catch(() => {}); }
      }, { base: path.join(os.tmpdir(), "byx-readme-chrome" + uid) });
    }
  } finally { try { fake.kill(); } catch { /* gone */ } }
  console.log("wrote " + wrote.map((f) => path.relative(ROOT, f)).join(", ") + (bad ? "; " + bad + " with a font that is not bundled" : "; every text run drawn with a bundled font"));
  return bad ? 1 : 0;
}

main().then((code) => process.exit(code), (e) => { console.error("readme shots: " + (e && e.stack || e)); process.exit(2); });
