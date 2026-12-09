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
/** "Started 3 min ago": when this server process started (v2/security.js `about`). */
export function aboutText(a, now = Date.now()) {
  if (!a || !a.startedAt) return "";
  return "Started " + ago(a.startedAt, now);
}
/** The page head: the unlock pill and "Lock now" are shown unless the engine is Byx Desktop's (audit only); "Lock now" whenever a second factor is on and this browser is unlocked. */
export function headState(data, busy = false) {
  const auditOnly = !!(data && data.profile === "desktop"), u = data && data.unlock, unlocked = !auditOnly && !!(u && u.enabled && u.unlocked);
  return { auditOnly, pill: !auditOnly, unlocked, lock: unlocked, lockDisabled: !!busy };
}
/** Paired devices (server: devices.js via GET /api/v2/security "devices"). The approval question the person answers after checking the code on the Desktop. */
const osName = (os) => ({ windows: "Windows", macos: "macOS", linux: "Linux" })[String(os)] || "unknown OS";
export const approveText = (p) => "Approve '" + String((p && p.name) || "") + "' (" + osName(p && p.os) + "), code " + String((p && p.code) || "") + "?";
/** "Windows · paired 3 Nov · last seen 5 min ago" (never seen: "not used yet"). */
export function deviceText(d, now = Date.now()) {
  if (!d) return "";
  const day = (ms) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return osName(d.os) + " · paired " + day(d.pairedAt) + " · " + (d.lastSeen ? "last seen " + ago(d.lastSeen, now) : "not used yet") + (d.autoAdded ? " · its machine is not in BYX_DEVICES: device access only, no browser console" : "");
}
/** A device whose 30 days are up: its next sign-in needs a fresh code from this Server's authenticator. */
export const needsReconfirm = (d, now = Date.now()) => !!(d && d.reconfirmBy && d.reconfirmBy <= now);
export const codeOk = (v) => /^\d{6}$/.test(String(v == null ? "" : v).replace(/\s/g, ""));
/**
 * Settings › Approvals and audit (spec 6.9): the three counts. terms: the engine's terminal chats (status "needs_you" / "running"); audit: the log's entries.
 * Build choice: "Decided today" counts today's audit lines that were decided (allowed or refused: every result but info).
 */
export function approvalCounts(terms, audit, now = Date.now()) {
  const list = Array.isArray(terms) ? terms : [], day = new Date(now).toDateString();
  return {
    waiting: list.filter((t) => t && t.status === "needs_you").length,
    decided: (Array.isArray(audit) ? audit : []).filter((e) => e && e.res && e.res !== "info" && new Date(e.at).toDateString() === day).length,
    running: list.filter((t) => t && t.status === "running").length,
  };
}
/** Settings › Approvals and audit, Byx Desktop: the "Allow Bypass perms" switch (v2/bypass.js GET /api/v2/bypass). */
export const BYPASS_LABEL = "Allow Bypass perms";
export const BYPASS_WARNING = "Chats can then run any command or edit any file without asking. Only use it in folders you trust.";
export const BYPASS_RESTART_NOTE = "New chats get it. Running chats get it when they restart; picking Bypass perms on a chat restarts it.";
/** What the row shows for the engine's answer; null: no row (a Server, or no answer). @param {any} view */
export function bypassRow(view) {
  if (!view || !view.ok || !view.available) return null;
  return { checked: !!view.on, disabled: !!view.env, title: view.env ? "BYX_ALLOW_BYPASS is set, so it decides" : "", notes: view.on ? [BYPASS_WARNING, BYPASS_RESTART_NOTE] : [] };
}
/** get / post: lib/socket.js getJson / postJson */
export const loadBypass = (get) => get("/api/v2/bypass");
export const saveBypass = (post, on) => post("/api/v2/bypass", { on: !!on });
/** Audit lines that belong to a gated feature, hidden unless its capability is on (the public build adds none): { gate, test(line) }.
 *  @type {{ gate: string, test: (line: any) => boolean }[]} */
export const AUDIT_GATED = [];
/** The audit lines a screen may show. on(capability) says which are on here. @param {unknown} audit @param {(gate: string) => boolean} [on] */
export const auditLines = (audit, on = () => false) => (Array.isArray(audit) ? audit : []).filter((e) => e && AUDIT_GATED.every((g) => !g.test(e) || on(g.gate)));
/** Sign-in and security, Web console: the second-factor rows from the unlock state (v2/security.js unlock.methods). */
export function factorRows(unlock) {
  const m = (unlock && unlock.methods) || {};
  return [
    { key: "passkey", title: "Passkeys", sub: m.passkey ? "On for this login" : "None yet", action: m.passkey ? "Manage" : "Add a passkey" },
    { key: "totp", title: "Authenticator app", sub: m.totp ? "On" + (m.totpPending ? " · a new one waits for its first code" : "") : m.totpPending ? "Waiting for its first code" : "Not set up", action: m.totp ? "Change" : "Set up" },
  ];
}
export const RES_COLOR = { ok: "var(--live)", blocked: "var(--err)", failed: "var(--err)", rejected: "var(--err)", "rolled back": "var(--warn)", info: "var(--tx3)" };
export const RES_TEXT = { ok: "ok", blocked: "blocked", failed: "failed", rejected: "rejected", "rolled back": "rolled back", info: "" };
