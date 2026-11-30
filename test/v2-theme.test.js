// Light / dark / system theme: the pure module (web/src/lib/theme.js), the accent tints per theme (lib/accent.js),
// and two guards on the stylesheets: no raw colours outside tokens.css, and the light palette covers every colour the dark one defines.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");

const SRC = path.join(__dirname, "..", "web", "src");
const lib = (f) => import(pathToFileURL(path.join(SRC, "lib", f)).href);
const store = (init = {}) => { const m = { ...init }; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, m }; };

test("normalize: only dark, light or system; anything else is dark", async () => {
  const T = await lib("theme.js");
  assert.deepEqual(T.THEMES, ["dark", "light", "system"]);
  for (const v of ["dark", "light", "system"]) assert.equal(T.normalize(v), v);
  for (const v of [undefined, null, "", "Light", "blue", 3, {}, ["light"]]) assert.equal(T.normalize(v), "dark", String(v));
});

test("resolve: system follows the OS, an explicit choice never does", async () => {
  const T = await lib("theme.js");
  assert.equal(T.resolve("dark", false), "dark"); assert.equal(T.resolve("light", true), "light");
  assert.equal(T.resolve("system", true), "dark"); assert.equal(T.resolve("system", false), "light");
  assert.equal(T.resolve("nonsense", false), "dark");
});

test("load and save: kept in localStorage for the first paint, a broken or missing store is just dark", async () => {
  const T = await lib("theme.js");
  const s = store(); assert.equal(T.load(s), "dark"); T.save(s, "light"); assert.equal(s.m["byx.v2.theme"], "light"); assert.equal(T.load(s), "light");
  T.save(s, "junk"); assert.equal(s.m["byx.v2.theme"], "dark", "a bad value is never stored");
  const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.equal(T.load(broken), "dark"); T.save(broken, "light");
  assert.equal(T.load(store({ "byx.v2.theme": "purple" })), "dark");
});

test("apply: sets data-theme to the resolved theme and the browser chrome colour to match", async () => {
  const T = await lib("theme.js");
  const root = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } }, meta = { content: "" };
  assert.equal(T.apply(root, "light", false, meta), "light"); assert.equal(root.attrs["data-theme"], "light"); assert.equal(meta.content, T.CHROME.light);
  assert.equal(T.apply(root, "system", true, meta), "dark"); assert.equal(root.attrs["data-theme"], "dark"); assert.equal(meta.content, T.CHROME.dark);
  assert.equal(T.apply(root, "system", false, null), "light", "no meta tag is fine");
  assert.match(T.CHROME.dark, /^#[0-9a-f]{6}$/); assert.match(T.CHROME.light, /^#[0-9a-f]{6}$/);
});

test("accent tints follow the theme: dark tints are deep, light tints are pale, and white text on the accent stays readable in both", async () => {
  const A = await lib("accent.js");
  const dark = A.tok("#6f5cf5"), same = A.tok("#6f5cf5", "dark"), light = A.tok("#6f5cf5", "light");
  assert.deepEqual(dark, same, "dark is the default");
  assert.notEqual(light.acc, dark.acc, "light uses a calmer version of the accent");
  const sat = (hex) => { const n = parseInt(hex.slice(1), 16), c = [(n >> 16) & 255, (n >> 8) & 255, n & 255], mx = Math.max(...c), mn = Math.min(...c); return mx ? (mx - mn) / mx : 0; };
  assert.ok(sat(A.tok("#c23b7a", "light").acc) < sat(A.tok("#c23b7a", "dark").acc) * 0.85, "a hot rose is calmer on light");
  const L = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255].reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0); };
  assert.ok(L(light.accbg) > 200, "a pale wash on light: " + light.accbg); assert.ok(L(dark.accbg) < 80, "a deep wash on dark: " + dark.accbg);
  assert.ok(A.whiteContrast([...Buffer.from(light.acc.slice(1), "hex")]) >= 4.5);
  assert.ok(L(light.accl) < 140, "link text on light is dark enough to read: " + light.accl);
  for (const hex of A.PRESETS.map((p) => p.hex)) { const l = A.tok(hex, "light"); assert.ok(/^#[0-9a-f]{6}$/.test(l.accbg) && /^#[0-9a-f]{6}$/.test(l.accl) && /^#[0-9a-f]{6}$/.test(l.run), hex); }
});

