// Step-up second factor for pi-web: a TOTP code (RFC 6238, the kind an authenticator app shows) on top of the Tailscale identity.
// Why: Tailscale identity says "a device of mine"; this says "and I am holding my phone". A stolen/compromised tailnet device alone is not enough.
//
//   ~/.pi-web-totp          active secret. Its existence turns step-up ON for pages, API and WebSocket.
//   ~/.pi-web-totp.pending  secret written by totp-setup.js. Does nothing until the first correct code is entered at /unlock,
//                           which promotes it to active. So enrolling can never lock you out.
//
// Unlocking sets a cookie that is HMAC-signed with a key derived from the secret and bound to (login, tailnet IP): it is useless from another
// device, and replacing the secret invalidates every cookie. Wrong codes are rate-limited; a code can be used once.
const crypto = require("crypto");
const fs = require("fs");

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function b32encode(buf) {
  let bits = 0, v = 0, out = "";
  for (const b of buf) { v = (v << 8) | b; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } v &= (1 << bits) - 1; }
  if (bits > 0) out += B32[(v << (5 - bits)) & 31];
  return out;
}
function b32decode(s) {
  const clean = String(s).toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0, v = 0; const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch); if (i < 0) throw new Error("not base32");
    v = (v << 5) | i; bits += 5;
    if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; v &= (1 << bits) - 1; }
  }
  return Buffer.from(out);
}
function hotp(key, counter, digits = 6) {
  const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac("sha1", key).update(b).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, "0");
}
const stepOf = (ms, period = 30) => Math.floor(ms / 1000 / period);
// Returns the matching time-step counter, or -1. Accepts +-`window` steps for clock drift.
function totpMatch(key, code, nowMs, { window = 1, period = 30, digits = 6 } = {}) {
  const c = String(code || "").replace(/\s/g, "");
  if (!/^\d+$/.test(c) || c.length !== digits) return -1;
  const t = stepOf(nowMs, period); let hit = -1;
  for (let d = -window; d <= window; d++) {                       // check all steps (no early exit) so timing doesn't reveal which one matched
    const exp = hotp(key, t + d, digits);
    if (crypto.timingSafeEqual(Buffer.from(exp), Buffer.from(c)) && hit < 0) hit = t + d;
  }
  return hit;
}
const b64u = (b) => Buffer.from(b).toString("base64url");

// The unlock cookie: its name, and the header that clears it (lock now, the panic switch). One place, so a flag change cannot miss one of them.
const COOKIE = "pi_step";
const clearCookie = (secure) => COOKIE + "=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0" + (secure ? "; Secure" : "");

