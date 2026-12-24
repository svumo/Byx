"use strict";
// Serves the running copy's changelog.json, if there is one (see scripts/gen-changelog.js). Read from disk when the file changes,
// and every entry is re-checked on the way out, so a hand-edited file can only ever send plain dates, a known kind, a PR number and short text.
const fs = require("fs");

const KINDS = ["new", "fix", "internal"];

function clean(raw) {
  const out = [];
  for (const e of Array.isArray(raw) ? raw : []) {
    if (!e || typeof e !== "object" || typeof e.text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(String(e.date))) continue;
    const text = e.text.trim().slice(0, 240); if (!text) continue;
    const item = { date: e.date, kind: KINDS.includes(e.kind) ? e.kind : "new", text };
    if (Number.isInteger(e.pr) && e.pr > 0) item.pr = e.pr;
    out.push(item);
    if (out.length >= 300) break;
  }
  return out;
}

function createChangelog({ file }) {
  let sig = "", cached = { generatedAt: null, entries: [] };
  function get() {
    let st; try { st = fs.statSync(file); } catch { return { generatedAt: null, entries: [] }; }     // not deployed with one yet: the page uses its built-in list
    const s = st.mtimeMs + ":" + st.size;
    if (s !== sig) {
      try { const j = JSON.parse(fs.readFileSync(file, "utf8")); cached = { generatedAt: Number.isFinite(+j.generatedAt) ? +j.generatedAt : null, entries: clean(j.entries) }; }
      catch { cached = { generatedAt: null, entries: [] }; }
      sig = s;
    }
    return cached;
  }
  const routes = (api) => { api.get("/api/v2/changelog", { readOnly: "same" }, (c) => c.send(200, { ok: true, ...get() })); };
  return { get, routes };
}

module.exports = { createChangelog, clean };
