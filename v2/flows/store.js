"use strict";
// Where Workflows are kept: <data>/flows. settings.json (the switch and typed prices), defs/<id>.json (a workflow), runs/<id>.json (one run).
// Every file is owner-only and written whole or not at all (server/secure-file.js writeSecretFile: a temporary file, then a rename). A put marked soon is
// held in memory and written within a second, or at once when it is also marked now; get and list answer with it meanwhile, and any other put of that row
// replaces it at once. A soon put never throws: when its file cannot be written (busy on Windows) the held copy stays and is tried again every second.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { writeSecretFile } = require("../../server/secure-file");

const ID = /^[a-z]-[a-z0-9]{6,24}$/;
const newId = (prefix) => prefix + "-" + Date.now().toString(36) + crypto.randomBytes(3).toString("hex");

function createStore({ dir, log = () => {} }) {
  const readJson = (file, fallback) => {
    try { return JSON.parse(fs.readFileSync(file, "utf8")); }
    catch (e) { if (e.code !== "ENOENT") log("flows: could not read " + path.basename(file)); return fallback; }
  };
  const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); writeSecretFile(file, JSON.stringify(value, null, 1)); };
  const table = (name) => {
    const seen = new Map();      // file name -> { stamp, row }: a list reads only the files that changed
    const held = new Map(), wrote = new Map();      // id -> { text, timer, failed } not yet written; id -> when its file was last written
    const at = (id) => path.join(dir, name, id + ".json");
    const drop = (id) => { const h = held.get(id); if (h) clearTimeout(h.timer); held.delete(id); };
    const write = (row) => { writeJson(at(row.id), row); wrote.set(row.id, Date.now()); };
    const hold = (row, text, wait, failed = false) => {
      const timer = setTimeout(flush, wait, row.id);
      held.set(row.id, { text, timer, failed });
    };
    const flush = (id) => {
      const h = held.get(id); if (!h) return;
      const row = JSON.parse(h.text);
      drop(id);
      try { write(row); }
      catch (e) { if (!h.failed) log("flows: could not write " + id + ".json, trying again: " + (e.code || "error")); hold(row, h.text, 1000, true); }
    };
    return {
      get(id) { if (!ID.test(String(id))) return null; const h = held.get(id); return h ? JSON.parse(h.text) : readJson(at(id), null); },
      put(row, { soon = false, now = false } = {}) {
        if (!ID.test(String(row.id))) throw new Error("bad id");
        if (!soon) { write(row); drop(row.id); return row; }      // in this order: a write that throws keeps what was held
        const h = held.get(row.id), text = JSON.stringify(row);
        if (h) h.text = text;
        else hold(row, text, Math.max(0, (wrote.get(row.id) || 0) + 1000 - Date.now()));
        if (now) flush(row.id);
        return row;
      },
      remove: (id) => { if (!ID.test(String(id))) return; drop(id); wrote.delete(id); fs.rmSync(at(id), { force: true }); },
      list() {
        let names = []; try { names = fs.readdirSync(path.join(dir, name)); } catch { return []; }
        return names.filter((n) => n.endsWith(".json")).map((n) => {
          const id = n.slice(0, -5); if (held.has(id)) return this.get(id);
          let stamp; try { const st = fs.statSync(at(id)); stamp = st.mtimeMs + ":" + st.size + ":" + st.ino; } catch { return null; }
          const had = seen.get(n); if (had && had.stamp === stamp) return had.row;
          const row = this.get(id); seen.set(n, { stamp, row }); return row;
        }).filter(Boolean).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      },
    };
  };
  const settingsFile = path.join(dir, "settings.json");
  const shaped = (s) => ({ enabled: s.enabled === true, seeded: s.seeded === true, prices: s.prices && typeof s.prices === "object" ? s.prices : {} });
  const settings = {
    get: () => shaped(readJson(settingsFile, {}) || {}),
    set(patch) {
      // set writes the whole file back, so only a missing file counts as empty: otherwise the typed prices would be lost
      let now = {};
      try { now = JSON.parse(fs.readFileSync(settingsFile, "utf8")); if (!now || typeof now !== "object") throw new Error("not settings"); }
      catch (e) { if (e.code !== "ENOENT") throw Object.assign(new Error("The Workflows settings file could not be read, so nothing was changed."), { code: "bad_request" }); }
      const next = { ...shaped(now), ...patch }; writeJson(settingsFile, next); return next;
    },
  };
  return { dir, settings, defs: table("defs"), runs: table("runs") };
}

module.exports = { createStore, newId };
