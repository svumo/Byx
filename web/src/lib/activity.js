// A chat's background work (the server's summary.activity, src/terminals/bridge/activity.ts): sub-agents, background shell jobs and monitors that still run,
// also after the main turn ended. Such a chat counts as running everywhere its status shows (sidebar rows, phone tabs, the chat header, Fleet), and the
// words say what runs: "Running · 1 sub-agent", "Running · 2 background jobs · 1 monitor". The shape { subagents, background, monitors } is the server's,
// kept as it is so other screens (a "Running now" card) can read it. Pure; test/v2-chat-list.test.js (the server side: test/v2-activity.test.js).

/** @typedef {{ subagents: number, background: number, monitors: number }} Activity */
/** @typedef {"subagents" | "background" | "monitors"} Kind */

/** @type {[Kind, string, string][]} [key, one, many] in the order the words are said. */
export const KINDS = [["subagents", "sub-agent", "sub-agents"], ["background", "background job", "background jobs"], ["monitors", "monitor", "monitors"]];
/** @param {unknown} v */
const n = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);

/** The activity of a summary or a row (x.activity), cleaned, or null when nothing runs. @param {any} x @returns {Activity | null} */
export function activityOf(x) {
  const a = x && x.activity;
  if (!a || typeof a !== "object") return null;
  const out = { subagents: n(a.subagents), background: n(a.background), monitors: n(a.monitors) };
  return activityTotal(out) ? out : null;
}
/**
 * The counts the words say: from the named entries (summary.work) when the engine sends them, so the words agree with the chips; else its counts.
 * Whether a chat counts as running stays with activityOf (liveStatus).
 * @param {any} x @returns {Activity | null}
 */
export function shownActivity(x) {
  if (!x || !Array.isArray(x.work)) return activityOf(x);
  const of = (/** @type {string} */ k) => x.work.filter((/** @type {any} */ w) => w.kind === k).length;
  const out = { subagents: of("agent"), background: of("job"), monitors: of("monitor") };
  return activityTotal(out) ? out : null;
}
/** @param {Partial<Activity> | null | undefined} a */
export const activityTotal = (a) => (a ? n(a.subagents) + n(a.background) + n(a.monitors) : 0);

/** "1 sub-agent · 2 background jobs · 1 monitor", "" when nothing runs. @param {Partial<Activity> | null | undefined} a */
export function activityText(a) {
  if (!a) return "";
  return KINDS.filter(([k]) => n(a[k])).map(([k, one, many]) => n(a[k]) + " " + (n(a[k]) === 1 ? one : many)).join(" \u00b7 ");
}
/** "Running", or "Running · 1 monitor" when background work runs. @param {Partial<Activity> | null | undefined} a */
export const runningText = (a) => { const t = activityText(a); return "Running" + (t ? " \u00b7 " + t : ""); };

/**
 * How long a chat whose background work just ended must stay stopped before the done sound plays or it is "Ready to view" (lib/doneSound.js, lib/seen.js;
 * a finish with no background work, and a question, are told at once).
 * The next turn often starts a moment after the last background job ends (a median of about 0.14 s in real session files), so a status read in that gap
 * would ding twice or flash Ready. Build choice: 3 s, the same as the hold on the server's Finished notice (src/terminals/bridge/status.ts).
 */
export const SETTLE_MS = 3000;

/** The bridge's status (idle, running, needs_you, failed, starting, stopped) with background work taken in: an idle chat with work still running is "running". @param {any} t @returns {string} */
export function liveStatus(t) {
  const st = t && t.status;
  return st === "idle" && activityOf(t) ? "running" : st;
}
