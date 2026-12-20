// R1 (redesign): the design tokens of spec 5.1 to 5.5 and the accent engine's Green light value.
// Reads web/src/tokens.css as text (no browser): every text pair of spec 5.1 is 4.5:1 or more in both themes,
// the project colours are 3:1 on --bg1 and --bg3, and the type, spacing, radius, shadow and scrollbar rules exist.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");

const SRC = path.join(__dirname, "..", "web", "src");
const lib = (f) => import(pathToFileURL(path.join(SRC, "lib", f)).href);
const tokens = fs.readFileSync(path.join(SRC, "tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const block = (sel) => { const i = tokens.indexOf(sel); assert.ok(i >= 0, sel); const a = tokens.indexOf("{", i + sel.length - 1), b = tokens.indexOf("}", a); return tokens.slice(a + 1, b); };
const vars = (b) => Object.fromEntries([...b.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const DARK = vars(block(":root {")), LIGHT = vars(block(':root[data-theme="light"]')), SYS = vars(block(':root:not([data-theme="dark"])'));
const PAL = { dark: DARK, light: LIGHT };

const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const lum = (h) => { const n = parseInt(h.slice(1), 16); return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255); };
const cr = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const hex = (pal, n) => { const v = pal[n]; assert.match(v || "", /^#[0-9a-f]{6}$/i, n + " is a 6-digit hex: " + v); return v; };

test("tok: the Green preset has an explicit light value, and dark is the green as chosen", async () => {
  const A = await lib("accent.js");
  const pick = (t) => ({ acc: t.acc, accl: t.accl, run: t.run, accbg: t.accbg, onAcc: t.onAcc });
  assert.deepEqual(pick(A.tok("#2bd373", "light")), { acc: "#1b8046", accl: "#187440", run: "#187440", accbg: "#e3f8ea", onAcc: "#ffffff" });
  assert.deepEqual(pick(A.tok("#2BD373", "light")), pick(A.tok("#2bd373", "light")), "the case of a saved hex does not matter");
  assert.deepEqual(pick(A.tok("#2bd373", "dark")), { acc: "#2bd373", accl: "#2bd373", run: "#2bd373", accbg: "#173628", onAcc: "#0a0a0a" });
  assert.deepEqual(A.tok("#2bd373"), A.tok("#2bd373", "dark"), "dark is the default");
  assert.ok(A.tok("#2bd373", "light").contrast >= 4.5);
});

test("the light palette's accent defaults are the Green preset's light value, the dark ones the green itself", async () => {
  const A = await lib("accent.js"), l = A.tok("#2bd373", "light");
  for (const P of [LIGHT, SYS]) { assert.equal(P["--acc"], l.acc); assert.equal(P["--accl"], l.accl); assert.equal(P["--run"], l.run); assert.equal(P["--accbg"], l.accbg); assert.equal(P["--on-acc"], l.onAcc); }
  assert.equal(DARK["--acc"], "#2bd373"); assert.equal(DARK["--on-acc"], "#0a0a0a");
});

test("accent presets: the concept's six in its order, then Black (owner request), each readable with its text in both themes; anything else is Custom", async () => {
  const A = await lib("accent.js");
  assert.deepEqual(A.PRESETS.map((p) => p.name), ["Green", "Blue", "Violet", "Orange", "Teal", "Rose", "Black"]);
  assert.equal(A.PRESETS[0].hex, A.DEFAULT_ACCENT);
  for (const p of A.PRESETS) for (const th of ["dark", "light"]) {
    const t = A.tok(p.hex, th);
    assert.ok(cr(t.onAcc, t.acc) >= 4.5, p.name + " " + th + " text on the accent " + cr(t.onAcc, t.acc).toFixed(2));
    assert.equal(A.presetName(p.hex), p.name);
  }
  for (const h of ["#0f7a70", "#6f5cf5", "#123456", "nonsense", null]) assert.equal(A.presetName(h), "Custom", String(h));
  assert.equal(A.presetName("#2BD373"), "Green");
});

test("theme: the browser chrome colour is --bg1 of each palette (the bars at the top, so an iPhone's notch area is one colour)", async () => {
  const T = await lib("theme.js");
  assert.equal(T.CHROME.light, "#fbfaf7"); assert.equal(T.CHROME.light, LIGHT["--bg1"]); assert.equal(T.CHROME.dark, DARK["--bg1"]);
});

test("spec 5.1: the new and changed token values", () => {
  const want = {
    dark: { "--bg0": "#0c0d10", "--line": "#262932", "--tx2": "#a6a9b5", "--tx3": "#8a8e9c", "--accbg": "#16301f", "--warnbg": "#382b12", "--errbg": "#3a1c1c", "--info": "#8ea6ff", "--infobg": "#1c2440", "--shadow": "rgba(0, 0, 0, .55)" },
    light: { "--bg0": "#f4f3ef", "--tx3": "#64625c", "--acc": "#1b8046", "--on-acc": "#ffffff", "--accl": "#187440", "--live": "#187440", "--warn": "#8f5b00", "--warnbg": "#fcefd4", "--err": "#b83838", "--errbg": "#fbe4e4", "--info": "#3a5bd0", "--infobg": "#e7ecfc", "--rest": "#64625c", "--shadow": "rgba(20, 18, 14, .16)" },
  };
  for (const [th, w] of Object.entries(want)) for (const [k, v] of Object.entries(w)) assert.equal(PAL[th][k], v, th + " " + k);
  for (const P of [DARK, LIGHT, SYS]) { assert.equal(P["--term-g"], "#3ddc97"); assert.equal(P["--term-y"], "#f5b94a"); assert.equal(P["--term-m"], "#8a8e9c"); assert.equal(P["--term-bg"], "#121317"); }
  assert.deepEqual(LIGHT, SYS, "the system-light fallback is the light palette");
  assert.equal(DARK["--sh-pop"], "0 14px 40px var(--shadow)"); assert.equal(DARK["--sh-sheet"], "0 20px 60px var(--shadow)");
});

test("spec 5.1: every text pair is 4.5:1 or more in both themes", () => {
  const pairs = [];
  for (const fg of ["--tx", "--tx2", "--tx3"]) for (const bg of ["--bg0", "--bg1", "--bg2", "--bg3"]) pairs.push([fg, bg]);
  for (const bg of ["--bg0", "--bg1", "--bg2"]) pairs.push(["--accl", bg]);
  pairs.push(["--live", "--accbg"], ["--warn", "--warnbg"], ["--err", "--errbg"], ["--info", "--infobg"], ["--on-acc", "--acc"]);
  const low = [];
  for (const [th, P] of Object.entries(PAL)) for (const [fg, bg] of pairs) { const c = cr(hex(P, fg), hex(P, bg)); if (c < 4.5) low.push(th + " " + fg + " on " + bg + " " + c.toFixed(2)); }
  assert.deepEqual(low, []);
});

test("spec 5.1: on the runtime accent wash too (lib/accent.js), running text stays 4.5:1", async () => {
  const A = await lib("accent.js");
  for (const th of ["dark", "light"]) { const t = A.tok("#2bd373", th); assert.ok(cr(hex(PAL[th], "--live"), t.accbg) >= 4.5, th); for (const bg of ["--bg0", "--bg1", "--bg2"]) assert.ok(cr(t.accl, hex(PAL[th], bg)) >= 4.5, th + " accl on " + bg); }
});

test("spec 5.2: the eight project colours are 3:1 or more on --bg1 and --bg3 in their theme, and none is a status colour", () => {
  const low = [];
  for (const [th, P] of Object.entries(PAL)) {
    const status = new Set(["--live", "--rest", "--warn", "--err", "--info", "--acc"].map((n) => P[n].toLowerCase()));
    for (let i = 1; i <= 8; i++) {
      const c = hex(P, "--pc" + i);
      for (const bg of ["--bg1", "--bg3"]) if (cr(c, hex(P, bg)) < 3) low.push(th + " --pc" + i + " on " + bg + " " + cr(c, P[bg]).toFixed(2));
      assert.ok(!status.has(c.toLowerCase()), th + " --pc" + i + " is a status colour");
    }
  }
  assert.deepEqual(low, []);
});

test("spec 5.3 and 5.4: the type, spacing and radius tokens", () => {
  const want = { "--t-cap": "600 11px/1.3 var(--font)", "--t-cap-ls": ".07em", "--t-meta": "11.5px/1.4 var(--font)", "--t-small": "12.5px/1.5 var(--font)", "--t-row": "13px/1.45 var(--font)", "--t-nav": "500 13.5px/1.4 var(--font)",
    "--t-body": "14px/1.5 var(--font)", "--t-h": "600 15px/1.3 var(--font)", "--t-title": "600 16px/1.2 var(--font)", "--t-metric": "600 21px/1.15 var(--font)", "--t-brand": "700 22px/1 var(--brand)", "--t-brand-ls": "-.027em",
    "--t-hero": "700 26px/1.2 var(--brand)", "--t-mono": "12px/1.6 var(--mono)", "--t-mono-raw": "12.5px/1.6 var(--mono)",
    "--r-xs": "4px", "--r-s": "8px", "--r-m": "12px", "--r-l": "14px", "--r-pill": "999px" };
  for (const [k, v] of Object.entries(want)) assert.equal(DARK[k], v, k);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => DARK["--s" + i]), ["2px", "4px", "6px", "8px", "10px", "12px", "14px", "16px", "20px", "24px"]);
  assert.match(DARK["--brand"], /^"Space Grotesk"/);
});

test("spec 5.5 and the focus ring: one thin token-coloured scrollbar and the accent focus ring live in tokens.css (and nowhere else sets them globally)", () => {
  assert.match(tokens, /\*\s*\{\s*scrollbar-width:\s*thin;\s*scrollbar-color:\s*var\(--line2\) transparent;\s*\}/);
  assert.match(tokens, /::-webkit-scrollbar\s*\{\s*width:\s*8px;\s*height:\s*8px;/);
  assert.match(tokens, /::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*var\(--line2\);[^}]*border:\s*2px solid transparent;[^}]*background-clip:\s*padding-box/);
  assert.match(tokens, /::-webkit-scrollbar-thumb:hover\s*\{[^}]*var\(--tx3\)/);
  assert.match(tokens, /::-webkit-scrollbar-button\s*\{\s*display:\s*none/);
  assert.match(tokens, /(^|\n):focus-visible\s*\{\s*outline:\s*2px solid var\(--accl\);/);
  for (const f of fs.readdirSync(SRC).filter((f) => f.endsWith(".css") && f !== "tokens.css")) {
    const css = fs.readFileSync(path.join(SRC, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(css, /(^|\n)\*\s*\{[^}]*scrollbar-color/, f + " sets the global scrollbar");
    assert.doesNotMatch(css, /(^|\n):focus-visible\s*\{/, f + " sets the global focus ring");
  }
});

test("main.js loads tokens.css before every other stylesheet", () => {
  const main = fs.readFileSync(path.join(SRC, "main.js"), "utf8"), css = [...main.matchAll(/import "\.\/([a-z-]+\.css)"/g)].map((m) => m[1]);
  assert.equal(css[0], "tokens.css");
});
