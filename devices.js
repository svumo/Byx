"use strict";
// Paired devices: the Byx Desktops that may use this Server (spec 7, "Device pairing"). A Server only; the desktop profile never loads this file.
//
//   A Desktop makes an Ed25519 key pair and keeps the private key (in the OS keychain, held by its shell). It asks to pair with its name, its OS and the public key;
//   this Server answers with a short code (4F7-K2Q) that both sides show. The person approves the request on this Server's own Security page with a FRESH code
//   from the authenticator (the Server side checks the code: v2/security.js), after checking the two codes match. From then on the Desktop proves it holds the key
//   (it signs a one-time challenge) and gets a 15-minute access token. The Server keeps the public key only: no shared secret is stored here.
//
//   createPairing({ file, deviceList, now, onEvent, log }) -> pairing
//     start({ name, os, publicKey }, who)        a pending request (10 minutes) -> { ok, requestId, code, expiresAt } | { ok: false, code, error }
//     status(requestId, who)                     -> { ok, state: "pending" | "approved" | "denied" | "expired", deviceId? }
//     pending() / list()                         what the Security page shows (no key material in either)
//     approve(requestId, by, { scope }) / deny(requestId, by)   the console's answer (the fresh code was checked by the caller); scope "full" (the default) or "read" (SCOPES)
//     revoke(deviceId, by)                       immediate: the record goes, every token of it stops working, onRevoke listeners (given the device as list() shows it) close its sockets
//     challenge(deviceId, who) / prove({ deviceId, challenge, signature, purpose }, who)   the challenge-response
//     removed(deviceId, who)                     for a machine the gate does not let in: device_removed about an unknown device id, else null
//   While the device file is unreadable every device answer is "broken" (503), never device_removed (a Desktop deletes its key on that one).
//   Rate limits, per caller (tailnet login and machine): 5 pairing requests in ten minutes (and 10 per login), 2 waiting at once, 10 challenges a minute, 10 bad proofs in
//   ten minutes. A refusal is { ok: false, code: "rate_limited", error, retryMs } (HTTP 429 with Retry-After); real use (a token every ~15 minutes, one pairing) never meets them.
//     issue(deviceId, scope) / verifyToken(token, who)  15-minute access tokens (HMAC with a key that lives only in memory: a restart ends every token, the Desktop just asks again);
//                                                scope "sync" makes a Sync token, which opens /api/v2/sync/ for this device and nothing else (gate.js)
//     confirmed(deviceId)                        a fresh authenticator code was given (the 30-day re-confirm) -> { ok, code? }: "save_failed" when the list could not be saved (nothing changed)
//     tailnetNames()                             the tailnet machines of paired devices that BYX_DEVICES leaves out (auth.js extraDevices): they reach the device routes only, never the console.
//                                                Worked out from the BYX_DEVICES this process started with each time it is asked (autoAdded is never stored), so a device paired while the
//                                                list was empty keeps working when a list is set later.
//     issueTicket(deviceId, tokenExp) / redeemTicket(t)   one-time WebSocket tickets (30 s), fetched with an access token; redeem -> { device, tokenExp } (the socket ends with the token)
//     panic()                                    the panic switch: every token dies, waiting requests expire, every device must give a fresh code again (re-confirm)
//
// While devices.json is unreadable (broken) every device request is refused "broken", never "device_removed": a Desktop deletes its key on device_removed.
// "who" is the caller's verified tailnet identity { login, device } (gate.js, from tailscale whois). A device is bound to the tailnet machine it paired from: its proof and
// its tokens are refused from any other machine (so a key copied to another computer, or a relay through another Server, gets nothing).
// The store is <data>/devices.json, owner-only (secure-file.js writeSecretFile: locked before it is written). It holds names, OS, public keys and times; never a token.
// Events for the audit log go to onEvent as { type: "device", action, ... } (v2/security.js observeEvent words them and rate-limits the refusals).
const crypto = require("crypto");
const fs = require("fs");
const { writeSecretFile } = require("./secure-file");

