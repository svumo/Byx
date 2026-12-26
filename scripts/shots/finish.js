"use strict";
// The last step of a README picture (scripts/shots/readme.js): rounded corners and a thin border drawn into the pixels (GitHub strips styles from a README), then a palette PNG
// of at most 256 colours, about a third of the size of Chrome's own. Every pixel stays within a small colour distance, which is given back. No dependency: zlib is Node's own.
const zlib = require("zlib");
const { decode, encode, crc32 } = require("../parity/png.js");

const BORDER = [0x3a, 0x3f, 0x47];

/** RGBA in place: a border of "line" pixels and corners of "radius" pixels, transparent outside, with soft edges. */
function frame({ width: w, height: h, data }, radius, line) {
  const px = (x, y, cover, edge) => { const i = (y * w + x) * 4; for (let c = 0; c < 3; c++) data[i + c] = Math.round(data[i + c] * (1 - edge) + BORDER[c] * edge); data[i + 3] = Math.round(255 * cover); };
  const clamp = (v) => Math.max(0, Math.min(1, v));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inX = x >= radius && x < w - radius, inY = y >= radius && y < h - radius;
    if ((inX || inY) && x >= line && y >= line && x < w - line && y < h - line) { if (inY) x = Math.max(x, w - line - 1); continue; }
    // how far inside the rounded rectangle the middle of this pixel is
    const cx = x + 0.5, cy = y + 0.5, qx = Math.max(radius - cx, cx - (w - radius), 0), qy = Math.max(radius - cy, cy - (h - radius), 0);
    const depth = qx > 0 && qy > 0 ? radius - Math.hypot(qx, qy) : Math.min(cx, cy, w - cx, h - cy);
    px(x, y, clamp(depth + 0.5), 1 - clamp(depth - line + 0.5));
  }
}

/** The palette: the commonest colours first, each at least "gap" away from the ones before it, with the smallest gap that fits 256. Nothing is then further than "gap" from its entry. */
function palette(data) {
  const count = new Map();
  for (let i = 0; i < data.length; i += 4) { const k = data[i + 3] ? ((data[i] << 24) | (data[i + 1] << 16) | (data[i + 2] << 8) | data[i + 3]) >>> 0 : 0; count.set(k, (count.get(k) || 0) + 1); }
  const all = [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([k]) => [k >>> 24, (k >>> 16) & 255, (k >>> 8) & 255, k & 255, k]);
  const dist = (a, b) => ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 + (a[3] - b[3]) ** 2) * (1 + 8 * (1 - Math.max(a[0], a[1], a[2], b[0], b[1], b[2]) / 255) ** 2);      // a dark shade is seen sooner: the page's surfaces are a few steps apart
  let picked = null, gap = 0;
  for (gap = all.length <= 256 ? 0 : 3; ; gap++) { picked = []; for (const c of all) { if (gap && picked.some((p) => dist(p, c) < gap * gap)) continue; picked.push(c); if (picked.length > 256) break; } if (picked.length <= 256) break; }
  const index = new Map(all.map((c) => { let best = 0, d = Infinity; picked.forEach((p, i) => { const x = dist(p, c); if (x < d) { d = x; best = i; } }); return [c[4], best]; }));
  return { picked, index, gap };
}

/** A screenshot (PNG buffer) -> { png, width, height, gap }. scale: device pixels per CSS pixel; radius: the corners, in CSS pixels; full: keep every colour, for a picture with a soft shadow. */
function finish(buf, { scale = 1, radius = 10, full = false } = {}) {
  const img = decode(buf); frame(img, radius * scale, scale);
  if (full) return { png: encode(img), width: img.width, height: img.height, gap: 0 };
  const { width, height, data } = img, { picked, index, gap } = palette(data), raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const i = (y * width + x) * 4, k = data[i + 3] ? ((data[i] << 24) | (data[i + 1] << 16) | (data[i + 2] << 8) | data[i + 3]) >>> 0 : 0; raw[y * (width + 1) + 1 + x] = index.get(k); }
  const chunk = (type, body) => { const len = Buffer.alloc(4), tb = Buffer.concat([Buffer.from(type, "latin1"), body]), c = Buffer.alloc(4); len.writeUInt32BE(body.length); c.writeUInt32BE(crc32(tb)); return Buffer.concat([len, tb, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 3;
  const png = Buffer.concat([buf.subarray(0, 8), chunk("IHDR", ihdr), chunk("PLTE", Buffer.from(picked.flatMap((c) => c.slice(0, 3)))), chunk("tRNS", Buffer.from(picked.map((c) => c[3]))), chunk("IDAT", zlib.deflateSync(raw, { level: 9, memLevel: 9 })), chunk("IEND", Buffer.alloc(0))]);
  return { png, width, height, gap };
}
module.exports = { finish };
