#!/usr/bin/env node
"use strict";
// Visual parity (Phase 10): compares the screenshots of one OS (scripts/parity/shots.js) with the Linux baseline, pixel by pixel.
//
//   node scripts/parity/diff.js <baseline folder> <other folder> [<diff folder>]
//
// Two checks per screenshot, both from what shots.js saved:
//   1. the layout: every element with text and every run of text has the same box on both OSes (report.json, to 0.1 px). A line that wraps elsewhere, a box a
//      pixel lower, a missing or extra element all fail here, with the element named.
//   2. the pixels: outside the text runs they must be identical. Inside a text run (grown by 2 px for ink outside the line box) a pixel may differ: that is the
//      OS's font rasteriser drawing the same glyph at the same place (look.textRaster in test/parity/differences.js), the one tolerance. Those pixels are counted,
//      and also split by a neighbourhood test (is the colour within the range of its neighbours in the other picture, on an edge: anti-aliasing in the narrow sense).
//   3. outside text, a pixel that is at most 3 (of 255) off in each channel is counted as "edge coverage" and not failed: the anti-aliased edge of a rounded
//      corner, covered a hair differently (Skia rounding between Chrome builds, or a box a few hundredths of a pixel along). Invisible; anything more is unexplained.
// Boxes are compared to 0.1 px: macOS's CoreText gives text advances a few hundredths of a pixel different, and an auto-width table column passes that on.
// Writes <name>.diff.png (grey: same, yellow: inside text, blue: edge coverage, red: unexplained) and summary.json. Exit code: 0 when every layout matches and nothing outside text
// differs, 1 otherwise, 2 when a picture is missing or of another size.
const fs = require("fs"), path = require("path");
const { decode, encode } = require("./png");
const { expect } = require("../../test/parity/differences");

const MARGIN = 24;      // how far (per channel, of 255) outside the neighbours' range a colour may still be called "between" them
const EDGE = 40;        // the least luminance range in a 3x3 neighbourhood that counts as an edge

function lum(d, i) { return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; }
/** does colour (r, g, b) lie within the per-channel range of img's 3x3 neighbourhood around (x, y), and is that neighbourhood an edge? */
function between(img, x, y, r, g, b) {
  const { width, height, data } = img; let lo = [255, 255, 255], hi = [0, 0, 0], lmin = 255, lmax = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
    const i = (yy * width + xx) * 4;
    for (let c = 0; c < 3; c++) { if (data[i + c] < lo[c]) lo[c] = data[i + c]; if (data[i + c] > hi[c]) hi[c] = data[i + c]; }
    const l = lum(data, i); if (l < lmin) lmin = l; if (l > lmax) lmax = l;
  }
  if (lmax - lmin < EDGE) return false;
  return r >= lo[0] - MARGIN && r <= hi[0] + MARGIN && g >= lo[1] - MARGIN && g <= hi[1] + MARGIN && b >= lo[2] - MARGIN && b <= hi[2] + MARGIN;
}

/** a mask of the text runs (grown by 2 px) of one screenshot's layout */
function textMask(layout, width, height) {
  const m = new Uint8Array(width * height);
  for (const el of layout || []) for (const [x, y, w, h] of el.runs || []) {
    if (!w || !h) continue;
    for (let yy = Math.max(0, Math.floor(y) - 2); yy < Math.min(height, Math.ceil(y + h) + 2); yy++) for (let xx = Math.max(0, Math.floor(x) - 2); xx < Math.min(width, Math.ceil(x + w) + 2); xx++) m[yy * width + xx] = 1;
  }
  return m;
}

/** element-by-element differences between two layouts (empty: the same) */
function layoutDiffs(a, b) {
  const key = (e) => e.tag + "." + e.cls + " '" + e.text + "'", out = [], near = (p, q) => p.length === q.length && p.every((v, i) => Math.abs(v - q[i]) <= 0.1);
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n && out.length < 20; i++) {
    const x = a[i], y = b[i];
    if (!x || !y || key(x) !== key(y)) { out.push({ at: i, baseline: x ? key(x) : null, other: y ? key(y) : null, why: "different element" }); break; }
    if (!near(x.box, y.box)) out.push({ el: key(x), why: "box", baseline: x.box, other: y.box });
    else if (x.runs.length !== y.runs.length || !x.runs.every((r, k) => near(r, y.runs[k]))) out.push({ el: key(x), why: "text runs", baseline: x.runs, other: y.runs });
  }
  return out;
}

