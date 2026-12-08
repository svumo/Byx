"use strict";
// Sync, the Server side (spec 8, "Sync protocol"; research/12-sync-protocol-strawman.md sections 2-7 are the baseline). A paired Byx Desktop appends its Session records
// here, one way; nothing on this Server ever runs, resumes or opens what is stored (records are inert: drawn as text, never a cwd or a command). A Server only.
//
//   createSyncStore({ dir, limits, now, onEvent, log, diskFree }) -> store
//     state(deviceId)                                   what this device has here: [{ cli, sid, metaRev, parts: [{ part, gen, committed }] }], the tombstones, its quota
//     putMeta(deviceId, cli, sid, meta, info)            meta.json, kept when metaRev is higher (an equal rev is a no-op, a lower one 409 stale_meta)
//     append(deviceId, cli, sid, part, chunk, info)      one chunk { gen, from, to, sha256, lines[] } (source byte offsets; sha256 over the lines joined by "\n")
//     hasImage(deviceId, sha) / putImage(deviceId, sha, type, buf, info)   pictures, content-addressed (SHA-256) per device: one copy however many records name it
//     remove(deviceId, cli, sid, { by, clear })          the files go and a tombstone stops the record coming back; clear (the Desktop's "Sync again") lifts it, at gen + 1
//     removeDevice(deviceId, { by, keepTombstones })     every record and picture of a device (tombstoned while the device is still paired)
//     list() / record(deviceId, cli, sid, { maxBytes })  the console's read-only view (v2/synced.js)
//   createSyncApi({ store, pairing, readBody, sendJson, writeOk, enabled, log }) -> { handle(req, res, url, deviceId) }   the HTTP side (server.js, after gate.js let in a sync token);
//                                                     a storage error while handling is logged and answered 503 storage
//   createAcceptSwitch({ file, env, onEvent, log })    the console's "Accept synced records" switch (on by default; BYX_SYNC, when set, decides)
//   limitsFrom(env)                                     the limits from BYX_SYNC_* (docs/SETTINGS.md)
//
// Every answer is { ok: true, ... } or { ok: false, code, error, ... } with code one of src/protocol.ts SyncRefusal. The append rule (strawman section 3), per part:
//   gen below the stored gen          409 stale_gen { gen, committed }
//   same gen, from == committed        append, fsync, then cursor.json (atomically) -> 200 { committed: to }
//   same gen, from < committed         the part of the chunk below committed must be what is stored: it has to start on a stored chunk's start, and its lines, cut at the
//                                      stored chunks' line counts, must hash to those chunks' sha256 (kept in cursor.json, the newest INDEX_CHUNKS of them). Then
//                                        to <= committed: 200 { committed, duplicate: true }, nothing written (a retry)
//                                        to > committed:  only the lines past committed are appended -> 200 { committed: to }
//                                      Anything else (other bytes, a start that is not a stored chunk's, or older than the index) is 409 offset { committed }, logged once
//   same gen, a gap                    409 offset { committed }: the Desktop moves its cursor there and sends again
//   a higher gen (a rewritten file)    only from 0; the old gen's part is kept beside it until the new one has caught up, then dropped
// cursor.json records storedBytes, so a half-written append (a crash between the write and the cursor) is cut off before the next one; a part file shorter than
// storedBytes (lost bytes) is found on the next append or read, and the cursor goes back to the last whole stored chunk still there (repairShort), logged once.
// Layout (the Server picks every path; the client only names ids that match strict patterns), inside the owner-only data folder (and so on the Files-tab deny-list, SG-9):
//   <dir>/<deviceId>/device.json, tombstones.json, images/<sha256>.<ext>, <cli>-<sid>/{meta.json, <part>.jsonl, <part>.old.jsonl, cursor.json}
// Every line that arrives is checked again with the secret rules (sync-redact.js recheckLine) and stored redacted: a backstop against an older Desktop.
// Audit events go to onEvent as { type: "sync", action, ... } (v2/security.js words them and rate-limits the repeated ones); never one per chunk.
const fs = require("fs"), path = require("path");
const { recheckLine, countHits, sha256 } = require("./sync-redact");
const { lockDownDir } = require("./secure-file");

const MB = 1024 * 1024;
const CLIS = Object.freeze(["claude", "codex", "copilot"]);
const SID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;      // the CLI's own session id: a lowercase UUID (one spelling only, so two ids never share a folder on a case-blind disk)
const PART_RE = /^(?:main|sub-[A-Za-z0-9_-]{1,64})$/;
const DEVICE_RE = /^[A-Za-z0-9_-]{8,64}$/;                                              // devices.js ID_RE
const SHA_RE = /^[0-9a-f]{64}$/;
const DEFAULTS = Object.freeze({ recordBytes: 50 * MB, deviceBytes: 2048 * MB, totalBytes: 10240 * MB, diskFloorBytes: 2048 * MB, diskFloorPct: 5, warnPct: 80, maxRecords: 10000, maxParts: 64 });
const MAX_LINES = 50000;                       // lines in one chunk
const CHUNK_BODY = 2 * MB, META_BODY = 16 * 1024, IMAGE_MAX = 8 * MB;
const IMAGE_TYPES = Object.freeze({ "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" });
const MAGIC = { png: (b) => b.length > 8 && b[0] === 0x89 && b.toString("latin1", 1, 4) === "PNG", jpg: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, gif: (b) => b.length > 6 && b.toString("latin1", 0, 4) === "GIF8", webp: (b) => b.length > 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP" };
const META_TEXT = Object.freeze({ name: 120, title: 200, cwd: 1000, project: 200, model: 120, account: 60, source: 40, deviceName: 80, engineVersion: 40 });
const META_NUM = Object.freeze(["createdAt", "lastActiveAt", "turns", "redactRules"]);
const RATE_BURST = 20, RATE_PER_S = 5;
// One entry of a part's chunk index as cursor.json keeps it; anything else (a damaged cursor: null, a string, a missing number) makes the index place nothing.
const indexEntryOk = (e) => !!e && typeof e === "object" && Number.isSafeInteger(e.n) && e.n >= 0 && Number.isSafeInteger(e.from) && e.from >= 0 && Number.isSafeInteger(e.to) && e.to >= 0;
const INDEX_CHUNKS = 64;                       // stored chunks remembered per part ({ from, to, n, sha256 }) for checking a resent range; an older start is a 409

const int = (v, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(v) && v >= 0 && v <= max;
const one = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, n);
const no = (status, code, error, extra = {}) => ({ ok: false, status, code, error, ...extra });
const readJsonFile = (f, fallback) => { try { const j = JSON.parse(fs.readFileSync(f, "utf8")); return j && typeof j === "object" ? j : fallback; } catch { return fallback; } };
// Written whole or not at all: a temporary file, then a rename over the old one. Owner-only through the folder (lockDownDir below: inherited on Windows, a default ACL on Linux)
// and the server's umask 077 (secure-file.js ownerOnlyProcess).
function writeJsonFile(f, o) { const tmp = f + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(o)); fs.renameSync(tmp, f); }
const DRIFT_MAX = 1000;

