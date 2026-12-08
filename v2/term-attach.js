"use strict";
// What each terminal chat has been TOLD about its attachments, kept on disk so a server restart loses nothing.
//
// A earlier chat keeps its pending change in memory (v2/index.js). A terminal chat is long-lived and survives restarts, so the bridge keeps a baseline
// instead:  { "<terminal id>": { project: "<project name>" | null, keys: ["type\0id", ...] } }
//   keys    = the attachments the conversation knows about (what the first message's preamble or the last delivered note said was on)
//   project = the project whose ticks apply to this chat, fixed when the chat was created (a worktree's folder is not inside the project)
// What is still owed to the chat is then simply  diffNotes(keys, what is on now)  : nothing is stored for "pending", so a change can never be
// delivered twice (the baseline moves when it is taken) and can never be lost (it stays a difference until it is delivered).
// One small file, replaced atomically; every read is cleaned, so a hand-edited or damaged file cannot inject anything.
const fs = require("fs"), path = require("path");
const { TYPES } = require("./attachments");

const ID = /^t\d{1,8}$/;
const KEY = /^([a-z]{1,24})\0[^\x00-\x1f]{1,120}$/;
const isKey = (k) => { const m = typeof k === "string" && KEY.exec(k); return !!m && TYPES.includes(m[1]); };      // only a kind attachments.js knows
const CV = /^[0-9a-f]{1,40}$/;      // cv: a short hash of the credential note the chat was last given (v2/attach-notes.js), so an edit to an entry it uses is told once
// What applies to a chat is the union of its own scope, its project's and everywhere's, and attachments.js keeps up to 500 items in each: 3 x 500, so the
// baseline can hold all of it. A cap below that would cut the baseline short and make every restart announce the cut items as newly attached.
const MAX_KEYS = 1500;

const cleanRec = (r) => {
  if (!r || typeof r !== "object" || !Array.isArray(r.keys)) return null;
  const keys = [...new Set(r.keys.filter(isKey))].slice(0, MAX_KEYS);
  const project = typeof r.project === "string" && r.project && r.project.length <= 80 && !/[\x00-\x1f]/.test(r.project) ? r.project : null;
  const cv = typeof r.cv === "string" && CV.test(r.cv) ? { cv: r.cv } : {};
  return r.fresh === true ? { project, keys: [], fresh: true } : { project, keys, ...cv };     // fresh: nothing has been told to this chat yet; the record only remembers its project
};

function createTold({ file, log = () => {} }) {
  let data = Object.create(null);
  if (file) {                                       // no file = kept in memory only (a bare bridge in a test)
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (raw && typeof raw === "object") for (const [id, r] of Object.entries(raw)) { const c = ID.test(id) && cleanRec(r); if (c) data[id] = c; }
    } catch (e) { if (e.code !== "ENOENT") log("term attach: could not read " + file + ": " + e.message); }
  }
  const save = () => {
    if (!file) return;
    const tmp = file + "." + process.pid + ".tmp";
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, JSON.stringify(data, null, 2)); fs.renameSync(tmp, file); }
    catch (e) { log("term attach: could not save " + file + ": " + e.message); try { fs.unlinkSync(tmp); } catch { /* nothing to clean */ } }
  };
  const copy = (r) => (r.fresh ? { project: r.project, keys: [], fresh: true } : { project: r.project, keys: r.keys.slice(), ...(r.cv ? { cv: r.cv } : {}) });
  return {
    get: (id) => (data[id] ? copy(data[id]) : null),
    has: (id) => !!data[id],
    ids: () => Object.keys(data),
    /** rec = { project, keys }; null removes the record. */
    set(id, rec) {
      if (!ID.test(String(id))) return false;
      const c = rec == null ? null : cleanRec(rec);
      if (rec != null && !c) return false;
      if (c) data[id] = c; else if (data[id]) delete data[id]; else return true;
      save(); return true;
    },
    /** A hand-off made a new terminal: it starts from nothing known (the first Stop tells it everything that is attached). */
    reset(id, project) { return this.set(id, { project: project || null, keys: [] }); },
    prune(liveIds) { const ok = new Set(liveIds); let n = 0; for (const id of Object.keys(data)) if (!ok.has(id)) { delete data[id]; n++; } if (n) save(); return n; },
  };
}

module.exports = { createTold };
