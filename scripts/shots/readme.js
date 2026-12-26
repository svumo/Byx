#!/usr/bin/env node
"use strict";
// The README pictures from the demo data (BYX_FAKE_DEMO=1 on test/fixtures/v2-term/fake-server.js: four made-up projects, no usage or limit bars, placeholder names only).
// Same recipe as scripts/parity/shots.js: a fixed clock (BYX_FAKE_NOW), headless Chrome with its own fixed profile folder (chrome-profile.js withProfile), the dark theme, hinting and
// LCD text off, the phone width with touch pinned, and a font report (which font every piece of text was really drawn with: only the bundled ones are allowed).
//
//   node scripts/shots/readme.js [--chrome <path to chrome>] [--out <folder for the pictures, default docs/images>] [--only hero,fleet]
//
// Needs the built console (npm run web:build). Writes one PNG per entry of SHOTS below, at 2 device pixels per CSS pixel, with rounded corners and a border (finish.js).
// Prints every path it wrote. Exit code: 0; 1 when any text was drawn with a font that is not bundled; 2 on a Chrome or DevTools error.
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const PLAT = require("../../src/platform/index.ts");
const { connect } = require("../../v2/cdp");
const { withProfile } = require("../../server/chrome-profile");
const { finish } = require("./finish.js");

const ROOT = path.join(__dirname, "..", "..");
const SCALE = 2;      // device pixels per CSS pixel (3 is no sharper). GitHub shows a picture 838 px wide, so a page is taken 920 px wide (a split 1100 or more): a wider window only makes the text smaller
const NOW = 1795600000000;      // the fake data's clock and the page's (a fixed moment, so "2 min ago" is the same on every run)
const BUNDLED = ["Inter", "JetBrains Mono", "Space Grotesk"];
// Windows side by side. ids: a chat each, or [chats of its tabs, the first one shown]. tree: how they are laid out, by first chat (web/src/lib/mux.js).
const mux = (ids, tree = null) => ({ "byx.v2.mux": JSON.stringify({ groups: ids.map((x) => [].concat(x)).map((chats) => ({ u: chats[0], chats, active: chats[0] })), focus: [].concat(ids[0])[0], tree, tabs: {} }) });
const row = (k, s) => ({ d: "r", k, s }), column = (k, s) => ({ d: "c", k, s });
/** A press on the nth visible element that matches and says exactly this text (or, with part, has it in it). */
const press = (sel, text, { nth = 0, part = false } = {}) => "(() => { const e = [...document.querySelectorAll(" + JSON.stringify(sel) + ")].filter((x) => x.offsetParent !== null && (" + part + " ? x.textContent.includes(" + JSON.stringify(text) + ") : x.textContent.trim() === " + JSON.stringify(text) + "))[" + nth + "]; if (!e) throw new Error('nothing to press'); e.click(); return true; })()";
const terminal = (nth) => press("button", "Terminal", { nth });      // the Terminal side of the nth window
const noSidebar = "(() => { const e = [...document.querySelectorAll('button')].find((b) => b.offsetParent !== null && /sidebar/i.test(b.getAttribute('aria-label') || b.title || '')); if (!e) throw new Error('no sidebar button'); e.click(); return true; })()";      // the list of chats away: the windows get the room, and the text stays large at the width GitHub shows
const type = (sel, text) => "(() => { const e = document.querySelector(" + JSON.stringify(sel) + "); e.value = " + JSON.stringify(text) + "; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()";
// Each picture: name (the file in the out folder), size in CSS pixels (drawn at 2 device pixels each), the page, the browser's saved state, what is pressed before the picture,
// and pages: several pages side by side in one file.
const SHOTS = [
  { name: "hero", w: 1280, h: 800, route: "#/sessions/t1", store: mux([["t1", "t7"], ["t6", "t9"]]), act: [terminal(1)] },
  { name: "chat-terminal", w: 1100, h: 720, route: "#/sessions/t2", store: mux(["t2", "t1"]), act: [terminal(1), noSidebar] },
  { name: "split-four", w: 1100, h: 860, route: "#/sessions/t1", store: mux(["t1", "t4", "t3", "t6"], row([column(["t1", "t4"], [1, 1]), column(["t3", "t6"], [1, 1])], [1, 1])), act: [terminal(3), terminal(1), noSidebar] },
  { name: "fleet", w: 920, h: 800, route: "#/fleet", store: { "byx.v2.fleet.view": "agents" } },
  { name: "workflow-builder", w: 920, h: 1000, route: "#/flows/edit/d2" },
  { name: "workflow-run", w: 920, h: 880, route: "#/flows/run/r1" },
  { name: "library-setup", w: 920, h: 800, route: "#/library/map" },
  { name: "library-mcp", w: 920, h: 446, route: "#/library", act: [press("[role=tab]", "MCP servers", { part: true })] },
  { name: "library-memory", w: 920, h: 660, route: "#/memory" },
  { name: "accounts", w: 920, h: 700, route: "#/settings/accounts" },
  { name: "new-chat", w: 920, h: 800, route: "#/new", store: { "byx.v2.project": "/home/you/projects/tidepool" }, act: [type(".newchat textarea", "Show the wind speed next to the temperature, in the unit the person picked."), press(".newchat button", "personal")] },
  { name: "phones", w: 390, h: 844, touch: true, pages: [{ route: "#/sessions/t2" }, { route: "#/fleet", store: { "byx.v2.fleet.view": "agents" } }] },
];

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const signs = (s) => (s.match(/[^\p{L}\p{N}\p{M}\s\x20-\x7e]/gu) || []).length;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = require("net").createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

