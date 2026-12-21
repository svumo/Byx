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

/**
 * Every other terminal in the same folder as `session` for the Terminals tab (R10): the running ones first (newest first), then the stopped ones (newest first), at most `cap`.
 * [{ id, name, pid, status, account }]; a stopped one has status "stopped" (the tab offers Resume for it).
 */
export function folderTerminals(terms, session, cap = 20) {
  const cwd = session && slash(session.cwd); if (!cwd) return [];
  const same = (terms || []).filter((t) => t && t.id !== session.id && isTermId(t.id) && slash(t.cwd) === cwd);
  const newest = (a, b) => (b.createdAt || 0) - (a.createdAt || 0);
  return [...same.filter(isLive).sort(newest), ...same.filter((t) => !isLive(t)).sort(newest)].slice(0, cap)
    .map((t) => ({ id: t.id, name: t.title || t.name || "Claude terminal", pid: isLive(t) ? t.pid || null : null, status: isLive(t) ? t.status || "idle" : "stopped", account: t.account || "" }));
}

/** What the Process tab says about the account's sign-in, from what the terminal itself reports (needsLogin when the CLI shows its sign-in screen). */
export const loginText = (t) => !t || !isLive(t) ? "" : t.needsLogin ? "Not signed in (open the Terminal tab)" : "Signed in";

/** "Today 13:02 · up 7h 12m" (or the date for an older start). now: 0 leaves the "up" part out (a stopped terminal). "" when the start is not known. */
export function startedText(started, now = 0) {
  if (!started) return "";
  const d = new Date(started), today = new Date(now || Date.now());
  const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day = d.toDateString() === today.toDateString() ? "Today " + hm : d.toLocaleDateString([], { day: "numeric", month: "short" }) + " " + hm;
  return now && now >= started ? day + " · up " + upFor(now - started) : day;
}
/** 45 s -> "45s", 7 min -> "7m", 7 h 12 min -> "7h 12m", 2 days 3 h -> "2d 3h". */
export function upFor(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d ? d + "d " + (h % 24) + "h" : h ? h + "h " + (m % 60) + "m" : m ? m + "m" : s + "s";
}

/** Everything the panel needs for the open terminal in one call: { session, siblings, folder, login }. `st` is the app state; null when the terminal is not in the list. */
export function terminalPanelData(st, id) {
  const t = ((st && st.v2terms) || []).find((x) => x && x.id === id), session = termAsSession(t);
  if (!session) return null;
  return { session, raw: t, siblings: siblingTerminals(st.v2terms, session), folder: folderTerminals(st.v2terms, session), login: loginText(t) };
}
