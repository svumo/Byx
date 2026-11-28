"use strict";
// Sync, Byx Desktop's side (spec 8, "Sync protocol"; research/12-sync-protocol-strawman.md sections 2-3): the desktop engine copies its Local sessions' Session
// records (the CLI's own transcript of each chat, the files the chat log reads) to each Linked Server whose Sync is on, one way, append-only.
// Nothing leaves this computer before every line is cleaned with sync-redact.js (the 17 secret rules, opaque signatures dropped, long strings clipped).
//
//   createSyncOut({ dir, sources, tokens, fetch, now, log, deviceName, engineVersion, onStatus, setTimer, clearTimer, watch }) -> out
//     settings()                          the per-Server choices: [{ origin, on, images, backfill, since }]  (owner-only <dir>/settings.json)
//     set(origin, { on, images, backfill })  switch Sync on or off, Include images, the 30-day backfill (read when Sync goes on)
//     drop(origin)                        an unlinked or revoked Server: its choice and cursor go (a new link starts with Sync off)
//     resume(origin)                      after a pause (quota, revoked, switched off on the Server): try again now
//     forget(cli, sid)                    "Also delete the copy on my Servers": a tombstone on every Server it went to; this record is never sent again -> { deleting }
//     kick(why)                           something changed (a file, a chat's state): a pass soon (3 s debounce); "turn", "start" and "shell" at once
//     status()                            per Server: { origin, on, images, backfill, since, state, reason, waiting, records, full, refused, lastAt } (states below)
//                                         refused: records stopped because the Server refused a part for good (400, or a 413 other than record_full); the pass goes on without them
//     stop()
//   createShellTokens({ send, timeoutMs }) -> { tokenFor(origin, fresh), onMessage(m), forget(origin) }
//     The Sync tokens come from Byx Desktop's shell (desktop/src-tauri/src/linked.rs sync_token), which holds the device key in the OS keychain and signs for them.
//     The engine asks over the shell's own socket (server.js shellClients): { type: "desktop_sync_token_need", rid, origin, fresh } and the shell answers
//     { type: "desktop_sync_token", rid, origin, token, expiresAt } or { type: "desktop_sync_token", rid, origin, code, error }. The engine never holds the key;
//     a Sync token (scope "sync") only appends to this device's own records on that Server (gate.js, sync-store.js), and is kept in memory only.
//     Local messages between the engine and its shell: not part of src/protocol.ts (nothing on a Server's wire).
//
// Per Server, a cursor file (owner-only, <dir>/server-<hash of the origin>.json, written whole): for each record (cli-sid) and part { gen, srcOffset, headHash, headLen },
// the meta it last sent (metaRev and a hash of the fields), why it stopped (tombstoned on the Server, over the record limit, deleted here), and the deletes not yet sent.
// Chunks carry SOURCE byte offsets (from, to), so a retry is a duplicate the Server answers 200, and a restart carries on from the cursor. A file that got shorter, or
// whose first bytes changed, was rewritten: the next generation starts again from 0. GET /api/v2/sync/state is asked once per run and after a 409 loop, never on a timer.
//
// When: a pass on a chat's state change (server.js hands every v2_term_state here; a turn that ended goes at once), on a change of a live chat's transcript
// (fs.watch, debounced 3 s), when Sync is switched on and when the shell connects. Never on a timer at idle: only a failed pass (no network) tries again after
// 30 s, 2 min and 10 min, then waits for the next change.
//
// Which records: the Local sessions of claude, codex and copilot with the CLI's own session id (a UUID) and a transcript on disk. With backfill off, the ones used
// at or after the moment Sync was switched on for that Server; with backfill on, also the ones used in the 30 days before it. A record goes whole (from its start).
// A CLI deleting its own old transcripts never deletes the Server's copy.
//
// States: "off" (Sync off), "pending" (copying, or waiting for the app's shell), "synced" (up to date), "paused" (the Server's space is full, it does not accept
// Sync, this device was removed, or the 30-day re-confirm is due: reason says which and what to do), "error" (could not reach it: tried again later).
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { cleanLine, redactText, sha256, RULES_VERSION } = require("./sync-redact");
const { lockDownDir } = require("./secure-file");

