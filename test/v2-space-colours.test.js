// A space's colour on the sidebar (web/src/sidebar.css, .ph--space[data-colour]): the saved colour is drawn as it is on a dark sidebar, and mixed with the text colour on a light one
// so the icon stays readable. The named colours were made for dark (Yellow is 1.6:1 on the light sidebar), so this fails if any of the nine is under 3:1 there, at rest or on the hovered row.
// test/v2-space-colours-browser.test.js measures the same in a real browser.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");

const SRC = path.join(__dirname, "..", "web", "src");
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const sidebar = strip(fs.readFileSync(path.join(SRC, "sidebar.css"), "utf8")), tokens = strip(fs.readFileSync(path.join(SRC, "tokens.css"), "utf8"));
const rgb = (hex) => [...Buffer.from(hex.slice(1), "hex")];
const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const mix = (a, b, pa) => a.map((v, i) => v * pa + b[i] * (1 - pa));      // color-mix(in srgb, a pa%, b)

// the token block that starts at selector (to its closing brace)
function tokenBlock(sel) { const i = tokens.indexOf(sel); assert.ok(i >= 0, sel); const a = tokens.indexOf("{", i); return tokens.slice(a + 1, tokens.indexOf("}", a)); }
const tok = (block, name) => { const m = block.match(new RegExp(name + "\\s*:\\s*(#[0-9a-fA-F]{6})")); assert.ok(m, name); return rgb(m[1]); };
const THEMES = {
  dark: tokenBlock(":root {"),
  light: tokenBlock(':root[data-theme="light"]'),
  system: tokenBlock(':root:not([data-theme="dark"]):not([data-theme="light"])'),
};
const named = async () => (await import(pathToFileURL(path.join(SRC, "lib", "sidebarPrefs.js")).href)).PROJECT_COLORS;

// the percentage of the saved colour in each light rule
function lightMix(selector) {
  const i = sidebar.indexOf(selector); assert.ok(i >= 0, "a rule for " + selector);
  const m = sidebar.slice(i).match(/color:\s*color-mix\(in srgb,\s*var\(--sp\)\s+(\d+)%,\s*var\(--tx\)\)/); assert.ok(m, "the light rule mixes --sp with --tx: " + selector);
  return Number(m[1]) / 100;
}

test("the sidebar's own backgrounds: a row rests on --bg1 and its hover is --bg2 (this test measures against those)", () => {
  assert.match(sidebar, /\.sidebar \{ background: var\(--bg1\)/);
  assert.match(sidebar, /\.ph-name:hover \{ background: var\(--bg2\)/);
});

test("light theme: all nine named space colours are 3:1 or more on the sidebar, at rest and on the hovered row, in the explicit and the system light form", async () => {
  const colours = await named(); assert.equal(colours.length, 9);
  const forms = [["light", ':root[data-theme="light"] .ph--space[data-colour] .ph-name svg'], ["system", ':root:not([data-theme="dark"]):not([data-theme="light"]) .ph--space[data-colour] .ph-name svg']];
  for (const [theme, selector] of forms) {
    const p = lightMix(selector), bg = { rest: tok(THEMES[theme], "--bg1"), hover: tok(THEMES[theme], "--bg2") }, tx = tok(THEMES[theme], "--tx");
    for (const c of colours) {
      const ink = mix(rgb(c.hex), tx, p);
      for (const [state, back] of Object.entries(bg)) assert.ok(ratio(ink, back) >= 3, theme + " " + c.name + " " + state + ": " + ratio(ink, back).toFixed(2) + ":1");
    }
  }
});

test("the test would notice: the raw named colours are under 3:1 on the light sidebar (why the mix exists)", async () => {
  const bg = tok(THEMES.light, "--bg1"), low = (await named()).filter((c) => ratio(rgb(c.hex), bg) < 3).map((c) => c.name);
  assert.ok(low.includes("Yellow") && low.includes("Teal") && low.includes("Green"), "raw: " + low);
});

test("dark theme: the saved colour is drawn as it is (the rule sets --sp as the icon colour, and nothing darkens it), 3:1 or more at rest and hovered", async () => {
  assert.match(sidebar, /\.ph--space\[data-colour\] \.ph-name svg \{ color: var\(--sp\); \}/);
  const bg = [tok(THEMES.dark, "--bg1"), tok(THEMES.dark, "--bg2")];
  for (const c of await named()) for (const b of bg) assert.ok(ratio(rgb(c.hex), b) >= 3, "dark " + c.name);
});