test("the Byx green is used as chosen with ink text on dark, and on light it is the logo's darker green with white text and darker links", async () => {
  const A = await lib("accent.js");
  assert.equal(A.DEFAULT_ACCENT, "#2bd373");
  const d = A.tok("#2bd373", "dark"), l = A.tok("#2bd373", "light");
  assert.equal(d.acc, "#2bd373"); assert.equal(l.acc, "#1b8046"); assert.equal(d.onAcc, "#0a0a0a"); assert.equal(l.onAcc, "#ffffff"); assert.ok(d.contrast >= 7 && l.contrast >= 4.5);
  assert.ok(A.whiteContrast([...Buffer.from(l.accl.slice(1), "hex")]) >= 4.5, "link text on light reads: " + l.accl);
  assert.equal(A.tok("#b4690e").onAcc, "#ffffff", "a mid colour such as amber keeps white text");
});

test("Black works as an accent in both themes: near-black with white text on light, graphite on dark (a black button would vanish there), readable links", async () => {
  const A = await lib("accent.js");
  const rgb = (hex) => [...Buffer.from(hex.slice(1), "hex")];
  const L = (hex) => { const c = rgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const ratio = (a, b) => { const x = L(a), y = L(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const l = A.tok("#18181b", "light"), d = A.tok("#18181b", "dark");
  assert.equal(l.acc, "#18181b"); assert.equal(l.onAcc, "#ffffff"); assert.ok(A.whiteContrast(rgb(l.acc)) >= 7, "white on black, light: " + l.contrast);
  assert.ok(A.whiteContrast(rgb(d.acc)) >= 7, "white on graphite, dark: " + d.contrast); assert.equal(d.onAcc, "#ffffff");
  assert.ok(ratio(d.acc, "#0c0d10") >= 1.5 && ratio(d.acc, "#121317") >= 1.5, "the dark button stands off the dark page");
  assert.ok(ratio(d.accl, "#121317") >= 4.5 && ratio(l.accl, "#fbfaf7") >= 4.5, "links read on both pages");
  assert.ok(ratio(d.run, "#121317") >= 3 && ratio(l.run, "#fbfaf7") >= 3, "the focus ring shows on both pages");
});

// ---- the stylesheets
const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, out); else out.push(p); } return out; };
const css = walk(SRC).filter((f) => f.endsWith(".css")), rel = (f) => path.relative(SRC, f).replace(/\\/g, "/");
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const COLOUR = /#[0-9a-fA-F]{3,8}(?![\w-])|\brgba?\(|\bhsla?\(/g;
// selectors can contain #ids; only look inside declaration blocks
function declarations(text) {
  let out = "", depth = 0, start = 0, stack = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") { const pre = text.slice(start, i).trim(); stack.push(/^@(media|supports|keyframes|-webkit-keyframes|container|layer)/.test(pre) ? "g" : "d"); start = i + 1; }
    else if (ch === "}") { stack.pop(); start = i + 1; }
    else if (ch === ";" && stack[stack.length - 1] !== "d") start = i + 1;
    if (stack[stack.length - 1] === "d" && ch !== "{") out += ch;
  }
  return out;
}

test("no raw colours (hex, rgb, hsl) in any stylesheet except tokens.css: use a token, or color-mix on one", () => {
  const bad = [];
  for (const f of css) { if (rel(f) === "tokens.css") continue; const hits = declarations(strip(fs.readFileSync(f, "utf8"))).match(COLOUR) || []; for (const h of hits) bad.push(rel(f) + " " + h); }
  assert.deepEqual(bad, []);
});

