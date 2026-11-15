// Accent engine. The accent is only ever used for actions, selection and links: status colours (running green,
// idle grey, needs-you amber, failed red) never come from it, so changing it can never change what a status means.
// tok() darkens the chosen colour until white text on it has at least 4.5:1 contrast, then derives the tints the
// UI needs. Pure functions: no DOM access at import time.

export const DEFAULT_ACCENT = "#6f5cf5";

export const PRESETS = [
  { name: "Violet", hex: "#6f5cf5" },
  { name: "Blue", hex: "#4a62e0" },
  { name: "Ocean", hex: "#2a6fd0" },
  { name: "Teal", hex: "#0f7a70" },
  { name: "Green", hex: "#2f8f5b" },
  { name: "Amber", hex: "#b4690e" },
  { name: "Rose", hex: "#c23b7a" },
  { name: "Slate", hex: "#5b6b8c" },
];

const mix = (a, c, t) => a.map((v, i) => Math.round(v + (c[i] - v) * t));
const hex = (a) => "#" + a.map((v) => v.toString(16).padStart(2, "0")).join("");
const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);

export function isHex(s) { return typeof s === "string" && /^#[0-9a-fA-F]{6}$/.test(s); }

/** Contrast ratio of white text on the colour (>= 4.5 is AA for normal text). */
export function whiteContrast(rgb) { return 1.05 / (lum(rgb) + 0.05); }

export function tok(input) {
  const n = parseInt((isHex(input) ? input : DEFAULT_ACCENT).slice(1), 16);
  let b = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  for (let i = 0; i < 24 && whiteContrast(b) < 4.5; i++) b = mix(b, [0, 0, 0], 0.08);
  return {
    acc: hex(b),
    accl: hex(mix(b, [255, 255, 255], 0.5)),
    run: hex(mix(b, [255, 255, 255], 0.3)),
    accbg: hex(mix([18, 19, 23], b, 0.24)),
    contrast: Math.round(whiteContrast(b) * 10) / 10,
  };
}

const KEY = "pi.v2.accent";
export function loadAccent(storage) {
  try { const v = storage.getItem(KEY); return isHex(v) ? v : DEFAULT_ACCENT; } catch { return DEFAULT_ACCENT; }
}
export function saveAccent(storage, value) { try { storage.setItem(KEY, value); } catch { /* private mode: the choice just won't persist */ } }

/** Writes --acc/--accl/--accbg/--run onto an element (the document root by default). */
export function applyAccent(root, value) {
  const t = tok(value);
  root.style.setProperty("--acc", t.acc);
  root.style.setProperty("--accl", t.accl);
  root.style.setProperty("--accbg", t.accbg);
  root.style.setProperty("--run", t.run);
  return t;
}