// `onEvent` (optional) receives the typed audit events: { type: "unlocked"|"lockout"|"global_lockout"|"revoke_all"|"totp_enrolled", ident, ... }.
// They are what the Security screen's audit log is built from; `log` stays free text for server.log and nothing parses it.
// `passkeys` (optional) is a second way to pass the gate: { enabled(): bool, material(): string }. material() changes whenever a passkey is
// added/removed so existing cookies stop working; see passkeys.js. Either factor on its own switches step-up on.
function createStepUp({ file, now = Date.now, ttlMs = 24 * 3600 * 1000, log = () => {}, onEvent = () => {}, maxFails = 5, lockMs = 5 * 60 * 1000, globalFails = 20, globalLockMs = 15 * 60 * 1000, passkeys = { enabled: () => false, material: () => "" } }) {
  const pendingFile = file + ".pending";
  const emit = (e) => { try { onEvent(e); } catch { /* the audit tap must never break sign-in */ } };
  let cache = { at: -1e12, active: null, pending: null };
  function load() {
    if (now() - cache.at < 2000) return cache;
    // undefined = no such file, null = file exists but is unusable, Buffer = good secret
    const rd = (f) => { let s; try { s = fs.readFileSync(f, "utf8").trim(); } catch (e) { return e && e.code === "ENOENT" ? undefined : null; } try { const b = b32decode(s); return b.length >= 10 ? b : null; } catch { return null; } };
    cache = { at: now(), active: rd(file), pending: rd(pendingFile) };
    return cache;
  }
  // A corrupt/unreadable active secret must FAIL CLOSED (everything locked), never silently switch step-up off.
  const broken = () => load().active === null;
  const enabled = () => { const a = load().active; return a === null || !!a || passkeys.enabled(); };
  const ident = (req) => String(req.headers["tailscale-user-login"] || "").toLowerCase() + "|" + String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  // Cookie key material = the TOTP secret (if any) + the passkey store's current material (if any). Changing either invalidates every cookie.
  const material = () => { const { active } = load(); if (active === null) return null; if (!active && !passkeys.enabled()) return null; return Buffer.concat([active || Buffer.alloc(0), Buffer.from(String(passkeys.material()))]); };
  const cookieKey = (secret) => crypto.createHmac("sha256", secret).update("pi-web step-up cookie v1").digest();
  const sign = (secret, exp, id) => b64u(crypto.createHmac("sha256", cookieKey(secret)).update(exp + "|" + id).digest());
  function issue(req, secure) {
    const mat = material(); if (!mat) return null;
    const exp = now() + ttlMs;
    return COOKIE + "=" + exp + "." + sign(mat, exp, ident(req)) + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" + Math.floor(ttlMs / 1000) + (secure ? "; Secure" : "");
  }
  // Panic switch: every cookie issued up to now stops working (a cookie's issue time is its expiry minus the lifetime). Kept in a file so a restart does not undo it.
  const revFile = file + ".revoked";
  let revokedAt = 0; try { revokedAt = Number(fs.readFileSync(revFile, "utf8")) || 0; } catch { /* never revoked */ }
  function revokeAll() { revokedAt = now(); try { fs.writeFileSync(revFile, String(revokedAt)); } catch (e) { log("step-up: could not save the revocation time: " + e.message); } log("step-up: every unlocked device was locked (revoke all)"); emit({ type: "revoke_all" }); return revokedAt; }
  const expiryOf = (req) => { const m = /(?:^|;\s*)pi_step=(\d+)\.([\w-]+)/.exec(String(req.headers.cookie || "")); return m ? Number(m[1]) : 0; };
  function valid(req) {
    const { active } = load(); if (active === undefined && !passkeys.enabled()) return true; // no factor configured: step-up off
    const mat = material(); if (!mat) return false;                                           // secret file present but unusable: locked
    const m = /(?:^|;\s*)pi_step=(\d+)\.([\w-]+)/.exec(String(req.headers.cookie || "")); if (!m) return false;
    const exp = Number(m[1]); if (!(exp > now()) || exp - now() > ttlMs + 60000) return false;
    if (exp - ttlMs <= revokedAt) return false;                                               // issued before the last revoke-all
    const want = Buffer.from(sign(mat, exp, ident(req))), got = Buffer.from(m[2]);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }
  const fails = new Map(); let g = { n: 0, until: 0, start: 0 };
  // Shared by every factor (code or passkey): one lockout, one counter.
  const lockedFor = (req) => { const t = now(), f = fails.get(ident(req)); return Math.max(g.until > t ? g.until - t : 0, f && f.until > t ? f.until - t : 0); };
  function noteFailure(req) {
    const id = ident(req), t = now(), f = fails.get(id) || { n: 0, until: 0 };
    f.n += 1; if (f.n >= maxFails) { f.until = t + lockMs; f.n = 0; log("step-up: locked " + id + " after repeated failures"); emit({ type: "lockout", ident: id }); }
    fails.set(id, f);
    if (t - g.start > globalLockMs) g = { n: 0, until: 0, start: t };
    g.n += 1; if (g.n >= globalFails) { g.until = t + globalLockMs; log("step-up: GLOBAL lockout, too many failures from all sources"); emit({ type: "global_lockout" }); }
  }
  // A factor other than a typed code passed (a passkey): clears the failure count and records the unlock.
  const noteSuccess = (req, method, name = "") => { const id = ident(req); fails.delete(id); log("step-up: unlocked " + id + " (" + method + (name ? " " + name : "") + ")"); emit({ type: "unlocked", ident: id, method, name: String(name || "") }); };
  const methods = () => { const L = load(); return { totp: !!L.active, totpPending: !!L.pending && L.active === undefined, passkey: passkeys.enabled() }; };
  const last = { a: -1, p: -1 };                                  // newest time-step accepted, kept per secret (a code is only "used" for the secret it came from)
  // Try a code. Returns { ok } or { ok:false, reason: "bad"|"locked"|"replay"|"off", retryMs? }
  function attempt(req, code) {
    const L = load(); if (L.active === null) return { ok: false, reason: "broken" };
    if (!L.active && !L.pending) return { ok: false, reason: "off" };
    const id = ident(req), t = now();
    const lk = lockedFor(req); if (lk > 0) return { ok: false, reason: "locked", retryMs: lk };
    // The active secret is tried first. While a replacement is pending (reset in progress) the first correct code from the NEW secret
    // replaces the old one, which also invalidates every existing cookie. Both are checked every time so timing reveals nothing.
    const cA = L.active ? totpMatch(L.active, code, t) : -1, cP = L.pending ? totpMatch(L.pending, code, t) : -1;
    const fromPending = cA < 0 && cP >= 0, c = cA >= 0 ? cA : cP;
    if (c < 0) { noteFailure(req); return { ok: false, reason: "bad" }; }
    const k = fromPending ? "p" : "a";
    if (c <= last[k]) return { ok: false, reason: "replay" };       // a code works once
    last[k] = c; fails.delete(id);
    if (fromPending) {                                              // first correct code from a pending secret: it becomes the active one
      // Enrolling is NOT an unlock: it gets its own event type, so the audit log never reads "unlocked" for the first code of a new secret.
      try { fs.renameSync(pendingFile, file); cache.at = -1e12; last.a = c; last.p = -1; log("step-up: " + (L.active ? "authenticator REPLACED" : "ENABLED") + " (first code accepted from " + id + ")"); emit({ type: "totp_enrolled", ident: id, replaced: !!L.active }); } catch (e) { return { ok: false, reason: "off" }; }
    } else { log("step-up: unlocked " + id); emit({ type: "unlocked", ident: id, method: "code", name: "" }); }
    return { ok: true };
  }
  // Create (or replace) the pending secret and return its base32 text. The file is locked down to the owner + SYSTEM before it is kept.
  function createPending() {
    const seed = b32encode(crypto.randomBytes(20));
    fs.writeFileSync(pendingFile, seed + "\n", { mode: 0o600 });
    try { lockDownFile(pendingFile); } catch (e) { try { fs.unlinkSync(pendingFile); } catch {} throw e; }
    cache.at = -1e12; last.p = -1; return seed;
  }
  const cancelPending = () => { try { fs.unlinkSync(pendingFile); } catch {} cache.at = -1e12; last.p = -1; };
  const pendingSeed = () => { try { const s = fs.readFileSync(pendingFile, "utf8").trim(); return b32decode(s).length >= 10 ? s : null; } catch { return null; } };
  // Forget what was read from the secret files; the next call reads them again. Call it when the set of passkeys changes (the cookie key depends on it).
  const refresh = () => { cache.at = -1e12; };
  // Does shipping need a fresh authenticator code (a TOTP secret is active)? With a passkey only there is no code to type, so the unlocked session is what counts.
  const needsFreshCode = () => !!load().active;
  return { enabled, broken, ident, lockedFor, noteFailure, noteSuccess, methods, pending: () => !!load().pending && load().active === undefined, hasPending: () => !!load().pending, createPending, cancelPending, pendingSeed, issue, valid, attempt, revokeAll, expiryOf, refresh, needsFreshCode, clearCookie };
}

// Owner + SYSTEM only. Granted by SID, never by name: on some machines the user and the computer share a name and icacls resolves it to the MACHINE.
function lockDownFile(f) {
  if (process.platform !== "win32") return fs.chmodSync(f, 0o600);
  const { execFileSync } = require("child_process");
  // Full paths to the Windows tools: a bare "whoami" can resolve to a different program (Git Bash ships one) or a planted one.
  const sys = require("path").join(process.env.SystemRoot || "C:\\Windows", "System32");
  const sid = (/(S-1-5-21-[\d-]+)/.exec(execFileSync(require("path").join(sys, "whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true })) || [])[1];
  if (!sid) throw new Error("could not determine your SID, so the secret was not saved");
  execFileSync(require("path").join(sys, "icacls.exe"), [f, "/inheritance:r", "/grant:r", "*" + sid + ":F", "*S-1-5-18:F"], { stdio: "ignore", windowsHide: true });
}

module.exports = { createStepUp, clearCookie, COOKIE, lockDownFile, b32encode, b32decode, hotp, totpMatch };
