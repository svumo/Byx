// Linked Servers on Byx Desktop's side (Server switching, layout A; spec section 10): the list of machines the console shows beside This computer,
// with their connection state, "needs you" count, sync state, ssh hosts and chats. Pure apart from the small store at the end (createMachines), so it is
// tested without a browser (test/v2-machines.test.js).
//
// Behind a setting, off by default, and on the desktop profile only (switchingOn): a Server's Web console never shows any of it.
// Where the machines come from is a provider (createMachines({ provider })): the Linked Servers this app is paired with (lib/linkedServers.js
// createLinkedProvider), or, for a developer, the made-up ones in lib/machinesMock.js (the dev flag: MOCK_KEY = "1" in this browser's storage).
// With no Server linked the list is empty: the Servers section shows This computer only.
//
// A machine has an id, a name, the base URL of its engine (https only), a connection status, the protocol level of its hello (level, minLevel,
// features: src/protocol.ts) and what that level means here (problem: nothing works from here; note: it works, and what differs). Chats from a Linked Server get an id of their own, "<machine id>~<terminal id>" (remoteId), which
// never looks like a local terminal id (lib/termData.js isTermId), so nothing that talks to this computer's engine can be handed one by mistake.

import { visibleChats, termKey } from "./archive.js";
import { activityOf, shownActivity, liveStatus } from "./activity.js";

/** @typedef {"connected" | "reconnecting" | "offline" | "revoked"} MachineStatus */
/** images: the per-Server "Include images" option (spec section 8: on unless switched off; images can't be checked for secrets). */
/** ready: false where nothing copies (the made-up Servers, a test's memory prefs): the choice is kept only. */
/** state: the engine's Sync for that Server (sync-desktop.js): "off", "pending" (copying or waiting), "synced", "paused" (reason: the Server's space is full, it removed
 *  this device, ...), "error" (reason: could not reach it; tried again later). backfill: the 30 days before Sync went on were sent too. */
/** @typedef {{ on: boolean, images: boolean, backfill: boolean, ready: boolean, state: SyncMark, reason: string, waiting: number, records: number, lastAt: number }} SyncState */
/** @typedef {"off" | "pending" | "synced" | "paused" | "error"} SyncMark */
/**
 * A chat on a Linked Server, as the console keeps it (the last copy while the machine is not connected).
 * @typedef {{ id: string, term: string, machine: string, name: string, cwd: string, project: string, status: string, lastAt: number, started: number, account: string, activity?: import("./activity.js").Activity | null, work?: any[] }} RemoteChat
 */
/**
 * @typedef {{ id: string, name: string, baseUrl: string, status: MachineStatus, level: number, minLevel: number, version: string, features: string[], problem: string, note: string,
 *   lastSeen: number, sync: SyncState, sshHosts: string[], projects: string[], colors: Record<string, string>, chats: RemoteChat[], archived: string[], tree?: string[] | null }} Machine
 * colors: the project colours its Server shows, by project name ("#rrggbb"; lib/linkedServers.js serverColors), read when the link connects. chats: newest activity first; archived: the terminal chats ("t:<terminal id>") the Server's own console has archived, which its Chats leaves out (remoteRows does too)
 */
/**
 * Where the machines come from. start(push) hands over the whole list now and whenever it changes; stop() ends that. retry, setSync and setImages are asks,
 * answered by a push. startChat starts a chat on that Server (the made-up provider has none: see startRefusal) and answers with the Server's terminal id.
 * @typedef {{ text?: string, name?: string, project?: string, plan?: boolean, images?: unknown[], account?: string, model?: string, permission?: string }} StartAsk
 * @typedef {{ start(push: (list: unknown[]) => void): void, stop(): void, retry?(id: string): void, setSync?(id: string, on: boolean, o?: { backfill?: boolean }): void, setImages?(id: string, on: boolean): void, resumeSync?(id: string): void,
 *   startChat?(id: string, o: StartAsk): Promise<{ ok: true, term: string } | { ok: false, error: string }>, session?(id: string): any, saveTree?(id: string, entries: string[]): Promise<boolean> }} MachineProvider
 */

