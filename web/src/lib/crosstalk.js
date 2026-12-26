// Settings > Crosstalk and the first run's card (ui/crosstalk.js): the words and the small pure helpers (test/v2-crosstalk-web.test.js).
import { NAME } from "./brand.js";

export const URL_ = "/api/v2/crosstalk";
export const SETTINGS_ROUTE = "#/settings/crosstalk";

/** What a person reads before any Install button. */
export const WARNING = Object.freeze([
  `Crosstalk lets your Claude Code sessions on this computer send each other messages, also between your accounts. It is a separate plugin, not part of ${NAME}, and it is off until you install it.`,
  `${NAME} itself never sends a prompt on its own. Crosstalk does: a message from another session can wake a chat and use that account's plan without you typing.`,
  "An idle chat can be woken up to 25 times in a row before it waits for you. Messages are plain text on disk, so do not send passwords or keys. A message is not your approval.",
  "The plugin comes from github.com/svumo/claude-crosstalk and runs inside your Claude Code sessions.",
]);
/** The first run's card: these two lines, and the rest of WARNING behind More. */
export const BRIEF = Object.freeze([
  "Let your Claude Code chats message each other, also between accounts. Optional, and off until you install it.",
  `It is a separate plugin. Crosstalk, not ${NAME}, can wake a chat and use that account's plan without you typing.`,
]);
export const BILLED = "Messages that wake a chat here are billed to that key or service.";
export const GUARD_TEXT = "When on, Crosstalk stops a session near its usage limit and offers to move the work to another account.";
export const SETUP_NOTE = Object.freeze({ new: `${NAME} starts it off for every account.`, yours: `${NAME} left your guard setting as it was.` });
export const WORKING = "Working…";
export const NOT_CONFIRMED = "The change could not be confirmed. Check again.";
export const UNREACHABLE = `${NAME} could not be reached. Check again.`;
export const NOT_TRIED = `Not tried: ${NAME} could not be reached.`;
export const RESTART = "Restart open chats on this account to use the change.";
export const SHARED_GUARD = "This version has one guard setting, which covers all accounts. Update Crosstalk for a switch per account, or type these in a chat to turn it off:";
export const OFF_COMMANDS = Object.freeze(["/crosstalk usage off", "/crosstalk usage large off"]);
export const LOCKED = Object.freeze({
  env: `CLAUDE_CROSSTALK_USAGE_STOP is set for ${NAME}, and it wins in chats ${NAME} starts.`,
  shared_name: "Another account has the same Crosstalk name, so one switch would change both.",
  link: `setup.json is a link, so ${NAME} does not write to it.`,
  invalid: `setup.json is not valid JSON, so ${NAME} does not write to it.`,
});

const STATES = {
  unchecked: "Not checked yet", not_installed: "Not installed", installed: "Installed", other_copy: `Another copy is installed. ${NAME} leaves it alone.`,
  signed_out: "Sign in to this account first", no_claude: "Claude Code was not found", timeout: "Unknown: claude did not answer in time",
  unsupported: "This Claude Code has no plugin command", unknown: "Unknown",
};
export function stateLine(a) {
  const base = STATES[a && a.state] || STATES.unknown;
  if (!a || a.state !== "installed") return base;
  return base + (a.version ? ", version " + a.version : "") + (a.enabled === false ? ", switched off in Claude Code" : "");
}

/** "Off", "On", "Partly on", with the real numbers when they differ from Crosstalk's own (93%; 85% at 60% context). */
export function guardLine(g) {
  if (!g) return "";
  const word = g.state === "off" ? "Off" : g.state === "partly" ? "Partly on" : "On";
  const out = [];
  if (g.stop === 0) { if (g.large) out.push("Large sessions still stop at " + g.large.stop + "% once their context is " + g.large.context + "% full."); }
  else if (g.stop !== 93 || !g.large || g.large.stop !== 85 || g.large.context !== 60) {
    out.push("Stops a session at " + g.stop + "%.");
    out.push(g.large ? "Large sessions stop at " + g.large.stop + "% once their context is " + g.large.context + "% full." : "No earlier stop for large sessions.");
  }
  return ["Usage guard: " + word + ".", ...out].join(" ");
}

export const LATER = "byx.v2.crosstalk.later";
const pageStore = () => { try { return globalThis.localStorage || null; } catch { return null; } };
export function isLater(store = pageStore()) { try { return !!store && store.getItem(LATER) === "1"; } catch { return false; } }
export function setLater(store = pageStore()) { try { if (store) store.setItem(LATER, "1"); } catch { /* no storage: this page only */ } }

const rowsOf = (v) => (v && Array.isArray(v.accounts) ? v.accounts : []);
export const changeOf = (v, id) => (rowsOf(v).find((a) => a.id === id) || {}).change || null;
export const isChanging = (v) => rowsOf(v).some((a) => a.change && a.change.running);

/** What a finished install, update or remove says in its row. */
export function changeText(c, folder) {
  if (!c.ok) return { text: c.error || "That did not work.", bad: true };
  if (c.already) return { text: "Crosstalk is already installed here." };
  return { text: RESTART + (c.op === "remove" ? " Messages and settings stay in " + folder + "." : "") + (c.kept ? " " + SETUP_NOTE.yours : "") };
}

/** Reads GET until the engine is changing nothing. false: it could not be reached "tries" times in a row. */
export async function waitIdle({ view, get, wait, onView, tries = 120 }) {
  for (let v = view, misses = 0; ;) {
    if (v) { misses = 0; onView(v); if (!isChanging(v)) return true; } else if (++misses >= tries) return false;
    await wait();
    const r = await get();
    v = r && r.ok && Array.isArray(r.accounts) ? r : null;
  }
}

/**
 * One change per account, one after another. The next starts only when the engine has finished the one before, also when the connection dropped: the
 * engine goes on by itself, so a lost answer is read from GET. onStart(id), onDone(id, { change } or { failed }).
 */
export async function runChanges({ op, ids, view, post, get, wait, onView, onStart, onDone, tries = 120 }) {
  let v = view, gone = false;
  const see = (next) => { v = next; onView(next); };
  for (const id of ids) {
    if (gone) { onDone(id, { failed: NOT_TRIED }); continue; }
    onStart(id);
    const before = (changeOf(v, id) || {}).seq || 0;
    const r = await post({ op, id });
    const answered = !!(r && r.ok);
    if (!answered && !(r && r.lost)) { onDone(id, { failed: (r && r.error) || "That did not work." }); continue; }
    if (!(await waitIdle({ view: answered ? r : null, get, wait, onView: see, tries }))) { gone = true; onDone(id, { failed: UNREACHABLE }); continue; }
    const c = changeOf(v, id);
    const ours = !!c && c.op === op && (answered ? c.seq === r.started : c.seq > before);
    onDone(id, ours ? { change: c } : { failed: NOT_CONFIRMED });
  }
}
