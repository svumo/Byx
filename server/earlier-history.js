"use strict";
// Earlier chats: the read-only history of the earlier chats this console used to run. The old agent wrote every chat to a .jsonl file under its sessions folder
// (<dir>/<encoded folder>/<timestamp>_<uuid>.jsonl); this module lists those files and reads one back as a plain message list. It never writes anything.
//
//   const hist = createEarlierHistory({ dir, accountsFile });
//   await hist.list()  -> [{ id, name, cwd, model, at, startedAt, size }]   newest first, at most MAX_LIST
//   await hist.read(id, { messages })  -> { ok: true, chat: { id, name, cwd, model, at, account, messages, truncated } } | { ok: false, code, error }
//
// Safety, in this order:
//   - an id is only a lookup key: the file is found by matching the id against the folder listing, so no part of the id is ever joined into a path;
//   - only regular files directly inside the sessions folder's own sub-folders are listed (a symlink or a file elsewhere is skipped);
//   - nothing is trusted: a malformed line is skipped, a huge file is read from its tail only (MAX_READ_BYTES), the message count and every text are capped.
const fs = require("fs"), path = require("path");
const { pathKey } = require("../src/platform/index.ts");
const fsp = fs.promises;

const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,150}$/;
const MAX_LIST = 300;                        // rows in the sidebar list
const HEAD_BYTES = 128 * 1024, TAIL_BYTES = 64 * 1024;        // what a list row is built from
const MAX_READ_BYTES = 4 * 1024 * 1024;      // the most of one file a read will load (from its end)
const MAX_MESSAGES = 400;                    // the most messages one read returns (the last ones)
const MAX_TEXT = 20000, MAX_TOOL_OUT = 4000, MAX_ARGS = 1500;
const LIST_TTL_MS = 5000;

const clip = (s, n) => { s = String(s == null ? "" : s); return s.length > n ? s.slice(0, n) + "\n[cut: " + (s.length - n) + " more characters]" : s; };
const oneLine = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);

// Splits text into JSON records, skipping anything that is not valid JSON (a half-written last line, a cut first line of a tail read, garbage).
function records(text) {
  const out = [];
  for (const l of String(text).split("\n")) {
    const t = l.trim(); if (!t || t[0] !== "{") continue;
    try { const j = JSON.parse(t); if (j && typeof j === "object" && !Array.isArray(j)) out.push(j); } catch { /* skip a bad line */ }
  }
  return out;
}

const blocksOf = (c) => (typeof c === "string" ? [{ type: "text", text: c }] : Array.isArray(c) ? c.filter((b) => b && typeof b === "object") : []);
const textOf = (c) => blocksOf(c).map((b) => (b.type === "text" && typeof b.text === "string" ? b.text : "")).filter(Boolean).join("\n");

// Tool arguments: a small call is sent as the object it was (the page prints it as it is); a big one as clipped JSON text, which the page knows how to show.
function argsOf(a) {
  const raw = typeof a === "string" ? a : JSON.stringify(a == null ? {} : a);
  if (raw.length > MAX_ARGS) return clip(raw, MAX_ARGS);
  try { return JSON.parse(raw); } catch { return raw; }
}

// One old-agent message -> the small shape the console draws: user text, assistant text and tool calls (no thinking), tool results. Anything else -> null.
function normalise(rec) {
  const m = rec && rec.type === "message" ? rec.message : null;
  if (!m || typeof m !== "object") return null;
  if (m.role === "user") {
    const parts = blocksOf(m.content).map((b) => (b.type === "text" && typeof b.text === "string" ? { type: "text", text: clip(b.text, MAX_TEXT) } : b.type === "image" ? { type: "text", text: "[image]" } : null)).filter(Boolean);
    return parts.length ? { role: "user", content: parts, at: Date.parse(rec.timestamp) || 0 } : null;
  }
  if (m.role === "assistant") {
    const parts = [];
    for (const b of blocksOf(m.content)) {
      if (b.type === "text" && typeof b.text === "string" && b.text.trim()) parts.push({ type: "text", text: clip(b.text, MAX_TEXT) });
      else if (b.type === "toolCall") parts.push({ type: "toolCall", id: String(b.id || "").slice(0, 80), name: String(b.name || "tool").slice(0, 60), arguments: argsOf(b.arguments) });
    }
    return parts.length ? { role: "assistant", content: parts, model: m.model ? String(m.model).slice(0, 60) : "", at: Date.parse(rec.timestamp) || 0 } : null;
  }
  if (m.role === "toolResult") return { role: "toolResult", toolCallId: String(m.toolCallId || "").slice(0, 80), toolName: String(m.toolName || "").slice(0, 60), isError: !!m.isError, content: [{ type: "text", text: clip(textOf(m.content), MAX_TOOL_OUT) }], at: Date.parse(rec.timestamp) || 0 };
  return null;
}

