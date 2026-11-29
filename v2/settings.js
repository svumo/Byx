"use strict";
// Per-person settings for the v2 console (accent colour, theme, density), kept on the server so phone and desktop match.
// Keyed by the Tailscale login that reached the server ("local" when there is no header, e.g. a loopback probe).
const fs = require("fs"), path = require("path");

const DEFAULTS = Object.freeze({ accent: "#2bd373", theme: "dark", density: "comfortable" });
const ENUMS = { theme: ["dark", "light", "system"], density: ["compact", "comfortable"] };
const HEX = /^#[0-9a-f]{6}$/i;
// Which push notifications this person wants (v2/push.js). Only present in get() once set; notifyPrefs() always has all four.
const NOTIFY_DEFAULTS = Object.freeze({ needsYou: true, failed: true, review: true, anyFinish: false });
const NOTIFY_KEYS = Object.keys(NOTIFY_DEFAULTS);
function validateNotify(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: "notify must be an object" };
  const out = {};
  for (const [k, b] of Object.entries(v)) {
    if (!NOTIFY_KEYS.includes(k)) return { ok: false, error: "unknown notify setting: " + String(k).slice(0, 40) };
    if (typeof b !== "boolean") return { ok: false, error: "notify." + k + " must be true or false" };
    out[k] = b;
  }
  if (!Object.keys(out).length) return { ok: false, error: "nothing to change" };
  return { ok: true, value: out };
}

// Sidebar layout: which project groups are folded and the order the person dragged them into. Keys are normalised project paths.
// archived / archivedSkills: chats and Library skills the person put away (hidden, never deleted), so they can run to the hundreds.
const SIDEBAR_KEYS = ["collapsed", "order", "archived", "archivedSkills", "serverOrder", "serverFolders", "serverIn", "projectColors", "machineOrder"];      // serverOrder to projectColors: web/src/lib/sidebarPrefs.js; machineOrder: the Linked Servers' order (web/src/ui/sidebarMachines.js)
const SIDEBAR_MAX = { archived: 3000, archivedSkills: 3000 };
// Layout: how wide the sidebar and the details panel are (px, the same limits as web/src/lib/layout.js) and whether the sidebar is folded away.
const SIDEBAR_WIDTHS = { width: [200, 420], panelWidth: [280, 1200] };
const SIDEBAR_FLAGS = ["hidden"];
// The sidebar's movable sections, in the order the person chose (web/src/lib/layout.js SECTIONS has the same ids; a test keeps them equal).
const SECTION_IDS = ["servers", "recent", "projects", "earlier", "archive"];
function validateSidebar(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: "sidebar must be an object" };
  const out = {};
  for (const [k, list] of Object.entries(v)) {
    if (SIDEBAR_WIDTHS[k]) { const [lo, hi] = SIDEBAR_WIDTHS[k]; if (!Number.isInteger(list) || list < lo || list > hi) return { ok: false, error: "sidebar." + k + " must be a whole number from " + lo + " to " + hi }; out[k] = list; continue; }
    if (SIDEBAR_FLAGS.includes(k)) { if (typeof list !== "boolean") return { ok: false, error: "sidebar." + k + " must be true or false" }; out[k] = list; continue; }
    if (k === "sectionOrder") { if (!Array.isArray(list) || list.length > SECTION_IDS.length || list.some((x) => !SECTION_IDS.includes(x)) || new Set(list).size !== list.length) return { ok: false, error: "sidebar.sectionOrder must list each of " + SECTION_IDS.join(", ") + " at most once" }; out[k] = list; continue; }
    if (!SIDEBAR_KEYS.includes(k)) return { ok: false, error: "unknown sidebar setting: " + String(k).slice(0, 40) };
    const max = SIDEBAR_MAX[k] || 500;
    if (!Array.isArray(list) || list.length > max || list.some((x) => typeof x !== "string" || !x || x.length > 300)) return { ok: false, error: "sidebar." + k + " must be a list of up to " + max + " short strings" };
    out[k] = [...new Set(list)];
  }
  if (!Object.keys(out).length) return { ok: false, error: "nothing to change" };
  return { ok: true, value: out };
}

const loginKey = (login) => String(login || "").toLowerCase().replace(/[^\w.@+-]/g, "_").slice(0, 120) || "local";

// Strict: only known keys, exact value shapes. -> { ok: true, value } | { ok: false, error }
function validate(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, error: "settings must be an object" };
  const value = {};
  for (const [k, v] of Object.entries(patch)) {
    if (k === "sidebar") { const r = validateSidebar(v); if (!r.ok) return r; value.sidebar = r.value; }
    else if (k === "notify") { const r = validateNotify(v); if (!r.ok) return r; value.notify = r.value; }
    else if (k === "accent") { if (typeof v !== "string" || !HEX.test(v)) return { ok: false, error: "accent must be a #rrggbb colour" }; value.accent = v.toLowerCase(); }
    else if (ENUMS[k]) { if (!ENUMS[k].includes(v)) return { ok: false, error: k + " must be one of " + ENUMS[k].join(", ") }; value[k] = v; }
    else return { ok: false, error: "unknown setting: " + String(k).slice(0, 40) };
  }
  if (!Object.keys(value).length) return { ok: false, error: "nothing to change" };
  return { ok: true, value };
}

function createSettings({ file, now = Date.now, log = () => {} }) {
  let all = Object.create(null);
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const [k, v] of Object.entries(raw || {})) all[k] = pick(v);
  } catch (e) { if (e.code !== "ENOENT") log("settings: could not read " + file + ": " + e.message); }
  function pick(v) {            // keep only values that still validate, so a hand-edited file cannot inject anything
    const out = {}; if (!v || typeof v !== "object") return out;
    for (const k of ["accent", "theme", "density", "notify", "sidebar"]) if (k in v) { const r = validate({ [k]: v[k] }); if (r.ok) Object.assign(out, r.value); }
    if (Number.isFinite(v.updatedAt)) out.updatedAt = v.updatedAt;
    return out;
  }
  const save = () => { const tmp = file + "." + process.pid + ".tmp"; fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, JSON.stringify(all, null, 2)); fs.renameSync(tmp, file); };
  const get = (login) => { const m = all[loginKey(login)] || {}; return { ...DEFAULTS, ...m }; };
  function set(login, patch) {
    const r = validate(patch); if (!r.ok) return r;
    const k = loginKey(login);
    const old = all[k] || {};
    all[k] = { ...old, ...r.value, updatedAt: now() };
    if (r.value.sidebar) all[k].sidebar = { ...(old.sidebar || {}), ...r.value.sidebar };      // one list can change without the other
    if (r.value.notify) all[k].notify = { ...(old.notify || {}), ...r.value.notify };      // a subset changes only those switches
    save();
    return { ok: true, settings: get(login) };
  }
  const notifyPrefs = (login) => ({ ...NOTIFY_DEFAULTS, ...((all[loginKey(login)] || {}).notify || {}) });
  const logins = () => Object.keys(all);
  return { get, set, notifyPrefs, logins };
}

module.exports = { DEFAULTS, ENUMS, NOTIFY_DEFAULTS, validate, loginKey, createSettings };
