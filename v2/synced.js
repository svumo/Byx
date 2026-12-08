"use strict";
// The console's read-only view of Sync (spec 8, "On the Server"): the Session records paired Byx Desktops sent (sync-store.js), as a "Synced from devices" group in Fleet
// and a read-only chat. Nothing here runs, resumes or opens a record by itself, and its text is drawn as text. "Continue here" starts in the record's folder only when the same
// path passes the terminal bridge's folder rule on this Server (home, or inside a project Byx lists) and exists; else in the home folder.
//   GET  /api/v2/synced                                   the devices (name, paired or not, last sync, records, space used of the limit) and every record's meta
//   GET  /api/v2/synced/record?device=&cli=&sid=&limit=   one record as the earlier-chat message list (the same transcript readers as live chats, src/terminals/transcript/)
//   GET  /api/v2/synced/image?device=&sha=                 a picture of that device, by its SHA-256 (PNG, JPEG, GIF or WebP only, the type checked again by its bytes; never SVG):
//                                                          nosniff and a sandbox CSP, so even a picture a browser misreads cannot run anything; no-store, so a deleted one is gone
//   POST /api/v2/synced/accept         { on }                   the "Accept synced records" switch (on by default; refused 409 env while BYX_SYNC decides); audited
//   POST /api/v2/synced/delete         { deviceId, cli, sid }   the files go and a tombstone stops the record coming back (the Desktop is told 410 on its next append)
//   POST /api/v2/synced/delete-device  { deviceId }             every record and picture of a device (tombstoned while it is still paired; a revoked device's folder goes whole)
//   POST /api/v2/synced/continue       { deviceId, cli, sid, account? }   "Continue here in a new chat": a NEW chat on this Server that starts with a short note of the last turns
//                                                                          (the terminal bridge: src/terminals/bridge/create.ts opContinueSynced). Pressed by the person; never by itself.
// Behind the identity and step-up gates like every v2 route, and console-only: a device's access token never reaches these (gate.js DEVICE_NEVER). Deletes are audited.
const fs = require("fs");
const { createRoutes } = require("../server/http-kit");
const { sniff } = require("../server/images");
const CLAUDE = require("./transcript"), CODEX = require("./codex-transcript"), COPILOT = require("./copilot-transcript");

