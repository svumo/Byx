// Accent engine. The accent is only ever used for actions, selection and links: status colours (running green,
// idle grey, needs-you amber, failed red) never come from it, so changing it can never change what a status means.
// tok() picks the text that goes on a filled accent: a bright colour (the Byx green on dark) keeps its colour and gets ink text,
// any other colour is darkened until white text on it has at least 4.5:1 contrast. Then it derives the tints the UI needs.
// The Byx green has an explicit light value (GREEN_LIGHT below): the concept's darker green with white text.
// Pure functions: no DOM access at import time.

import { setFavicon } from "./favicon.js";

export const DEFAULT_ACCENT = "#2bd373";   // the Byx green

// The seven presets of Settings › General (the concept's swatches). A saved accent that is not one of them still applies and shows as "Custom".
export const PRESETS = [
  { name: "Green", hex: "#2bd373" },
  { name: "Blue", hex: "#3a5bd0" },
  { name: "Violet", hex: "#9b59d0" },
  { name: "Orange", hex: "#d0703a" },
  { name: "Teal", hex: "#178f84" },
  { name: "Rose", hex: "#c23b7a" },
  { name: "Black", hex: "#18181b" },
];
export const BLACK = "#18181b";

/** The preset's name for a hex, or "Custom" for any other saved colour. */
export function presetName(hex) {
  const p = isHex(hex) ? PRESETS.find((x) => x.hex === hex.toLowerCase()) : null;
  return p ? p.name : "Custom";
}

// The Byx green on light: the logo's darker green with white text (4.97:1), and a link / running green one step darker
// so it has 4.5:1 on every light surface and on its own wash. Dark uses the green as chosen (the rule below).
const GREEN_LIGHT = { acc: "#1b8046", accl: "#187440", run: "#187440", accbg: "#e3f8ea", onAcc: "#ffffff" };
// Black (build choice): near-black with white text (17:1) on light. On dark a black button would vanish into the page, so it is drawn graphite (still white
// text, 10:1, and lighter than every dark surface), with light grey links and focus ring so they read on the dark page.
const BLACK_TOK = {
  light: { acc: "#18181b", accl: "#18181b", run: "#3f3f46", accbg: "#e9e9eb", onAcc: "#ffffff" },
  dark: { acc: "#3f3f46", accl: "#d4d4d8", run: "#a1a1aa", accbg: "#232328", onAcc: "#ffffff" },
};

const mix = (a, c, t) => a.map((v, i) => Math.round(v + (c[i] - v) * t));
const hex = (a) => "#" + a.map((v) => v.toString(16).padStart(2, "0")).join("");
const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);

export function isHex(s) { return typeof s === "string" && /^#[0-9a-fA-F]{6}$/.test(s); }

/** Contrast ratio of white text on the colour (>= 4.5 is AA for normal text). */
export function whiteContrast(rgb) { return 1.05 / (lum(rgb) + 0.05); }

/** Contrast ratio of ink text (#0a0a0a) on the colour. */
export function inkContrast(rgb) { return (lum(rgb) + 0.05) / (lum([10, 10, 10]) + 0.05); }
const INK = "#0a0a0a", INK_MIN = 7;   // ink text is used only when it is very readable (7:1), so mid colours such as amber keep white text

/** theme: "dark" (default) or "light". Dark uses the accent as chosen; light uses a calmer (less saturated) version of it with a paler wash.
 *  A bright accent (ink text at 7:1 or more) is used as chosen in both themes, with ink text on it; on light, its links and focus ring use a darker shade so they read on the pale page. */
export function tok(input, theme = "dark") {
  const n = parseInt((isHex(input) ? input : DEFAULT_ACCENT).slice(1), 16);
  let b = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const light = theme === "light";
  if (light && hex(b) === DEFAULT_ACCENT) return { ...GREEN_LIGHT, contrast: Math.round(whiteContrast([27, 128, 70]) * 10) / 10 };
  if (hex(b) === BLACK) { const t = BLACK_TOK[light ? "light" : "dark"], n2 = parseInt(t.acc.slice(1), 16); return { ...t, contrast: Math.round(whiteContrast([(n2 >> 16) & 255, (n2 >> 8) & 255, n2 & 255]) * 10) / 10 }; }
  if (inkContrast(b) >= INK_MIN) {
    let d = b; for (let i = 0; i < 24 && whiteContrast(d) < 4.5; i++) d = mix(d, [0, 0, 0], 0.08);
    return {
      acc: hex(b),
      accl: hex(light ? d : b),
      run: hex(light ? d : b),
      accbg: hex(light ? mix([255, 255, 255], b, 0.12) : mix([18, 19, 23], b, 0.18)),
      onAcc: INK,
      contrast: Math.round(inkContrast(b) * 10) / 10,
    };
  }
  // On a pale page a fully saturated accent (a hot rose, a neon violet) is glaring on a large button or a row of chips: take about a third of the saturation out, on light only.
  if (light) { const g = Math.round(0.299 * b[0] + 0.587 * b[1] + 0.114 * b[2]); b = mix(b, [g, g, g], 0.32); }
  for (let i = 0; i < 24 && whiteContrast(b) < 4.5; i++) b = mix(b, [0, 0, 0], 0.08);
  return {
    acc: hex(b),
    accl: hex(light ? b : mix(b, [255, 255, 255], 0.5)),
    run: hex(light ? mix(b, [0, 0, 0], 0.12) : mix(b, [255, 255, 255], 0.3)),
    accbg: hex(light ? mix([255, 255, 255], b, 0.09) : mix([18, 19, 23], b, 0.24)),
    onAcc: "#ffffff",
    contrast: Math.round(whiteContrast(b) * 10) / 10,
  };
}

const KEY = "byx.v2.accent";
export function loadAccent(storage) {
  try { const v = storage.getItem(KEY); return isHex(v) ? v : DEFAULT_ACCENT; } catch { return DEFAULT_ACCENT; }
}
export function saveAccent(storage, value) { try { storage.setItem(KEY, value); } catch { /* private mode: the choice just won't persist */ } }

/** Writes --acc/--accl/--accbg/--run/--on-acc onto an element (the document root by default). */
export function applyAccent(root, value, theme = "dark") {
  const t = tok(value, theme);
  root.style.setProperty("--acc", t.acc);
  root.style.setProperty("--accl", t.accl);
  root.style.setProperty("--accbg", t.accbg);
  root.style.setProperty("--run", t.run);
  root.style.setProperty("--on-acc", t.onAcc);
  const doc = root.ownerDocument;
  if (doc && root === doc.documentElement) setFavicon(doc, t.acc);      // the tab icon follows the accent too (a test's fake root is left alone)
  return t;
}