function block(text, selector) {
  const i = text.indexOf(selector); if (i < 0) return null;
  const a = text.indexOf("{", i), b = text.indexOf("}", a); return text.slice(a + 1, b);
}
const names = (b) => new Set([...b.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
const tokens = strip(fs.readFileSync(path.join(SRC, "tokens.css"), "utf8"));
// geometry, fonts and the runtime accent are not theme colours
// (type --t-*, spacing --s1..--s10, radii --r-*, and the two shadows built on --shadow, which every palette sets)
const NOT_COLOUR = new Set(["--font", "--mono", "--brand", "--sidebar-w", "--panel-w", "--acc", "--accl", "--accbg", "--run", "--sh-pop", "--sh-sheet"]);
const notColour = (n) => NOT_COLOUR.has(n) || /^--(t|r)-/.test(n) || /^--s\d+$/.test(n);

test("tokens.css: the light palette defines every colour token the dark one does, in both the explicit and the system form", () => {
  const dark = block(tokens, ":root {"), light = block(tokens, ':root[data-theme="light"]');
  assert.ok(dark && light, "a light block exists");
  const want = [...names(dark)].filter((n) => !notColour(n));
  assert.ok(want.length > 15, "sanity: " + want.length);
  assert.deepEqual(want.filter((n) => !names(light).has(n)), [], "missing from the light palette");
  assert.match(tokens, /color-scheme:\s*light/); assert.match(tokens, /color-scheme:\s*dark/);
  const sys = tokens.indexOf("prefers-color-scheme: light"); assert.ok(sys > 0, "system follows the OS");
  const sysBlock = block(tokens.slice(sys), ':root:not([data-theme="dark"])'); assert.ok(sysBlock, "system block applies unless dark is chosen");
  assert.deepEqual(want.filter((n) => !names(sysBlock).has(n)), [], "missing from the system-light palette");
  for (const n of ["--warnbg", "--errbg", "--info", "--infobg", "--shadow", "--term-g", "--term-y", "--term-m", ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => "--pc" + i)]) assert.ok(want.includes(n), "new token " + n + " is in the dark palette");
  assert.deepEqual(names(light).size, names(sysBlock).size, "the explicit and the system light palettes are the same size");
});

test("tokens.css: the light palette is readable (text on page and on cards, status colours on cards)", () => {
  const light = block(tokens, ':root[data-theme="light"]'), get = (n) => (new RegExp(n + "\\s*:\\s*(#[0-9a-fA-F]{6})").exec(light) || [])[1];
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const lum = (h) => { const n = parseInt(h.slice(1), 16); return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255); };
  const cr = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  for (const bg of ["--bg0", "--bg1", "--bg2"]) for (const fg of ["--tx", "--tx2", "--tx3"]) assert.ok(cr(get(fg), get(bg)) >= 4.5, fg + " on " + bg + " " + cr(get(fg), get(bg)).toFixed(2));
  for (const s of ["--live", "--warn", "--err", "--proj"]) assert.ok(cr(get(s), get("--bg1")) >= 3, s + " on card " + cr(get(s), get("--bg1")).toFixed(2));
  for (const [on, bg] of [["--on-err", "--err"], ["--on-warn", "--warn"]]) assert.ok(cr(get(on), get(bg)) >= 4.5, on + " on " + bg);
});

test("the page paints in the right theme before any script: index.html has a theme-color meta, and main.js applies the stored theme first", () => {
  const html = fs.readFileSync(path.join(SRC, "..", "index.html"), "utf8");
  assert.match(html, /<meta name="theme-color" content="#[0-9a-f]{6}"/i);
  const main = fs.readFileSync(path.join(SRC, "main.js"), "utf8");
  assert.ok(main.indexOf("theme.js") > -1 && main.indexOf("applyStoredTheme") > -1);
  const first = main.indexOf("applyStoredTheme"), render = main.indexOf("start(");
  assert.ok(first > -1 && render > first, "the theme is applied before the app starts");
});

test("theme-init.js (the blocking script that stops a dark flash) decides exactly as lib/theme.js does, and index.html loads it", async () => {
  const T = await lib("theme.js"), vm = require("vm");
  const code = fs.readFileSync(path.join(SRC, "..", "public", "theme-init.js"), "utf8");
  const run = (stored, osDark) => {
    const root = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } }, meta = { c: "", setAttribute(k, v) { this.c = v; } };
    vm.runInNewContext(code, { localStorage: { getItem: () => stored }, window: { matchMedia: () => ({ matches: osDark }) }, document: { documentElement: root, querySelector: () => meta } });
    return { theme: root.attrs["data-theme"], chrome: meta.c };
  };
  for (const stored of ["dark", "light", "system", null, "junk"]) for (const osDark of [true, false]) {
    const want = T.resolve(stored, osDark), got = run(stored, osDark);
    assert.deepEqual(got, { theme: want, chrome: T.CHROME[want] }, String(stored) + "/" + osDark);
  }
  const blocked = { documentElement: { setAttribute() {} }, querySelector: () => null };
  vm.runInNewContext(code, { localStorage: { getItem() { throw new Error("no"); } }, window: {}, document: blocked });   // must not throw
  assert.match(fs.readFileSync(path.join(SRC, "..", "index.html"), "utf8"), /<script src="\/v2\/theme-init\.js"><\/script>/);
});