const MAX_DEVICES = 10;
const PENDING_MS = 10 * 60 * 1000, ANSWERED_MS = 10 * 60 * 1000, MAX_PENDING = 5;
const TOKEN_MS = 15 * 60 * 1000;
const RECONFIRM_MS = 30 * 24 * 3600 * 1000;
const CHALLENGE_MS = 60 * 1000, MAX_CHALLENGES = 64;
const TICKET_MS = 30 * 1000, MAX_TICKETS = 64;
const START_WINDOW_MS = 10 * 60 * 1000, MAX_STARTS = 10;           // pairing requests per login in ten minutes
const MAX_CALLER_STARTS = 5, MAX_CALLER_PENDING = 2;               // per caller (login and tailnet machine): pairing requests in those ten minutes, and waiting at once (its oldest goes)
const CHALLENGE_WINDOW_MS = 60 * 1000, MAX_CALLER_CHALLENGES = 10;  // challenges per caller in a minute (real use is one every ~15 minutes, at the token refresh)
const FAIL_WINDOW_MS = 10 * 60 * 1000, MAX_FAILS = 10;             // bad proofs per tailnet machine in ten minutes, then refused for the rest of the window
const SEEN_WRITE_MS = 5 * 60 * 1000;                               // "last seen" is written to the file at most this often (it is kept in memory between)
const OS_NAMES = Object.freeze({ windows: "Windows", macos: "macOS", linux: "Linux" });
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";       // no 0/O, 1/I/L: read off one screen, compared on another
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

const b64u = (b) => Buffer.from(b).toString("base64url");
const clean = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const sameText = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
// A short code from the alphabet above: 6 characters as XXX-XXX (about 29 bits). Unbiased (rejection sampling).
function shortCode() {
  let out = "";
  while (out.length < 6) { const b = crypto.randomBytes(8); for (const x of b) { if (x < 248 && out.length < 6) out += CODE_ALPHABET[x % 31]; } }
  return out.slice(0, 3) + "-" + out.slice(3);
}
// The public key: 32 raw bytes of an Ed25519 key, base64url (or base64). -> a KeyObject, or null.
function publicKeyOf(s) {
  const t = String(s || "").trim().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  if (!/^[A-Za-z0-9_-]{43}$/.test(t)) return null;
  const raw = Buffer.from(t, "base64url"); if (raw.length !== 32) return null;
  try { return { text: b64u(raw), key: crypto.createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: b64u(raw) }, format: "jwk" }) }; } catch { return null; }
}
// A sliding-window count per key. hit(key) -> 0 when let through (and counted), else the ms until one more would be. At most `keys` keys are kept (the least recently seen goes first).
function windowLimit(max, windowMs, now, keys = 200) {
  const seen = new Map();
  return {
    hit(k) {
      const t = now(), mine = (seen.get(k) || []).filter((x) => t - x < windowMs);
      const full = mine.length >= max;
      if (!full) mine.push(t);
      seen.delete(k); seen.set(k, mine);                                 // the newest last, a held-back key too: it is never the first to be forgotten
      if (seen.size > keys) for (const [x, v] of seen) if (!v.some((y) => t - y < windowMs)) seen.delete(x);      // keys with nothing left in the window go first
      while (seen.size > keys) seen.delete(seen.keys().next().value);
      return full ? Math.max(1, mine[mine.length - max] + windowMs - t) : 0;
    },
  };
}
// What a paired device may do with its access token and sockets (gate.js enforces it on every request and socket message): "full" (Full control: send, Stop, Resume, type in the
// Terminal, upload, start chats) or "read" (Read only: it sees the chats and their Terminal, and changes nothing). Chosen on the approval card; anything else, or none at all
// (a device paired before scopes existed), is "full".
const SCOPES = Object.freeze({ full: "Full control", read: "Read only" });
const scopeOf = (d) => (d && d.scope === "read" ? "read" : "full");
const proofText = (purpose, deviceId, challenge) => "byx-device-proof v1\n" + purpose + "\n" + deviceId + "\n" + challenge;      // the same as src/protocol.ts deviceProof (a test checks they agree)