const READERS = { claude: CLAUDE, codex: CODEX, copilot: COPILOT };
const PIC_NOTE = /\[image: sha256:[0-9a-f]{64}\]/g;        // sync-redact.js's note for a data: URL picture (Codex, or one inside a tool's text): only Claude's image blocks are drawn as pictures (a Copilot binary_asset's byx-image is not read here)
const SHA_RE = /^[0-9a-f]{64}$/, SHOWN_TYPES = Object.freeze(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const MAX_MESSAGES = 400, MAX_TEXT = 20000, MAX_TOOL_OUT = 4000, MAX_ARGS = 1500;
const clip = (s, n) => { s = String(s == null ? "" : s); return s.length > n ? s.slice(0, n) + "\n[cut: " + (s.length - n) + " more characters]" : s; };
function argsOf(a) {
  const raw = typeof a === "string" ? a : JSON.stringify(a == null ? {} : a);
  if (raw.length > MAX_ARGS) return clip(raw, MAX_ARGS);
  try { return JSON.parse(raw); } catch { return raw; }
}

// The readers' items (src/terminals/transcript/base.ts) -> the earlier-chat message list the console's read-only log draws (web/src/ui/chat.js createChatLog). Main thread only.
// has(sha) -> whether that picture is stored here: a picture that is not (never sent, "include images" off on the Desktop) is a note, never a broken link.
function messagesOf(items, { has = () => false } = {}) {
  const out = [];
  for (const it of items || []) {
    if (!it || it.type !== "message" || it.sidechain) continue;
    const blocks = Array.isArray(it.blocks) ? it.blocks : [];
    if (it.role === "user") {
      const content = blocks.map((b) => (b.type === "text" ? { type: "text", text: clip(String(b.text || "").replace(PIC_NOTE, "[image]"), MAX_TEXT) } : b.type === "image" ? (typeof b.sha256 === "string" && SHA_RE.test(b.sha256) && has(b.sha256) ? { type: "image", sha256: b.sha256 } : { type: "text", text: "[image not synced]" }) : null)).filter(Boolean);      // a synced picture by its hash (GET /api/v2/synced/image)
      if (content.length) out.push({ role: "user", content, at: it.at || 0 });
    } else if (it.role === "assistant") {
      const content = [], results = [];
      for (const b of blocks) {
        if (b.type === "text" && String(b.text || "").trim()) content.push({ type: "text", text: clip(b.text, MAX_TEXT) });
        else if (b.type === "tool_use") {
          content.push({ type: "toolCall", id: String(b.id || "").slice(0, 80), name: String(b.name || "tool").slice(0, 60), arguments: argsOf(b.input) });
          if (b.result) results.push({ role: "toolResult", toolCallId: String(b.id || "").slice(0, 80), toolName: String(b.name || "").slice(0, 60), isError: !!b.result.isError, content: [{ type: "text", text: clip(b.result.text, MAX_TOOL_OUT) }], at: it.at || 0 });
        }
      }
      if (content.length) out.push({ role: "assistant", content, model: it.model ? String(it.model).slice(0, 60) : "", at: it.at || 0 }, ...results);
    }
  }
  return out;
}

function createSynced({ store, accept = null, pairing = null, sendJson, needPost, readJson, loginOf = () => "", audit = () => {}, bridge = () => null, log = () => {} }) {
  const paired = (id) => !!(pairing && pairing.has && pairing.has(id));
  const pairedName = (id) => { const d = pairing && pairing.get ? pairing.get(id) : null; return (d && d.name) || ""; };
  const nameOf = (id, fallback) => pairedName(id) || fallback || "Unknown device";
  const oneLine = (v, n) => String(v || "").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim().slice(0, n);      // device-written text that goes into a header line
  // One record as a chat: { ok, chat: { deviceId, deviceName, paired, cli, sid, name, title, cwd, model, lastActiveAt, messages, truncated } } | { ok: false, code, error }
  function readChat(deviceId, cli, sid, { messages = MAX_MESSAGES } = {}) {
    const r = store.record(String(deviceId || ""), String(cli || ""), String(sid || ""));
    if (!r.ok) return { ok: false, code: r.code, error: r.error, status: r.status };
    const R = READERS[cli]; if (!R) return { ok: false, code: "bad_request", error: "unknown cli" };
    const n = R.createNormalizer(); n.push(r.text); n.flush();
    const all = messagesOf(n.items(), { has: (sha) => !!store.image(String(deviceId), sha) }), keep = Math.max(1, Math.min(MAX_MESSAGES, messages | 0 || MAX_MESSAGES)), m = r.meta || {};
    return { ok: true, chat: { deviceId, deviceName: nameOf(deviceId, r.device && r.device.name), paired: paired(deviceId), cli, sid, name: oneLine(m.name || n.title, 120), title: oneLine(m.title || n.title, 200), cwd: oneLine(m.cwd, 1000), model: oneLine(m.model, 120), lastActiveAt: m.lastActiveAt || 0, ended: m.ended === true, messages: all.slice(-keep), truncated: r.cut || all.length > keep } };
  }
  const bodyIds = (b) => ({ deviceId: String((b && b.deviceId) || ""), cli: String((b && b.cli) || ""), sid: String((b && b.sid) || "") });
  const status = (r) => (r.ok ? 200 : r.status || (r.code === "not_found" ? 404 : r.code === "bad_request" ? 400 : 500));
  const strip = (r) => { const { status: _s, ...rest } = r; return rest; };

  const api = createRoutes({ send: sendJson, needPost, onError: (res, e) => sendJson(res, /bad json|too large/.test(String(e && e.message)) ? 400 : 500, { ok: false, error: String((e && e.message) || e).slice(0, 160) }) });
  api.get("/api/v2/synced", (req, res) => {
    const l = store.list();
    return sendJson(res, 200, { ok: true, ...l, devices: l.devices.map((d) => ({ ...d, name: nameOf(d.id, d.name), paired: paired(d.id) })), ...(accept ? { accept: accept.view() } : {}) });
  });
  api.post("/api/v2/synced/accept", async (req, res) => {
    const j = await readJson(req, 512);
    if (!accept) return sendJson(res, 501, { ok: false, error: "Sync is not available on this server" });
    if (!j || typeof j.on !== "boolean") return sendJson(res, 400, { ok: false, error: "on must be true or false" });
    const r = accept.set(j.on, loginOf(req) || "you");
    return sendJson(res, status(r), { ...strip(r), accept: accept.view() });
  });
  api.get("/api/v2/synced/record", (req, res, url) => {
    const q = url.searchParams, r = readChat(q.get("device"), q.get("cli"), q.get("sid"), { messages: +q.get("limit") || MAX_MESSAGES });
    return sendJson(res, status(r), strip(r));
  });
  api.get("/api/v2/synced/image", (req, res, url) => {
    const q = url.searchParams, img = store.image(String(q.get("device") || ""), String(q.get("sha") || ""));
    res.setHeader("Cache-Control", "no-store");
    if (!img) return sendJson(res, 404, { ok: false, error: "no such picture" });
    let buf; try { buf = fs.readFileSync(img.file); } catch { return sendJson(res, 404, { ok: false, error: "no such picture" }); }
    const type = sniff(buf);
    if (!type || type !== img.type || !SHOWN_TYPES.includes(type)) { log("synced: a stored picture is not the type it was stored as; not shown"); return sendJson(res, 415, { ok: false, error: "not a picture this console shows" }); }
    res.statusCode = 200; res.setHeader("Content-Type", type); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; frame-ancestors 'none'");      // no-store (set above): a deleted picture is gone from the browser too
    return res.end(buf);
  });
  api.post("/api/v2/synced/delete", async (req, res) => {
    const { deviceId, cli, sid } = bodyIds(await readJson(req, 2048));
    const r = store.remove(deviceId, cli, sid, { by: loginOf(req) || "you", device: pairedName(deviceId) });
    return sendJson(res, status(r), strip(r));
  });
  api.post("/api/v2/synced/delete-device", async (req, res) => {
    const { deviceId } = bodyIds(await readJson(req, 2048));
    const r = store.removeDevice(deviceId, { by: loginOf(req) || "you", keepTombstones: paired(deviceId), device: pairedName(deviceId) });
    return sendJson(res, status(r), strip(r));
  });
  api.post("/api/v2/synced/continue", async (req, res) => {
    const j = await readJson(req, 2048), b = j && typeof j === "object" ? j : {}, br = bridge();
    if (!br || typeof br.continueSynced !== "function") return sendJson(res, 501, { ok: false, error: "chats cannot be started on this server" });
    try { const out = await br.continueSynced({ ...bodyIds(b), account: typeof b.account === "string" ? b.account : "", rid: typeof b.rid === "string" ? b.rid.slice(0, 80) : "" }); return sendJson(res, 200, { ok: true, ...out }); }
    catch (e) { return sendJson(res, e && e.code === "bad_request" ? 400 : 409, { ok: false, error: String((e && e.message) || e).slice(0, 300), code: (e && e.code) || "failed" }); }
  });
  const matches = (p) => p === "/api/v2/synced" || p.startsWith("/api/v2/synced/");
  async function handleApi(req, res, url) { if (await api.handle(req, res, url)) return; return sendJson(res, 404, { ok: false, error: "not found" }); }
  return { matches, handleApi, readChat };
}

module.exports = { createSynced, messagesOf };
