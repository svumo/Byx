// Step-up second factor for Byx: a TOTP code (RFC 6238, the kind an authenticator app shows) on top of the Tailscale identity.
// Why: Tailscale identity says "a device of mine"; this says "and I am holding my phone". A stolen/compromised tailnet device alone is not enough.
//
//   ~/.byx-totp          active secret. Its existence turns step-up ON for pages, API and WebSocket.
//   ~/.byx-totp.pending  secret written by totp-setup.js. Does nothing until the first correct code is entered at /unlock,
//                           which promotes it to active. So enrolling can never lock you out.
//
// Unlocking sets a cookie that is HMAC-signed with a key derived from the secret and bound to (login, tailnet IP): it is useless from another
// device, and replacing the secret invalidates every cookie. Wrong codes are rate-limited; a code can be used once.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { pathKey } = require("../src/platform/index.ts");
const { writeSecretFile } = require("./secure-file");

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

// Browsers keep cookies per host name, not per port, so each install names its unlock cookie after its data folder: two Byx on one host do not overwrite each other's.
// The folder's real path, so a link to it gives the same name and a copy of it another one; pathKey evens out spellings that differ only in case (Windows, macOS).
function cookieNameFor(dataDir) {
  let dir = path.resolve(dataDir);
  try { dir = fs.realpathSync.native(dir); } catch { /* not there yet: the resolved path */ }
  return "byx_step_" + crypto.createHash("sha256").update(pathKey(dir)).digest("hex").slice(0, 12);
}
const LAST_AHEAD = 20;                                          // time-steps (10 minutes) a saved last-used step may lie in the future and still count