// The console's "Accept synced records" switch (Fleet > Synced from devices): on by default, saved in <dir>/accept.json. BYX_SYNC, when set, decides instead
// (0/off/false/no: off, anything else: on) and the switch only shows what it says.
//   createAcceptSwitch({ file, env, onEvent, log }) -> { on(), view() -> { on, env }, set(on, by) -> { ok, on } | { ok: false, code, error, status } }
function createAcceptSwitch({ file, env = "", onEvent = () => {}, log = () => {} } = {}) {
  const e = String(env == null ? "" : env).trim();
  const forced = e === "" ? null : !/^(0|off|false|no)$/i.test(e);
  let saved = true;
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); if (j && j.accept === false) saved = false; } catch { /* no file yet (or unreadable): on */ }
  const on = () => (forced === null ? saved : forced);
  return {
    on, view: () => ({ on: on(), env: forced !== null }),
    set(next, by = "you") {
      if (forced !== null) return { ok: false, code: "env", error: "BYX_SYNC is set on this Server, so it decides", status: 409 };
      const was = saved; saved = next === true;
      try { fs.mkdirSync(path.dirname(file), { recursive: true }); writeJsonFile(file, { accept: saved }); }
      catch (err) { saved = was; log("sync: could not save the Accept synced records switch: " + String((err && (err.code || err.message)) || err).slice(0, 80)); return { ok: false, code: "storage", error: "could not save the setting", status: 500 }; }
      if (was !== saved) { try { onEvent({ type: "sync", action: saved ? "accept_on" : "accept_off", by: String(by || "you").slice(0, 80), res: "ok" }); } catch { /* the audit tap must never break this */ } }
      return { ok: true, on: saved };
    },
  };
}
const sizeOf = (f) => { try { return fs.statSync(f).size; } catch { return -1; } };

