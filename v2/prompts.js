"use strict";
// Custom prompts: text a person saves once and pastes into any chat from the @ menu. Kept per Tailscale login (same keying as settings.js),
// in one small JSON file under the data folder. The read-only ~/byx-library folder is never written.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { loginKey } = require("./settings");

const MAX_TITLE = 80, MAX_BODY = 20000, MAX_PER_LOGIN = 200;
const ID = /^p_[0-9a-f]{12}$/;

// -> { ok: true, value: { title?, body? } } | { ok: false, error }. `needAll` (create) requires both fields.
function validate(v, needAll) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: "bad prompt: must be an object" };
  const value = {};
  for (const k of Object.keys(v)) if (!["title", "body"].includes(k)) return { ok: false, error: "bad prompt: unknown field " + String(k).slice(0, 40) };
  if (needAll || "title" in v) {
    const t = typeof v.title === "string" ? v.title.trim() : "";
    if (!t || t.length > MAX_TITLE) return { ok: false, error: "bad title: must be 1 to " + MAX_TITLE + " characters" };
    value.title = t;
  }
  if (needAll || "body" in v) {
    if (typeof v.body !== "string" || !v.body.trim() || v.body.length > MAX_BODY) return { ok: false, error: "bad body: must be 1 to " + MAX_BODY + " characters" };
    value.body = v.body;
  }
  if (!Object.keys(value).length) return { ok: false, error: "bad prompt: nothing to change" };
  return { ok: true, value };
}

function createPrompts({ file, now = Date.now, log = () => {} }) {
  const all = Object.create(null);               // loginKey -> [{ id, title, body, updatedAt }]
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const [k, list] of Object.entries(raw || {})) {      // keep only entries that still validate, so a hand-edited file cannot inject anything
      if (!Array.isArray(list)) continue;
      const seen = new Set(), keep = [];
      for (const p of list) {
        if (!p || !ID.test(p.id) || seen.has(p.id)) continue;
        const r = validate({ title: p.title, body: p.body }, true); if (!r.ok) continue;
        seen.add(p.id); keep.push({ id: p.id, ...r.value, updatedAt: Number.isFinite(p.updatedAt) ? p.updatedAt : 0 });
        if (keep.length >= MAX_PER_LOGIN) break;
      }
      if (keep.length) all[k] = keep;
    }
  } catch (e) { if (e.code !== "ENOENT") log("prompts: could not read " + file + ": " + e.message); }

  const save = () => { const tmp = file + "." + process.pid + ".tmp"; fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, JSON.stringify(all, null, 2)); try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch { /* already gone */ } throw e; } };
  const mine = (login) => all[loginKey(login)] || [];
  // Newest first; two prompts saved in the same millisecond (or loaded with no time) keep the later one first.
  const list = (login) => mine(login).map((p, i) => ({ p: { ...p }, i })).sort((a, b) => b.p.updatedAt - a.p.updatedAt || b.i - a.i).map((x) => x.p);
  // Memory changes only once the file is written: a failed write (disk full, locked file) leaves the list as it was and the error reaches the caller.
  function commit(k, next) {
    const prev = all[k];
    if (next && next.length) all[k] = next; else delete all[k];
    try { save(); } catch (e) { if (prev) all[k] = prev; else delete all[k]; throw e; }
  }

  function create(login, input) {
    const r = validate(input, true); if (!r.ok) return r;
    const k = loginKey(login), cur = mine(login);
    if (cur.length >= MAX_PER_LOGIN) return { ok: false, error: "bad prompt: at most " + MAX_PER_LOGIN + " saved prompts, delete one first" };
    let id; do id = "p_" + crypto.randomBytes(6).toString("hex"); while (cur.some((p) => p.id === id));
    const p = { id, ...r.value, updatedAt: now() };
    commit(k, [...cur, p]);
    return { ok: true, prompt: { ...p }, prompts: list(login) };
  }
  function update(login, id, input) {
    const r = validate(input, false); if (!r.ok) return r;
    const k = loginKey(login), cur = mine(login), i = cur.findIndex((p) => p.id === id);
    if (i < 0) return { ok: false, error: "not found" };
    const p = { ...cur[i], ...r.value, updatedAt: now() };
    commit(k, cur.map((x, j) => (j === i ? p : x)));
    return { ok: true, prompt: { ...p }, prompts: list(login) };
  }
  function remove(login, id) {
    const k = loginKey(login), cur = mine(login);
    if (!cur.some((p) => p.id === id)) return { ok: false, error: "not found" };
    commit(k, cur.filter((p) => p.id !== id));
    return { ok: true, prompts: list(login) };
  }
  // GET, POST /api/v2/prompts: the login's own, pasted into a chat from the @ menu.
  const routes = (api) => {
    api.get("/api/v2/prompts", { readOnly: "same" }, (c) => c.send(200, { ok: true, prompts: list(c.login) }));
    api.post("/api/v2/prompts", async (c) => {
      const login = c.login, m = await c.body(65536), op = m && m.op;
      const r = op === "create" ? create(login, { title: m.title, body: m.body })
        : op === "update" ? update(login, String(m.id || ""), { ...("title" in m ? { title: m.title } : {}), ...("body" in m ? { body: m.body } : {}) })
        : op === "delete" ? remove(login, String(m.id || ""))
        : { ok: false, error: "bad op: must be create, update or delete" };
      return c.send(r.ok ? 200 : r.error === "not found" ? 404 : 400, r);
    });
  };
  return { list, create, update, remove, routes };
}

module.exports = { MAX_TITLE, MAX_BODY, MAX_PER_LOGIN, validate, createPrompts };