function createPairing({ file, deviceList = [], now = Date.now, onEvent = () => {}, log = () => {}, maxDevices = MAX_DEVICES } = {}) {
  if (!file) throw new Error("devices: a file is needed");
  const LISTED = new Set(deviceList.map((d) => String(d).toLowerCase().split(".")[0]).filter(Boolean));      // BYX_DEVICES, as auth.js reads it
  const emit = (e) => { try { onEvent({ type: "device", ...e }); } catch { /* the audit tap must never break pairing */ } };
  let key = crypto.randomBytes(32);                                  // the access-token key: memory only
  let devices = [];                                                  // { id, name, os, publicKey, login, tailnetDevice, pairedAt, confirmedAt, lastSeen }
  let broken = false;
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    if (j && Array.isArray(j.devices)) devices = j.devices.filter((d) => d && ID_RE.test(String(d.id || "")) && publicKeyOf(d.publicKey)).map((d) => { const { autoAdded, ...rest } = d; return { ...rest, scope: scopeOf(rest) }; });      // (an older file's stored autoAdded is ignored: it is worked out live; a device paired before scopes existed has none: Full control, so nobody re-pairs)
  } catch (e) { if (!(e && e.code === "ENOENT")) { broken = true; log("devices: " + file + " could not be read (" + String(e.code || e.message).slice(0, 80) + "): no device can sign in until it is fixed or removed"); } }
  let seenSavedAt = now();
  function save() {
    if (broken) throw Object.assign(new Error("the device list file is unreadable: fix or remove it first"), { code: "broken" });
    writeSecretFile(file, JSON.stringify({ v: 1, devices }, null, 1) + "\n");
    seenSavedAt = now();
  }
  // Not in the BYX_DEVICES list (when one is in use): the device's machine reaches its own routes through pairing (auth.js deviceIdentity), never the console.
  const isAuto = (d) => LISTED.size > 0 && !LISTED.has(String(d.tailnetDevice || "").toLowerCase());
  const byId = (id) => (typeof id === "string" && ID_RE.test(id) ? devices.find((d) => d.id === id) || null : null);
  const view = (d) => ({ id: d.id, name: d.name, os: d.os, scope: scopeOf(d), osName: OS_NAMES[d.os] || d.os, tailnetDevice: d.tailnetDevice, pairedAt: d.pairedAt, lastSeen: d.lastSeen || null, confirmedAt: d.confirmedAt, reconfirmBy: d.confirmedAt + RECONFIRM_MS, autoAdded: isAuto(d) });
  const whoText = (who) => (who ? who.login + " via " + who.device : "unknown");

  // ---- pairing requests (memory only: a restart drops them, the Desktop asks again)
  const requests = new Map();                                        // requestId -> { id, code, name, os, publicKey, login, tailnetDevice, createdAt, expiresAt, state, deviceId?, answeredAt? }
  const starts = new Map();                                          // login -> [times]
  function sweep() {
    const t = now();
    for (const [id, r] of requests) {
      if (r.state === "pending" && r.expiresAt <= t) { r.state = "expired"; r.answeredAt = t; emit({ action: "expired", name: r.name, who: r.login + " via " + r.tailnetDevice, res: "info" }); }
      if (r.state !== "pending" && t - r.answeredAt > ANSWERED_MS) requests.delete(id);
    }
  }
  // retryMs (a rate limit only): the HTTP answer turns it into Retry-After (createDeviceApi below)
  const refuse = (code, error, ev, retryMs) => { if (ev) emit({ action: "refused", why: code, ...ev, res: "blocked" }); return retryMs > 0 ? { ok: false, code, error, retryMs } : { ok: false, code, error }; };
  const callerKey = (who) => (who ? who.login + "|" + who.device : "?");
  const callerStarts = windowLimit(MAX_CALLER_STARTS, START_WINDOW_MS, now);
  function start(body, who) {
    sweep();
    const b = body && typeof body === "object" ? body : {};
    const ev = { who: whoText(who), name: clean(b.name, 40) };
    if (!who || !who.login || !who.device || who.device === "unknown") return refuse("bad_request", "this machine has no tailnet name, so it cannot be paired", ev);
    const name = clean(b.name, 40), os = String(b.os || "");
    if (!name) return refuse("bad_request", "a device name is needed", null);
    if (!Object.hasOwn(OS_NAMES, os)) return refuse("bad_request", "os must be windows, macos or linux", null);
    const pk = publicKeyOf(b.publicKey); if (!pk) return refuse("bad_request", "publicKey must be a 32-byte Ed25519 public key (base64url)", null);
    if (broken) return refuse("broken", "the device list file on the Server is unreadable", ev);      // these three refusals cost nothing and use no slot of the limits below
    if (devices.length >= maxDevices) return refuse("device_limit", "this Server already has " + maxDevices + " paired devices: revoke one on its Security page first", ev);
    // the same key asking again from the machine it paired from (its Desktop missed the approval: closed, or the answered request was dropped): told its device id, so it can
    // sign in. Not a secret (the proof is the key); from anywhere else nothing more is said.
    const same = devices.find((d) => d.publicKey === pk.text);
    if (same) return { ...refuse("already_paired", "this device is already paired with this Server", ev), ...(same.login === who.login && same.tailnetDevice === who.device ? { deviceId: same.id } : {}) };
    const t = now(), mine = (starts.get(who.login) || []).filter((x) => t - x < START_WINDOW_MS);
    if (mine.length >= MAX_STARTS) { starts.set(who.login, mine); return refuse("rate_limited", "too many pairing requests: try again in a few minutes", ev, mine[mine.length - MAX_STARTS] + START_WINDOW_MS - t); }
    const wait = callerStarts.hit(callerKey(who)); if (wait) return refuse("rate_limited", "too many pairing requests from this machine: try again in a few minutes", ev, wait);
    mine.push(t); starts.set(who.login, mine); if (starts.size > 100) starts.clear();
    const open = [...requests.values()].filter((r) => r.state === "pending");
    for (const r of open) if (r.publicKey === pk.text) { r.state = "expired"; r.answeredAt = t; }       // the same key asking again replaces its own request
    const own = open.filter((r) => r.state === "pending" && r.login === who.login && r.tailnetDevice === who.device);
    while (own.length >= MAX_CALLER_PENDING) { const o = own.shift(); o.state = "expired"; o.answeredAt = t; }      // one machine cannot fill the waiting list: its own oldest goes, never another's
    while ([...requests.values()].filter((r) => r.state === "pending").length >= MAX_PENDING) { const oldest = [...requests.values()].find((r) => r.state === "pending"); oldest.state = "expired"; oldest.answeredAt = t; }
    const r = { id: b64u(crypto.randomBytes(16)), code: shortCode(), name, os, publicKey: pk.text, login: who.login, tailnetDevice: who.device, createdAt: t, expiresAt: t + PENDING_MS, state: "pending" };
    requests.set(r.id, r);
    emit({ action: "requested", name, os, who: whoText(who), res: "info" });
    return { ok: true, requestId: r.id, code: r.code, expiresAt: r.expiresAt };
  }
  function status(requestId, who) {
    sweep();
    const r = typeof requestId === "string" ? requests.get(requestId) : null;
    if (!r || !who || r.login !== who.login || r.tailnetDevice !== who.device) return { ok: false, code: "not_found", error: "no such pairing request (it may have expired)" };
    return { ok: true, state: r.state, ...(r.state === "approved" ? { deviceId: r.deviceId } : {}), expiresAt: r.expiresAt };
  }
  const pending = () => { sweep(); return [...requests.values()].filter((r) => r.state === "pending").map((r) => ({ id: r.id, name: r.name, os: r.os, osName: OS_NAMES[r.os], code: r.code, tailnetDevice: r.tailnetDevice, createdAt: r.createdAt, expiresAt: r.expiresAt })); };
  function approve(requestId, by = "you", opts = {}) {
    sweep();
    const r = typeof requestId === "string" ? requests.get(requestId) : null;
    if (!r || r.state !== "pending") return { ok: false, code: "not_found", error: "that request is no longer waiting (it may have expired): ask the device to start again" };
    if (devices.length >= maxDevices) { emit({ action: "refused", why: "device_limit", name: r.name, who: by, res: "blocked" }); return { ok: false, code: "device_limit", error: "this Server already has " + maxDevices + " paired devices: revoke one first" }; }
    if (devices.some((d) => d.publicKey === r.publicKey)) { r.state = "denied"; r.answeredAt = now(); return { ok: false, code: "already_paired", error: "that device is already paired" }; }
    const t = now();
    // BYX_DEVICES in use and this machine not in it: its device routes take that machine while the device stays paired (auth.js deviceIdentity); the console does not.
    const d = { id: b64u(crypto.randomBytes(12)), name: r.name, os: r.os, publicKey: r.publicKey, login: r.login, tailnetDevice: r.tailnetDevice, pairedAt: t, confirmedAt: t, lastSeen: null, scope: scopeOf(opts) };
    const autoAdded = isAuto(d);
    devices.push(d);
    try { save(); } catch (e) { devices.pop(); log("devices: could not save the device list: " + e.message); return { ok: false, code: "save_failed", error: "could not save the device list, so nothing was paired" }; }
    r.state = "approved"; r.deviceId = d.id; r.answeredAt = t;
    emit({ action: "approved", name: d.name, os: d.os, scope: d.scope, who: by, tailnetDevice: d.tailnetDevice, autoAdded, res: "ok" });
    return { ok: true, device: view(d) };
  }
  function deny(requestId, by = "you") {
    const r = typeof requestId === "string" ? requests.get(requestId) : null;
    if (!r || r.state !== "pending") return { ok: false, code: "not_found", error: "that request is no longer waiting" };
    r.state = "denied"; r.answeredAt = now();
    emit({ action: "denied", name: r.name, who: by, res: "ok" });
    return { ok: true };
  }

  // ---- revoke
  const revokeListeners = new Set();
  function revoke(deviceId, by = "you") {
    const d = byId(deviceId); if (!d) return { ok: false, code: "not_found", error: "no such device" };
    const before = devices; devices = devices.filter((x) => x !== d);
    try { save(); } catch (e) { devices = before; log("devices: could not save the device list: " + e.message); return { ok: false, code: "save_failed", error: "could not save the device list, so the device is still paired" }; }
    for (const [t, v] of tickets) if (v.deviceId === d.id) tickets.delete(t);
    for (const [c, v] of challenges) if (v.deviceId === d.id) challenges.delete(c);
    emit({ action: "revoked", name: d.name, who: by, tailnetDevice: d.tailnetDevice, res: "ok" });
    for (const fn of revokeListeners) { try { fn(view(d)); } catch { /* one listener must not stop the others */ } }
    return { ok: true };
  }

  // ---- challenge-response
  const challenges = new Map();                                      // challenge -> { deviceId, tailnetDevice, login, expiresAt }
  const fails = new Map();                                           // login|machine -> [times]
  const failKey = (who) => (who ? who.login + "|" + who.device : "?");
  // -> 0, or the ms until this machine may try again
  const failing = (who) => { const t = now(), f = (fails.get(failKey(who)) || []).filter((x) => t - x < FAIL_WINDOW_MS); fails.set(failKey(who), f); return f.length >= MAX_FAILS ? Math.max(1, f[f.length - MAX_FAILS] + FAIL_WINDOW_MS - t) : 0; };
  const noteFail = (who) => { const k = failKey(who), f = fails.get(k) || []; f.push(now()); fails.set(k, f); if (fails.size > 200) fails.clear(); };
  // A device asks for a challenge. Its id is not a secret (the proof is the key), so an unknown id gets the same answer shape as a known one, and the proof fails later.
  // While the device file is unreadable (broken) every device is unknown here, so a device is told "broken" (503), never device_removed: its shell deletes its key on that answer.
  const BROKEN_WORDS = "the device list file on the Server is unreadable";
  const callerChallenges = windowLimit(MAX_CALLER_CHALLENGES, CHALLENGE_WINDOW_MS, now);
  function challenge(deviceId, who) {
    if (broken) return refuse("broken", BROKEN_WORDS, { who: whoText(who) });
    const failWait = failing(who); if (failWait) return refuse("rate_limited", "too many failed proofs: try again later", { who: whoText(who) }, failWait);
    const wait = callerChallenges.hit(callerKey(who)); if (wait) return refuse("rate_limited", "too many challenges asked from this machine: try again in a minute", { who: whoText(who), why: "challenge_limit" }, wait);      // its own audit reason, so it never hides the failed proofs' line
    const t = now(); for (const [c, v] of challenges) if (v.expiresAt <= t) challenges.delete(c);
    while (challenges.size >= MAX_CHALLENGES) challenges.delete(challenges.keys().next().value);
    const c = b64u(crypto.randomBytes(32));
    challenges.set(c, { deviceId: String(deviceId || ""), login: who && who.login, tailnetDevice: who && who.device, expiresAt: t + CHALLENGE_MS });
    return { ok: true, challenge: c, expiresAt: t + CHALLENGE_MS };
  }
  // Checks a signed challenge. The challenge is spent whatever the answer. -> { ok, device } | refusal. purpose: "token" or "reconfirm" (signed as part of the text).
  function prove({ deviceId, challenge: c, signature, purpose = "token" } = {}, who) {
    const ev = { who: whoText(who) };
    if (broken) return refuse("broken", BROKEN_WORDS, ev);
    const failWait = failing(who); if (failWait) return refuse("rate_limited", "too many failed proofs: try again later", ev, failWait);
    const ch = typeof c === "string" ? challenges.get(c) : null; if (ch) challenges.delete(c);
    const d = byId(deviceId);
    if (!d) { noteFail(who); return refuse("device_removed", "this Server does not know this device (it was removed, or never paired)", { ...ev, name: "" }); }
    ev.name = d.name;
    if (!ch || ch.expiresAt <= now() || ch.deviceId !== d.id || !who || ch.login !== who.login || ch.tailnetDevice !== who.device) { noteFail(who); return refuse("bad_proof", "the challenge is unknown, used or expired: ask for a new one", ev); }
    if (who.login !== d.login || who.device !== d.tailnetDevice) { noteFail(who); return refuse("wrong_machine", "this device was paired from another tailnet machine", ev); }
    let good = false;
    try { const sig = Buffer.from(String(signature || ""), "base64url"); good = sig.length === 64 && crypto.verify(null, Buffer.from(proofText(purpose, d.id, c)), publicKeyOf(d.publicKey).key, sig); } catch { good = false; }
    if (!good) { noteFail(who); return refuse("bad_proof", "the signature does not match this device's key", ev); }
    return { ok: true, device: d };
  }
  // The challenge or token request of a machine the gate does not let in (decision.removedOnly): only "this device was removed" is said, about a device id this Server
  // does not have. -> null (the device is known: refuse it as the gate would) | a refusal. Counted as a failed proof and audited through the same tap (one line a minute per caller and reason).
  function removed(deviceId, who) {
    const ev = { who: whoText(who), name: "" };
    if (broken) return refuse("broken", BROKEN_WORDS, ev);
    if (failing(who)) return refuse("rate_limited", "too many failed proofs: try again later", ev);
    if (byId(deviceId)) return null;
    noteFail(who); return refuse("device_removed", "This Server removed this device", ev);
  }
  const needsReconfirm = (d) => now() - (d.confirmedAt || 0) >= RECONFIRM_MS;
  function confirmed(deviceId) {
    const d = byId(deviceId); if (!d) return { ok: false, code: "device_removed", error: "This Server removed this device" };
    const was = d.confirmedAt; d.confirmedAt = now();
    try { save(); } catch (e) { d.confirmedAt = was; log("devices: could not save the device list: " + e.message); return { ok: false, code: "save_failed", error: "could not save the device list, so the re-confirm did not take: try again" }; }
    emit({ action: "reconfirmed", name: d.name, who: d.login + " via " + d.tailnetDevice, res: "ok" });
    return { ok: true };
  }

  // ---- access tokens: byxd1.<deviceId>.<expiry>.<nonce>.<mac>; a Sync token (scope "sync": appends to this device's own records, nothing else; gate.js) is byxs1.<...>
  const mac = (body) => b64u(crypto.createHmac("sha256", key).update(body).digest());
  function issue(deviceId, scope = "") {
    const d = byId(deviceId); if (!d) return null;
    const exp = now() + TOKEN_MS, body = (scope === "sync" ? "byxs1." : "byxd1.") + d.id + "." + exp + "." + b64u(crypto.randomBytes(9));
    touch(d);
    return { token: body + "." + mac(body), expiresAt: exp, reconfirmBy: d.confirmedAt + RECONFIRM_MS, ...(scope === "sync" ? { scope } : {}) };
  }
  // -> { ok, device, expiresAt, scope } | { ok: false, code: "token_expired" | "broken" | "device_removed" | "reconfirm_required" | "wrong_machine" }. Looked up on every call, so a revoked device is refused at once.
  // scope: "" (the app's token) or "sync" (gate.js lets that one reach /api/v2/sync/ only, and nothing else reach it).
  function verifyToken(token, who) {
    if (broken) return { ok: false, code: "broken" };
    const m = /^(byx[ds]1)\.([A-Za-z0-9_-]{8,64})\.(\d{1,15})\.([A-Za-z0-9_-]{1,24})\.([A-Za-z0-9_-]{43})$/.exec(String(token || ""));
    if (!m || !sameText(mac(m[1] + "." + m[2] + "." + m[3] + "." + m[4]), m[5])) return { ok: false, code: "token_expired" };      // not one of ours (or from before a restart): the Desktop asks for a new one
    if (broken) return { ok: false, code: "broken" };
    const [, kind, id, exp] = m, scope = kind === "byxs1" ? "sync" : "";
    const d = byId(id); if (!d) return { ok: false, code: "device_removed" };
    if (!who || who.login !== d.login || who.device !== d.tailnetDevice) return { ok: false, code: "wrong_machine" };
    if (+exp <= now()) return { ok: false, code: "token_expired" };
    if (needsReconfirm(d)) return { ok: false, code: "reconfirm_required" };
    touch(d);
    return { ok: true, device: d, expiresAt: +exp, scope };
  }
  function touch(d) { d.lastSeen = now(); if (now() - seenSavedAt > SEEN_WRITE_MS) { try { save(); } catch { /* last seen is kept in memory; the next write saves it */ } } }

  // ---- one-time WebSocket tickets (a WebSocket cannot carry the Authorization header)
  const tickets = new Map();                                         // ticket -> { deviceId, expiresAt, tokenExp }
  function issueTicket(deviceId, tokenExp = 0) {
    const t = now(); for (const [k, v] of tickets) if (v.expiresAt <= t) tickets.delete(k);
    while (tickets.size >= MAX_TICKETS) tickets.delete(tickets.keys().next().value);
    const k = b64u(crypto.randomBytes(16)); tickets.set(k, { deviceId, expiresAt: t + TICKET_MS, tokenExp: +tokenExp || 0 });
    return { ticket: k, expiresInMs: TICKET_MS };
  }
  // Spent by the first upgrade that shows it. -> { device, tokenExp } (the expiry of the access token the ticket was fetched with), or null.
  function redeemTicket(k) {
    if (typeof k !== "string" || !tickets.has(k)) return null;
    const v = tickets.get(k); tickets.delete(k);
    const d = v.expiresAt > now() ? byId(v.deviceId) : null;
    return d ? { device: d, tokenExp: v.tokenExp } : null;
  }

  // -> { devices, saved }: saved false means the forced re-confirm holds only until a restart (the caller says so).
  function panic() {
    key = crypto.randomBytes(32); tickets.clear(); challenges.clear();
    const t = now(); for (const r of requests.values()) if (r.state === "pending") { r.state = "expired"; r.answeredAt = t; }      // nothing asked before the panic can be approved after it
    for (const d of devices) d.confirmedAt = 0;
    let saved = true; try { save(); } catch (e) { saved = false; log("devices: could not save the device list after the panic switch: " + e.message); }
    return { devices: devices.length, saved };
  }

  return {
    isPending: (id) => { sweep(); const r = typeof id === "string" ? requests.get(id) : null; return !!(r && r.state === "pending"); },
    start, status, pending, approve, deny, revoke, challenge, prove, removed, confirmed, issue, verifyToken, issueTicket, redeemTicket, panic, needsReconfirm,
    list: () => devices.map(view), has: (id) => !!byId(id), get: (id) => { const d = byId(id); return d ? view(d) : null; },
    tailnetNames: () => devices.filter(isAuto).map((d) => d.tailnetDevice),
    onRevoke: (fn) => { revokeListeners.add(fn); return () => revokeListeners.delete(fn); },
    broken: () => broken, max: maxDevices,
  };
}