function limitsFrom(env = {}) {
  const mb = (k, d, unit = MB) => { const n = Number(env[k]); return env[k] !== undefined && env[k] !== "" && Number.isFinite(n) && n >= 0 ? Math.floor(n * unit) : d; };
  return { recordBytes: mb("BYX_SYNC_RECORD_MB", DEFAULTS.recordBytes), deviceBytes: mb("BYX_SYNC_DEVICE_MB", DEFAULTS.deviceBytes), totalBytes: mb("BYX_SYNC_TOTAL_MB", DEFAULTS.totalBytes), diskFloorBytes: mb("BYX_SYNC_DISK_FLOOR_MB", DEFAULTS.diskFloorBytes), diskFloorPct: mb("BYX_SYNC_DISK_FLOOR_PCT", DEFAULTS.diskFloorPct, 1) };
}
// The free space where the records live: { free, total } in bytes, or null when the OS cannot say (then the floor is not checked).
function defaultDiskFree(dir) { try { const s = fs.statfsSync(dir); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch { return null; } }

function createSyncStore({ dir, limits = {}, now = Date.now, onEvent = () => {}, log = () => {}, diskFree = defaultDiskFree } = {}) {
  if (!dir) throw new Error("sync-store: a folder is needed");
  const L = { ...DEFAULTS, ...limits };
  const emit = (e) => { try { onEvent({ type: "sync", ...e }); } catch { /* the audit tap must never break Sync */ } };
  let locked = false;
  function root() {
    if (!locked) { fs.mkdirSync(dir, { recursive: true }); lockDownDir(dir); locked = true; }      // throws when it cannot be made owner-only: nothing is stored then
    return dir;
  }
  const devDir = (d) => path.join(dir, d);
  const recDir = (d, key) => path.join(dir, d, key);
  const keyOf = (cli, sid) => cli + "-" + sid;
  const idsBad = (d, cli, sid) => (!DEVICE_RE.test(String(d || "")) ? "bad device" : !CLIS.includes(cli) ? "cli must be claude, codex or copilot" : !SID_RE.test(String(sid || "")) ? "sid must be a lowercase UUID" : "");
  let version = 0;                                                    // bumped on every write: the console's list is cached until it changes

  // ---- usage: bytes stored per device (text and pictures), counted once from the disk and then kept up to date
  const usage = new Map();                                            // deviceId -> { text, images, records }
  let totalKnown = false;
  const recordBytes = (cur) => Object.values(cur.parts || {}).reduce((a, p) => a + (p.storedBytes || 0), 0) + Object.values(cur.old || {}).reduce((a, p) => a + (p.storedBytes || 0), 0);
  function scanDevice(d) {
    const u = { text: 0, images: 0, records: 0 };
    let names = []; try { names = fs.readdirSync(devDir(d), { withFileTypes: true }); } catch { /* nothing yet */ }
    for (const n of names) {
      if (!n.isDirectory()) continue;
      if (n.name === "images") { try { for (const f of fs.readdirSync(path.join(devDir(d), "images"))) u.images += Math.max(0, sizeOf(path.join(devDir(d), "images", f))); } catch { /* none */ } continue; }
      u.records++; u.text += recordBytes(readJsonFile(path.join(devDir(d), n.name, "cursor.json"), {}));
    }
    return u;
  }
  const use = (d) => { if (!usage.has(d)) usage.set(d, scanDevice(d)); return usage.get(d); };
  const devices = () => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((n) => n.isDirectory() && DEVICE_RE.test(n.name)).map((n) => n.name); } catch { return []; } };
  function totalUsed() { if (!totalKnown) { for (const d of devices()) use(d); totalKnown = true; } let t = 0; for (const u of usage.values()) t += u.text + u.images; return t; }
  const deviceUsed = (d) => { const u = use(d); return u.text + u.images; };
  const quotaView = (d) => { const used = deviceUsed(d); return { used, limit: L.deviceBytes, warn: used >= L.deviceBytes * L.warnPct / 100, recordLimit: L.recordBytes, totalUsed: totalUsed(), totalLimit: L.totalBytes }; };
  // Would n more bytes fit? -> null, or the refusal (and an audit event: Sync stops there, never silently)
  function roomFor(d, n, info) {
    let r = null;
    if (deviceUsed(d) + n > L.deviceBytes) r = no(507, "quota", "this device's Sync space on this Server is full (" + Math.round(L.deviceBytes / MB) + " MB): Sync is paused until records are deleted or the limit is raised", { ...quotaView(d) });
    else if (totalUsed() + n > L.totalBytes) r = no(507, "quota_total", "this Server's Sync space for all devices is full (" + Math.round(L.totalBytes / MB) + " MB): Sync is paused", { ...quotaView(d) });
    else { const df = diskFree(dir); if (df && (df.free - n < L.diskFloorBytes || (df.total && (df.free - n) / df.total * 100 < L.diskFloorPct))) r = no(507, "disk_low", "this Server is low on disk space: Sync is paused"); }
    if (r) emit({ action: "stopped", why: r.code, device: info && info.name, deviceId: d, res: "blocked" });
    return r;
  }

  // ---- per-device files
  const tombFile = (d) => path.join(devDir(d), "tombstones.json");
  const tombs = (d) => { const t = readJsonFile(tombFile(d), {}); return { keys: t.keys && typeof t.keys === "object" ? t.keys : {}, reopened: t.reopened && typeof t.reopened === "object" ? t.reopened : {} }; };
  const saveTombs = (d, t) => { fs.mkdirSync(devDir(d), { recursive: true }); writeJsonFile(tombFile(d), { v: 1, keys: t.keys, reopened: t.reopened }); };
  const deviceFile = (d) => path.join(devDir(d), "device.json");
  function touchDevice(d, info) {
    const f = deviceFile(d), had = fs.existsSync(f), cur = readJsonFile(f, {}), t = now();
    const next = { v: 1, name: one((info && info.name) || cur.name, 80), os: one((info && info.os) || cur.os, 20), firstSync: cur.firstSync || t, lastSync: t };
    writeJsonFile(f, next);
    if (!had) emit({ action: "started", device: next.name, deviceId: d, res: "ok" });
  }
  const cursorOf = (d, key) => { const c = readJsonFile(path.join(recDir(d, key), "cursor.json"), {}); return { parts: c.parts && typeof c.parts === "object" ? c.parts : {}, old: c.old && typeof c.old === "object" ? c.old : {} }; };
  const saveCursor = (d, key, c) => writeJsonFile(path.join(recDir(d, key), "cursor.json"), { v: 1, parts: c.parts, old: c.old });
  const recordCount = (d) => use(d).records;
  // A part file shorter than its cursor says (a crash, disk trouble): the cursor and its chunk index are cut back to the whole lines still there, at a stored chunk's
  // end (the source offset of a line inside a chunk is not known), and the file to the same line. The Desktop's next append then gets 409 offset with that committed
  // offset and sends again from there. Lines from before the chunk index cannot be placed: the part goes back to 0. -> true when repaired, false when not needed;
  // null when the file could not be checked or read, or the cursor not saved (the part is then left as it was; only a file that is gone counts as lost).
  const shortLogged = new Set();
  function repairShort(d, key, cur, part) {
    const p = cur.parts[part], stored = p ? p.storedBytes || 0 : 0;
    if (!p || !stored) return false;
    const file = path.join(recDir(d, key), part + ".jsonl"), once = d + "/" + key + "/" + part + "/" + stored;
    const fail = (what, e) => { if (!shortLogged.has(once + "/fail")) { shortLogged.add(once + "/fail"); log("sync: " + key + "/" + part + " " + what + ": " + e.message); } return null; };
    let have;
    try { have = fs.statSync(file).size; } catch (e) { if (e.code !== "ENOENT") return fail("could not be checked against its cursor", e); have = 0; }      // only a file that is gone counts as lost
    if (have >= stored) return false;
    let buf = Buffer.alloc(0);
    try { if (have) buf = fs.readFileSync(file); } catch (e) { if (e.code !== "ENOENT") return fail("is shorter than its cursor says and could not be read", e); }
    let whole = 0; for (let i = buf.indexOf(10); i >= 0; i = buf.indexOf(10, i + 1)) whole++;
    const idx = Array.isArray(p.chunks) && p.chunks.every(indexEntryOk) ? p.chunks : [];      // a damaged index places nothing
    const before = (p.lines || 0) - idx.reduce((a, e) => a + e.n, 0);
    let lines = 0, at = 0, keep = 0;
    if (idx.length && before >= 0 && whole >= before && (before > 0 || idx[0].from === 0)) {      // the index's first start stands after the lines before it
      lines = before; at = idx[0].from;
      for (const e of idx) { if (e.from !== at || lines + e.n > whole) break; lines += e.n; at = e.to; keep++; }
    }
    let bytes = 0; for (let n = 0; n < lines; n++) bytes = buf.indexOf(10, bytes) + 1;
    // the cursor first, then the file: a cut that fails leaves a file longer than its cursor, which the next append cuts back (below in append)
    const u = use(d), next = { ...cur.parts, [part]: { gen: p.gen, committed: at, storedBytes: bytes, lines, chunks: idx.slice(0, keep) } };
    try { saveCursor(d, key, { parts: next, old: cur.old }); } catch (e) { return fail("is shorter than its cursor says and its cursor could not be saved", e); }
    cur.parts = next; version++; u.text -= stored - bytes;      // u was counted (from the cursors on disk) before this one changed
    try { if (have) fs.truncateSync(file, bytes); } catch (e) { fail("could not be cut back to its cursor yet", e); }
    if (!shortLogged.has(once)) { shortLogged.add(once); log("sync: " + key + "/" + part + " was shorter than its cursor said (" + have + " of " + stored + " bytes): cut back to " + lines + " whole lines, committed " + at + "; the Desktop sends the rest again"); }
    return true;
  }
  const repairRecord = (d, key, cur) => { for (const part of Object.keys(cur.parts)) repairShort(d, key, cur, part); return cur; };
  function ensureRecord(d, key, info) {
    const r = recDir(d, key);
    if (fs.existsSync(r)) return null;
    if (recordCount(d) >= L.maxRecords) return no(507, "too_many_records", "this device has " + L.maxRecords + " records on this Server: delete some first");
    root(); fs.mkdirSync(r, { recursive: true }); use(d).records++;
    touchDevice(d, info);
    return null;
  }

  // ---- what the Desktop asks for on connect and after any 409 (never on a timer)
  function state(d) {
    if (!DEVICE_RE.test(String(d || ""))) return no(400, "bad_request", "bad device");
    const records = [];
    let names = []; try { names = fs.readdirSync(devDir(d), { withFileTypes: true }); } catch { /* nothing yet */ }
    for (const n of names) {
      const m = /^(claude|codex|copilot)-(.+)$/.exec(n.name); if (!n.isDirectory() || !m || !SID_RE.test(m[2])) continue;
      const c = repairRecord(d, n.name, cursorOf(d, n.name)), meta = readJsonFile(path.join(recDir(d, n.name), "meta.json"), {});
      records.push({ cli: m[1], sid: m[2], metaRev: int(meta.metaRev) ? meta.metaRev : null, parts: Object.entries(c.parts).map(([part, p]) => ({ part, gen: p.gen, committed: p.committed })) });
    }
    const t = tombs(d);
    const tombstoned = Object.keys(t.keys).map((k) => { const m = /^(claude|codex|copilot)-(.+)$/.exec(k); return m ? { cli: m[1], sid: m[2], gen: t.keys[k].gen || 0 } : null; }).filter(Boolean);
    return { ok: true, records, tombstoned, quota: quotaView(d) };
  }

  // ---- meta.json
  function putMeta(d, cli, sid, body, info) {
    const bad = idsBad(d, cli, sid); if (bad) return no(400, "bad_request", bad);
    const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
    if (!int(b.metaRev, 1e12)) return no(400, "bad_request", "metaRev must be a whole number");
    if (b.recordSchema !== undefined && b.recordSchema !== 1) return no(400, "bad_request", "recordSchema must be 1");
    const key = keyOf(cli, sid);
    if (tombs(d).keys[key]) return no(410, "tombstoned", "this record was deleted on this Server; Sync again lifts that");
    const f = path.join(recDir(d, key), "meta.json"), cur = readJsonFile(f, null);
    if (cur && int(cur.metaRev)) { if (b.metaRev === cur.metaRev) return { ok: true, metaRev: cur.metaRev, unchanged: true }; if (b.metaRev < cur.metaRev) return no(409, "stale_meta", "a newer meta is already stored", { metaRev: cur.metaRev }); }
    const meta = { recordSchema: 1, cli, sid, metaRev: b.metaRev, receivedAt: now() };
    let hits = {};
    for (const [k, n] of Object.entries(META_TEXT)) if (typeof b[k] === "string") { const r = recheckLine(JSON.stringify({ v: one(b[k], n) })); if (r.ok) { meta[k] = JSON.parse(r.line).v; for (const [h, v] of Object.entries(r.hits)) hits[h] = (hits[h] || 0) + v; } }
    for (const k of META_NUM) if (int(b[k])) meta[k] = b[k];
    if (typeof b.ended === "boolean") meta.ended = b.ended;
    try { root(); } catch (e) { log("sync: the Sync folder could not be made owner-only: " + e.message); return no(503, "storage", "this Server cannot store records safely right now"); }
    const full = ensureRecord(d, key, info); if (full) return full;
    writeJsonFile(f, meta); version++;
    if (countHits(hits)) emit({ action: "redacted", count: countHits(hits), device: info && info.name, deviceId: d, res: "info" });
    return { ok: true, metaRev: meta.metaRev };
  }

  // ---- one chunk
  const drift = new Set();      // "<device>/<record>/<part>" whose resent chunk differed: logged once each, the set emptied past DRIFT_MAX like rateOk's buckets
  // Does the chunk's part below the committed offset match what is stored? -> { n } (how many of its lines are already stored), or { why } ("unknown": the start is
  // not a stored chunk's, or older than the index; "mismatch": other bytes). The stored chunks are contiguous (each starts where the one before ended), so walking
  // them from the chunk's start covers [from, min(to, committed)) exactly or not at all. A cursor from before the index has only its last chunk, matched whole.
  function storedPrefix(p, ch) {
    if (Array.isArray(p.chunks) && !p.chunks.every(indexEntryOk)) return { why: "unknown" };      // a damaged index (as repairShort): nothing can be checked, so a 409, never a TypeError
    const idx = Array.isArray(p.chunks) ? p.chunks : p.last && p.last.from === ch.from && p.last.to === ch.to ? [{ ...p.last, n: ch.lines.length }] : [], upTo = Math.min(ch.to, p.committed);
    let i = idx.findIndex((e) => e && e.from === ch.from), n = 0, at = ch.from;
    if (i < 0) return { why: "unknown" };
    for (; i < idx.length && idx[i].to <= upTo; i++) {
      const e = idx[i];
      if (e.from !== at || !int(e.n)) return { why: "unknown" };
      if (n + e.n > ch.lines.length || sha256(ch.lines.slice(n, n + e.n).join("\n")) !== e.sha256) return { why: "mismatch" };
      n += e.n; at = e.to;
    }
    if (at !== upTo) return { why: "unknown" };
    if (ch.to <= p.committed && n !== ch.lines.length) return { why: "mismatch" };
    return { n };
  }
  function append(d, cli, sid, part, c, info) {
    const bad = idsBad(d, cli, sid) || (!PART_RE.test(String(part || "")) ? "part must be main or sub-<name>" : ""); if (bad) return no(400, "bad_request", bad);
    const ch = c && typeof c === "object" ? c : {};
    if (!int(ch.gen, 1e9) || !int(ch.from) || !int(ch.to) || ch.to <= ch.from) return no(400, "bad_request", "gen, from and to must be whole numbers with to > from");
    if (!Array.isArray(ch.lines) || !ch.lines.length || ch.lines.length > MAX_LINES || !ch.lines.every((l) => typeof l === "string")) return no(400, "bad_request", "lines must be 1 to " + MAX_LINES + " strings");
    if (!SHA_RE.test(String(ch.sha256 || "")) || sha256(ch.lines.join("\n")) !== ch.sha256) return no(400, "bad_hash", "sha256 does not match the lines");
    const key = keyOf(cli, sid), t = tombs(d);
    if (t.keys[key]) return no(410, "tombstoned", "this record was deleted on this Server; Sync again lifts that");
    const cur = cursorOf(d, key);
    if (repairShort(d, key, cur, part) === null) return no(503, "storage", "this Server could not repair a record file");
    const p = cur.parts[part];
    let take = ch.lines, at = ch.from, hash = ch.sha256;      // what is stored: the whole chunk, or only its lines past committed
    if (!p) {
      const min = Math.max(int(t.reopened[key]) ? t.reopened[key] : 0, cur.old[part] ? (cur.old[part].gen || 0) + 1 : 0);      // after a crash mid-rotation the kept generation is in old
      if (ch.gen < min) return no(409, "stale_gen", "start again from 0 at gen " + min, { gen: min, committed: 0 });
      if (ch.from !== 0) return no(409, "offset", "nothing is stored for this part yet: start from 0", { gen: ch.gen, committed: 0 });
    } else if (ch.gen < p.gen) return no(409, "stale_gen", "the Server has a newer generation of this part", { gen: p.gen, committed: p.committed });
    else if (ch.gen === p.gen) {
      if (ch.from < p.committed) {
        const same = storedPrefix(p, ch);
        if (same.why) {
          const once = d + "/" + key + "/" + part + "/" + same.why;
          if (!drift.has(once)) { if (drift.size >= DRIFT_MAX) drift.clear(); drift.add(once); log("sync: a resent range of " + key + "/" + part + (same.why === "mismatch" ? " does not match the stored one (a newer ruleset on the Desktop?)" : " cannot be checked (it does not start on a stored chunk the Server still remembers)") + "; the stored copy is kept"); }
          return no(409, "offset", "that range does not match what this part has stored: send from where it ends", { gen: p.gen, committed: p.committed });
        }
        if (ch.to <= p.committed) return { ok: true, committed: p.committed, gen: p.gen, duplicate: true };
        take = ch.lines.slice(same.n); at = p.committed; hash = sha256(take.join("\n"));
      } else if (ch.from !== p.committed) return no(409, "offset", "that chunk does not start where this part ends", { gen: p.gen, committed: p.committed });
    } else if (ch.from !== 0) return no(409, "offset", "a new generation starts from 0", { gen: ch.gen, committed: 0 });
    // the same rules again, on this side (sync-redact.js): a line that is not one JSON object, or too long, refuses the whole chunk; a secret is redacted before it is stored
    const out = []; let hits = {};
    for (const l of take) {
      const r = recheckLine(l);
      if (!r.ok) return no(r.code === "line_too_large" ? 413 : 400, r.code, r.code === "line_too_large" ? "a line is over 512 KiB" : "every line must be one JSON object");
      out.push(r.line); for (const [k, v] of Object.entries(r.hits)) hits[k] = (hits[k] || 0) + v;
    }
    const data = out.length ? out.join("\n") + "\n" : "", n = Buffer.byteLength(data);      // an overlap whose new tail is only blank source lines stores nothing and moves committed
    const newGen = !!p && ch.gen > p.gen;
    const dropOld = newGen && cur.old[part] ? cur.old[part].storedBytes || 0 : 0;
    if (!p && !newGen && Object.keys(cur.parts).length >= L.maxParts) return no(413, "record_full", "this record has too many parts", { committed: 0 });
    if (n && recordBytes(cur) - dropOld + n > L.recordBytes) { emit({ action: "stopped", why: "record_full", device: info && info.name, deviceId: d, res: "blocked" }); return no(413, "record_full", "this record is over " + Math.round(L.recordBytes / MB) + " MB on this Server: its Sync stopped (what is here is kept)", { gen: p ? p.gen : ch.gen, committed: p && !newGen ? p.committed : 0 }); }
    const full = n ? roomFor(d, n - dropOld, info) : null; if (full) return { ...full, gen: p ? p.gen : ch.gen, committed: p && !newGen ? p.committed : 0 };
    try { root(); } catch (e) { log("sync: the Sync folder could not be made owner-only: " + e.message); return no(503, "storage", "this Server cannot store records safely right now"); }
    const fresh = ensureRecord(d, key, info); if (fresh) return fresh;
    const file = path.join(recDir(d, key), part + ".jsonl"), oldFile = path.join(recDir(d, key), part + ".old.jsonl");
    let base = p && !newGen ? p : null;
    if (newGen) {      // a rewritten source file: the old generation's text stays readable beside the new one until the new one has caught up
      // The cursor is saved as soon as the files have moved (the part is then "not started" and the old generation is p), so a crash here never unlinks the text it kept.
      if (cur.old[part]) { try { fs.unlinkSync(oldFile); } catch { /* gone */ } use(d).text -= dropOld; }
      try { fs.renameSync(file, oldFile); cur.old[part] = { gen: p.gen, committed: p.committed, storedBytes: p.storedBytes || 0 }; } catch { delete cur.old[part]; use(d).text -= p.storedBytes || 0; }
      delete cur.parts[part]; saveCursor(d, key, cur);
    }
    // a half-written append from before (a crash between the write and cursor.json) is cut back to what the cursor says
    const stored = base ? base.storedBytes || 0 : 0, have = sizeOf(file);
    if (have > stored) { try { fs.truncateSync(file, stored); } catch (e) { log("sync: could not cut back " + key + "/" + part + ": " + e.message); return no(503, "storage", "this Server could not repair a record file"); } }
    const fd = fs.openSync(file, "a");
    try { if (n) { fs.writeSync(fd, data); fs.fsyncSync(fd); } } finally { fs.closeSync(fd); }
    const grown = Math.max(0, have < 0 ? 0 : Math.min(have, stored)) + n;
    cur.parts[part] = { gen: ch.gen, committed: ch.to, storedBytes: grown, lines: (base ? base.lines || 0 : 0) + out.length,
      chunks: [...(base && Array.isArray(base.chunks) ? base.chunks.filter(indexEntryOk) : []), { from: at, to: ch.to, n: take.length, sha256: hash }].slice(-INDEX_CHUNKS) };
    use(d).text += grown - stored;
    const old = cur.old[part];
    if (old && ch.to >= old.committed) { try { fs.unlinkSync(oldFile); } catch { /* gone */ } use(d).text -= old.storedBytes || 0; delete cur.old[part]; }
    saveCursor(d, key, cur); version++;
    touchDevice(d, info);
    const nHits = countHits(hits);
    if (nHits) emit({ action: "redacted", count: nHits, device: info && info.name, deviceId: d, res: "info" });
    return { ok: true, committed: ch.to, gen: ch.gen, ...(nHits ? { redacted: nHits } : {}) };
  }

  // ---- pictures, content-addressed per device
  const imgDir = (d) => path.join(devDir(d), "images");
  const imageFile = (d, sha) => { for (const ext of Object.values(IMAGE_TYPES)) { const f = path.join(imgDir(d), sha + "." + ext); if (fs.existsSync(f)) return f; } return null; };
  function hasImage(d, sha) {
    if (!DEVICE_RE.test(String(d || "")) || !SHA_RE.test(String(sha || ""))) return no(400, "bad_request", "bad device or picture hash");
    return { ok: true, have: !!imageFile(d, sha) };
  }
  function putImage(d, sha, type, buf, info) {
    if (!DEVICE_RE.test(String(d || "")) || !SHA_RE.test(String(sha || ""))) return no(400, "bad_request", "bad device or picture hash");
    const ext = IMAGE_TYPES[String(type || "").toLowerCase()];
    if (!ext) return no(415, "bad_image", "a picture must be image/png, image/jpeg, image/gif or image/webp");
    if (!Buffer.isBuffer(buf) || !buf.length || buf.length > IMAGE_MAX) return no(413, "body_too_large", "a picture must be 1 byte to " + IMAGE_MAX / MB + " MiB");
    if (sha256(buf) !== sha) return no(400, "bad_hash", "the picture's SHA-256 is not its name");
    if (!MAGIC[ext](buf)) return no(415, "bad_image", "the picture is not the type it says");
    if (imageFile(d, sha)) return { ok: true, duplicate: true };
    const full = roomFor(d, buf.length, info); if (full) return full;
    try { root(); } catch (e) { log("sync: the Sync folder could not be made owner-only: " + e.message); return no(503, "storage", "this Server cannot store records safely right now"); }
    fs.mkdirSync(imgDir(d), { recursive: true });
    const f = path.join(imgDir(d), sha + "." + ext), tmp = f + "." + process.pid + ".tmp";
    fs.writeFileSync(tmp, buf); fs.renameSync(tmp, f);
    use(d).images += buf.length; version++;
    touchDevice(d, info);
    return { ok: true, stored: true };
  }
  // A picture for the console: { file, type } or null.
  function image(d, sha) {
    if (!DEVICE_RE.test(String(d || "")) || !SHA_RE.test(String(sha || ""))) return null;
    const f = imageFile(d, sha); if (!f) return null;
    const ext = path.extname(f).slice(1); return { file: f, type: Object.keys(IMAGE_TYPES).find((k) => IMAGE_TYPES[k] === ext) };
  }

  // ---- deletes
  function remove(d, cli, sid, { by = "device", clear = false, device: name = "" } = {}) {
    const bad = idsBad(d, cli, sid); if (bad) return no(400, "bad_request", bad);
    const key = keyOf(cli, sid), r = recDir(d, key), cur = cursorOf(d, key), existed = fs.existsSync(r);
    const t = tombs(d);
    if (clear) {      // the Desktop's "Sync again": the tombstone goes, and the record starts over at a generation above any it had
      const was = t.keys[key];
      if (!was) return { ok: true, cleared: false };
      delete t.keys[key]; t.reopened[key] = (int(was.gen) ? was.gen : 0) + 1;
      saveTombs(d, t); version++;
      emit({ action: "resumed", device: name, deviceId: d, res: "info" });
      return { ok: true, cleared: true, gen: t.reopened[key] };
    }
    const gen = Math.max(0, ...Object.values(cur.parts).map((p) => p.gen || 0), ...Object.values(cur.old).map((p) => p.gen || 0));
    if (existed) { use(d); try { fs.rmSync(r, { recursive: true, force: true }); } catch (e) { log("sync: could not delete " + key + ": " + e.message); return no(500, "storage", "could not delete that record"); } const u = use(d); u.text -= recordBytes(cur); u.records = Math.max(0, u.records - 1); }
    if (!existed && !fs.existsSync(devDir(d))) return { ok: true, deleted: false };
    t.keys[key] = { gen, at: now(), by: one(by, 80) }; delete t.reopened[key];
    try { root(); saveTombs(d, t); } catch (e) { log("sync: could not write the tombstone for " + key + ": " + e.message); return no(500, "storage", "deleted, but the tombstone could not be written"); }
    version++;
    emit({ action: "deleted", by: one(by, 80), device: name || readJsonFile(deviceFile(d), {}).name || "", deviceId: d, res: "ok" });
    return { ok: true, deleted: existed };
  }
  // keepTombstones: the device is still paired, so each of its records is tombstoned (it must not come back by itself); a revoked device's folder goes whole.
  function removeDevice(d, { by = "you", keepTombstones = false, device: name = "" } = {}) {
    if (!DEVICE_RE.test(String(d || ""))) return no(400, "bad_request", "bad device");
    if (!fs.existsSync(devDir(d))) return { ok: true, records: 0 };
    name = name || readJsonFile(deviceFile(d), {}).name || "";
    let n = 0;
    if (keepTombstones) {
      const t = tombs(d);
      for (const e of fs.readdirSync(devDir(d), { withFileTypes: true })) {
        const m = /^(claude|codex|copilot)-(.+)$/.exec(e.name); if (!e.isDirectory() || !m) continue;
        const cur = cursorOf(d, e.name), gen = Math.max(0, ...Object.values(cur.parts).map((p) => p.gen || 0), ...Object.values(cur.old).map((p) => p.gen || 0));      // as remove(): after a crash mid-rotation the kept generation is in old
        fs.rmSync(path.join(devDir(d), e.name), { recursive: true, force: true }); t.keys[e.name] = { gen, at: now(), by: one(by, 80) }; delete t.reopened[e.name]; n++;
      }
      fs.rmSync(imgDir(d), { recursive: true, force: true });
      saveTombs(d, t);
    } else {
      for (const e of fs.readdirSync(devDir(d), { withFileTypes: true })) if (e.isDirectory() && e.name !== "images") n++;
      fs.rmSync(devDir(d), { recursive: true, force: true });
    }
    usage.delete(d); if (keepTombstones) usage.set(d, { text: 0, images: 0, records: 0 }); version++;
    emit({ action: "device_deleted", records: n, by: one(by, 80), device: name, deviceId: d, res: "ok" });
    return { ok: true, records: n };
  }

  // ---- the console's read-only view
  let listed = { version: -1, out: null };
  function list() {
    if (listed.version === version && listed.out) return listed.out;
    const devs = [], records = [];
    for (const d of devices()) {
      const info = readJsonFile(deviceFile(d), {}), u = use(d);
      let count = 0;
      for (const e of fs.readdirSync(devDir(d), { withFileTypes: true })) {
        const m = /^(claude|codex|copilot)-(.+)$/.exec(e.name); if (!e.isDirectory() || !m || !SID_RE.test(m[2])) continue;
        const meta = readJsonFile(path.join(devDir(d), e.name, "meta.json"), {}), cur = cursorOf(d, e.name);
        const at = int(meta.receivedAt) ? meta.receivedAt : 0;
        records.push({ deviceId: d, cli: m[1], sid: m[2], name: one(meta.name, 120), title: one(meta.title, 200), cwd: one(meta.cwd, 1000), project: one(meta.project, 200), model: one(meta.model, 120), account: one(meta.account, 60),
          createdAt: int(meta.createdAt) ? meta.createdAt : 0, lastActiveAt: int(meta.lastActiveAt) ? meta.lastActiveAt : at, turns: int(meta.turns) ? meta.turns : 0, ended: meta.ended === true, bytes: recordBytes(cur),
          syncedAt: Math.max(at, ...Object.keys(cur.parts).map((pt) => { try { return Math.round(fs.statSync(path.join(devDir(d), e.name, pt + ".jsonl")).mtimeMs); } catch { return 0; } })) });
        count++;
      }
      devs.push({ id: d, name: one(info.name, 80) || "Unknown device", os: one(info.os, 20), firstSync: info.firstSync || 0, lastSync: info.lastSync || 0, records: count, used: u.text + u.images, images: u.images, limit: L.deviceBytes, warn: u.text + u.images >= L.deviceBytes * L.warnPct / 100 });
    }
    records.sort((a, b) => (b.lastActiveAt || b.syncedAt) - (a.lastActiveAt || a.syncedAt));
    listed = { version, out: { devices: devs, records, limits: { recordBytes: L.recordBytes, deviceBytes: L.deviceBytes, totalBytes: L.totalBytes, warnPct: L.warnPct }, totalUsed: totalUsed() } };
    return listed.out;
  }
  // One record's text for the readers: the main part's newest maxBytes (from a line start), and its meta. The old generation stands in while the new one is shorter.
  // A part file shorter than its cursor is repaired first (repairShort), as on the Desktop's state call.
  function record(d, cli, sid, { maxBytes = 8 * MB } = {}) {
    const bad = idsBad(d, cli, sid); if (bad) return no(400, "bad_request", bad);
    const key = keyOf(cli, sid), r = recDir(d, key);
    if (!fs.existsSync(r)) return no(404, "not_found", "no such synced record");
    const meta = readJsonFile(path.join(r, "meta.json"), {}), cur = repairRecord(d, key, cursorOf(d, key));
    const file = cur.old.main && fs.existsSync(path.join(r, "main.old.jsonl")) ? path.join(r, "main.old.jsonl") : path.join(r, "main.jsonl");
    let text = "", cut = false;
    try {
      const size = sizeOf(file);
      if (size > 0) {
        const len = Math.min(size, maxBytes), buf = Buffer.alloc(len), fd = fs.openSync(file, "r");
        try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
        text = buf.toString("utf8"); cut = size > len; if (cut) text = text.replace(/^[^\n]*\n/, "");
      }
    } catch (e) { return no(500, "storage", "could not read that record"); }
    return { ok: true, meta, text, cut, device: readJsonFile(deviceFile(d), {}) };
  }

  return { state, putMeta, append, hasImage, putImage, image, remove, removeDevice, list, record, quota: quotaView, limits: () => ({ ...L }), _usage: usage };
}