const ORIGIN_RE = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}ts\.net(?::[1-9]\d{0,4})?$/;      // web/src/lib/transport.js SERVER_RE
const CLIS = Object.freeze(["claude", "codex", "copilot"]);
const SID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;          // sync-store.js SID_RE
const PART_RE = /^(?:main|sub-[A-Za-z0-9_-]{1,64})$/;
const IMAGE_TYPES = Object.freeze(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const DAY = 24 * 60 * 60 * 1000, BACKFILL_MS = 30 * DAY;
const DEBOUNCE_MS = 3000, RETRY_MS = Object.freeze([30000, 120000, 600000]);
const HEAD_BYTES = 4096;                       // the generation check: a hash of the file's first bytes
const READ_BYTES = 1024 * 1024;                // read from the source this much at a time
const CHUNK_BYTES = 2 * 1024 * 1024 - 32 * 1024, CHUNK_LINES = 5000;      // one chunk's JSON body (the lines as escaped JSON strings): under the Server's 2 MiB and 50000 lines
const MAX_LINE_READ = 16 * 1024 * 1024;        // a single source line longer than this goes as a stub without being read whole
const MAX_WATCHES = 32, MAX_SUBAGENTS = 20;
const HTTP_MS = 30000;

const one = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, n);
const int = (v) => Number.isSafeInteger(v) && v >= 0;
const isOrigin = (o) => typeof o === "string" && ORIGIN_RE.test(o) && Number((/:(\d+)$/.exec(o) || [])[1] || 443) <= 65535;
const readJson = (f, fallback) => { try { const j = JSON.parse(fs.readFileSync(f, "utf8")); return j && typeof j === "object" && !Array.isArray(j) ? j : fallback; } catch { return fallback; } };
// Written whole or not at all (a temporary file, then a rename). Owner-only through the folder (lockDownDir below: inherited on Windows, a default ACL on Linux)
// and the engine's umask 077 (secure-file.js ownerOnlyProcess), as sync-store.js does: no ACL call per write.
function writeJson(f, o) { const tmp = f + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(o)); fs.renameSync(tmp, f); }
const fileHash = (fd, len) => { const b = Buffer.alloc(len); const n = len ? fs.readSync(fd, b, 0, len, 0) : 0; return crypto.createHash("sha256").update(b.subarray(0, n)).digest("hex"); };
const serverName = (origin) => String(origin || "").replace(/^https:\/\//, "").split(/[.:]/)[0] || "the Server";

// Why Sync paused, in words for the person (the Server's own words are used where it sends them).
const PAUSE_WORDS = {
  device_removed: (n) => n + " removed this device: Sync stopped. The copies already there stay until they are deleted on " + n + ".",
  reconfirm_required: (n) => "30 days have passed: re-confirm this device for " + n + " in Settings to carry on syncing.",
  wrong_machine: (n) => n + " sees this device on another tailnet machine: link it again from this one.",
  wrong_scope: (n) => n + " refused this app's Sync token. Update this app or " + n + ".",
  sync_disabled: (n) => n + " is not accepting Sync right now (switched off in its settings).",
  unsupported_version: (n) => n + " speaks another version of Sync. Update this app or " + n + ".",
  not_linked: (n) => n + " is not linked any more.",
};
const TOKEN_PAUSES = new Set(["reconfirm_required", "not_linked"]);      // fixed elsewhere (Settings): asked again at most once a TOKEN_PAUSE_MS per Server, or at once on Resume or a new choice; the others wait for Resume or a restart
const TOKEN_PAUSE_MS = 60000;
// A refusal of one part that sending it again cannot change (the Server will never take those bytes): that record stops, the pass goes on to the next one.
const REFUSED_FOR_GOOD = (status, code) => status === 400 || (status === 413 && code !== "record_full");

class Stop extends Error { constructor(kind, code, message) { super(message); this.kind = kind; this.code = code; } }      // kind: "pause" | "error" | "wait"

// timeoutMs: above the shell's own worst case (two 10 s requests to the Server plus its op lock). A timeout while the shell's socket took the request is an "error"
// (the retry timer runs); with no shell socket at all it is a "wait" (the shell's connect kicks a pass).
function createShellTokens({ send, timeoutMs = 30000, now = Date.now } = {}) {
  const cache = new Map(), waits = new Map();      // origin -> { token, expiresAt }; rid -> { origin, done }
  let n = 0;
  return {
    /** A Sync token for one Server: from memory while more than a minute is left, else asked of the shell. Rejects with a Stop. */
    tokenFor(origin, fresh = false) {
      const t = cache.get(origin);
      if (!fresh && t && t.expiresAt > now() + 60000) return Promise.resolve(t.token);
      cache.delete(origin);
      const rid = "st" + (++n) + "-" + now().toString(36);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waits.delete(rid); reject(new Stop("error", "shell_timeout", "This app did not get a Sync token for " + serverName(origin) + " in time: Sync tries again later.")); }, timeoutMs);
        waits.set(rid, { origin, done: (m) => {
          clearTimeout(timer); waits.delete(rid);
          if (typeof m.token === "string" && /^byxs1\.[\x21-\x7e]{10,400}$/.test(m.token)) { cache.set(origin, { token: m.token, expiresAt: int(m.expiresAt) ? m.expiresAt : now() + 10 * 60000 }); return resolve(m.token); }
          const code = typeof m.code === "string" ? m.code.slice(0, 40) : "failed";
          if (code === "unreachable") return reject(new Stop("error", code, "Can't reach " + serverName(origin) + " now: Sync tries again later."));
          return reject(new Stop("pause", code, PAUSE_WORDS[code] ? PAUSE_WORDS[code](serverName(origin)) : typeof m.error === "string" && m.error ? m.error.slice(0, 300) : "This app could not get a Sync token for " + serverName(origin) + "."));
        } });
        if (!send({ type: "desktop_sync_token_need", rid, origin, fresh: !!fresh })) { clearTimeout(timer); waits.delete(rid); reject(new Stop("wait", "no_shell", "waiting for the app")); }
      });
    },
    /** A message from the shell's socket: true when it was a Sync token answer. */
    onMessage(m) {
      if (!m || m.type !== "desktop_sync_token" || typeof m.rid !== "string") return false;
      const w = waits.get(m.rid); if (w && w.origin === m.origin) w.done(m);
      return true;
    },
    forget(origin) { cache.delete(origin); },
  };
}

