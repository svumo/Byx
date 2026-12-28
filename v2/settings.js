"use strict";
// Per-person settings for the v2 console (accent colour, theme, density, the sidebar layout, which panel tabs chats show), kept on the server so phone and desktop match.
// Keyed by the Tailscale login that reached the server ("local" when there is no header, e.g. a loopback probe).
const fs = require("fs"), path = require("path");

const DEFAULTS = Object.freeze({ accent: "#2bd373", theme: "dark", density: "comfortable" });
const ENUMS = { theme: ["dark", "light", "system"], density: ["compact", "comfortable"] };
const HEX = /^#[0-9a-f]{6}$/i;
// Which push notifications this person wants (v2/push.js). Only present in get() once set; notifyPrefs() always has all four.
const NOTIFY_DEFAULTS = Object.freeze({ needsYou: true, failed: true, review: true, anyFinish: false });
// system: Byx Desktop's overall "System notifications" switch (web/src/ui/notifyControl.js), which turns every native notification off or on whatever the four
// choices say (v2/push.js, local mode). Not one of the defaults: missing means on, so notifyPrefs() keeps its four keys until the person turns it off.
const NOTIFY_KEYS = [...Object.keys(NOTIFY_DEFAULTS), "system"];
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
const SIDEBAR_KEYS = ["collapsed", "order", "archived", "archivedSkills", "serverOrder", "serverFolders", "serverIn", "projectColors", "machineOrder", "machineTree", "fleetTree", "names", "spaces", "pinned"];      // serverOrder to projectColors: web/src/lib/sidebarPrefs.js; machineTree: Fleet's machine tree (web/src/lib/fleetTree.js); fleetTree: the copy shared by the desktops linked to this Server; machineOrder: the Linked Servers' order (web/src/ui/sidebarMachines.js); spaces: local groups of chats (web/src/lib/spaces.js); pinned: the chats pinned to the top of the chat list (web/src/lib/pins.js)
const SIDEBAR_MAX = { archived: 3000, archivedSkills: 3000, spaces: 3000 };
// Layout: how wide the sidebar and the details panel are (px, the same limits as web/src/lib/layout.js) and whether the sidebar is folded away.
const SIDEBAR_WIDTHS = { width: [200, 420], panelWidth: [280, 1200] };
const SIDEBAR_FLAGS = ["hidden"];
// The sidebar's movable sections, in the order the person chose (web/src/lib/layout.js SECTIONS has the same ids; a test keeps them equal).
const SECTION_IDS = ["servers", "recent", "spaces", "projects", "earlier", "archive"];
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

// Panel tabs (web/src/lib/panelTabs.js): which tabs a new chat hides (def) and the chats with their own choice (chats: { chat id: [hidden tab ids] }). Sent whole.
const PANEL_TAB_IDS = ["context", "web", "terminals", "files"];      // the hideable ones (the old Process tab is the end of the Overview: a saved "process" is dropped, not refused); Chat is never hidden (a test keeps this equal to lib/panelTabs.js HIDEABLE_IDS)
const PANEL_CHATS_MAX = 500, CHAT_KEY = /^[A-Za-z0-9_.:+-]{1,80}$/;
function validateTabList(v, where) {
  if (Array.isArray(v)) v = v.filter((x) => x !== "process");
  if (!Array.isArray(v) || v.length > PANEL_TAB_IDS.length || v.some((x) => !PANEL_TAB_IDS.includes(x))) return { ok: false, error: where + " must list panel tabs from " + PANEL_TAB_IDS.join(", ") };
  return { ok: true, value: PANEL_TAB_IDS.filter((id) => v.includes(id)) };
}
function validatePanelTabs(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: "panelTabs must be an object" };
  const out = { def: [], chats: {} };
  for (const k of Object.keys(v)) if (k !== "def" && k !== "chats") return { ok: false, error: "unknown panelTabs setting: " + String(k).slice(0, 40) };
  if ("def" in v) { const r = validateTabList(v.def, "panelTabs.def"); if (!r.ok) return r; out.def = r.value; }
  if ("chats" in v) {
    const c = v.chats;
    if (!c || typeof c !== "object" || Array.isArray(c)) return { ok: false, error: "panelTabs.chats must be an object" };
    const keys = Object.keys(c);
    if (keys.length > PANEL_CHATS_MAX) return { ok: false, error: "panelTabs.chats holds at most " + PANEL_CHATS_MAX + " chats" };
    const chats = Object.create(null);
    for (const k of keys) {
      if (!CHAT_KEY.test(k) || k === "__proto__" || k === "constructor" || k === "prototype") return { ok: false, error: "panelTabs.chats: not a chat id: " + String(k).slice(0, 40) };
      const r = validateTabList(c[k], "panelTabs.chats." + k); if (!r.ok) return r; chats[k] = r.value;
    }
    out.chats = { ...chats };
  }
  return { ok: true, value: out };
}

const loginKey = (login) => String(login || "").toLowerCase().replace(/[^\w.@+-]/g, "_").slice(0, 120) || "local";

// The open chat tabs (web/src/lib/mux.js saveMux, the split view the phone's tab row reads too), shared by every browser of this login so phone and desktop match.
// Sent whole: { mux: the saved JSON, cid: the page that sent it (so it ignores its own echo) }; the server stamps at.
const TABS_MAX = 16384;
function validateTabs(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: "tabs must be an object" };
  for (const k of Object.keys(v)) if (k !== "mux" && k !== "cid" && k !== "at") return { ok: false, error: "unknown tabs setting: " + String(k).slice(0, 40) };
  if (typeof v.mux !== "string" || v.mux.length > TABS_MAX) return { ok: false, error: "tabs.mux must be a string of at most " + TABS_MAX + " characters" };
  let o; try { o = JSON.parse(v.mux); } catch { return { ok: false, error: "tabs.mux must be JSON" }; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return { ok: false, error: "tabs.mux must be a JSON object" };
  if (v.cid !== undefined && (typeof v.cid !== "string" || !/^[\w-]{1,40}$/.test(v.cid))) return { ok: false, error: "tabs.cid must be a short id" };
  return { ok: true, value: { mux: v.mux, cid: v.cid || "", ...(Number.isFinite(v.at) ? { at: v.at } : {}) } };
}

