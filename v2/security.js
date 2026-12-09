"use strict";
// Security screen backend (canvas: Security.dc.html). Three things, all behind the identity and step-up gates server.js applies before V2.handleApi:
//   GET  /api/v2/security        who is unlocked until when, the audit log, the panic checklist
//   POST /api/v2/security/lock   lock THIS browser now (clears its step-up cookie)
//   POST /api/v2/security/panic  { confirm: "cut off access" }: lock every device, stop every terminal, close every connection (see server.js panicNow)
//   POST /api/v2/security/devices/approve  { id, code } or { id, passkey }, and scope "full" (default) or "read" (devices.js SCOPES): pair the Byx Desktop that asked (devices.js), with a FRESH authenticator code or a fresh passkey
//        assertion (POST /devices/approve-options { id } first: a challenge bound to that request); /deny { id }; /revoke { id }: at once
//   GET  /api/v2/security/link-requests  the waiting link requests for the console's banner and Settings badge (no codes); pushed as v2_link_requests when one comes or goes
//   (a Server only, and never through a device's access token: gate.js DEVICE_NEVER. GET above lists the paired devices and the waiting requests.)
// The audit log is an append-only JSON-lines file (data/audit.jsonl) of things that matter: unlock/lock, refused access, setup changes, panic.
// Entries are { at, kind, what, who, res }. Text from outside is cut to one short line and never rendered as markup by the UI.
// auditOnly (the desktop profile, src/profile.ts): GET answers { profile: "desktop", audit, about } and nothing else; lock and panic are 404 (no second factor to lock, and Quit stops everything).
const fs = require("fs"), path = require("path");
const { createRoutes } = require("../server/http-kit");
// stepup.js is loaded only where a cookie is cleared (lock, panic), which the desktop profile never serves (404 below): its engine never loads the second factor (spec 5 step 4).
const clearCookie = (secure) => require("../server/stepup").clearCookie(secure);
const { createLockedFile } = require("../server/secure-file");
const { isHttps } = require("../server/gate");