function compare(A, B, mask) {
  const { width, height } = A, out = Buffer.alloc(width * height * 4);
  let diff = 0, aa = 0, raster = 0, rounding = 0, unexplained = 0, box = null;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4, a = A.data, b = B.data;
    const same = a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2];
    const g = Math.round(lum(a, i) * 0.35 + 20);
    if (same) { out[i] = out[i + 1] = out[i + 2] = g; out[i + 3] = 255; continue; }
    diff++;
    if (mask && mask[y * width + x]) { raster++; if (between(A, x, y, b[i], b[i + 1], b[i + 2]) && between(B, x, y, a[i], a[i + 1], a[i + 2])) aa++; out[i] = 255; out[i + 1] = 210; out[i + 2] = 0; out[i + 3] = 255; continue; }
    if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) <= 3) { rounding++; out[i] = 90; out[i + 1] = 160; out[i + 2] = 255; out[i + 3] = 255; continue; }
    unexplained++; out[i] = 255; out[i + 1] = 0; out[i + 2] = 40; out[i + 3] = 255;
    if (!box) box = [x, y, x, y]; else { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); }
  }
  return { diff, raster, aa, rounding, unexplained, box, image: { width, height, data: out } };
}

function main() {
  const [baseDir, otherDir, outArg] = process.argv.slice(2);
  if (!baseDir || !otherDir) { console.error("usage: node scripts/parity/diff.js <baseline folder> <other folder> [<diff folder>]"); return 2; }
  const outDir = outArg || path.join(otherDir, "diff"); fs.mkdirSync(outDir, { recursive: true });
  const files = fs.readdirSync(baseDir).filter((f) => f.endsWith(".png") && !f.endsWith(".diff.png")).sort();
  const rep = (d) => { try { return JSON.parse(fs.readFileSync(path.join(d, "report.json"), "utf8")); } catch { return { screens: {} }; } };
  const RA = rep(baseDir), RB = rep(otherDir);
  const summary = { baseline: path.resolve(baseDir), other: path.resolve(otherDir), chrome: [RA.chrome, RB.chrome], raster: [RA.raster || expect("look.textRaster", "linux"), RB.raster], tolerated: "pixels inside text runs (the font rasteriser), and edge coverage up to 3 of 255 elsewhere; nothing else", files: {} };
  let worst = 0;
  for (const f of files) {
    const o = path.join(otherDir, f);
    if (!fs.existsSync(o)) { summary.files[f] = { missing: true }; worst = 2; console.log("MISSING " + f); continue; }
    const A = decode(fs.readFileSync(path.join(baseDir, f))), B = decode(fs.readFileSync(o));
    if (A.width !== B.width || A.height !== B.height) { summary.files[f] = { size: [A.width, A.height, B.width, B.height] }; worst = 2; console.log("SIZE    " + f); continue; }
    const k = f.replace(/\.png$/, ""), la = (RA.screens[k] || {}).layout, lb = (RB.screens[k] || {}).layout;
    const lay = la && lb ? layoutDiffs(la, lb) : [{ why: "no layout in report.json" }];
    const r = compare(A, B, la ? textMask(la, A.width, A.height) : null);
    fs.writeFileSync(path.join(outDir, f.replace(/\.png$/, ".diff.png")), encode(r.image));
    summary.files[f] = { pixels: A.width * A.height, differ: r.diff, insideText: r.raster, insideTextAntiAliasing: r.aa, edgeCoverage: r.rounding, unexplained: r.unexplained, unexplainedBox: r.box, layout: lay };
    if ((r.unexplained || lay.length) && worst < 1) worst = 1;
    console.log((r.unexplained || lay.length ? "DIFFERS " : r.diff ? "text    " : "same    ") + f + "  layout " + (lay.length ? lay.length + " differ (" + lay[0].why + ": " + (lay[0].el || lay[0].baseline) + ")" : "same") + ", pixels differ " + r.diff + ", inside text " + r.raster + " (edge-like " + r.aa + "), off by 1 " + r.rounding + ", unexplained " + r.unexplained + (r.box ? " in [" + r.box.join(",") + "]" : ""));
  }
  fs.writeFileSync(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 1) + "\n");
  return worst;
}

process.exit(main());
