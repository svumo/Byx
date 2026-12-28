// Settings > Crosstalk and the first run's card (ui/crosstalk.js): the words and the small pure helpers (test/v2-crosstalk-web.test.js).
import { NAME } from "./brand.js";

export const URL_ = "/api/v2/crosstalk";
export const SETTINGS_ROUTE = "#/settings/crosstalk";

/** What a person reads before any Install button: a title and one line, with the rest behind More. */
export const TITLE = "Let your Claude chats message each other";
export const BRIEF = `Works with normal Claude plans and API accounts. Crosstalk is an optional plugin, not part of ${NAME}: one chat can wake another and use that account without you typing. ${NAME} never does that itself.`;
export const DETAILS = Object.freeze([
  "Chats can wake each other up to 25 times in a row, then they wait for you.",
  "Messages are saved as plain text, so leave passwords out of them.",
  "A message from another chat never counts as your approval.",
  "It comes from github.com/svumo/claude-crosstalk.",
]);
export const BILLED = "API account, so messages are paid per use";
export const GUARD_LABEL = "Stop near limit";
export const GUARD_TEXT = "Stop near limit: a chat pauses before its account runs out, and offers to carry on in another account. Crosstalk calls this the usage guard.";
export const GUARD_NEW = "It starts off.";
export const WORKING = "Working…";
export const NOT_CONFIRMED = "The change could not be confirmed. Check again.";
export const UNREACHABLE = `${NAME} could not be reached. Check again.`;
export const NOT_TRIED = `Not tried: ${NAME} could not be reached.`;
export const RESTART = "restart open chats";
export const LOCKED = Object.freeze({
  env: `CLAUDE_CROSSTALK_USAGE_STOP is set for ${NAME}, and it wins in chats ${NAME} starts.`,
  shared_name: "Another account has the same Crosstalk name, so one switch would change both.",
  link: `setup.json is a link, so ${NAME} does not write to it.`,
  invalid: `setup.json is not valid JSON, so ${NAME} does not write to it.`,
});

const STATES = {
  unchecked: "Not checked yet", not_installed: "Not installed", installed: "Installed", other_copy: "Installed from somewhere else",
  signed_out: "Sign in to this account first", no_claude: "Claude Code was not found", timeout: "Unknown: claude did not answer in time",
  unsupported: "This Claude Code has no plugin command", unknown: "Unknown",
};
export function stateLine(a) {
  if (!a || a.state !== "installed") return STATES[a && a.state] || STATES.unknown;
  return STATES.installed + (a.enabled === false ? ", switched off in Claude Code" : "");
}

/** What the switch does not say: an older version's one setting for all accounts, a lock, or numbers other than Crosstalk's own (93%; 85% at 60% context). */
export function guardNote(g) {
  if (!g) return "";
  if (g.scope === "shared") return "needs an update";
  const large = g.large ? "large chats stop at " + g.large.stop + "% once " + g.large.context + "% full" : "no earlier stop for large chats";
  const usual = g.stop === 93 && g.large && g.large.stop === 85 && g.large.context === 60;
  const numbers = g.stop === 0 ? (g.large ? large : "") : usual ? "" : "stops at " + g.stop + "%, " + large;
  return [numbers, g.locked ? LOCKED[g.locked] || "" : ""].filter(Boolean).join(" · ");
}

export const LATER = "byx.v2.crosstalk.later";
const pageStore = () => { try { return globalThis.localStorage || null; } catch { return null; } };
export function isLater(store = pageStore()) { try { return !!store && store.getItem(LATER) === "1"; } catch { return false; } }
export function setLater(store = pageStore()) { try { if (store) store.setItem(LATER, "1"); } catch { /* no storage: this page only */ } }

const rowsOf = (v) => (v && Array.isArray(v.accounts) ? v.accounts : []);
export const changeOf = (v, id) => (rowsOf(v).find((a) => a.id === id) || {}).change || null;
export const isChanging = (v) => rowsOf(v).some((a) => a.change && a.change.running);

/** What a finished install, update or remove adds to its row. */
export function changeText(c, folder) {
  if (!c.ok) return { text: c.error || "That did not work.", bad: true };
  if (c.already) return { text: "already installed" };
  return { text: c.op === "remove" ? "messages and settings stay in " + folder : RESTART };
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
