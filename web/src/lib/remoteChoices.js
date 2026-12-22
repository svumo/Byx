// New chat on a Linked Server: what that Server lets the person pick (its own accounts, the models for them, the permission modes it offers) and what is
// remembered per Server on this device. One place for the New chat page (ui/newChat.js) and the split view's quick start form (ui/quickNew.js), so both
// start the same chat.
//
// A Server lists account NAMES only, and only Claude logins (v2_term_list). So every account of a Server is a Claude account here: this computer's account
// table is never looked up for a Server's name (a Copilot or Codex login of this computer with the same name is not that Server's login).
// Picks are remembered by the Server's origin (its address), which is stable: a machine id is only given by the order the Servers are read in this app run.
// The saved picks of a Server are removed when it is unlinked (sweepRemotePicks).
import { modeItems, serverModes } from "./termControls.js";
import { termModel } from "./newChatModels.js";
import { listFor } from "./modelList.js";

export const PICKS_PREFIX = "byx.v2.newChatRemote.";
export const SERVER_KIND = "claude";      // the model list of every Server account (lib/accounts.js modelKind would say otherwise for a same-named local account)
export const remoteKey = (/** @type {string} */ origin) => PICKS_PREFIX + origin;
const storeOf = (/** @type {any} */ s) => { if (s) return s; try { return globalThis.localStorage || null; } catch { return null; } };

/** The picks saved for one Server: { account?, model?, permission? }. @param {string} origin @param {any} [storage] */
export function remoteSaved(origin, storage) {
  const st = storeOf(storage); if (!origin || !st) return {};
  try { const o = JSON.parse(st.getItem(remoteKey(origin)) || ""); return o && typeof o === "object" && !Array.isArray(o) ? o : {}; } catch { return {}; }
}
/** Remember a pick for one Server (the other picks stay). @param {string} origin @param {Record<string, string>} patch @param {any} [storage] */
export function remoteSave(origin, patch, storage) {
  const st = storeOf(storage); if (!origin || !st) return;
  try { st.setItem(remoteKey(origin), JSON.stringify({ ...remoteSaved(origin, st), ...patch })); } catch { /* storage full or off: the picks are just not remembered */ }
}
/** The model picked for one account of a Server. */
export function remoteSaveModel(/** @type {string} */ origin, /** @type {string} */ account, /** @type {string} */ id, /** @type {any} */ storage) { remoteSave(origin, /** @type {any} */ ({ models: { ...(remoteSaved(origin, storage).models || {}), [account]: id } }), storage); }
/** How to ask a linked Server for its lists, or null for one below level 12 (nothing new is sent there). readOnly: it lets this device look only, so it would refuse a Refresh. @param {any} sess lib/linkedServers.js session(id) */
export const linkOf = (sess) => (sess && typeof sess.level === "function" && sess.level() >= 12 ? { origin: sess.origin, send: sess.ws.send, readOnly: typeof sess.access === "function" && sess.access() === "read" } : null);
/** Forget the picks of every Server whose origin is not in keep (a Server that was unlinked or removed this device, and the keys an older version made by machine id). @param {Iterable<string>} keep @param {any} [storage] */
export function sweepRemotePicks(keep, storage) {
  const st = storeOf(storage); if (!st || typeof st.key !== "function") return;
  try {
    const live = new Set(keep), gone = [];
    for (let i = 0; i < st.length; i++) { const k = st.key(i); if (k && k.startsWith(PICKS_PREFIX) && !live.has(k.slice(PICKS_PREFIX.length))) gone.push(k); }
    for (const k of gone) st.removeItem(k);
  } catch { /* nothing to do */ }
}
/** Forget one Server's saved picks. @param {string} origin @param {any} [storage] */
export function forgetRemotePicks(origin, storage) { const st = storeOf(storage); if (!origin || !st) return; try { st.removeItem(remoteKey(origin)); } catch { /* nothing to do */ } }

const namesOf = (/** @type {any} */ sess) => (sess ? sess.accounts() : []).filter((/** @type {any} */ a) => a && typeof a.name === "string" && a.name).map((/** @type {any} */ a) => a.name);

/**
 * What a Linked Server offers now, held to what its list says. state: "ready" (names, account, kind, model, permission, modes: the choices and the current picks),
 * "waiting" (connecting, its list has not come), "dropped" (not connected), "bare" (no account list: an older Server, or a made-up one with no session, which uses its
 * default login and model). machine: the console's machine ({ name, baseUrl, status }); sess: lib/linkedServers.js session(id) or null.
 * @param {{ machine: any, sess: any, storage?: any }} o
 */
export function remoteChoices({ machine, sess, storage }) {
  const name = machine ? machine.name : "the Server", origin = machine && machine.baseUrl ? machine.baseUrl : "";
  if (!sess) return { state: machine && machine.status === "connected" ? "bare" : "dropped", name, origin };
  if (!sess.listed()) return { state: sess.dropped() ? "dropped" : "waiting", name, origin };
  const names = namesOf(sess); if (!names.length) return { state: "bare", name, origin };
  const saved = remoteSaved(origin, storage), account = names.includes(saved.account) ? saved.account : names[0];
  const offered = serverModes(sess.accounts(), account, sess.modes());      // the modes of THAT account when the Server lists them (Auto is not for a routed one), else the Server's one list (an older Server: no Auto in it)
  const modeList = (/** @type {string} */ cur) => modeItems(cur, offered, SERVER_KIND).filter((m) => m.value !== "plan" && (m.value === "default" || offered.includes(m.value)));      // never plan: the Agent | Plan switch covers it
  const model = termModel(SERVER_KIND, (saved.models && saved.models[account]) || saved.model, listFor(origin, account));
  const permission = modeList("").some((m) => m.value === saved.permission) ? saved.permission : "default";
  return { state: "ready", name, origin, names, account, kind: SERVER_KIND, model, permission, modes: modeList(permission) };
}
/** What a start sends beyond the project, Agent or Plan and the message: the account, model and permission mode shown (nothing when the Server did not list its accounts). @param {any} c a remoteChoices answer */
export const remoteAsk = (c) => (c && c.state === "ready" ? { account: c.account, model: c.model, permission: c.permission } : {});
/** The words for a Server whose choices are not ready (the short label, and the long sentence for its title). @param {any} c */
export function remoteNote(c) {
  if (c.state === "dropped") return { text: c.name + " is not connected", title: c.name + " is not connected. Its accounts show once it is back; the chat cannot start on it until then." };
  if (c.state === "waiting") return { text: "Waiting for " + c.name + "…", title: c.name + " has not sent its accounts yet." };
  return { text: c.name + ": default login and model", title: c.name + " did not list its accounts: the chat uses its default login and model. An older Server does not say which accounts it has." };
}