// ---- HTTP (server.js hands this every request gate.js let in as route "sync": a paired device's sync-scope token, Tailscale identity checked). The device is the token's, never the URL's.
const REC = /^\/api\/v2\/sync\/records\/([a-z]+)\/([^/]+)(?:\/(meta|parts\/([^/]+)))?$/;
const IMG = /^\/api\/v2\/sync\/images\/([^/]+)$/;
function createSyncApi({ store, pairing = null, readBody, sendJson, writeOk = () => false, enabled = () => true, now = Date.now, log = () => {} }) {
  const buckets = new Map();      // deviceId -> { tokens, at }
  function rateOk(d) {
    const t = now(), b = buckets.get(d) || { tokens: RATE_BURST, at: t };
    b.tokens = Math.min(RATE_BURST, b.tokens + ((t - b.at) / 1000) * RATE_PER_S); b.at = t;
    if (buckets.size > 200) buckets.clear();
    if (b.tokens < 1) { buckets.set(d, b); return false; }
    b.tokens -= 1; buckets.set(d, b); return true;
  }
  const answer = (res, r) => { const { status, ...body } = r; return sendJson(res, r.ok ? 200 : status || 400, body); };
  const refuse = (res, status, code, error, extra = {}) => sendJson(res, status, { ok: false, code, error, ...extra });
  // A storage error (ENOSPC, EPERM, EBUSY on a Windows rename) in append, putImage, the cursor or the tombstones: logged, and the Desktop is told 503 storage (it retries later),
  // never left hanging on an unhandled rejection.
  async function handle(req, res, url, d) {
    try { return await handleOne(req, res, url, d); } catch (e) {
      log("sync: a request failed (" + String((e && (e.code || e.message)) || e).slice(0, 80) + "): answered 503 storage");
      if (!res.headersSent) { try { return refuse(res, 503, "storage", "the Server could not store that: try again later"); } catch { /* the socket is gone */ } }
      try { res.end(); } catch { /* the socket is gone */ }
    }
  }
  async function handleOne(req, res, url, d) {
    if (!d) return refuse(res, 401, "token_expired", "a sync access token is needed");
    if (!enabled()) return refuse(res, 403, "sync_disabled", "this Server is not accepting Sync");
    if (String(req.headers["byx-sync"] || "") !== "1") return refuse(res, 426, "unsupported_version", "send Byx-Sync: 1", { versions: [1] });
    const enc = String(req.headers["content-encoding"] || "identity").toLowerCase(); if (enc !== "identity") return refuse(res, 415, "bad_request", "Content-Encoding is not supported");
    if (!rateOk(d)) { res.setHeader("Retry-After", "1"); return refuse(res, 429, "rate_limited", "too many Sync requests: slow down"); }
    const info = pairing && pairing.get ? pairing.get(d) : null;
    const p = url.pathname, m = REC.exec(p), im = IMG.exec(p);
    const read = async (limit, as = "json") => { try { return { v: await readBody(req, { limit, as }) }; } catch (e) { const code = e && e.code === "too_large" ? "body_too_large" : e && e.code === "bad_json" ? "bad_request" : "bad_request"; if (code === "body_too_large") res.setHeader("Connection", "close"); refuse(res, code === "body_too_large" ? 413 : 400, code, code === "body_too_large" ? "the request is too large: send a smaller chunk" : "the body must be JSON"); return null; } };
    const json = /^application\/json/i;
    if (p === "/api/v2/sync/state") { if (req.method !== "GET") return refuse(res, 405, "bad_request", "GET only"); return answer(res, store.state(d)); }
    if (m && m[3] === "meta") {
      if (req.method !== "PUT") return refuse(res, 405, "bad_request", "PUT only");
      if (!writeOk(req, json)) return refuse(res, 403, "bad_request", "forbidden: send X-Byx: 1 and JSON");
      const b = await read(META_BODY); if (!b) return;
      return answer(res, store.putMeta(d, m[1], m[2], b.v, info));
    }
    if (m && m[4] !== undefined) {
      if (req.method !== "POST") return refuse(res, 405, "bad_request", "POST only");
      if (!writeOk(req, json)) return refuse(res, 403, "bad_request", "forbidden: send X-Byx: 1 and JSON");
      const b = await read(CHUNK_BODY); if (!b) return;
      return answer(res, store.append(d, m[1], m[2], m[4], b.v, info));
    }
    if (m && m[3] === undefined) {
      if (req.method !== "DELETE") return refuse(res, 405, "bad_request", "DELETE only");
      if (String(req.headers["x-byx"] || "") !== "1") return refuse(res, 403, "bad_request", "forbidden: send X-Byx: 1");
      return answer(res, store.remove(d, m[1], m[2], { by: "the device", clear: url.searchParams.get("tombstone") === "clear", device: info ? info.name : "" }));
    }
    if (im) {
      if (req.method === "GET") return answer(res, store.hasImage(d, im[1]));
      if (req.method !== "PUT") return refuse(res, 405, "bad_request", "GET or PUT only");
      if (!writeOk(req, /^image\/(png|jpeg|gif|webp)$/i)) return refuse(res, 403, "bad_request", "forbidden: send X-Byx: 1 and an image Content-Type");
      const b = await read(IMAGE_MAX, "raw"); if (!b) return;
      return answer(res, store.putImage(d, im[1], String(req.headers["content-type"] || ""), b.v, info));
    }
    return refuse(res, 404, "not_found", "not found");
  }
  return { handle };
}

module.exports = { createSyncStore, createSyncApi, createAcceptSwitch, limitsFrom, DEFAULTS, CLIS, SID_RE, PART_RE, SHA_RE, IMAGE_TYPES, CHUNK_BODY, META_BODY, IMAGE_MAX, RATE_BURST, RATE_PER_S, MAX_LINES, INDEX_CHUNKS };
