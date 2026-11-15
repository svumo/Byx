// Security screen: the pure helpers (DOM-free, unit-tested in node). The server contract is v2/security.js.
export const CONFIRM_WORDS = "cut off access";
export const confirmOk = (v) => String(v == null ? "" : v).trim().toLowerCase() === CONFIRM_WORDS;
export const clock = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
/** "Unlocked until 14:30", with the weekday when it is not today. */
export function unlockText(u, now = Date.now()) {
  if (!u || !u.enabled) return "No second factor set up";
  if (!u.unlocked) return "Locked";
  if (!u.until) return "Unlocked";
  const same = new Date(u.until).toDateString() === new Date(now).toDateString();
  return "Unlocked until " + (same ? "" : new Date(u.until).toLocaleDateString("en-GB", { weekday: "short" }) + " ") + clock(u.until);
}
const ago = (ms, now) => { const s = Math.max(0, Math.round((now - ms) / 1000)); return s < 60 ? "just now" : s < 3600 ? Math.round(s / 60) + " min ago" : s < 86400 ? Math.round(s / 3600) + " h ago" : Math.round(s / 86400) + " d ago"; };
/** "Running 3c2c5c3 · deployed 4 min ago · restarted 3 min ago": what is actually live, from the server's own record (v2/security.js `about`). */
export function aboutText(a, now = Date.now()) {
  if (!a) return "";
  const d = a.deployed, parts = [];
  parts.push(d && d.commit ? "Running " + d.commit.slice(0, 7) + (d.subject ? " “" + d.subject.slice(0, 60) + (d.subject.length > 60 ? "…" : "") + "”" : "") : "Running (no deploy record yet)");
  if (d && d.at) parts.push((d.restarted === false ? "copied " : "deployed ") + ago(d.at, now));
  if (a.startedAt) parts.push("restarted " + ago(a.startedAt, now));
  return parts.join(" · ");
}
/** Only approval-type questions are security decisions; the rest stay in Needs you. */
export const isApproval = (i) => !!i && i.group === "needs" && (i.kind === "approval" || i.kind === "permission");
export const RES_COLOR = { ok: "var(--live)", blocked: "var(--err)", failed: "var(--err)", rejected: "var(--err)", "rolled back": "var(--warn)", info: "var(--tx3)" };
export const RES_TEXT = { ok: "ok", blocked: "blocked", failed: "failed", rejected: "rejected", "rolled back": "rolled back", info: "" };