async function main() {
  const out = path.resolve(arg("out", path.join(ROOT, "docs", "images")));
  if (!fs.existsSync(path.join(ROOT, "public", "v2", "index.html"))) throw new Error("no built console: run npm run web:build first");
  const chrome = arg("chrome", process.env.BYX_PARITY_CHROME || PLAT.chromeCandidates().find((p) => fs.existsSync(p)));
  if (!chrome) throw new Error("no Chrome found: pass --chrome <path>");
  fs.mkdirSync(out, { recursive: true });

  const only = arg("only", "").split(",").filter(Boolean);
  const port = await free(), uid = typeof process.getuid === "function" ? "-" + process.getuid() : "";
  const fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { env: { ...process.env, BYX_FAKE_DEMO: "1", BYX_FAKE_NOW: String(NOW), BYX_CHROME_DIR: path.join(os.tmpdir(), "byx-readme-fake-chrome" + uid) }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("the fake server exited " + c))); });
  const origin = "http://127.0.0.1:" + port, wrote = [];
  let bad = 0;
  try {
    // two Chrome runs, as in parity/shots.js: the phone with touch (no hover, a coarse pointer), the others with a mouse, both pinned with --blink-settings
    for (const touch of [true, false]) {
      const jobs = SHOTS.filter((s) => !!s.touch === touch && (!only.length || only.includes(s.name))); if (!jobs.length) continue;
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
          for (const { name, w, h, pages, ...page } of jobs) {
            const shots = [], computed = [], drawn = {}, system = [], fallback = new Set();      // fallback: only signs (▾, box lines, ●) the bundled fonts do not have, as on a real machine
            errors.length = 0;
            await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: SCALE, mobile: touch });
            if (touch) await S("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
            const media = await evaluate("({ hover: matchMedia('(hover: hover)').matches, fine: matchMedia('(pointer: fine)').matches })");
            if (media.hover === touch || media.fine === touch) throw new Error("Chrome did not take the pinned input type at " + w + " px: " + JSON.stringify(media));
            for (const { route, store: storage = {}, act = [] } of pages || [page]) {
              await load(origin + "/v2/"); await evaluate("localStorage.clear(); " + Object.entries(storage).map(([k, v]) => "localStorage.setItem(" + JSON.stringify(k) + ", " + JSON.stringify(v) + ");").join(" ") + " true");
              await load("about:blank");
              await load(origin + "/v2/" + route);
              await evaluate("document.fonts.ready.then(() => true)");
              await sleep(2500);      // the chat opens, the transcript arrives, the Terminal tab (if shown) plays its screen
              for (const x of act) { await evaluate(x); await sleep(600); }
              // fonts, two ways: the computed first family of every element with text of its own, and the font Chrome really drew each run of text with
              computed.push(...await evaluate("(() => { const B = " + JSON.stringify(BUNDLED) + ", bad = []; for (const el of document.querySelectorAll('body *')) { if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue; const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') continue; const first = cs.fontFamily.split(',')[0].trim().replace(/^[\"']|[\"']$/g, ''); if (!B.includes(first)) bad.push(el.tagName.toLowerCase() + ': ' + first + ' (' + el.textContent.trim().slice(0, 30) + ')'); } return bad; })()"));
              const doc = await S("DOM.getDocument", { depth: -1 });
              const words = (n) => (n.nodeType === 3 ? n.nodeValue : (n.children || []).map(words).join(""));      // all the text in it: Chrome counts the glyphs of everything inside
              const withText = []; (function walk(n) { if (n.nodeType === 1 && (n.children || []).some((c) => c.nodeType === 3 && c.nodeValue.trim())) withText.push({ id: n.nodeId, text: words(n).trim() }); for (const c of n.children || []) walk(c); for (const c of n.shadowRoots || []) walk(c); })(doc.root);
              for (const n of withText.slice(0, 2500)) {
                let r; try { r = await S("CSS.getPlatformFontsForNode", { nodeId: n.id }); } catch { continue; }
                for (const f of r.fonts) { drawn[f.familyName] = (drawn[f.familyName] || 0) + f.glyphCount; if (f.isCustomFont) continue; if (f.glyphCount <= signs(n.text)) fallback.add(f.familyName); else system.push(f.familyName + " (" + n.text.slice(0, 40) + ")"); }
              }
              const shot = await S("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); shots.push(Buffer.from(shot.data, "base64"));
            }
            const target = path.join(out, name + ".png"), done = finish(shots, { scale: SCALE, radius: touch ? 24 : 10 });
            fs.writeFileSync(target, done.png); wrote.push(target);
            const problem = system.length || computed.length; if (problem) bad++;
            console.log((problem ? "FONT " : "ok   ") + path.relative(ROOT, target) + "  " + done.width + "x" + done.height + " " + Math.round(done.png.length / 1024) + " KB  drawn: " + Object.entries(drawn).map(([k, v]) => k + " " + v).join(", ") + (fallback.size ? "  signs from: " + [...fallback].join(", ") : "") + (system.length ? "  SYSTEM: " + [...new Set(system)].slice(0, 6).join("; ") : "") + (computed.length ? "  not bundled: " + computed.slice(0, 4).join("; ") : "") + (errors.length ? "  errors: " + errors.join(" | ") : ""));
          }
          cdp.close();
        } finally { try { browser.kill(); } catch { /* gone */ } await PLAT.killProfileHolders(profile).catch(() => {}); }
      }, { base: path.join(os.tmpdir(), "byx-readme-chrome" + uid) });
    }
  } finally { try { fake.kill(); } catch { /* gone */ } }
  console.log("wrote " + wrote.map((f) => path.relative(ROOT, f)).join(", ") + (bad ? "; " + bad + " with a font that is not bundled" : "; every word drawn with a bundled font"));
  return bad ? 1 : 0;
}

main().then((code) => process.exit(code), (e) => { console.error("readme shots: " + (e && e.stack || e)); process.exit(2); });