// Strict: only known keys, exact value shapes. -> { ok: true, value } | { ok: false, error }
function validate(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, error: "settings must be an object" };
  const value = {};
  for (const [k, v] of Object.entries(patch)) {
    if (k === "sidebar") { const r = validateSidebar(v); if (!r.ok) return r; value.sidebar = r.value; }
    else if (k === "notify") { const r = validateNotify(v); if (!r.ok) return r; value.notify = r.value; }
    else if (k === "panelTabs") { const r = validatePanelTabs(v); if (!r.ok) return r; value.panelTabs = r.value; }
    else if (k === "tabs") { const r = validateTabs(v); if (!r.ok) return r; value.tabs = r.value; }
    else if (k === "learning") { if (typeof v !== "boolean") return { ok: false, error: "learning must be true or false" }; value.learning = v; }      // the chats' Learning switch; not in DEFAULTS: missing means off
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
    for (const k of ["accent", "theme", "density", "learning", "notify", "sidebar", "panelTabs", "tabs"]) if (k in v) { const r = validate({ [k]: v[k] }); if (r.ok) Object.assign(out, r.value); }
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
    if (r.value.tabs) all[k].tabs = { mux: r.value.tabs.mux, cid: r.value.tabs.cid, at: Math.max(now(), ((old.tabs && old.tabs.at) || 0) + 1) };      // the server's clock orders the changes
    save();
    return { ok: true, settings: get(login) };
  }
  const notifyPrefs = (login) => ({ ...NOTIFY_DEFAULTS, ...((all[loginKey(login)] || {}).notify || {}) });
  const logins = () => Object.keys(all);
  return { get, set, notifyPrefs, logins };
}

/** The terminal chats in a login's Archived list ("t:<id>" keys; earlier chats' "p:" keys stay out): what a linked Byx Desktop leaves out of its mirror of Chats. @param {any} settings */
const archivedTerms = (settings) => ((settings && settings.sidebar && Array.isArray(settings.sidebar.archived)) ? settings.sidebar.archived : []).filter((k) => typeof k === "string" && /^t:t\d{1,8}$/.test(k));

// What the lists of the sidebar hold, for a Read only device: a project's folder (alone, or before "=" and a colour), a skill, or neither (ids, ssh names and the names the person typed).
// A list that is in none of them is left out for such a device (a test asks for every one of SIDEBAR_KEYS).
const SIDEBAR_HOLDS = { folders: ["collapsed", "order", "projectColors"], skills: ["archivedSkills"], ids: ["archived", "serverOrder", "serverFolders", "serverIn", "machineOrder", "machineTree", "fleetTree", "names", "spaces", "pinned"] };
/** A login's settings as a Read only device gets them. folder(key): whether that project's key is one it may be told of; skill(id) the same. */
function reducedSettings({ accent, theme, density, learning, notify, sidebar, panelTabs, tabs, updatedAt }, { folder, skill }) {
  const all = { accent, theme, density, learning, notify, panelTabs, tabs, updatedAt }, out = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined));
  if (!sidebar) return out;
  const keep = (k, v) => (SIDEBAR_HOLDS.folders.includes(k) ? v.filter((x) => folder(k === "projectColors" ? x.slice(0, x.lastIndexOf("=")) : x)) : SIDEBAR_HOLDS.skills.includes(k) ? v.filter(skill) : v);
  const known = [...Object.values(SIDEBAR_HOLDS).flat(), ...Object.keys(SIDEBAR_WIDTHS), ...SIDEBAR_FLAGS, "sectionOrder"];
  return { ...out, sidebar: Object.fromEntries(Object.entries(sidebar).filter(([k]) => known.includes(k)).map(([k, v]) => [k, keep(k, v)])) };
}

/** GET, POST /api/v2/settings: the login's own. bcastLogin(login, message): to that login's open sockets. readOnly(settings): as a Read only device gets them. */
const settingsRoutes = ({ settings, bcastLogin, readOnly }) => (api) => {
  api.get("/api/v2/settings", { readOnly: (c) => c.send(200, { ok: true, settings: readOnly(settings.get(c.login)) }) }, (c) => c.send(200, { ok: true, settings: settings.get(c.login) }));
  api.post("/api/v2/settings", async (c) => {
    const patch = await c.body(65536), r = settings.set(c.login, patch);
    // the archived chats changed: that login's other sockets are told at once (a Byx Desktop linked here mirrors this console's Chats, web/src/lib/linkedServers.js)
    if (r.ok && patch && patch.sidebar && Array.isArray(patch.sidebar.archived)) bcastLogin(c.login, { type: "v2_sidebar_archived", archived: archivedTerms(r.settings) });
    if (r.ok && patch && patch.tabs) bcastLogin(c.login, { type: "v2_tabs", tabs: r.settings.tabs });      // the open chat tabs changed on one device: the others follow (web/src/app.js)
    return c.send(r.ok ? 200 : 400, r);
  });
};

module.exports = { DEFAULTS, ENUMS, NOTIFY_DEFAULTS, PANEL_TAB_IDS, validate, loginKey, archivedTerms, createSettings, settingsRoutes, reducedSettings, SIDEBAR_KEYS, SIDEBAR_HOLDS };