export const LOCAL_ID = "local";                          // This computer: never a Linked Server's id
export const SETTING_KEY = "byx.v2.serverSwitching";      // "1": the setting is on (Settings, desktop only), kept in this browser
export const MOCK_KEY = "byx.dev.mockServers";            // "1": the made-up Linked Servers (lib/machinesMock.js), for building the UI before M4
export const MAX_MACHINES = 20, MAX_CHATS = 2000, MAX_SSH = 50, MAX_PROJECTS = 200, MAX_ARCHIVED = 3000;      // MAX_CHATS: a Server keeps every chat it ran (and archived), so the newest are kept, never the first listed

const STATUSES = ["connected", "reconnecting", "offline", "revoked"];
const SYNC_MARKS = ["off", "pending", "synced", "paused", "error"];
const CHAT_STATUSES = ["running", "needs_you", "idle", "failed", "stopped"];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const TERM_RE = /^t\d{1,8}$/;
const REMOTE_RE = /^([a-z0-9][a-z0-9-]{0,39})~(t\d{1,8})$/;
const ARCHIVED_RE = /^t:t\d{1,8}$/;
const HEX_RE = /^#[0-9a-f]{6}$/i;
const BASE_RE = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;

// ---- the gate

/** Server switching exists only in Byx Desktop's console (lib/transport.js transportMode() === "desktop"). @param {string} mode */
export const switchingAvailable = (mode) => mode === "desktop";
/** The setting is on and this is Byx Desktop. @param {{ mode: string, setting: string | null | undefined }} o */
export const switchingOn = ({ mode, setting }) => switchingAvailable(mode) && setting === "1";
/** The made-up machines: only with switching on and the dev flag set. @param {{ on: boolean, flag: string | null | undefined }} o */
export const mockOn = ({ on, flag }) => !!on && flag === "1";

// ---- ids

/** @param {string} machine @param {string} term */
export const remoteId = (machine, term) => machine + "~" + term;
/** @param {unknown} id */
export const isRemoteId = (id) => typeof id === "string" && REMOTE_RE.test(id);
/** @param {unknown} id @returns {{ machine: string, term: string } | null} */
export function parseRemoteId(id) {
  const m = typeof id === "string" ? REMOTE_RE.exec(id) : null;
  return m ? { machine: /** @type {string} */ (m[1]), term: /** @type {string} */ (m[2]) } : null;
}

// ---- cleaning what a provider hands over (a Linked Server's answer is not trusted to be well formed)

