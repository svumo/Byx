"use strict";
// Read-only file explorer for a terminal chat (the Files tab of the details panel).
//   GET /api/v2/term/<id>/files[?path=<relative folder>]            { ok, root, path, entries: [{ name, type: "dir"|"file", size, mtime }], truncated }
//   GET /api/v2/term/<id>/file?path=<relative file>                 { ok, kind: "text"|"binary"|"image", name, size, text?, truncated? }
//   GET /api/v2/term/<id>/file?path=<relative file>&raw=1           the picture's own bytes (png / jpeg / gif / webp only, 5 MB at most)
// The folder that is browsed is the SERVER's record of where that terminal runs (rootOf); the browser sends only a relative path and is never told an absolute one.
// Everything here is a refusal first: a path with anything unusual in it is rejected before the disk is touched, the root and the target are both resolved
// through real paths (so a link or junction cannot lead out), secrets are denied by name wherever they sit, and a home folder or drive root is never browsed.
// Contents are never logged, never rendered as markup (text is returned as text, an SVG is text, a picture is judged by its bytes) and never cached.
const fs = require("fs"), path = require("path"), os = require("os");
const { isInside } = require("../paths");
const { sniff } = require("../images");

const MAX_TEXT = 512 * 1024, MAX_IMAGE = 5 * 1024 * 1024, MAX_ENTRIES = 1000, MAX_BROAD = 300, SCAN = 5000, SNIFF = 8192;
const MAX_PATH = 1024, MAX_SEGS = 40, MAX_SEG = 255;
const err = (code) => Object.assign(new Error(code), { code });
const STATUS = { bad_path: 400, not_dir: 400, not_file: 400, denied: 403, too_broad: 403, not_found: 404, no_such_terminal: 404, method_not_allowed: 405, too_large: 413, not_image: 415 };
const MESSAGE = {
  bad_path: "that path is not allowed", not_dir: "that is not a folder", not_file: "that is not a file", denied: "that file or folder is not available here",
  too_broad: "this folder is too broad to browse (a home folder or a drive)", not_found: "not found", no_such_terminal: "no such terminal", method_not_allowed: "GET only",
  too_large: "that picture is too big to show", not_image: "that is not a picture the viewer can show",
};
const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;           // Windows device names: opening one reads a device, not a file

/** The page's relative path -> its segments. Throws bad_path for anything but a plain relative path of ordinary names. */
function cleanRel(p) {
  if (p === undefined || p === null || p === "" || p === ".") return [];
  if (typeof p !== "string" || p.length > MAX_PATH) throw err("bad_path");
  if (/[\u0000-\u001f\u007f\\:]/.test(p) || /%[0-9a-f]{2}/i.test(p)) throw err("bad_path");      // NUL, backslash, drive letter and stream (:), percent-escapes (a double-encoded path)
  if (p[0] === "/" || p === "~" || p.startsWith("~/")) throw err("bad_path");                     // absolute, UNC, home
  const segs = [];
  for (const s of p.split("/")) {
    if (s === "" || s === ".") continue;
    if (s === ".." || s.length > MAX_SEG || /[. ]$/.test(s) || s[0] === " " || DEVICE.test(s)) throw err("bad_path");
    segs.push(s);
  }
  if (segs.length > MAX_SEGS) throw err("bad_path");
  return segs;
}

// Names that are refused wherever they sit, by any case. A name that RESOLVES to one of these (a link) is refused too.
const DENY_EXACT = new Set([".git", ".ssh", ".npmrc", ".netrc", "hosts.yml", ".aws", ".gnupg", ".htpasswd"]);
const DENY_RE = [/^\.env(\..*)?$/, /\.(pem|key|pfx|p12|keystore|jks)$/, /^id_(rsa|dsa|ecdsa|ed25519)/, /^credentials/, /^\.pi-web-/, /^\.claude/, /^secrets?(\.|$)/];
function denied(segs) {
  for (const raw of segs) { const s = String(raw).toLowerCase(); if (DENY_EXACT.has(s) || DENY_RE.some((r) => r.test(s))) return true; }
  return false;
}

/** A folder that must never be browsed: not absolute, a drive or filesystem root, the home folder or a parent of it, one level below home, or a dot-folder / AppData in home. */
function tooBroad(root) {
  if (typeof root !== "string" || !root || !path.isAbsolute(root)) return true;
  const r = path.resolve(root), parsed = path.parse(r), home = path.resolve(os.homedir());
  if (r === parsed.root || path.relative(parsed.root, r).split(path.sep).filter(Boolean).length < 2) return true;
  if (isInside(home, r)) return true;                                       // the home folder itself, or anything above it
  if (isInside(r, home)) { const first = path.relative(home, r).split(path.sep).filter(Boolean); if (first.length < 2 || first[0][0] === "." || first[0].toLowerCase() === "appdata") return true; }
  return false;
}

// `listOnly`: a folder that is too broad to open files in (a home folder, a drive) may still show its STRUCTURE: names of folders and files, nothing is read.
const hiddenWide = (segs) => segs.some((x) => x[0] === "." || x.toLowerCase() === "appdata");      // in a wide folder: dot-folders and AppData, by name or through a junction ("Application Data")
function resolve(root, rel, { listOnly = false } = {}) {
  const segs = cleanRel(rel);
  if (denied(segs)) throw err("denied");
  let real; try { real = fs.realpathSync(root); } catch { throw err("not_found"); }
  const broad = tooBroad(real);
  if (broad && !listOnly) throw err("too_broad");
  let rt; try { rt = fs.realpathSync(path.join(real, ...segs)); } catch { throw err("not_found"); }
  if (!isInside(rt, real)) throw err("denied");                             // a link or junction that leads out
  if (denied(path.relative(real, rt).split(path.sep).filter(Boolean))) throw err("denied");   // a harmless name that is really a secret
  if (broad && (hiddenWide(segs) || hiddenWide(path.relative(real, rt).split(path.sep).filter(Boolean)))) throw err("denied");
  return { real, rt, segs, broad };
}

