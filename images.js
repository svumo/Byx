"use strict";
// Attached images: the one rule every entry point uses (chat send and create, the transcript readers, the file view, synced pictures).
//   at most 4 images, each { mimeType, data } with data strict base64 of at most 6e6 characters, and the bytes must really be
//   what mimeType says (magic-byte sniff of png, jpeg, gif or webp). Anything else throws an error with a `code`:
//   "too_large" (an image over the size limit; http-kit's replyError answers 413) or "bad_image" (everything else; 400).
const MAX_IMAGES = 4, MAX_BASE64 = 6e6;
const EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const err = (msg, code) => Object.assign(new Error(msg), { code: code || "bad_image" });

function sniff(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString("latin1"))) return "image/gif";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

// One image from a request body: returns { mimeType, data, buf } (no other field of the input survives).
function checkImage(i) {
  if (!i || typeof i !== "object" || !EXT[i.mimeType]) throw err("bad image (png, jpeg, webp or gif)");
  if (typeof i.data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(i.data)) throw err("bad image (base64)");
  if (i.data.length > MAX_BASE64) throw err("image too big (6 MB at most)", "too_large");
  const buf = Buffer.from(i.data, "base64"), real = sniff(buf);
  if (real !== i.mimeType) throw err("the file is not really " + i.mimeType);
  return { mimeType: real, data: i.data, buf };
}

// A list of images. undefined or null is no images; anything else must be a list of at most `max` good images.
function checkImages(list, { max = MAX_IMAGES } = {}) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw err("images must be a list");
  if (list.length > max) throw err("at most " + max + " images");
  return list.map(checkImage);
}

module.exports = { MAX_IMAGES, MAX_BASE64, EXT, sniff, checkImage, checkImages };