const KEEP = 2000, ONE = (s, n = 140) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const RES = ["ok", "blocked", "rejected", "rolled back", "failed", "info"];
// Back to KEEP entries, the oldest refused requests going first: a caller hammering the door (which needs no sign-in) cannot push an unlock, a setup change or a panic out of the log.
// Only when the refusals alone cannot make room do the oldest other entries go too.
const isRefusal = (e) => e.kind === "access" && e.res === "blocked";
function cutBack(list) {
  let over = list.length - KEEP; if (over <= 0) return list;
  const out = list.filter((e) => !(over > 0 && isRefusal(e) && over-- > 0));
  return out.length > KEEP ? out.slice(-KEEP) : out;
}
// SG-5: the audit log never holds a secret. Nothing here is ever given a code, a token or a seed on purpose; this is the net under that: whatever text arrives (an error message, a name
// a caller chose) has anything shaped like a secret cut out before it is kept: base32 seeds, long token-like runs, cookie / csrf / token / code values, otpauth links, 6-8 digit codes.
const SECRETISH = [/otpauth:\/\/\S+/gi, /\b(byx_step|csrf|x-csrf-token|token|secret|code|key|authorization)\s*[=:]\s*\S+/gi, /\b[A-Z2-7]{16,}\b/g, /\b(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{32,}\b/g, /\b\d{6,8}\b/g];
const redact = (s) => SECRETISH.reduce((t, re) => t.replace(re, "[removed]"), String(s == null ? "" : s));

const CHECKLIST = [
  { id: "agents", title: "Terminals are stopped", note: "Done by the panic switch. Terminals can be resumed later." },
  { id: "unlock", title: "Every unlocked device is locked again", note: "Done by the panic switch. Everyone has to unlock again." },
  { id: "network", title: "Take Byx off the network", note: "On the host: remove the tailscale serve entries (tailscale serve reset) and stop the Byx process." },
  { id: "claude", title: "Sign the Claude accounts out and in again", note: "For each Claude login you use here: claude auth logout, then claude auth login. This ends any copied session." },
  { id: "keys", title: "Rotate keys the host could read", note: "GitHub token (gh auth), any API keys in project .env files, and SSH keys in ~/.ssh." },
  { id: "totp", title: "Replace your authenticator and passkeys", note: "Security in the drawer, or /2fa: Reset makes a new QR. Remove passkeys you no longer trust." },
  { id: "tailscale", title: "Check the tailnet", note: "Remove devices you do not know from the Tailscale admin page, and expire their keys." },
  { id: "back", title: "Bring it back", note: "Start Byx again, then add the tailscale serve entries again (see .github/SECURITY.md)." },
];

// The rate limit on refusal lines (both gates feed it through observeEvent). For each caller and reason, the first refusal is written and opens a window (60 s);
// the ones after it in that window are only counted, and when the window is over one line says how many there were ("refused 1,234 more times since 12:00:00 UTC").
// Who a refused caller is can be text it chose (a Server names an unverified caller by the login it claimed), so at most MAX_CALLERS callers get their own window per reason
// at a time; refusals from any more share one window, written as "several callers" with the first few names it saw. So whatever arrives, a minute writes at most
// (MAX_CALLERS + 1) x 2 lines per reason from unknown callers.
// A caller the gate vouches for (own: a Server's verified login, or a local process that passed every local check but the launch secret) always keeps its own window and
// never counts against MAX_CALLERS, so invented logins cannot hide it in the shared one. There are only ever a few of those (the tailnet's real logins, loopback addresses).
//   createRefusalLimiter({ windowMs, maxCallers, now, setTimer, clearTimer, onSummary }) -> { admit(who, why, own?) -> the who to write, or null (counted), flush(all), open() }
//   flush(true) ends every window now, whatever its age (V2 stop: the counts are written before the process goes).
const unrefTimer = (fn, ms) => { const t = setTimeout(fn, ms); if (t && typeof t.unref === "function") t.unref(); return t; };
const SEVERAL = "several callers", SEVERAL_KEY = "\u0000several";      // the key no caller can have (ONE cuts control characters out of every name)
function createRefusalLimiter({ windowMs = 60000, maxCallers = 20, now = Date.now, setTimer = unrefTimer, clearTimer = clearTimeout, onSummary = () => {} } = {}) {
  const windows = new Map();      // key + "|" + why -> { who, why, since, n, names? }: n is how many were held back; names: the first few callers a shared window saw
  let timer = null, due = Infinity;
  function flush(all = false) {
    const t = now();
    for (const [k, w] of windows) if (all || t - w.since >= windowMs) { windows.delete(k); if (w.n > 0) { try { onSummary({ who: w.names ? SEVERAL + ": " + w.names.join(", ") : w.who, why: w.why, n: w.n, since: w.since }); } catch { /* the audit tap must never break a request */ } } }
    arm();
  }
  // One timer at a time, for the earliest window that has held something back, so its count is written when its minute is over even if nothing else arrives.
  function arm() {
    let next = Infinity; for (const w of windows.values()) if (w.n > 0) next = Math.min(next, w.since + windowMs);
    if (next === Infinity) { if (timer) { clearTimer(timer); timer = null; due = Infinity; } return; }      // nothing held back: no timer (stop() leaves none armed)
    if (next >= due && timer) return;
    if (timer) { clearTimer(timer); timer = null; due = Infinity; }
    due = next; timer = setTimer(() => { timer = null; due = Infinity; flush(); }, Math.max(0, next - now()));
  }
  function admit(who, why, own = false) {
    flush();
    let callers = 0; for (const w of windows.values()) if (w.why === why && !w.names && !w.own) callers++;
    let k = who + "|" + why;
    if (!own && !windows.has(k) && callers >= maxCallers) {
      k = SEVERAL_KEY + "|" + why;
      const s = windows.get(k);
      if (s) { if (s.names.length < 3 && !s.names.includes(who)) s.names.push(who); s.n++; arm(); return null; }
      windows.set(k, { who: SEVERAL, why, since: now(), n: 0, names: [who] });
      return SEVERAL + ": " + who;
    }
    const w = windows.get(k);
    if (w) { w.n++; if (own) w.own = true; arm(); return null; }
    windows.set(k, { who, why, since: now(), n: 0, own: !!own });
    return who;
  }
  return { admit, flush, open: () => windows.size };
}

function createSecurity({ dataDir, stepUp, sendJson, needPost, readJson, loginOf = () => "", panic = null, pairing = null, auditOnly = false, log = () => {}, now = Date.now, bcast = () => {}, push = null, uptime = () => process.uptime(), setTimer = unrefTimer, clearTimer = clearTimeout }) {
  const file = path.join(dataDir, "audit.jsonl");
  // When THIS process started (the Security screen says "restarted 3 min ago").
  const aboutInfo = () => ({ startedAt: Math.round(now() - uptime() * 1000) });
  let entries = null;
  // The whole file again, as the list now is: written beside it and renamed over it, so a crash or a full disk part way leaves the old file, never a cut one.
  const rewrite = () => { const tmp = file + ".tmp"; try { fs.rmSync(tmp, { force: true }); createLockedFile(tmp); } catch { /* best effort, as for the log itself */ } fs.writeFileSync(tmp, entries.map((x) => JSON.stringify(x)).join("\n") + "\n"); fs.renameSync(tmp, file); };
  const load = () => {
    if (entries) return entries;
    entries = [];
    try { for (const line of fs.readFileSync(file, "utf8").split("\n")) { if (!line) continue; try { const e = JSON.parse(line); if (e && typeof e.at === "number" && e.what) entries.push(e); } catch { /* skip a torn line */ } } } catch { /* none yet */ }
    if (entries.length > KEEP) { entries = cutBack(entries); try { rewrite(); } catch { /* keep going */ } }
    return entries;
  };
  function record({ kind = "event", what, who = "", res = "ok" }) {
    const e = { at: now(), kind: ONE(kind, 20), what: ONE(redact(what)), who: ONE(redact(who), 80), res: RES.includes(res) ? res : "info" };
    if (!e.what) return null;
    // The file is cut back with the list (every 100 entries past KEEP), not only at the next start, so a long-running process never grows it without end (cutBack, rewrite).
    load().push(e); const cut = entries.length > KEEP + 100; if (cut) entries = cutBack(entries);
    try { try { createLockedFile(file); } catch (er) { log("audit: could not restrict the log file (" + path.basename(file) + "): " + er.message); } fs.mkdirSync(path.dirname(file), { recursive: true }); if (cut) rewrite(); else fs.appendFileSync(file, JSON.stringify(e) + "\n"); } catch (er) { log("audit: could not write: " + er.message); }
    return e;
  }
  // The typed events the access gate emits (gate.js, stepup.js, passkeys.js): { type, ident?, ... }. Nothing parses log text any more.
  // A refusal for the same caller and reason is written at most once a minute, so a script hammering the door (a Server's gate or the desktop local door) cannot flood the log;
  // the refusals held back are counted and written as one line when the minute is over (refusalLimiter below).
  // Enrolling an authenticator ("totp_enrolled": the first code from a pending secret) is deliberately NOT an unlock.
  const loginOfIdent = (id) => String(id || "").split("|")[0];
  const BLOCKED_WHAT = { identity: "Sign-in from an unknown device or login", token: "Local API call refused: not from this machine", stepup: "Request refused: second factor not passed", csrf: "Request refused: it failed the same-origin / request-header guard", origin: "Connection refused: not from one of our pages (wrong or missing Origin)", path: "Connection refused: not a socket path Byx serves", setup: "Setup page refused: not this computer, or a wrong setup address", fresh: "A new authenticator QR was refused: no fresh code",
    // The desktop local door (local-auth.js refuse): a local process, not a sign-in. "origin" above serves it too.
    remote: "Local door refused: not from this computer", proxy: "Local door refused: the request came through a proxy", host: "Local door refused: wrong Host (not this engine's loopback address)", secret: "Local door refused: missing or wrong launch secret" };
  const limiter = createRefusalLimiter({ now, setTimer, clearTimer, onSummary: ({ who, why, n, since }) => record({ kind: "access", what: BLOCKED_WHAT[why] + " (refused " + n.toLocaleString("en-US") + " more " + (n === 1 ? "time" : "times") + " since " + new Date(since).toISOString().slice(11, 19) + " UTC)", who, res: "blocked" }) });
  function observeEvent(e) {
    if (!e || typeof e !== "object") return null;
    switch (e.type) {
      case "unlocked": return record({ kind: "unlock", what: "Unlocked" + (e.method === "passkey" ? " with passkey" + (e.name ? " " + e.name : "") : " with a code") + " for " + Math.round((+process.env.BYX_STEP_HOURS || 24)) + " hours", who: loginOfIdent(e.ident), res: "ok" });
      case "lockout": return record({ kind: "unlock", what: "Too many wrong codes: locked for a few minutes", who: loginOfIdent(e.ident), res: "blocked" });
      case "global_lockout": return record({ kind: "unlock", what: "Too many wrong codes from everywhere: locked for 15 minutes", who: "everyone", res: "blocked" });
      case "revoke_all": return record({ kind: "unlock", what: "All unlock cookies were revoked", who: "you", res: "ok" });
      case "totp_enrolled": return record({ kind: "setup", what: e.replaced ? "Authenticator replaced (first code from the new one accepted)" : "Authenticator turned on (first code accepted)", who: loginOfIdent(e.ident), res: "ok" });
      case "pending_secret": return record({ kind: "setup", what: e.action === "cancel" ? "A pending authenticator was cancelled" : "A new authenticator QR was made, not active until its first code is entered", who: loginOfIdent(e.ident), res: "info" });
      case "passkey_registered": return record({ kind: "setup", what: "Passkey added: " + ONE(e.name, 40) + " (" + (+e.count || 0) + " in total)", who: loginOfIdent(e.ident), res: "ok" });
      case "passkey_removed": return record({ kind: "setup", what: "Passkey removed (" + (+e.count || 0) + " left)", who: loginOfIdent(e.ident), res: "ok" });
      case "device": return deviceEvent(e);
      case "sync": return syncEvent(e);
      case "terminals": {      // Byx Desktop's "Allow Bypass perms" switch (server/bypass-switch.js)
        const what = { bypass_on: "Bypass perms allowed", bypass_off: "Bypass perms turned off" }[e.action];
        return what ? record({ kind: "terminals", what, who: ONE(e.by, 80) || "you", res: "ok" }) : null;
      }
      case "blocked": {
        // e.verified: the gate vouches for who this is (gate.js), so it keeps its own window however many invented callers arrive.
        const why = Object.hasOwn(BLOCKED_WHAT, e.why) ? e.why : "identity", who = limiter.admit(ONE(e.who, 80) || "unknown", why, e.verified === true);
        return who === null ? null : record({ kind: "access", what: BLOCKED_WHAT[why], who, res: "blocked" });
      }
      default: return null;
    }
  }
  // Paired devices (devices.js). A refusal (a bad proof, a revoked device's token, a wrong machine) is written at most once a minute per caller and reason, like "blocked".
  const lastDevice = new Map();
  const DEVICE_REFUSED = { read_only: "Device refused: it is Read only on this Server, so it cannot change anything", bad_proof: "Device sign-in refused: the key's proof did not match", device_removed: "Device refused: it was removed from this Server (or never paired)", wrong_machine: "Device refused: it is paired from another tailnet machine", token_expired: "Device refused: its access token is not valid or has expired", reconfirm_required: "Device refused: its 30 days are up, it must give a fresh code", reconfirm_code: "Device re-confirm refused: no fresh code", console_only: "Device refused: that needs this Server's own console", device_limit: "Pairing refused: the device limit is reached", already_paired: "Pairing refused: that device is already paired", rate_limited: "Device refused: too many tries", challenge_limit: "Device refused: too many challenges asked from one machine", locked: "Device refused: the second factor is not set up or is unusable, so the Server is closed", plain_http: "Device refused: it came over plain http", wrong_scope: "Device refused: that access token cannot do that (a Sync token only syncs)", bad_request: "Pairing refused: this machine has no tailnet name", broken: "Device refused: the device list file on this Server is unreadable", ticket: "Device socket refused: no valid ticket (unknown, used, expired, another machine, or its access token ran out)" };
  const OS_NAME = { windows: "Windows", macos: "macOS", linux: "Linux" };
  const named = (e) => "'" + ONE(e.name, 40) + "'" + (OS_NAME[e.os] ? " (" + OS_NAME[e.os] + ")" : "");
  // A link request came or went: every open console hears the waiting list (its banner and Settings badge), and a new one is also a push notification (the "needs you"
  // preference, v2/push.js) to the browsers that have push on. Expiry is noticed lazily by devices.js, so the console also hides a request once its expiresAt passes.
  const linkRequests = () => { try { return pairing ? pairing.pending().map((p) => ({ id: p.id, name: p.name, os: p.os, osName: p.osName, expiresAt: p.expiresAt })) : []; } catch { return []; } };
  function linkChanged(e) {
    if (!pairing) return;
    try { bcast({ type: "v2_link_requests", pending: linkRequests() }); } catch { /* a broadcast must never break the audit log */ }
    if (e.action === "requested" && push && typeof push.notify === "function") {
      const os = ({ windows: "Windows", macos: "macOS", linux: "Linux" })[e.os] || "";
      Promise.resolve().then(() => push.notify({ kind: "link", title: "A desktop app wants to link", body: ONE(e.name, 40) + (os ? " (" + os + ")" : "") + " · Review it in Settings", tag: "link:" + ONE(e.name, 40), url: "/#/settings/security" })).catch(() => { /* push is best effort */ });
    }
  }
  function deviceEvent(e) {
    const who = ONE(e.who, 80) || "unknown";
    if (e.action === "requested" || e.action === "approved" || e.action === "denied" || e.action === "expired") linkChanged(e);
    switch (e.action) {
      case "requested": return record({ kind: "device", what: "Pairing asked by " + named(e), who, res: "info" });
      case "approved": return record({ kind: "device", what: "Device paired (" + (e.scope === "read" ? "Read only" : "Full control") + "): " + named(e) + (e.autoAdded ? "; its tailnet machine " + ONE(e.tailnetDevice, 40) + " is not in BYX_DEVICES, so it may use this device's own routes only, never the browser console" : ""), who, res: "ok" });
      case "denied": return record({ kind: "device", what: "Pairing turned down: " + named(e), who, res: "ok" });
      case "expired": return record({ kind: "device", what: "Pairing request ran out (10 minutes): " + named(e), who, res: "info" });
      case "revoked": return record({ kind: "device", what: "Device removed: " + named(e) + "; its access ended at once", who, res: "ok" });
      case "op": return record({ kind: "device", what: named(e) + (e.scope === "read" ? " (Read only): " : " (Full control): ") + ONE(e.what, 120), who, res: "ok" });      // a change a paired device made (gate.js deviceWs and its HTTP check)
      case "reconfirmed": return record({ kind: "device", what: "Device re-confirmed with a fresh code: " + named(e), who, res: "ok" });
      case "refused": {
        const k = who + "|" + String(e.why || ""), t = now(); if (lastDevice.has(k) && t - lastDevice.get(k) < 60000) return null;
        lastDevice.set(k, t); if (lastDevice.size > 200) lastDevice.clear();
        return record({ kind: "device", what: (DEVICE_REFUSED[e.why] || "Device request refused") + (e.name ? ": " + named(e) : ""), who, res: "blocked" });
      }
      default: return null;
    }
  }
  // Sync (sync-store.js): a device starting Sync, deletes (by whom), Sync stopping (quota, disk) and secrets caught on arrival. Never one per chunk; a stop or a catch is written
  // at most once every ten minutes per device and reason (a paused Desktop retries, with back-off, for as long as it is full).
  const lastSync = new Map();
  const SYNC_STOPPED = { quota: "its Sync space on this Server is full", quota_total: "this Server's Sync space for all devices is full", disk_low: "this Server is low on disk space", record_full: "a record reached its size limit (its Sync stopped)" };
  function syncEvent(e) {
    const dev = "'" + (ONE(e.device, 40) || "a device") + "'";
    const limited = (k) => { const key = String(e.deviceId || e.device || "") + "|" + k, t = now(); if (lastSync.has(key) && t - lastSync.get(key) < 600000) return true; lastSync.set(key, t); if (lastSync.size > 200) lastSync.clear(); return false; };
    switch (e.action) {
      case "started": return record({ kind: "sync", what: "Sync started from " + dev + ": its first record arrived", who: ONE(e.device, 80) || "a device", res: "ok" });
      case "deleted": return record({ kind: "sync", what: "A synced record from " + dev + " was deleted" + (e.by === "the device" ? " by the device" : "") + "; it will not come back by itself", who: ONE(e.by, 80) || "you", res: "ok" });
      case "device_deleted": return record({ kind: "sync", what: "Every synced record from " + dev + " was deleted (" + (+e.records || 0) + ")", who: ONE(e.by, 80) || "you", res: "ok" });
      case "accept_on": return record({ kind: "sync", what: "Accept synced records switched on: paired devices may sync to this Server", who: ONE(e.by, 80) || "you", res: "ok" });
      case "accept_off": return record({ kind: "sync", what: "Accept synced records switched off: paired devices' Sync is refused (records already here stay)", who: ONE(e.by, 80) || "you", res: "ok" });
      case "resumed": return record({ kind: "sync", what: "Sync again: a record deleted here may come back from " + dev, who: ONE(e.device, 80) || "a device", res: "info" });
      case "stopped": if (limited("stopped|" + e.why)) return null; return record({ kind: "sync", what: "Sync paused for " + dev + ": " + (SYNC_STOPPED[e.why] || "refused"), who: ONE(e.device, 80) || "a device", res: "blocked" });
      case "redacted": if (limited("redacted")) return null; return record({ kind: "sync", what: "Secrets redacted on arrival from " + dev + " (" + (+e.count || 0) + "): the Desktop should have caught them", who: ONE(e.device, 80) || "a device", res: "info" });
      default: return null;
    }
  }
  const devicesInfo = () => (pairing ? { list: pairing.list(), pending: pairing.pending(), max: pairing.max } : null);
  function unlockInfo(req) {
    const enabled = !!(stepUp && stepUp.enabled()), unlocked = enabled ? !!stepUp.valid(req) : false;
    const exp = enabled && unlocked && stepUp.expiryOf ? stepUp.expiryOf(req) : 0;
    return { enabled, unlocked, until: exp || null, methods: stepUp && stepUp.methods ? stepUp.methods() : {} };
  }

  const api = createRoutes({ send: sendJson, needPost, onError: (res, e) => { const msg = ONE(e && e.message, 160); sendJson(res, /^bad json|too large/.test(msg) ? 400 : 500, { ok: false, error: msg }); } });
  api.get("/api/v2/security", (req, res) => {
    const all = load();
    if (auditOnly) return sendJson(res, 200, { ok: true, profile: "desktop", audit: all.slice(-60).reverse(), about: aboutInfo() });
    return sendJson(res, 200, { ok: true, unlock: unlockInfo(req), audit: all.slice(-60).reverse(), checklist: CHECKLIST, panicReady: typeof panic === "function", about: aboutInfo(), devices: devicesInfo() });
  });
  api.get("/api/v2/security/link-requests", (req, res) => sendJson(res, 200, { ok: true, pending: linkRequests() }));
  // Approving a device needs a FRESH second factor, as the panic switch does: a stolen unlocked browser cannot pair a device of its own. Either one, as equals:
  //   a code: stepUp.confirm (the active authenticator, not a replay, the same lockout);
  //   a passkey: stepUp.confirmPasskey with a challenge minted for this one request ("pair:<id>", POST approve-options), user-verified, used once, the same lockout.
  // The code is checked here only: the page never knows the answer, so its Approve button is always enabled.
  const purposeOf = (id) => "pair:" + id;
  const REFUSED_WHY = { bad: "wrong code", replay: "that code was already used", locked: "too many wrong tries", no_totp: "no authenticator code available", broken: "the secret file is unusable", no_passkey: "no passkey available", no_https: "passkeys need the https tailnet address" };
  api.post("/api/v2/security/devices/approve-options", async (req, res) => {
    if (!pairing) return sendJson(res, 404, { ok: false, error: "not found" });
    const b = await readJson(req, 2048), id = String(b.id || "");
    if (!pairing.isPending(id)) return sendJson(res, 404, { ok: false, code: "not_found", error: "that request is no longer waiting (it may have expired): ask the device to start again" });
    const o = stepUp && stepUp.confirmPasskeyOptions ? stepUp.confirmPasskeyOptions(req, purposeOf(id)) : { ok: false, reason: "no_passkey" };
    if (!o.ok) return sendJson(res, o.reason === "locked" ? 429 : 400, { ok: false, code: o.reason, error: o.reason === "locked" ? "Too many wrong tries. Try again in a few minutes." : o.reason === "no_https" ? "Passkeys only work on the secure https address of this Server (the one ending in .ts.net)." : "No passkey is set up on this Server." });
    return sendJson(res, 200, { ok: true, ...o.options });
  });
  api.post("/api/v2/security/devices/approve", async (req, res) => {
    if (!pairing) return sendJson(res, 404, { ok: false, error: "not found" });
    const b = await readJson(req, 20000), id = String(b.id || "");
    // the request first, so a code is not spent on one that ran out a moment ago
    if (!pairing.isPending(id)) return sendJson(res, 404, { ok: false, code: "not_found", error: "that request is no longer waiting (it may have expired): ask the device to start again" });
    const byKey = !!(b.passkey && typeof b.passkey === "object");
    const fresh = byKey ? (stepUp && stepUp.confirmPasskey ? stepUp.confirmPasskey(req, b.passkey, purposeOf(id)) : { ok: false, reason: "no_passkey" })
      : stepUp && stepUp.confirm ? stepUp.confirm(req, b.code) : { ok: false, reason: "no_totp" };
    if (!fresh.ok) {
      record({ kind: "device", what: "Pairing approval refused: " + (byKey && fresh.reason === "bad" ? "passkey not accepted" : REFUSED_WHY[fresh.reason] || "no fresh code or passkey"), who: loginOf(req) || "you", res: "blocked" });
      const error = fresh.reason === "locked" ? "Too many wrong tries. Try again in a few minutes." : byKey ? (fresh.reason === "no_https" ? "Passkeys only work on the secure https address of this Server." : "The passkey was not accepted. Try again.")
        : fresh.reason === "replay" ? "That code was already used. Wait for the next one." : "Enter a fresh code from your authenticator app" + (stepUp && stepUp.methods && stepUp.methods().passkey ? ", or use a passkey." : ".");
      return sendJson(res, fresh.reason === "locked" ? 429 : 403, { ok: false, error, code: byKey ? "fresh_passkey_required" : "fresh_code_required" });
    }
    const r = pairing.approve(String(b.id || ""), loginOf(req) || "you", { scope: b.scope === "read" ? "read" : "full" });      // the approval card's choice: Full control unless Read only was picked
    return sendJson(res, r.ok ? 200 : r.code === "not_found" ? 404 : r.code === "device_limit" || r.code === "already_paired" ? 409 : 500, r);
  });
  api.post("/api/v2/security/devices/deny", async (req, res) => {
    if (!pairing) return sendJson(res, 404, { ok: false, error: "not found" });
    const b = await readJson(req, 2048), r = pairing.deny(String(b.id || ""), loginOf(req) || "you");
    return sendJson(res, r.ok ? 200 : 404, r);
  });
  // Revoke is immediate and needs no code: it only takes access away (its tokens stop at once and server.js closes the device's sockets).
  api.post("/api/v2/security/devices/revoke", async (req, res) => {
    if (!pairing) return sendJson(res, 404, { ok: false, error: "not found" });
    const b = await readJson(req, 2048), r = pairing.revoke(String(b.id || ""), loginOf(req) || "you");
    return sendJson(res, r.ok ? 200 : r.code === "not_found" ? 404 : 500, r);
  });
  api.post("/api/v2/security/lock", (req, res) => {
    record({ kind: "unlock", what: "Locked this browser", who: loginOf(req) || "you", res: "ok" });
    res.setHeader("Set-Cookie", clearCookie(isHttps(req)));
    return sendJson(res, 200, { ok: true });
  });
  api.post("/api/v2/security/panic", async (req, res) => {
    if (typeof panic !== "function") return sendJson(res, 501, { ok: false, error: "the panic switch is not wired on this server", code: "unsupported" });
    const b = await readJson(req, 2048);
    if (String(b.confirm || "").trim().toLowerCase() !== "cut off access") return sendJson(res, 400, { ok: false, error: 'type "cut off access" to confirm', code: "confirm_required" });
    // SG-5: the panic switch also needs a FRESH code from the authenticator (not the one that unlocked this browser a moment ago, and never a replay): a stolen unlocked browser cannot pull it.
    // (It cannot be pressed with no authenticator either: the console is closed until one exists.)
    const fresh = stepUp && stepUp.confirm ? stepUp.confirm(req, b.code) : { ok: false, reason: "no_totp" };
    if (!fresh.ok) {
      record({ kind: "panic", what: "Panic switch refused: " + ({ bad: "wrong code", replay: "that code was already used", locked: "too many wrong codes", no_totp: "no authenticator code available", broken: "the secret file is unusable" }[fresh.reason] || "no fresh code"), who: loginOf(req) || "you", res: "blocked" });
      return sendJson(res, fresh.reason === "locked" ? 429 : 403, { ok: false, error: fresh.reason === "replay" ? "That code was already used. Wait for the next one." : fresh.reason === "locked" ? "Too many wrong codes. Try again in a few minutes." : "Enter a fresh code from your authenticator app.", code: "fresh_code_required" });
    }
    record({ kind: "panic", what: "Panic switch pressed: access cut off", who: loginOf(req) || "you", res: "ok" });
    let actions; try { actions = await panic({ by: loginOf(req) }); } catch (e) { record({ kind: "panic", what: "Panic switch hit an error: " + ONE(e.message, 100), res: "failed" }); return sendJson(res, 500, { ok: false, error: "the panic switch failed part way: " + ONE(e.message, 160) }); }
    for (const a of actions || []) record({ kind: "panic", what: a, who: "panic switch", res: "ok" });
    res.setHeader("Set-Cookie", clearCookie(isHttps(req)));
    return sendJson(res, 200, { ok: true, actions: actions || [], checklist: CHECKLIST });
  });
  async function handleApi(req, res, url) {
    if (auditOnly && url.pathname !== "/api/v2/security") return sendJson(res, 404, { ok: false, error: "not found" });
    if (await api.handle(req, res, url)) return;
    return sendJson(res, 404, { ok: false, error: "not found" });
  }
  const matches = (p) => p === "/api/v2/security" || p.startsWith("/api/v2/security/");
  return { matches, handleApi, record, observeEvent, stop: () => limiter.flush(true), list: () => load().slice(), CHECKLIST };
}

module.exports = { createSecurity, createRefusalLimiter, CHECKLIST };