// What a list row needs, from the records read out of the start (and end) of the file.
function summarise(recs) {
  const out = { cwd: "", name: "", model: "", startedAt: 0, first: "" };
  for (const r of recs) {
    if (r.type === "session") { out.cwd = out.cwd || String(r.cwd || ""); out.startedAt = out.startedAt || Date.parse(r.timestamp) || 0; }
    else if (r.type === "session_info" && r.name) out.name = String(r.name);
    else if (r.type === "model_change" && r.modelId) out.model = String(r.modelId);
    else if (!out.first && r.type === "message" && r.message && r.message.role === "user") out.first = textOf(r.message.content);
  }
  return out;
}

// Async on purpose: a folder can hold thousands of chats, and the sidebar asks every minute from every open page. Nothing here blocks the event loop.
async function readRange(file, start, length) {
  const fh = await fsp.open(file, "r");
  try { const buf = Buffer.alloc(length); const { bytesRead } = await fh.read(buf, 0, length, start); return buf.toString("utf8", 0, bytesRead); }
  finally { await fh.close(); }
}

// Runs fn over items, at most `limit` at a time, so a thousand stats do not open a thousand handles at once.
async function pool(items, limit, fn) {
  let i = 0; const out = new Array(items.length);
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

function createEarlierHistory({ dir, accountsFile = "", log = () => {}, now = Date.now } = {}) {
  let listing = { at: 0, files: new Map() };                        // id -> { file, size, mtimeMs }, rebuilt at most every LIST_TTL_MS
  const rows = new Map();                                           // file path -> { sig, row }: an unchanged file (same size and mtime) is never read twice
  let scanning = null;                                              // one scan at a time: concurrent callers share it

  const subDirs = async () => { try { return (await fsp.readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()); } catch { return []; } };       // no earlier sessions folder: nothing to list
  const idOf = (f) => { if (!f.isFile() || !f.name.endsWith(".jsonl")) return ""; const id = f.name.slice(0, -6); return ID.test(id) && !id.includes("..") ? id : ""; };    // Dirent.isFile() is false for a link

  // Stats every chat file (async, bounded). Only <dir>/<sub>/<name>.jsonl, regular files, never a link.
  function scan() {
    if (now() - listing.at < LIST_TTL_MS) return Promise.resolve(listing.files);
    if (scanning) return scanning;
    scanning = (async () => {
      const found = [];
      await pool(await subDirs(), 8, async (d) => {
        let names = []; try { names = await fsp.readdir(path.join(dir, d.name), { withFileTypes: true }); } catch { return; }
        for (const f of names) { const id = idOf(f); if (id) found.push([id, path.join(dir, d.name, f.name)]); }
      });
      const files = new Map();
      await pool(found, 64, async ([id, file]) => {
        if (files.has(id)) return;
        try { const st = await fsp.stat(file); files.set(id, { file, size: st.size, mtimeMs: st.mtimeMs }); } catch { /* vanished */ }
      });
      listing = { at: now(), files };
      const live = new Set([...files.values()].map((v) => v.file)); for (const k of [...rows.keys()]) if (!live.has(k)) rows.delete(k);       // forget rows of deleted files
      return files;
    })().finally(() => { scanning = null; });
    return scanning;
  }

  // The index entry for an id. A hit costs nothing. A miss looks only for that one file name in each sub-folder (no stat of every chat), so a file that
  // just appeared is found, and a made-up id never triggers a full rescan.
  async function find(id) {
    const hit = listing.files.get(id);
    if (hit) {                                                      // one stat keeps the size and mtime current (a chat may have grown since the last scan)
      try { const st = await fsp.stat(hit.file), e = { file: hit.file, size: st.size, mtimeMs: st.mtimeMs }; listing.files.set(id, e); return e; } catch { listing.files.delete(id); }
    }
    for (const d of await subDirs()) {
      let names = []; try { names = await fsp.readdir(path.join(dir, d.name), { withFileTypes: true }); } catch { continue; }
      const f = names.find((n) => n.name === id + ".jsonl" && idOf(n) === id);
      if (!f) continue;
      const file = path.join(dir, d.name, f.name);
      try { const st = await fsp.stat(file), e = { file, size: st.size, mtimeMs: st.mtimeMs }; listing.files.set(id, e); return e; } catch { /* vanished */ }
    }
    return null;
  }

  async function rowOf(id, f) {
    const sig = f.size + ":" + f.mtimeMs, hit = rows.get(f.file);
    if (hit && hit.sig === sig) return hit.row;
    let recs = [];
    try {
      recs = records(await readRange(f.file, 0, Math.min(f.size, HEAD_BYTES)));
      if (f.size > HEAD_BYTES) { const from = Math.max(HEAD_BYTES, f.size - TAIL_BYTES); recs = recs.concat(records((await readRange(f.file, from, f.size - from)).replace(/^[^\n]*\n/, ""))); }
    } catch (e) { log("earlier history: could not read " + id + ": " + e.message); }
    const s = summarise(recs);
    const row = { id, name: oneLine(s.name || s.first, 80) || path.basename(s.cwd) || "Earlier chat", cwd: s.cwd, model: s.model, at: Math.round(f.mtimeMs), startedAt: s.startedAt, size: f.size };
    rows.set(f.file, { sig, row });
    return row;
  }

  // Newest first. Every file is stat-ed (cheap, async, cached for LIST_TTL_MS), but only the newest MAX_LIST are opened and read.
  async function list() {
    const files = await scan();
    const top = [...files].sort((a, b) => b[1].mtimeMs - a[1].mtimeMs).slice(0, MAX_LIST);
    return pool(top, 16, ([id, f]) => rowOf(id, f));
  }

  const accountOf = (file) => {
    if (!accountsFile) return "";
    const key = (p) => pathKey(String(p).replace(/\\/g, "/"));        // the old agent reported the path with its own slashes (and, where the file system ignores it, its own case)
    try {
      const j = JSON.parse(fs.readFileSync(accountsFile, "utf8")); if (!j || typeof j !== "object" || Array.isArray(j)) return "";
      for (const [k, a] of Object.entries(j)) if (key(k) === key(file) && typeof a === "string" && /^[\w.-]{1,20}$/.test(a)) return a;
    } catch { /* no saved accounts */ }
    return "";
  };

  async function read(id, { messages = MAX_MESSAGES } = {}) {
    id = String(id == null ? "" : id);
    if (!ID.test(id) || id.includes("..")) return { ok: false, code: "bad_id", error: "that is not a chat id" };
    const f = await find(id);
    if (!f) return { ok: false, code: "no_such_chat", error: "no such earlier chat" };
    let text = "", cut = false, head = "";
    try {
      const len = Math.min(f.size, MAX_READ_BYTES); cut = f.size > len;
      text = await readRange(f.file, f.size - len, len);
      if (cut) { text = text.replace(/^[^\n]*\n/, ""); head = await readRange(f.file, 0, Math.min(f.size, HEAD_BYTES)); }      // the first line of a tail read is usually half a record
    } catch (e) {
      if (e && e.code === "ENOENT") { listing.files.delete(id); return { ok: false, code: "no_such_chat", error: "no such earlier chat" }; }
      return { ok: false, code: "failed", error: "could not read that chat: " + String(e.message).slice(0, 100) };
    }
    const recs = records(text), s = summarise(cut ? records(head).concat(recs) : recs);                // the start of the file first, so a later name or model (in the tail) wins, as it does in the list
    const all = recs.map(normalise).filter(Boolean), keep = Math.max(1, Math.min(MAX_MESSAGES, messages | 0 || MAX_MESSAGES));
    const row = await rowOf(id, f);
    return { ok: true, chat: { id, name: row.name, cwd: s.cwd || row.cwd, model: s.model || row.model, at: row.at, startedAt: row.startedAt, account: accountOf(f.file), messages: all.slice(-keep), truncated: cut || all.length > keep } };
  }

  return { list, read, _scan: scan };
}

/** GET /api/v2/earlier-chats and /earlier-chats/<id> over a createEarlierHistory() object, or null (an empty list). */
const earlierChatRoutes = (earlierHistory) => (api) => {
  api.get("/api/v2/earlier-chats", { readOnly: "same" }, async (c) => c.send(200, { ok: true, chats: earlierHistory ? await earlierHistory.list() : [] }));
  api.get(/^\/api\/v2\/earlier-chats\/([^/]+)$/, { readOnly: "same" }, async (c) => {
    let id = ""; try { id = decodeURIComponent(c.match[1]); } catch { return c.send(400, { ok: false, error: "bad id", code: "bad_id" }); }
    const r = earlierHistory ? await earlierHistory.read(id) : { ok: false, code: "no_such_chat", error: "no such earlier chat" };
    return c.send(r.ok ? 200 : r.code === "bad_id" ? 400 : r.code === "failed" ? 500 : 404, r);
  });
};

module.exports = { createEarlierHistory, normalise, records, ID, MAX_MESSAGES, MAX_READ_BYTES, earlierChatRoutes };