const str = (/** @type {unknown} */ v, /** @type {number} */ max) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (/** @type {unknown} */ v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** A Server's project colours made safe: { name: "#rrggbb" } with valid hex only, names of at most 80 characters, at most MAX_PROJECTS. @param {unknown} v @returns {Record<string, string>} */
export function normalizeColors(v) {
  /** @type {Record<string, string>} */ const out = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  let n = 0;
  for (const [k, x] of Object.entries(v)) { if (n >= MAX_PROJECTS) break; if (k && k.length <= 80 && typeof x === "string" && HEX_RE.test(x)) { out[k] = x.toLowerCase(); n++; } }
  return out;
}
/** The colour a machine's Server shows for one of its projects (by name), or null. Own keys only: a project called "constructor" has none. @param {Machine | null | undefined} m @param {string | null | undefined} project */
export const projectColorOn = (m, project) => (m && m.colors && project && Object.prototype.hasOwnProperty.call(m.colors, project) ? m.colors[project] : null) || null;

/** @param {string} machine @param {any} c @returns {RemoteChat | null} */
export function normalizeChat(machine, c) {
  if (!c || typeof c !== "object" || typeof c.id !== "string" || !TERM_RE.test(c.id)) return null;
  return {
    id: remoteId(machine, c.id), term: c.id, machine, name: str(c.name, 120) || "Claude terminal", cwd: str(c.cwd, 400), project: str(c.project, 80),
    status: CHAT_STATUSES.includes(c.status) ? c.status : "idle", lastAt: num(c.lastAt), started: num(c.started), account: str(c.account, 60),
    activity: activityOf(c),      // sub-agents, background jobs and monitors still running (lib/activity.js), or null
    ...(Array.isArray(c.work) ? { work: c.work.filter((/** @type {any} */ w) => w && typeof w.id === "string").slice(0, 40) } : {}),
  };
}

/** @param {any} m @returns {Machine | null} */
export function normalizeMachine(m) {
  if (!m || typeof m !== "object" || typeof m.id !== "string" || !ID_RE.test(m.id) || m.id === LOCAL_ID) return null;
  const name = str(m.name, 60).trim();
  if (!name) return null;
  const s = m.sync && typeof m.sync === "object" ? m.sync : {}, seen = new Set();
  /** @type {RemoteChat[]} */ const chats = [];
  for (const c of Array.isArray(m.chats) ? m.chats : []) { const x = normalizeChat(m.id, c); if (x && !seen.has(x.id)) { seen.add(x.id); chats.push(x); } }
  chats.sort((a, b) => (b.lastAt || b.started) - (a.lastAt || a.started)); chats.length = Math.min(chats.length, MAX_CHATS);      // the Server lists them oldest first
  const names = (/** @type {unknown} */ v, /** @type {number} */ max, /** @type {number} */ len) => (Array.isArray(v) ? [...new Set(v.filter((/** @type {unknown} */ a) => typeof a === "string" && a && a.length <= len))].slice(0, max) : []);
  const ssh = names(m.sshHosts, MAX_SSH, 80);
  return {
    id: m.id, name, baseUrl: typeof m.baseUrl === "string" && BASE_RE.test(m.baseUrl) ? m.baseUrl : "", status: STATUSES.includes(m.status) ? m.status : "offline",
    level: num(m.level), minLevel: num(m.minLevel), version: str(m.version, 40), features: names(m.features, 20, 40), problem: str(m.problem, 400), note: str(m.note, 400), lastSeen: num(m.lastSeen),
    sync: { on: s.on === true, images: s.images !== false, backfill: s.backfill === true, ready: s.ready !== false, state: s.on !== true ? "off" : SYNC_MARKS.includes(s.state) && s.state !== "off" ? s.state : "synced", reason: str(s.reason, 400), waiting: num(s.waiting), records: num(s.records), lastAt: num(s.lastAt) }, sshHosts: ssh, projects: names(m.projects, MAX_PROJECTS, 80), colors: normalizeColors(m.colors), chats,
    archived: Array.isArray(m.archived) ? m.archived.filter((/** @type {unknown} */ k) => typeof k === "string" && ARCHIVED_RE.test(k)).slice(-MAX_ARCHIVED) : [],
    tree: Array.isArray(m.tree) ? m.tree.filter((/** @type {unknown} */ k) => typeof k === "string" && k.length <= 300).slice(0, 500) : null,      // Fleet's machine tree as that Server keeps it (null: not read, or none there)
  };
}

/** A provider's list made safe: bad entries and repeated ids dropped, at most MAX_MACHINES. @param {unknown} list @returns {Machine[]} */
export function normalizeMachines(list) {
  /** @type {Machine[]} */ const out = []; const ids = new Set();
  for (const raw of Array.isArray(list) ? list : []) { const m = normalizeMachine(raw); if (m && !ids.has(m.id) && out.length < MAX_MACHINES) { ids.add(m.id); out.push(m); } }
  return out;
}

// ---- reading a machine

/** Only a connected machine can be driven: anything else shows its last copies, read only. @param {Machine | null | undefined} m */
export const reachable = (m) => !!m && m.status === "connected";
/** @param {Machine} m */
export const needsCount = (m) => (reachable(m) ? m.chats.filter((c) => c.status === "needs_you").length : 0);
/** @param {Machine} m */
export const liveCount = (m) => (reachable(m) ? m.chats.filter((c) => c.status !== "stopped").length : 0);

/** @param {number} ms @param {number} now */
function ago(ms, now) {
  if (!ms) return "a while ago";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  return s < 60 ? "just now" : s < 3600 ? Math.round(s / 60) + " min ago" : s < 86400 ? Math.round(s / 3600) + " h ago" : Math.round(s / 86400) + " d ago";
}
/** The connection in words. @param {Machine} m @param {number} [now] */
export function statusText(m, now = Date.now()) {
  if (m.status === "connected") return "Connected";
  if (m.status === "reconnecting") return "Reconnecting…";
  if (m.status === "revoked") return "No longer paired";
  if (m.problem) return "Version mismatch";      // the details and the chat banner say which side to update (m.problem)
  return "Offline · last seen " + ago(m.lastSeen, now);
}
/** The status dot's class (components.css): green, pulsing amber, hollow, red. @param {Machine} m */
export const statusDotClass = (m) => (m.status === "connected" ? "dot--live" : m.status === "reconnecting" ? "dot--wait" : m.status === "revoked" ? "dot--failed" : "dot--stopped");
/** The sync state in words: Off, Paused while offline with N records waiting, or Up to date. @param {Machine} m @param {number} [now] */
export function syncText(m, now = Date.now()) {
  if (!m.sync.on) return "Sync off";
  if (!m.sync.ready) return "Sync on · copying starts with a later update";
  if (m.sync.state === "paused") return "Sync paused" + (m.sync.reason ? " · " + m.sync.reason : "");
  if (!reachable(m)) return "Sync paused while " + (m.status === "revoked" ? "not paired" : "offline") + (m.sync.waiting ? " · " + m.sync.waiting + " record" + (m.sync.waiting === 1 ? "" : "s") + " waiting" : "");
  if (m.sync.state === "error") return "Sync problem" + (m.sync.reason ? " · " + m.sync.reason : "");
  if (m.sync.state === "pending") return "Sync copying" + (m.sync.waiting ? " · " + m.sync.waiting + " record" + (m.sync.waiting === 1 ? "" : "s") + " waiting" : "") + (m.sync.reason ? " · " + m.sync.reason : "");
  if (m.sync.reason) return "Sync up to date · " + m.sync.reason;
  return "Sync up to date" + (m.sync.lastAt ? " · " + ago(m.sync.lastAt, now) : "");
}

/** @param {Machine[]} list @param {string} id */
export const machineOf = (list, id) => (list || []).find((m) => m.id === id) || null;
/** The chat a remote id names, with its machine. @param {Machine[]} list @param {string} id @returns {{ machine: Machine, chat: RemoteChat } | null} */
export function findRemote(list, id) {
  const p = parseRemoteId(id), m = p ? machineOf(list, p.machine) : null, c = m ? m.chats.find((x) => x.id === id) : null;
  return m && c ? { machine: m, chat: c } : null;
}
/** Every remote chat id the console knows (the split view keeps these open like local terminals). @param {Machine[]} list */
export const remoteIds = (list) => (list || []).flatMap((m) => m.chats.map((c) => c.id));
/**
 * The split view's Linked Server chats that wait instead of closing: ids whose Server is not in the list, but only until the provider's first push has
 * arrived (loaded). After that a Server that is not listed is gone (dropped, or no provider at all), and its chats' windows close.
 * @param {string[]} ids @param {Machine[]} list @param {boolean} loaded
 */
export function pendingRemoteIds(ids, list, loaded) {
  if (loaded) return [];
  return (ids || []).filter((id) => { const p = parseRemoteId(id); return !!p && !machineOf(list, p.machine); });
}
/** The folder key of a Linked Server chat that has no project: never a path on this computer (lib/group.js projectOf can't file it under a local project). */
export const REMOTE_DIR = "~remote/";

/**
 * Remote chats as the sidebar's session rows (the shape lib/termData.js termRows makes), with `loc` saying where they run.
 * Grouped by project, not by machine: a chat keeps the project its Server recorded, so chats of one project sit together whichever machine they run on
 * (with this computer's own chats when a project here has that name; lib/group.js groupSessions), and each row's location tag says which machine.
 * A chat with no project goes by its folder, the same folder on any Server together, but never with a folder of this computer: the row's cwd is
 * "~remote/<folder>" (REMOTE_DIR), which never matches a path here. While its machine is not connected a chat reads as stopped (a last copy).
 * @param {Machine[]} list
 */
export function remoteRows(list) {
  // the Server's own Chats rule (lib/archive.js visibleChats, the code its console runs): what it archived stays out, unless it runs or waits on you there
  return (list || []).flatMap((m) => visibleChats(m.chats.map((c) => ({
    id: c.id, name: c.name, cwd: REMOTE_DIR + (c.cwd || "Home"), running: reachable(m) && liveStatus(c) === "running", alive: reachable(m) && c.status !== "stopped",
    cstatus: reachable(m) ? liveStatus(c) : "stopped", activity: reachable(m) ? shownActivity(c) : null, ...(reachable(m) && c.work ? { work: c.work } : {}), lastAt: c.lastAt || c.started, started: c.started, acc: c.account, kind: "claude", pid: null,
    project: c.project || null, pcolor: projectColorOn(m, c.project), loc: { id: m.id, name: m.name, status: m.status, reach: reachable(m) },
  })), (m.archived || []).map((k) => termKey(remoteId(m.id, k.slice(2))))));      // its "t:<terminal>" keys, in this app's ids
}

/**
 * The Linked Server chats as lib/seen.js observe wants them ({ id, status, lastActiveAt, machine }), for the chats of connected Servers only: the ids are the sidebar rows'
 * (remoteRows), so a row, a split tab and Fleet all read the same ready state. A Server that is not connected adds none (remoteKeep keeps what it had).
 * @param {Machine[]} list
 */
export function remoteSeenTerms(list) {
  return remoteRows(list).filter((r) => r.loc && r.loc.reach).map((r) => ({ id: r.id, status: r.cstatus, lastActiveAt: r.lastAt || 0, machine: r.loc ? r.loc.id : "" }));
}
/**
 * For seen.observe's keep option: true for the id of a chat whose Server is known but not connected (a revoked one is not kept), and, until the provider's
 * first push has arrived (loaded), for any Linked Server chat id (the list is still empty then). A local id is kept until the local list has arrived
 * (localsLoaded). Their ready state is left as it was.
 * @param {Machine[]} list @param {boolean} loaded @param {boolean} [localsLoaded] @returns {(id: string) => boolean}
 */
export function remoteKeep(list, loaded, localsLoaded = true) {
  return (id) => { const p = parseRemoteId(id); if (!p) return !localsLoaded; const m = machineOf(list, p.machine); return m ? !reachable(m) && m.status !== "revoked" : !loaded; };
}
/**
 * For seen.observe's keepBase option: a Server's baseline stays while it is listed and not revoked (offline, or connected with no chats, included), and
 * until the provider's first push has arrived (loaded).
 * @param {Machine[]} list @param {boolean} loaded @returns {(machine: string) => boolean}
 */
export function remoteKeepBase(list, loaded) {
  return (machine) => { const m = machineOf(list, machine); return m ? m.status !== "revoked" : !loaded; };
}
/**
 * For seen.count's filter (the page title): every local id, and a Linked Server chat's only while its Server is listed and connected.
 * @param {Machine[]} list @returns {(id: string) => boolean}
 */
export function remoteCounts(list) {
  return (id) => { const p = parseRemoteId(id); return !p || reachable(machineOf(list, p.machine)); };
}

/**
 * The "needs you" a toast should tell about: chats that need you now on a connected machine, and did not before (or their machine was not connected).
 * The first list after the start (prev null) tells nothing: what already waited is in the sidebar's counts.
 * @param {Machine[] | null} prev @param {Machine[]} next @returns {{ machine: Machine, chat: RemoteChat }[]}
 */
export function needsArrivals(prev, next) {
  if (!prev) return [];
  const before = new Set(prev.filter(reachable).flatMap((m) => m.chats.filter((c) => c.status === "needs_you").map((c) => c.id)));
  return next.filter(reachable).flatMap((m) => m.chats.filter((c) => c.status === "needs_you" && !before.has(c.id)).map((c) => ({ machine: m, chat: c })));
}

/**
 * The "where" chip's choices on New session: This computer first, then each Linked Server. Only a connected one can be picked.
 * @param {Machine[]} list @returns {{ id: string, name: string, ok: boolean, hint: string }[]}
 */
export function whereOptions(list) {
  return [{ id: LOCAL_ID, name: "This computer", ok: true, hint: "Local session" },
    ...(list || []).map((m) => ({ id: m.id, name: m.name, ok: reachable(m), hint: reachable(m) ? liveCount(m) + " live" : statusText(m).split(" ·")[0] || "" }))];
}

/**
 * Why a chat can't start on a Linked Server (the New session "where" chip, or one of the Server's ssh hosts in the sidebar), or "" when it can.
 * ssh: the ssh host, if any. A Server's engine has no way to run a chat over ssh on one of its hosts (no such call exists on a Server today), so that is
 * always refused, with what does work instead. canStart: false for a provider that can't start chats (the made-up one).
 * @param {Machine | null | undefined} m @param {string} [ssh] @param {boolean} [canStart]
 */
export function startRefusal(m, ssh = "", canStart = true) {
  if (!m) return "That Server is no longer linked. Pick where the chat runs.";
  if (ssh && !m.sshHosts.includes(ssh)) return ssh + " is no longer an SSH host of " + m.name + ".";
  if (m.problem) return m.problem;
  if (!reachable(m)) return m.name + " is " + (m.status === "revoked" ? "no longer paired with this computer" : "not connected") + ", so a chat can't start there.";
  if (ssh) return m.name + " can't start a chat on its SSH host " + ssh + ": its engine has no way to run a chat over ssh yet. Start one on " + m.name + " itself with New session (where: " + m.name + ").";
  if (!canStart) return "Starting a chat on " + m.name + " is not available with the made-up Servers.";
  return "";
}

/** Switching Sync on asks first (a dialog that says what is copied); switching it off never does. @param {Machine} m @param {boolean} on */
export const syncNeedsConfirm = (m, on) => !!on && !m.sync.on;
/** The sidebar's mark for a Server's Sync (a class on its sync icon): off, pending, synced, paused or error. Not reachable: pending, as nothing can go now. @param {Machine} m @returns {SyncMark} */
export function syncMark(m) {
  if (!m.sync.on) return "off";
  if (!m.sync.ready || m.sync.state === "paused" || m.sync.state === "error") return m.sync.ready ? m.sync.state : "pending";
  return reachable(m) ? m.sync.state : "pending";
}

/**
 * The words of the Sync switch-on dialog: three short lines (what is copied and why, one way and read-only, keys and tokens scrubbed), and the details behind
 * "More" (images, what the scrubbing can miss, from now on unless the last 30 days go too, switching off). The dialog has the 30-day and Include images switches.
 * @param {Machine} m @returns {{ title: string, lines: string[], more: string[], ok: string }}
 */
export function syncConfirm(m) {
  return {
    title: "Sync to " + m.name + "?",
    lines: [
      "This computer's chats are copied to " + m.name + ", so you can read them there.",
      "One way and read-only: " + m.name + " can't run or change them, and nothing comes back.",
      "Keys, tokens and passwords are scrubbed before anything leaves this computer.",
    ],
    more: [
      ...(m.sync.ready ? [] : ["This version keeps your choice; copying starts once Sync arrives in a later update."]),
      "What is copied: the session records (the conversations) of the chats you run here, automatically, from now on. Nothing on " + m.name + " is copied here.",
      "Images go too only with Include images on. Images can't be checked for secrets: a screenshot can show one.",
      "The scrubbing replaces text that looks like a key, token or password. Passwords written as plain words and unusual formats can slip through.",
      "Only chats you use from now on are copied, unless you also send the last 30 days.",
      "Switching Sync off later stops new copies and leaves the ones already on " + m.name + ".",
    ],
    ok: "Start syncing",
  };
}

// ---- the store

/**
 * The machines the console shows, from one provider. onChange(list, arrivals) runs after every push (arrivals: needsArrivals).
 * @param {{ provider: MachineProvider | null, onChange: (list: Machine[], arrivals: { machine: Machine, chat: RemoteChat }[]) => void }} o
 */
export function createMachines({ provider, onChange }) {
  /** @type {Machine[]} */ let list = [];
  /** @type {Machine[] | null} */ let prev = null;
  let on = false;
  return {
    list: () => list,
    start() {
      if (on || !provider) return; on = true;
      provider.start((raw) => { if (!on) return; const next = normalizeMachines(raw), arrivals = needsArrivals(prev, next); prev = next; list = next; onChange(list, arrivals); });
    },
    stop() { if (!on) return; on = false; if (provider) provider.stop(); list = []; prev = null; onChange(list, []); },
    /** One connected Server's chats for a chat view on it (lib/linkedServers.js session); null: none, or a provider without it (the dev flag's made-up Servers). @param {string} id */
    session(id) { return on && provider && typeof provider.session === "function" && machineOf(list, id) ? provider.session(id) : null; },
    /** @param {string} id */
    retry(id) { if (on && provider && provider.retry && machineOf(list, id)) provider.retry(id); },
    /** @param {string} id @param {boolean} v @param {{ backfill?: boolean }} [o] */
    setSync(id, v, o = {}) { if (on && provider && provider.setSync && machineOf(list, id)) provider.setSync(id, !!v, { backfill: !!(o && o.backfill) }); },
    /** @param {string} id */
    resumeSync(id) { if (on && provider && provider.resumeSync && machineOf(list, id)) provider.resumeSync(id); },
    /** Fleet's machine tree, kept on that Server (lib/fleetTree.js writeTree). Resolves true when the Server took it. @param {string} id @param {string[]} entries */
    saveTree(id, entries) { return on && provider && typeof provider.saveTree === "function" && machineOf(list, id) ? provider.saveTree(id, entries) : Promise.resolve(false); },
    /** @param {string} id @param {boolean} v */
    setImages(id, v) { if (on && provider && provider.setImages && machineOf(list, id)) provider.setImages(id, !!v); },
    /**
     * A new chat on a Linked Server (on one of its ssh hosts with ssh). What startRefusal refuses never reaches the provider. ok: the chat's remote id.
     * @param {string} id @param {StartAsk & { ssh?: string }} [o] @returns {Promise<{ ok: true, id: string } | { ok: false, error: string }>}
     */
    async startChat(id, o = {}) {
      const { ssh = "", ...ask } = o, no = startRefusal(on ? machineOf(list, id) : null, ssh, !!(provider && provider.startChat));
      if (no || !provider || !provider.startChat) return { ok: false, error: no || "That Server can't start chats." };
      const r = await provider.startChat(id, ask);
      return r.ok ? { ok: true, id: remoteId(id, r.term) } : { ok: false, error: r.error };
    },
  };
}