// ---- The device API over HTTP (server.js hands it every request gate.js let in as route "device"). Tailscale identity was checked by the gate; this checks the rest.
//   createDeviceApi({ pairing, gate, readBody, sendJson, replyError }) -> { handle(req, res, url, decision) }
// decision.removedOnly (gate.js checkDevice): the caller's machine is not allowed (the allowed login, though); only "this device was removed" is answered, to the challenge and token routes.
// Each answer is { ok: true, ... } or { ok: false, code, error } with code one of src/protocol.ts DeviceRefusal (and "not_found", "fresh_code_required").
const STATUS_OF = { bad_request: 400, rate_limited: 429, device_limit: 409, already_paired: 409, broken: 503, device_removed: 401, bad_proof: 401, wrong_machine: 403, reconfirm_required: 403, not_found: 404, fresh_code_required: 403, save_failed: 500 };
function createDeviceApi({ pairing, gate, readBody, sendJson, replyError, routes }) {
  const R = routes;
  // A rate-limited refusal carries retryMs: sent as Retry-After (whole seconds), which the app may read across origins (Expose-Headers), and kept out of the body
  const answer = (res, r) => {
    if (r.ok || !(r.retryMs > 0)) return sendJson(res, r.ok ? 200 : STATUS_OF[r.code] || 400, r);
    const { retryMs, ...out } = r;
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil(retryMs / 1000)))); res.setHeader("Access-Control-Expose-Headers", "Retry-After");
    return sendJson(res, STATUS_OF[r.code] || 400, out);
  };
  const loginWho = (req) => gate.authorized.loginIdentity(req);
  const fullWho = (req) => gate.authorized.deviceIdentity(req);      // the console's identity, or a machine only this pairing lets in (device routes only)
  const body = (req) => readBody(req, { limit: 4096 });
  async function handle(req, res, url, decision = {}) {
    const p = url.pathname;
    if (p === R.pairStatus) {
      if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "GET only" });
      return answer(res, pairing.status(String(url.searchParams.get("id") || ""), loginWho(req)));
    }
    const known = Object.values(R).includes(p);
    if (!known) return sendJson(res, 404, { ok: false, code: "not_found", error: "not found" });
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "POST only" });
    if (!gate.devicePostOk(req)) return sendJson(res, 403, { ok: false, code: "bad_request", error: "forbidden: send X-Byx: 1 and JSON" });
    let b; try { b = await body(req); } catch (e) { return replyError(res, e); }
    if (decision.removedOnly) {
      // a device this Server no longer has, from a machine that is no longer allowed (pairing had added it): told so, so its Desktop can say it; anything else is refused as the gate would
      const lw = loginWho(req);
      if (p === R.challenge || p === R.token) { const r = pairing.removed(String(b.deviceId || ""), lw); if (r) return answer(res, r); }
      gate.audit.emit({ type: "blocked", who: lw ? lw.login + " via " + lw.device : "unknown", why: "identity" });
      res.statusCode = 403; return res.end("forbidden");
    }
    if (p === R.pairStart) return answer(res, pairing.start(b, loginWho(req)));
    if (p === R.challenge) return answer(res, pairing.challenge(String(b.deviceId || ""), fullWho(req)));
    if (p === R.wsTicket) {
      const id = gate.deviceOf(req); if (!id) return sendJson(res, 401, { ok: false, code: "token_expired", error: "an access token is needed" });
      return sendJson(res, 200, { ok: true, ...pairing.issueTicket(id, gate.deviceExpiry(req)) });
    }
    if (p === R.token || p === R.reconfirm) {
      const re = p === R.reconfirm, who = fullWho(req);
      const pr = pairing.prove({ deviceId: String(b.deviceId || ""), challenge: b.challenge, signature: b.signature, purpose: re ? "reconfirm" : "token" }, who);
      if (!pr.ok) return answer(res, pr);
      if (re) {
        // the 30-day re-confirm: a FRESH code from this Server's authenticator (the same rules as the panic switch: never a replay, counted in the same lockout)
        const fresh = gate.step.confirm(req, b.code);
        if (!fresh.ok) {
          gate.audit.emit({ type: "device", action: "refused", why: "reconfirm_code", name: pr.device.name, who: who.login + " via " + who.device, res: "blocked" });
          return sendJson(res, fresh.reason === "locked" ? 429 : 403, { ok: false, code: fresh.reason === "locked" ? "rate_limited" : "fresh_code_required", error: fresh.reason === "replay" ? "That code was already used. Wait for the next one." : fresh.reason === "locked" ? "Too many wrong codes. Try again in a few minutes." : "Enter a fresh code from this Server's authenticator app." });
        }
        const c = pairing.confirmed(pr.device.id); if (!c.ok) return answer(res, c);
      } else if (pairing.needsReconfirm(pr.device)) {
        gate.audit.emit({ type: "device", action: "refused", why: "reconfirm_required", name: pr.device.name, who: who.login + " via " + who.device, res: "blocked" });
        return answer(res, { ok: false, code: "reconfirm_required", error: "30 days have passed: give a fresh code from this Server's authenticator" });
      }
      const t = pairing.issue(pr.device.id, b.scope === "sync" ? "sync" : ""); if (!t) return answer(res, { ok: false, code: "device_removed", error: "This Server removed this device" });
      return sendJson(res, 200, { ok: true, deviceId: pr.device.id, ...t });
    }
    return sendJson(res, 404, { ok: false, code: "not_found", error: "not found" });
  }
  return { handle };
}

module.exports = { SCOPES, scopeOf, createDeviceApi, createPairing, windowLimit, publicKeyOf, proofText, shortCode, OS_NAMES, MAX_DEVICES, PENDING_MS, TOKEN_MS, RECONFIRM_MS, CHALLENGE_MS, TICKET_MS };
