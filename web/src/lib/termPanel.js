// What the right-hand panel shows for a terminal chat (pure, unit-tested in node): the terminal's own process, the other live terminals in the same
// folder. Everything comes from data the page already holds: the terminal summaries (st.v2terms, from the bridge).
import { termAsSession, isTermId } from "./termData.js";

const slash = (p) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** Is this summary a terminal with a running process? (a stopped one has no pid to show) */
export const isLive = (t) => !!t && t.status !== "stopped" && t.live !== false;

/**
 * The other live terminals in the same folder as `session` (a termAsSession result), newest first: [{ id, name, pid, status, account }].
 * `terms` is st.v2terms; the terminal itself is never listed.
 */
export function siblingTerminals(terms, session) {
  const cwd = session && slash(session.cwd); if (!cwd) return [];
  return (terms || []).filter((t) => t && t.id !== session.id && isLive(t) && slash(t.cwd) === cwd)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .map((t) => ({ id: t.id, name: t.title || t.name || "Claude terminal", pid: t.pid || null, status: t.status || "idle", account: t.account || "" }));
}

/**
 * May the panel offer the "+ Attach" picker for this chat? Yes for a Claude Code terminal chat (id t<N>): the server delivers its ticks as a note with the
 * next message, or when its turn is over (v2/terminal-bridge.js). No for a row that is flagged `term` but has no terminal id (the server never sends it notes),
 * and nothing to attach to without a chat.
 */
export const attachOffered = (session) => !!session && (!session.term || isTermId(session.id));

/** Everything the panel needs for the open terminal in one call: { session, siblings }. `st` is the app state; null when the terminal is not in the list. */
export function terminalPanelData(st, id) {
  const t = ((st && st.v2terms) || []).find((x) => x && x.id === id), session = termAsSession(t);
  if (!session) return null;
  return { session, siblings: siblingTerminals(st.v2terms, session) };
}
