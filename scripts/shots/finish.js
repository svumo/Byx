"use strict";
// The last step of a README picture (scripts/shots/readme.js): rounded corners and a thin border drawn into the pixels (GitHub strips styles from a README). Every colour is kept:
// a palette makes the edges of small text rough once the page scales the picture down. No dependency.
const { decode, encode } = require("../parity/png.js");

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

/** Pictures next to each other, clear pixels between them. */
function beside(imgs, space) {
  const width = imgs.reduce((n, i) => n + i.width, space * (imgs.length - 1)), height = Math.max(...imgs.map((i) => i.height)), data = Buffer.alloc(width * height * 4); let left = 0;
  for (const i of imgs) { for (let y = 0; y < i.height; y++) i.data.copy(data, (y * width + left) * 4, y * i.width * 4, (y + 1) * i.width * 4); left += i.width + space; }
  return { width, height, data };
}

/** A screenshot (PNG buffer), or several to put side by side "space" CSS pixels apart -> { png, width, height }. scale: device pixels per CSS pixel; radius: the corners, in CSS pixels. */
function finish(buf, { scale = 1, radius = 10, space = 24 } = {}) {
  const imgs = [].concat(buf).map(decode); for (const i of imgs) frame(i, radius * scale, scale);
  const img = imgs.length > 1 ? beside(imgs, space * scale) : imgs[0];
  return { png: encode(img), width: img.width, height: img.height };
}
module.exports = { finish };