function createSyncOut({ dir, sources, tokens, fetch: fetchImpl = globalThis.fetch, now = Date.now, log = () => {}, deviceName = "", engineVersion = "", onStatus = () => {},
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (t) => clearTimeout(t), watch = (f, fn) => fs.watch(f, { persistent: false }, fn) }) {
  if (!dir) throw new Error("sync-desktop: a folder is needed");
  let locked = false;
  const root = () => { if (!locked) { fs.mkdirSync(dir, { recursive: true }); lockDownDir(dir); locked = true; } return dir; };
  const settingsFile = () => path.join(dir, "settings.json");
  const cursorFile = (origin) => path.join(dir, "server-" + crypto.createHash("sha256").update(origin).digest("hex").slice(0, 24) + ".json");

  // ---- the per-Server choice (the engine copies, so the engine keeps what it copies where; the console only asks)
  function readSettings() {
    const j = readJson(settingsFile(), {}), out = {};
    for (const [o, v] of Object.entries(j.servers && typeof j.servers === "object" ? j.servers : {})) if (isOrigin(o) && v && typeof v === "object") out[o] = { on: v.on === true, images: v.images !== false, backfill: v.backfill === true, since: int(v.since) ? v.since : 0 };
    return out;
  }
  const prefs = readSettings();
  const savePrefs = () => { root(); writeJson(settingsFile(), { v: 1, servers: prefs }); };

  // ---- per-Server run state (memory) and cursor (disk)
  const runs = new Map();      // origin -> { state, reason, busy, again, tries, retry, stated, images, lastAt, waiting, records, full, refused, paused, pausedAt }
  const runOf = (o) => { let r = runs.get(o); if (!r) { r = { state: "pending", reason: "", busy: false, again: false, tries: 0, retry: null, stated: false, images: new Set(), lastAt: 0, waiting: 0, records: 0, full: 0, refused: 0, paused: "", pausedAt: 0 }; runs.set(o, r); } return r; };
  const cursors = new Map();
  function cursorOf(o) {
    let c = cursors.get(o);
    if (!c) { const j = readJson(cursorFile(o), {}); c = { records: j.records && typeof j.records === "object" ? j.records : {}, deletes: Array.isArray(j.deletes) ? j.deletes.filter((d) => d && CLIS.includes(d.cli) && SID_RE.test(String(d.sid))) : [], lastAt: int(j.lastAt) ? j.lastAt : 0 }; cursors.set(o, c); }
    return c;
  }
  // a Server unlinked while a pass ran (drop): nothing of it is written again
  const saveCursor = (o) => { if (!Object.hasOwn(prefs, o)) return; const c = cursorOf(o); root(); writeJson(cursorFile(o), { v: 1, origin: o, records: c.records, deletes: c.deletes, lastAt: c.lastAt }); };

  function status() {
    return Object.entries(prefs).map(([origin, p]) => {
      const r = runs.get(origin);
      return { origin, on: p.on, images: p.images, backfill: p.backfill, since: p.since, state: !p.on ? "off" : r ? r.state : "pending", reason: p.on && r ? r.reason : "",
        waiting: r ? r.waiting : 0, records: r ? r.records : 0, full: r ? r.full : 0, refused: r ? r.refused : 0, lastAt: (r && r.lastAt) || cursorOf(origin).lastAt || 0 };
    });
  }
  let told = "";
  const tell = () => { const s = status(), k = JSON.stringify(s); if (k === told) return; told = k; try { onStatus(s); } catch { /* telling the console must never stop Sync */ } };
  const setState = (o, state, reason = "") => { if (!Object.hasOwn(prefs, o)) return; const r = runOf(o); r.state = state; r.reason = reason; tell(); };

  // ---- one request with the Sync token (a fresh one once after token_expired); a 429 waits Retry-After; the refusals that pause
  async function call(o, method, p, { json, body, type } = {}) {
    let fresh = false;
    for (let attempt = 0; ; attempt++) {
      const token = await tokens.tokenFor(o, fresh);
      const headers = { authorization: "Bearer " + token, "byx-sync": "1" };
      if (method !== "GET") headers["x-byx"] = "1";
      let payload;
      if (json !== undefined) { headers["content-type"] = "application/json"; payload = JSON.stringify(json); }
      else if (body !== undefined) { headers["content-type"] = type; payload = body; }
      let res, j = null;
      const ac = new AbortController(), t = setTimeout(() => ac.abort(), HTTP_MS);
      try { res = await fetchImpl(o + p, { method, headers, body: payload, signal: ac.signal, redirect: "error" }); j = await res.json().catch(() => null); }
      catch { throw new Stop("error", "unreachable", "Can't reach " + serverName(o) + " now: Sync tries again later."); }
      finally { clearTimeout(t); }
      const code = j && typeof j.code === "string" ? j.code : "";
      if (res.status === 429 && attempt < 6) { const s = Math.min(10, Math.max(1, +res.headers.get("retry-after") || 1)); await new Promise((ok) => setTimeout(ok, s * 1000)); continue; }
      if (res.status === 401 && (code === "token_expired" || !code) && !fresh) { fresh = true; if (tokens.forget) tokens.forget(o); continue; }
      if ((res.status === 401 || res.status === 403 || res.status === 426) && PAUSE_WORDS[code]) throw new Stop("pause", code, PAUSE_WORDS[code](serverName(o)));
      if (res.status === 507) throw new Stop("pause", code || "quota", j && typeof j.error === "string" && j.error ? serverName(o) + ": " + j.error.slice(0, 300) : serverName(o) + " has no room for more: Sync is paused.");
      if (res.status === 401 || res.status === 403) throw new Stop("pause", code || "refused", serverName(o) + " refused Sync (" + (code || res.status) + ").");
      if (res.status >= 500) throw new Stop("error", "server_error", serverName(o) + " had a problem (" + res.status + "): Sync tries again later.");
      return { status: res.status, json: j || {}, code };
    }
  }

  // ---- which records, and their parts
  function syncable(src, p) {
    if (!src || !CLIS.includes(src.cli) || !SID_RE.test(String(src.sid || "")) || !src.file) return false;
    const from = p.since - (p.backfill ? BACKFILL_MS : 0);
    let mtime = 0; try { mtime = fs.statSync(src.file).mtimeMs; } catch { return false; }
    return Math.max(mtime, src.lastActiveAt || 0) >= from;
  }
  function partsOf(src) {
    const out = [{ part: "main", file: src.file }];
    if (src.cli === "claude" && /\.jsonl$/.test(src.file)) {      // Claude Code's subagents: <transcript without .jsonl>/subagents/*.jsonl
      const sub = path.join(src.file.slice(0, -6), "subagents");
      let names = []; try { names = fs.readdirSync(sub, { withFileTypes: true }); } catch { /* none */ }
      for (const n of names) {
        if (out.length > MAX_SUBAGENTS || !n.isFile() || !/\.jsonl$/.test(n.name)) continue;
        const part = "sub-" + n.name.slice(0, -6).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
        if (PART_RE.test(part) && !out.some((x) => x.part === part)) out.push({ part, file: path.join(sub, n.name) });
      }
    }
    return out;
  }
  // The next chunk of whole lines from the source offset "from", cleaned: { to, lines, images: Map(sha -> { buf, type }) }, { skip } (only blank lines), or null (nothing whole yet).
  function nextChunk(fd, size, from, withImages) {
    const lines = [], images = new Map();
    let mine = new Map();      // the pictures of the line being read: kept only if that line goes in this chunk
    const image = withImages ? (buf, type) => { const t = String(type).toLowerCase(); if (!IMAGE_TYPES.includes(t)) return null; const h = sha256(buf); mine.set(h, { buf, type: t }); return h; } : undefined;
    let cur = from, bytes = 0, buf = Buffer.alloc(0), bufAt = from;      // buf holds the source bytes from bufAt
    while (cur < size && lines.length < CHUNK_LINES && bytes < CHUNK_BYTES) {
      const nl = buf.indexOf(10, cur - bufAt);
      if (nl >= 0) {
        const raw = buf.toString("utf8", cur - bufAt, nl);
        if (raw.trim()) {
          mine = new Map();
          const r = cleanLine(raw, { image }), size = Buffer.byteLength(JSON.stringify(r.line)) + 1;      // as it goes in the body: quotes and backslashes escaped
          if (lines.length && bytes + size > CHUNK_BYTES) break;      // the next chunk starts with it
          lines.push(r.line); bytes += size; for (const [k, v] of mine) images.set(k, v);
        }
        cur = bufAt + nl + 1;
        continue;
      }
      const have = bufAt + buf.length;
      if (have >= size) break;      // a half-written last line: it goes once it is whole
      if (have - cur >= MAX_LINE_READ) {      // one huge line: find its end without holding it, and send a stub in its place
        let pos = have, end = -1; const b = Buffer.alloc(READ_BYTES);
        while (pos < size) { const n = fs.readSync(fd, b, 0, Math.min(READ_BYTES, size - pos), pos); if (!n) break; const i = b.subarray(0, n).indexOf(10); if (i >= 0) { end = pos + i; break; } pos += n; }
        if (end < 0) break;
        const stub = JSON.stringify({ byxOmitted: "too-large", bytes: end - cur }); lines.push(stub); bytes += stub.length + 1;
        cur = end + 1; buf = Buffer.alloc(0); bufAt = cur;
        continue;
      }
      const step = Math.min(READ_BYTES, size - have), b = Buffer.alloc(step), n = fs.readSync(fd, b, 0, step, have);
      if (!n) break;
      buf = Buffer.concat([buf.subarray(cur - bufAt), b.subarray(0, n)]); bufAt = cur;
    }
    if (!lines.length) return cur > from ? { skip: cur } : null;
    return { to: cur, lines, images };
  }

  // Pictures go after the text lines they belong to, by SHA-256: the Server is asked whether it has each one, and only the ones it lacks are sent.
  async function sendImages(o, imgs) {
    const r = runOf(o);
    for (const [h, im] of imgs) {
      if (r.images.has(h)) continue;
      const have = await call(o, "GET", "/api/v2/sync/images/" + h);
      if (have.status === 200 && have.json.have === true) { r.images.add(h); continue; }
      const put = await call(o, "PUT", "/api/v2/sync/images/" + h, { body: im.buf, type: im.type });
      if (put.status === 200) r.images.add(h);
      else throw new Stop("error", put.code || "refused", serverName(o) + " did not take a picture (" + (put.code || put.status) + "): Sync tries again later.");
    }
  }

  // The pictures of the source lines in [from, at) (whole lines only): this chunk's when it covers that range, else read again chunk by chunk.
  async function sendHeldImages(o, fd, from, at, ch) {
    if (at === ch.to) { if (ch.images.size) await sendImages(o, ch.images); return; }
    for (let cur = from; cur < at;) {
      const x = nextChunk(fd, at, cur, true);
      if (!x) return;
      if (x.skip !== undefined) { cur = x.skip; continue; }
      if (x.images.size) await sendImages(o, x.images);
      cur = x.to;
    }
  }

  // One part of one record: every whole line past its cursor (a last line still being written waits for its end).
  async function syncPart(o, r0, rec, part, file) {
    let fd;
    try { fd = fs.openSync(file, "r"); } catch { return; }
    try {
      const size = fs.fstatSync(fd).size;
      const c = rec.parts[part] || (rec.parts[part] = { gen: 0, srcOffset: 0, headHash: "", headLen: 0 });
      // a rewritten or shortened file: the next generation, from 0
      if (size < c.srcOffset || (c.headLen && (size < c.headLen || fileHash(fd, c.headLen) !== c.headHash))) { c.gen++; c.srcOffset = 0; c.headLen = 0; c.headHash = ""; }
      if (c.headLen < Math.min(HEAD_BYTES, size)) { c.headLen = Math.min(HEAD_BYTES, size); c.headHash = fileHash(fd, c.headLen); }
      let loops = 0;
      while (c.srcOffset < size) {
        const p = prefs[o];      // read again before each chunk: Sync or Include images switched off meanwhile counts at once
        if (!p || !p.on || stopped || runs.get(o) !== r0) return;
        const ch = nextChunk(fd, size, c.srcOffset, p.images);
        if (!ch) break;
        if (ch.skip !== undefined) { c.srcOffset = ch.skip; continue; }      // only blank lines: nothing to send for them
        const body = { gen: c.gen, from: c.srcOffset, to: ch.to, sha256: sha256(ch.lines.join("\n")), lines: ch.lines };
        const r = await call(o, "POST", "/api/v2/sync/records/" + rec.cli + "/" + rec.sid + "/parts/" + part, { json: body });
        if (r.status === 200) {      // a retry the Server already had is a 200 too (duplicate)
          if (p.images && ch.images.size) await sendImages(o, ch.images);      // before the cursor moves: a failure sends this chunk (a duplicate) and its pictures again
          c.srcOffset = ch.to;
        } else if (r.status === 409 && (r.code === "offset" || r.code === "stale_gen")) {      // move to where the Server stands, then send from there
          const g = int(r.json.gen) ? r.json.gen : c.gen, at = int(r.json.committed) ? r.json.committed : 0;
          if (++loops > 3) throw new Stop("error", "loop", serverName(o) + " and this app disagree about a record: Sync tries again later.");
          // the Server already holds the lines up to "at" (an answer was lost, or a resend did not match): their pictures go as on a 200, before the cursor moves past them
          if (r.code === "offset" && g === c.gen && at > c.srcOffset && at <= size && p.images) await sendHeldImages(o, fd, c.srcOffset, at, ch);
          if (at <= size) { c.gen = g; c.srcOffset = at; }
          else { c.gen = g + 1; c.srcOffset = 0; c.headLen = 0; c.headHash = ""; }      // the Server has more than this file now holds: a rewritten file, the next generation
          continue;
        } else if (r.status === 410) { rec.stop = "tombstoned"; return; }      // deleted on the Server: it does not come back
        else if (r.status === 413 && r.code === "record_full") { rec.stop = "record_full"; return; }
        else if (REFUSED_FOR_GOOD(r.status, r.code)) { rec.stop = "refused"; rec.why = String(r.code || r.status).slice(0, 40); log("sync: " + serverName(o) + " refused a part of a record for good (" + rec.why + "); that record stops, the others go on"); return; }
        else throw new Stop("error", r.code || "refused", serverName(o) + " refused a part of a record (" + (r.code || r.status) + "): Sync tries again later.");
        loops = 0;
        saveCursor(o);
      }
    } finally { try { fs.closeSync(fd); } catch { /* closed */ } }
  }

  // meta.json: the record's details, cleaned like the lines; sent again (metaRev + 1) only when they changed
  function metaOf(src) {
    const red = (v, n) => redactText(one(v, n)).text;
    const m = { recordSchema: 1, name: red(src.name, 120), title: red(src.title, 200), cwd: red(src.cwd, 1000), project: red(src.project, 200), model: red(src.model, 120), account: red(src.account, 60),
      source: red(src.source, 40), deviceName: red(deviceName, 80), engineVersion: one(engineVersion, 40), redactRules: RULES_VERSION, ended: src.ended === true };
    for (const k of ["createdAt", "lastActiveAt", "turns"]) if (int(src[k])) m[k] = src[k];
    for (const k of Object.keys(m)) if (m[k] === "") delete m[k];
    return m;
  }
  async function syncMeta(o, rec, src) {
    const m = metaOf(src), sig = sha256(JSON.stringify(m));
    if (rec.metaSig === sig) return;
    for (let i = 0; i < 2; i++) {
      const rev = (int(rec.metaRev) ? rec.metaRev : 0) + 1;
      const r = await call(o, "PUT", "/api/v2/sync/records/" + rec.cli + "/" + rec.sid + "/meta", { json: { ...m, metaRev: rev } });
      if (r.status === 200) { rec.metaRev = rev; rec.metaSig = sig; return; }
      if (r.status === 409 && r.code === "stale_meta" && int(r.json.metaRev)) { rec.metaRev = r.json.metaRev; continue; }
      if (r.status === 410) { rec.stop = "tombstoned"; return; }
      throw new Stop("error", r.code || "refused", serverName(o) + " refused a record's details (" + (r.code || r.status) + "): Sync tries again later.");
    }
  }

  // The Server's view, once per run: a record it lost (wiped, restored from a backup) is sent again from where it stands there; a tombstone stops a record here.
  async function reconcile(o) {
    const r = await call(o, "GET", "/api/v2/sync/state");
    if (r.status !== 200 || !Array.isArray(r.json.records)) throw new Stop("error", r.code || "state", serverName(o) + " did not say what it has (" + (r.code || r.status) + "): Sync tries again later.");
    const c = cursorOf(o), there = new Map(r.json.records.map((x) => [x.cli + "-" + x.sid, x]));
    for (const t of Array.isArray(r.json.tombstoned) ? r.json.tombstoned : []) { const k = t.cli + "-" + t.sid; if (c.records[k] && !c.records[k].stop) c.records[k].stop = "tombstoned"; }
    for (const [k, x] of there) {      // a record this cursor does not know (the cursor was lost): start from where the Server stands, not from 0
      if (c.records[k] || !CLIS.includes(x.cli) || !SID_RE.test(String(x.sid || ""))) continue;
      const parts = {};
      for (const sp of Array.isArray(x.parts) ? x.parts : []) if (PART_RE.test(String(sp.part || "")) && int(sp.gen) && int(sp.committed)) parts[sp.part] = { gen: sp.gen, srcOffset: sp.committed, headHash: "", headLen: 0 };
      c.records[k] = { cli: x.cli, sid: x.sid, metaRev: int(x.metaRev) ? x.metaRev : 0, metaSig: "", parts, tried: true };
    }
    for (const [k, rec] of Object.entries(c.records)) {
      if (rec.stop) continue;
      const x = there.get(k);
      if (!x) { rec.parts = {}; rec.metaSig = ""; rec.metaRev = 0; continue; }      // not there (any more): all of it again
      if (!int(x.metaRev)) rec.metaSig = ""; else if (x.metaRev !== rec.metaRev) { rec.metaRev = x.metaRev; rec.metaSig = ""; }
      for (const [part, cp] of Object.entries(rec.parts || {})) {
        const sp = (x.parts || []).find((q) => q.part === part);
        if (!sp) cp.srcOffset = 0;
        else if (sp.gen > cp.gen) { cp.gen = sp.gen; cp.srcOffset = sp.committed; }
        else if (sp.gen === cp.gen && sp.committed < cp.srcOffset) cp.srcOffset = sp.committed;
      }
    }
    saveCursor(o);
  }

  // ---- watching the live chats' transcripts (a chat's state changes kick a pass too)
  const watches = new Map();      // file -> watcher
  function watchLive(list) {
    const want = new Set(list.filter((s) => s.live && s.file).slice(0, MAX_WATCHES).map((s) => s.file));
    for (const [f, w] of watches) if (!want.has(f)) { try { w.close(); } catch { /* closed */ } watches.delete(f); }
    for (const f of want) if (!watches.has(f)) { try { const w = watch(f, () => kick("file")); if (w && typeof w.on === "function") w.on("error", () => { watches.delete(f); }); watches.set(f, w); } catch { /* not there yet */ } }
  }

  // ---- one pass for one Server
  let stopped = false, debounce = null;
  async function pass(o) {
    const p = prefs[o], r = runOf(o);
    if (r.paused) { if (!TOKEN_PAUSES.has(r.paused) || now() - r.pausedAt < TOKEN_PAUSE_MS) return; r.paused = ""; }      // a token pause: asked again at most once a minute
    if (!p || stopped || (!p.on && !cursorOf(o).deletes.length)) return;      // Sync off: only the deletes asked for still go
    if (r.busy) { r.again = true; return; }
    r.busy = true; r.again = false;
    try {
      setState(o, "pending", "");
      const c = cursorOf(o);
      if (!r.stated) { await reconcile(o); r.stated = true; }
      while (c.deletes.length) {      // "Also delete the copy on my Servers"
        const d = c.deletes[0];
        const x = await call(o, "DELETE", "/api/v2/sync/records/" + d.cli + "/" + d.sid);
        if (x.status !== 200) throw new Stop("error", x.code || "refused", serverName(o) + " did not delete a synced copy yet (" + (x.code || x.status) + "): Sync tries again later.");
        c.deletes.shift(); saveCursor(o);
      }
      if (!p.on) { setState(o, "off", ""); return; }
      let list = []; try { list = (await sources()) || []; } catch (e) { log("sync: the Local sessions could not be listed: " + e.message); }
      if (!prefs[o] || !prefs[o].on) return;
      watchLive(list);
      const todo = list.filter((s) => syncable(s, p)).sort((a, b) => (b.lastActiveAt || 0) - (a.lastActiveAt || 0));      // the newest activity first
      let left = todo.length;
      r.waiting = left;
      for (const src of todo) {
        if (!prefs[o] || !prefs[o].on || stopped || runs.get(o) !== r) return;      // switched off or unlinked meanwhile: nothing more goes
        const k = src.cli + "-" + src.sid;
        const rec = c.records[k] || (c.records[k] = { cli: src.cli, sid: src.sid, metaRev: 0, metaSig: "", parts: {} });
        if (rec.stop) { r.waiting = --left; continue; }
        rec.tried = true;
        await syncMeta(o, rec, src);
        if (!rec.stop) for (const pt of partsOf(src)) { await syncPart(o, r, rec, pt.part, pt.file); if (rec.stop) break; }
        saveCursor(o);
        r.waiting = --left;      // the records this pass has not reached yet (what a failure leaves waiting)
      }
      const recs = Object.values(c.records);
      r.records = recs.filter((x) => !x.stop && x.metaSig).length; r.full = recs.filter((x) => x.stop === "record_full").length; r.refused = recs.filter((x) => x.stop === "refused").length; r.waiting = 0;
      c.lastAt = r.lastAt = now(); saveCursor(o);
      r.tries = 0;
      const notes = [];
      if (r.full) notes.push(r.full + (r.full === 1 ? " record is" : " records are") + " over " + serverName(o) + "'s limit for one record and stopped there.");
      if (r.refused) notes.push(r.refused + (r.refused === 1 ? " record was" : " records were") + " refused by " + serverName(o) + " (a part it will not take) and stopped there.");
      setState(o, "synced", notes.join(" "));
    } catch (e) {
      const s = e instanceof Stop ? e : new Stop("error", "failed", "Sync stopped: " + String((e && e.message) || e).slice(0, 200));
      if (!(e instanceof Stop)) log("sync: " + serverName(o) + ": " + String((e && e.stack) || e).slice(0, 500));
      if (s.code === "loop") r.stated = false;
      if (s.kind === "pause") { r.paused = s.code; r.pausedAt = now(); setState(o, "paused", s.message); }
      else if (s.kind === "wait") setState(o, "pending", "Waiting for the app to connect.");
      else { setState(o, "error", s.message); if (r.tries < RETRY_MS.length && !r.retry) { const ms = RETRY_MS[r.tries++]; r.retry = setTimer(() => { r.retry = null; pass(o); }, ms); } }
    } finally {
      r.busy = false;
      if (r.again && !stopped) { r.again = false; setTimeout(() => pass(o), 0); }
    }
  }

  function kick(why = "") {
    if (stopped) return;
    const go = () => { debounce = null; for (const [o, p] of Object.entries(prefs)) if (p.on || cursorOf(o).deletes.length) pass(o); };
    if (why === "turn" || why === "start" || why === "shell") { if (debounce) { clearTimer(debounce); debounce = null; } go(); return; }
    if (!debounce) debounce = setTimer(go, DEBOUNCE_MS);
  }
  return {
    settings: () => Object.entries(prefs).map(([origin, p]) => ({ origin, ...p })),
    set(origin, v = {}) {
      if (!isOrigin(origin)) throw Object.assign(new Error("not a Linked Server address"), { code: "bad_request" });
      const was = prefs[origin] || { on: false, images: true, backfill: false, since: 0 };
      const on = typeof v.on === "boolean" ? v.on : was.on, images = typeof v.images === "boolean" ? v.images : was.images;
      const turnedOn = on && !was.on;
      // since: the moment Sync went on (what is copied starts there, or 30 days before it with backfill); the backfill choice counts only as Sync goes on
      prefs[origin] = { on, images, backfill: turnedOn ? v.backfill === true : on ? was.backfill : false, since: turnedOn ? now() : on ? was.since : 0 };
      savePrefs();
      const r = runOf(origin); r.paused = ""; r.tries = 0; if (turnedOn) r.stated = false;
      tell();
      if (on) kick("start");
      return { origin, ...prefs[origin] };
    },
    drop(origin) {
      if (!Object.hasOwn(prefs, origin)) return false;
      const r = runs.get(origin); if (r && r.retry) clearTimer(r.retry);
      runs.delete(origin); cursors.delete(origin); delete prefs[origin];
      try { fs.rmSync(cursorFile(origin), { force: true }); } catch { /* gone */ }
      if (tokens.forget) tokens.forget(origin);
      savePrefs(); tell(); return true;
    },
    resume(origin) { const r = runs.get(origin); if (r) { r.paused = ""; r.tries = 0; r.stated = false; } if (prefs[origin] && prefs[origin].on) pass(origin); },
    forget(cli, sid) {
      if (!CLIS.includes(cli) || !SID_RE.test(String(sid || ""))) throw Object.assign(new Error("not a session record"), { code: "bad_request" });
      const k = cli + "-" + sid; let n = 0;
      for (const o of Object.keys(prefs)) {
        const c = cursorOf(o), rec = c.records[k] || (c.records[k] = { cli, sid, metaRev: 0, metaSig: "", parts: {} });      // never sent yet: it never will be
        const sent = !!c.records[k].tried || !!rec.metaSig || Object.keys(rec.parts || {}).length > 0;      // tried: an answer lost on the way may still have left a copy there
        rec.stop = "deleted"; rec.parts = {};
        if (sent && !c.deletes.some((d) => d.cli === cli && d.sid === sid)) { c.deletes.push({ cli, sid }); n++; }
        saveCursor(o);
      }
      kick("start");
      return { deleting: n };
    },
    kick,
    status,
    stop() { stopped = true; if (debounce) clearTimer(debounce); for (const r of runs.values()) if (r.retry) clearTimer(r.retry); for (const w of watches.values()) { try { w.close(); } catch { /* closed */ } } watches.clear(); },
  };
}

module.exports = { createSyncOut, createShellTokens, isOrigin, BACKFILL_MS, DEBOUNCE_MS, RETRY_MS, PAUSE_WORDS };