function browse(root, rel) {
  const { real, rt, segs, broad } = resolve(root, rel, { listOnly: true });
  let st; try { st = fs.statSync(rt); } catch { throw err("not_found"); }
  if (!st.isDirectory()) throw err("not_dir");
  const cap = broad ? MAX_BROAD : MAX_ENTRIES;
  const names = fs.readdirSync(rt), entries = [];
  for (const name of names.slice(0, SCAN)) {
    if (denied([name])) continue;                                          // hidden, not just refused
    if (broad && hiddenWide([name])) continue;                              // a broad folder (home, a drive): no dot-folders, no AppData
    let rp, s; try { rp = fs.realpathSync(path.join(rt, name)); s = fs.statSync(rp); } catch { continue; }       // a dangling link
    if (!isInside(rp, real) || denied(path.relative(real, rp).split(path.sep).filter(Boolean)) || (broad && hiddenWide(path.relative(real, rp).split(path.sep).filter(Boolean)))) continue;       // leads out, or is a secret under another name
    const type = s.isDirectory() ? "dir" : s.isFile() ? "file" : null; if (!type) continue;
    entries.push({ name, type, size: type === "file" ? s.size : 0, mtime: Math.round(s.mtimeMs) });
  }
  entries.sort((a, b) => (a.type === b.type ? 0 : a.type === "dir" ? -1 : 1) || (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0));
  return { path: segs.join("/"), root: path.basename(real), entries: entries.slice(0, cap), truncated: entries.length > cap || names.length > SCAN, broad };
}

// One file, opened once: the same descriptor is measured and read, so the file cannot grow or be swapped between the check and the read.
function withFile(root, rel, fn) {
  const { rt, segs } = resolve(root, rel);
  let fd; try { fd = fs.openSync(rt, "r"); } catch { throw err("not_found"); }
  try {
    const st = fs.fstatSync(fd); if (!st.isFile()) throw err("not_file");
    return fn(fd, st.size, segs[segs.length - 1] || "");
  } finally { fs.closeSync(fd); }
}
const readAt = (fd, n) => { const buf = Buffer.alloc(n); let got = 0; while (got < n) { const r = fs.readSync(fd, buf, got, n - got, got); if (!r) break; got += r; } return buf.subarray(0, got); };

function readFile(root, rel) {
  return withFile(root, rel, (fd, size, name) => {
    const head = readAt(fd, Math.min(size, SNIFF)), type = sniff(head);
    if (type) return { kind: "image", name, size, type };                   // the page asks for the bytes with raw=1
    if (head.includes(0)) return { kind: "binary", name, size };
    const body = size <= head.length ? head : readAt(fd, Math.min(size, MAX_TEXT));
    return { kind: "text", name, size, text: body.toString("utf8"), truncated: size > MAX_TEXT };
  });
}
function readImage(root, rel) {
  return withFile(root, rel, (fd, size) => {
    const type = sniff(readAt(fd, Math.min(size, 16)));
    if (!type) throw err("not_image");
    if (size > MAX_IMAGE) throw err("too_large");
    return { type, buf: readAt(fd, size) };
  });
}

const ROUTE = /^\/api\/v2\/term\/(t\d{1,8})\/(files|file)$/;
function createFiles({ rootOf, log = () => {} }) {
  const matches = (p) => ROUTE.test(p);
  async function handleApi(req, res, url, { sendJson }) {
    const m = ROUTE.exec(url.pathname); if (!m) return sendJson(res, 404, { ok: false, error: "not found" });
    const fail = (code) => { log("files: refused " + code + " (" + m[2] + " in " + m[1] + ")"); res.setHeader("Cache-Control", "no-store"); return sendJson(res, STATUS[code] || 500, { ok: false, error: MESSAGE[code] || "failed", code }); };
    if (req.method !== "GET") return fail("method_not_allowed");
    const root = rootOf(m[1]); if (!root) return fail("no_such_terminal");
    const rel = url.searchParams.get("path") || "";
    try {
      res.setHeader("Cache-Control", "no-store");
      if (m[2] === "files") return sendJson(res, 200, { ok: true, ...browse(root, rel) });
      if (url.searchParams.get("raw") === "1") {
        const img = readImage(root, rel);
        res.statusCode = 200; res.setHeader("Content-Type", img.type); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Content-Security-Policy", "sandbox");
        return res.end(img.buf);
      }
      return sendJson(res, 200, { ok: true, ...readFile(root, rel) });
    } catch (e) {
      if (e && STATUS[e.code]) return fail(e.code);
      log("files: error " + String((e && e.message) || e).replace(/[A-Za-z]:\\[^\s]*|\/[^\s]*/g, "<path>").slice(0, 120));       // never a path in a log
      res.setHeader("Cache-Control", "no-store"); return sendJson(res, 500, { ok: false, error: "failed", code: "failed" });
    }
  }
  return { matches, handleApi };
}

module.exports = { createFiles, cleanRel, denied, tooBroad, browse, readFile, readImage, MAX_TEXT, MAX_IMAGE, MAX_ENTRIES };
