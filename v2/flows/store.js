"use strict";
// Where Workflows are kept: <data>/flows. settings.json (the switch and typed prices), defs/<id>.json (a workflow), runs/<id>.json (one run).
// Every file is owner-only and written whole or not at all (server/secure-file.js writeSecretFile: a temporary file, then a rename).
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
    const at = (id) => path.join(dir, name, id + ".json");
    return {
      get: (id) => (ID.test(String(id)) ? readJson(at(id), null) : null),
      put: (row) => { if (!ID.test(String(row.id))) throw new Error("bad id"); writeJson(at(row.id), row); return row; },
      remove: (id) => { if (ID.test(String(id))) fs.rmSync(at(id), { force: true }); },
      list() {
        let names = []; try { names = fs.readdirSync(path.join(dir, name)); } catch { return []; }
        return names.filter((n) => n.endsWith(".json")).map((n) => {
          const id = n.slice(0, -5); let stamp; try { const st = fs.statSync(at(id)); stamp = st.mtimeMs + ":" + st.size + ":" + st.ino; } catch { return null; }
          const had = seen.get(n); if (had && had.stamp === stamp) return had.row;
          const row = this.get(id); seen.set(n, { stamp, row }); return row;
        }).filter(Boolean).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      },
    };
  };
  const settingsFile = path.join(dir, "settings.json");
  const settings = {
    get: () => { const s = readJson(settingsFile, {}); return { enabled: s.enabled === true, seeded: s.seeded === true, prices: s.prices && typeof s.prices === "object" ? s.prices : {} }; },
    set(patch) { const next = { ...this.get(), ...patch }; writeJson(settingsFile, next); return next; },
  };
  return { dir, settings, defs: table("defs"), runs: table("runs") };
}

module.exports = { createStore, newId };