// `onEvent` (optional) receives the typed audit events: { type: "unlocked"|"lockout"|"global_lockout"|"revoke_all"|"totp_enrolled", ident, ... }.
// They are what the Security screen's audit log is built from; `log` stays free text for server.log and nothing parses it.
// `passkeys` (optional) is a second way to pass the gate: { enabled(): bool, material(): string }. material() changes whenever a passkey is
// added/removed so existing cookies stop working; see passkeys.js. Either factor on its own switches step-up on.
//
// `cookieName` is cookieNameFor(the data folder) on a Server (gate.js); the default is for tests that use this module on its own.
// SG-2: the second factor is MANDATORY. With no factor configured, valid() is false for everyone (nobody is "unlocked by default"); gate.js then serves only the
// loopback /setup page. `allowOff: true` exists for unit tests of this module only and server.js never passes it.
// SG-4: `identOf(req)` -> { key, bind } | null is the VERIFIED identity (gate.js: tailscale whois, see auth.js). Failed-code lockouts are counted per key (login + device), the unlock cookie
// is bound to `bind` (login + device + ip), and a request with no verified identity can neither get a cookie nor pass one. Without `identOf` (this module on its own, in unit tests) the old
// header-derived identity is used.
// SG-3: csrfToken(req) is a per-session token derived from the unlock cookie (HMAC with the same key family); it is handed only to the unlocked page and has to come back on every state-changing call.
function createStepUp({ file, now = Date.now, ttlMs = 24 * 3600 * 1000, log = () => {}, onEvent = () => {}, maxFails = 5, lockMs = 5 * 60 * 1000, globalFails = 20, globalLockMs = 15 * 60 * 1000, passkeys = { enabled: () => false, material: () => "" }, identOf = null, allowOff = false, pkCtx = () => null, cookieName = "byx_step" }) {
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
  const legacyId = (req) => { const k = String(req.headers["tailscale-user-login"] || "").toLowerCase() + "|" + String(req.headers["x-forwarded-for"] || "").split(",")[0].trim(); return { key: k, bind: k }; };
  const idOf = (req) => (identOf ? identOf(req) : legacyId(req));
  const ident = (req) => { const i = idOf(req); return i ? i.key : "unverified"; };      // lockout key and audit name
  const bindOf = (req) => { const i = idOf(req); return i ? i.bind : null; };             // what an unlock cookie is tied to
  // Cookie key material = the TOTP secret (if any) + the passkey store's current material (if any). Changing either invalidates every cookie.
  const material = () => { const { active } = load(); if (active === null) return null; if (!active && !passkeys.enabled()) return null; return Buffer.concat([active || Buffer.alloc(0), Buffer.from(String(passkeys.material()))]); };
  const cookieKey = (secret) => crypto.createHmac("sha256", secret).update("byx step-up cookie v1").digest();
  // The name is signed too: installs that share the second-factor files share the key, and one's cookie value must not work under the other's name.
  const sign = (secret, exp, id) => b64u(crypto.createHmac("sha256", cookieKey(secret)).update(cookieName + "|" + exp + "|" + id).digest());
  // This install's cookie, found by its exact name: { exp, sig } (as sent) or null.
  function readCookie(req) {
    for (const part of String(req.headers.cookie || "").split(";")) {
      const eq = part.indexOf("="); if (eq < 0 || part.slice(0, eq).trim() !== cookieName) continue;
      const m = /^(\d+)\.([\w-]+)$/.exec(part.slice(eq + 1).trim()); if (m) return { exp: m[1], sig: m[2] };
    }
    return null;
  }
  // The header that clears it (lock now, the panic switch).
  const clearCookie = (secure) => cookieName + "=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0" + (secure ? "; Secure" : "");
  function issue(req, secure) {
    const mat = material(), bind = bindOf(req); if (!mat || !bind) return null;
    const exp = now() + ttlMs;
    return cookieName + "=" + exp + "." + sign(mat, exp, bind) + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" + Math.floor(ttlMs / 1000) + (secure ? "; Secure" : "");
  }
  // Panic switch: every cookie issued up to now stops working (a cookie's issue time is its expiry minus the lifetime). Kept in a file so a restart does not undo it.
  const revFile = file + ".revoked";
  let revokedAt = 0; try { revokedAt = Number(fs.readFileSync(revFile, "utf8")) || 0; } catch { /* never revoked */ }
  function revokeAll() { revokedAt = now(); try { writeSecretFile(revFile, String(revokedAt)); } catch (e) { log("step-up: could not save the revocation time: " + e.message); } log("step-up: every unlocked device was locked (revoke all)"); emit({ type: "revoke_all" }); return revokedAt; }
  const expiryOf = (req) => { const c = readCookie(req); return c ? Number(c.exp) : 0; };
  function valid(req) {
    const { active } = load(); if (active === undefined && !passkeys.enabled()) return allowOff; // no factor configured: nobody is unlocked (SG-2); only a unit test may say otherwise
    const mat = material(), bind = bindOf(req); if (!mat || !bind) return false;               // secret file present but unusable, or no verified identity: locked
    const c = readCookie(req); if (!c) return false;
    const exp = Number(c.exp); if (!(exp > now()) || exp - now() > ttlMs + 60000) return false;
    if (exp - ttlMs <= revokedAt) return false;                                               // issued before the last revoke-all
    const want = Buffer.from(sign(mat, exp, bind)), got = Buffer.from(c.sig);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }
  const fails = new Map(); let g = { n: 0, until: 0, start: 0 };
  // One per-caller lockout for every factor (code or passkey). The GLOBAL lockout is for typed codes only: a passkey needs a user-verified signature that cannot be
  // guessed, so a flood of wrong codes from anywhere (threat model T10) must not shut the passkey door too. `opts.passkey`: ask for the passkey path (no global lock),
  // and a passkey failure counts towards the caller's own lockout but not the global one.
  const lockedFor = (req, opts = {}) => { const t = now(), f = fails.get(ident(req)); return Math.max(!opts.passkey && g.until > t ? g.until - t : 0, f && f.until > t ? f.until - t : 0); };
  function noteFailure(req, opts = {}) {
    const id = ident(req), t = now(), f = fails.get(id) || { n: 0, until: 0 };
    f.n += 1; if (f.n >= maxFails) { f.until = t + lockMs; f.n = 0; log("step-up: locked " + id + " after repeated failures"); emit({ type: "lockout", ident: id }); }
    fails.set(id, f);
    if (opts.passkey) return;
    if (t - g.start > globalLockMs) g = { n: 0, until: 0, start: t };
    g.n += 1; if (g.n >= globalFails) { g.until = t + globalLockMs; log("step-up: GLOBAL lockout, too many failures from all sources"); emit({ type: "global_lockout" }); }
  }
  // A factor other than a typed code passed (a passkey): clears the failure count and records the unlock.
  const noteSuccess = (req, method, name = "") => { const id = ident(req); fails.delete(id); log("step-up: unlocked " + id + " (" + method + (name ? " " + name : "") + ")"); emit({ type: "unlocked", ident: id, method, name: String(name || "") }); };
  const methods = () => { const L = load(); return { totp: !!L.active, totpPending: !!L.pending && L.active === undefined, passkey: passkeys.enabled() }; };
  const last = { a: -1, p: -1 };                                  // newest time-step accepted, kept per secret (a code is only "used" for the secret it came from)
  // The active secret's newest step is also kept in a file, so a code stays used across a restart (a pending secret's stays in memory). A missing or unreadable file reads as
  // "nothing used yet", and so does a step far in the future (written while the clock was wrong), which would otherwise refuse every code.
  const lastFile = file + ".last";
  try { const s = fs.readFileSync(lastFile, "utf8").trim(); if (/^\d{1,15}$/.test(s) && Number(s) <= stepOf(now()) + LAST_AHEAD) last.a = Number(s); } catch { /* nothing used yet */ }
  const saveLast = () => { try { writeSecretFile(lastFile, String(last.a)); } catch (e) { log("step-up: could not save the last used code: " + e.message); } };
  // Try a code. Returns { ok } or { ok:false, reason: "bad"|"locked"|"replay"|"off", retryMs? }
  // The FIRST authenticator (no active secret, no passkey) is only ever switched on by the loopback setup page (opts.setup, gate.js): a code typed at /unlock from the tailnet is refused with "setup_required",
  // so nobody who reaches the console first can enrol a second factor of their own (SG-2). Replacing an existing authenticator works from an unlocked session as before.
  function attempt(req, code, { setup = false } = {}) {
    const L = load(); if (L.active === null) return { ok: false, reason: "broken" };
    if (!L.active && !L.pending) return { ok: false, reason: "off" };
    if (!L.active && !passkeys.enabled() && !setup) return { ok: false, reason: "setup_required" };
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
      try { fs.renameSync(pendingFile, file); cache.at = -1e12; last.a = c; last.p = -1; saveLast(); log("step-up: " + (L.active ? "authenticator REPLACED" : "ENABLED") + " (first code accepted from " + id + ")"); emit({ type: "totp_enrolled", ident: id, replaced: !!L.active }); } catch (e) { return { ok: false, reason: "off" }; }
    } else { saveLast(); log("step-up: unlocked " + id); emit({ type: "unlocked", ident: id, method: "code", name: "" }); }
    return { ok: true };
  }
  // A FRESH code for a dangerous action (the panic switch, a new authenticator QR): the active secret only, never a passkey, a code that was not used before (so the one that just unlocked this
  // browser does not count: wait for the next), counted in the same lockout as a wrong unlock code. Returns { ok } or { ok:false, reason: "bad"|"locked"|"replay"|"no_totp"|"broken", retryMs? }.
  function confirm(req, code) {
    const L = load(); if (L.active === null) return { ok: false, reason: "broken" };
    if (!L.active) return { ok: false, reason: "no_totp" };
    const lk = lockedFor(req); if (lk > 0) return { ok: false, reason: "locked", retryMs: lk };
    const c = totpMatch(L.active, code, now());
    if (c < 0) { noteFailure(req); return { ok: false, reason: "bad" }; }
    if (c <= last.a) return { ok: false, reason: "replay" };
    last.a = c; saveLast(); fails.delete(ident(req)); return { ok: true };
  }
  // A FRESH passkey for a dangerous action, the equal of confirm()'s fresh code (approving a Byx Desktop's link: v2/security.js), so an owner with passkeys only can do it too.
  // purpose binds the ceremony to that one action: the challenge is minted for "confirm:" + purpose and only that purpose takes it (passkeys.js), it works once and for two
  // minutes, and the assertion must be user-verified (biometric or PIN: passkeys.js checkAuthData). A refused passkey counts in the same lockout as a wrong code.
  // pkCtx(req): the passkey's site (rpId and origins; gate.js), or null off the https tailnet name. Returns { ok, options } / { ok, name } or { ok:false, reason: "no_passkey"|"no_https"|"locked"|"bad", retryMs?, error? }.
  function confirmPasskeyOptions(req, purpose) {
    if (typeof passkeys.authOptions !== "function" || !passkeys.enabled() || (passkeys.broken && passkeys.broken())) return { ok: false, reason: "no_passkey" };
    const lk = lockedFor(req, { passkey: true }); if (lk > 0) return { ok: false, reason: "locked", retryMs: lk };
    const ctx = pkCtx(req); if (!ctx) return { ok: false, reason: "no_https" };
    try { return { ok: true, options: passkeys.authOptions(ident(req), ctx, "confirm:" + purpose) }; } catch { return { ok: false, reason: "no_passkey" }; }
  }
  function confirmPasskey(req, body, purpose) {
    if (typeof passkeys.authenticate !== "function" || !passkeys.enabled() || (passkeys.broken && passkeys.broken())) return { ok: false, reason: "no_passkey" };
    const lk = lockedFor(req, { passkey: true }); if (lk > 0) return { ok: false, reason: "locked", retryMs: lk };
    const ctx = pkCtx(req); if (!ctx) return { ok: false, reason: "no_https" };
    const id = ident(req);
    try { const r = passkeys.authenticate(id, body, ctx, "confirm:" + purpose); fails.delete(id); return { ok: true, name: r.name }; }
    catch (e) { noteFailure(req, { passkey: true }); log("step-up: passkey confirmation refused for " + id + ": " + String((e && e.message) || e).slice(0, 120)); return { ok: false, reason: "bad", error: String((e && e.message) || e).slice(0, 120) }; }
  }
  // The per-session CSRF token (SG-3): an HMAC of the unlock cookie itself, so it exists only while the cookie is valid and changes with every new unlock. Not stored anywhere.
  const csrfKey = (mat) => crypto.createHmac("sha256", mat).update("byx csrf token v1").digest();
  function csrfToken(req) {
    if (!valid(req)) return null;
    const c = readCookie(req), mat = material(); if (!c || !mat) return null;
    return b64u(crypto.createHmac("sha256", csrfKey(mat)).update(c.exp + "." + c.sig).digest());
  }
  function csrfOk(req, token) {
    const want = csrfToken(req); if (!want || typeof token !== "string") return false;
    const a = Buffer.from(want), b = Buffer.from(token); return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  // Create (or replace) the pending secret and return its base32 text. The file is locked down to the owner + SYSTEM before the seed is written into it.
  function createPending() {
    const seed = b32encode(crypto.randomBytes(20));
    writeSecretFile(pendingFile, seed + "\n");                  // locked before the seed is written (secure-file.js); fails closed
    cache.at = -1e12; last.p = -1; return seed;
  }
  const cancelPending = () => { try { fs.unlinkSync(pendingFile); } catch {} cache.at = -1e12; last.p = -1; };
  const pendingSeed = () => { try { const s = fs.readFileSync(pendingFile, "utf8").trim(); return b32decode(s).length >= 10 ? s : null; } catch { return null; } };
  // Forget what was read from the secret files; the next call reads them again. Call it when the set of passkeys changes (the cookie key depends on it).
  const refresh = () => { cache.at = -1e12; };
  // Does shipping need a fresh authenticator code (a TOTP secret is active)? With a passkey only there is no code to type, so the unlocked session is what counts.
  const needsFreshCode = () => !!load().active;
  return { enabled, broken, ident, lockedFor, noteFailure, noteSuccess, methods, pending: () => !!load().pending && load().active === undefined, hasPending: () => !!load().pending, createPending, cancelPending, pendingSeed, issue, valid, attempt, revokeAll, expiryOf, refresh, needsFreshCode, clearCookie, confirm, confirmPasskeyOptions, confirmPasskey, csrfToken, csrfOk };
}

module.exports = { createStepUp, cookieNameFor, b32encode, b32decode, hotp, totpMatch };
