// Passkeys (WebAuthn) as a second factor for byx. Works with any passkey provider: Dashlane, 1Password, iCloud Keychain, Google, a security key.
// Scope is deliberately small: we only need "does this person hold a registered passkey and verified themselves with it" (user verification
// required), so attestation is NOT checked (we ask for "none"); the proof is the signature at sign-in, verified here with Node's own crypto.
// Passkeys are bound to the site's hostname (the RP ID), so they only work on the https address, never on plain http.
const crypto = require("crypto");
const fs = require("fs");
const { writeSecretFile } = require("./secure-file");

const sha256 = (b) => crypto.createHash("sha256").update(b).digest();
const b64u = (b) => Buffer.from(b).toString("base64url");
const unb64u = (s) => Buffer.from(String(s), "base64url");
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// ---- minimal CBOR (RFC 8949): the subset WebAuthn uses. Returns [value, nextOffset]. Strict about bounds.
function cborDecode(buf, off = 0, depth = 0) {
  if (depth > 8) throw new Error("cbor: too deep");
  if (off >= buf.length) throw new Error("cbor: truncated");
  const ib = buf[off++], major = ib >> 5, ai = ib & 31;
  let n;
  if (ai < 24) n = ai;
  else if (ai === 24) { if (off + 1 > buf.length) throw new Error("cbor: truncated"); n = buf[off]; off += 1; }
  else if (ai === 25) { if (off + 2 > buf.length) throw new Error("cbor: truncated"); n = buf.readUInt16BE(off); off += 2; }
  else if (ai === 26) { if (off + 4 > buf.length) throw new Error("cbor: truncated"); n = buf.readUInt32BE(off); off += 4; }
  else if (ai === 27) { if (off + 8 > buf.length) throw new Error("cbor: truncated"); const b = buf.readBigUInt64BE(off); if (b > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("cbor: int too large"); n = Number(b); off += 8; }
  else throw new Error("cbor: unsupported (indefinite length or reserved)");
  switch (major) {
    case 0: return [n, off];
    case 1: return [-1 - n, off];
    case 2: case 3: { if (n > buf.length - off) throw new Error("cbor: truncated"); const s = buf.subarray(off, off + n); return [major === 2 ? Buffer.from(s) : s.toString("utf8"), off + n]; }
    case 4: { if (n > buf.length) throw new Error("cbor: bad length"); const a = []; for (let i = 0; i < n; i++) { const [v, o] = cborDecode(buf, off, depth + 1); a.push(v); off = o; } return [a, off]; }
    case 5: { if (n > buf.length) throw new Error("cbor: bad length"); const m = new Map(); for (let i = 0; i < n; i++) { const [k, o1] = cborDecode(buf, off, depth + 1); const [v, o2] = cborDecode(buf, o1, depth + 1); m.set(k, v); off = o2; } return [m, off]; }
    case 6: return cborDecode(buf, off, depth + 1);                 // tag: use the inner value
    case 7: if (ai === 20) return [false, off]; if (ai === 21) return [true, off]; if (ai === 22 || ai === 23) return [null, off]; throw new Error("cbor: unsupported simple/float");
  }
  throw new Error("cbor: bad major type");
}

function parseAuthData(ad) {
  if (!Buffer.isBuffer(ad) || ad.length < 37) throw new Error("authenticatorData too short");
  const out = { rpIdHash: ad.subarray(0, 32), flags: ad[32], signCount: ad.readUInt32BE(33), cred: null };
  if (out.flags & 0x40) {                                           // attested credential data present (registration)
    if (ad.length < 55) throw new Error("authenticatorData truncated");
    const len = ad.readUInt16BE(53); if (len < 1 || len > 1023 || ad.length < 55 + len) throw new Error("bad credential id length");
    const [cose] = cborDecode(ad, 55 + len);
    if (!(cose instanceof Map)) throw new Error("bad COSE key");
    out.cred = { id: Buffer.from(ad.subarray(55, 55 + len)), cose };
  }
  return out;
}

// COSE key -> { alg, spki } for the algorithms we accept: ES256 (-7), EdDSA (-8, Ed25519), RS256 (-257, >= 2048 bit)
function coseToKey(cose) {
  const kty = cose.get(1), alg = cose.get(3);
  let jwk;
  if (kty === 2 && alg === -7) {
    const x = cose.get(-2), y = cose.get(-3);
    if (cose.get(-1) !== 1 || !Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) throw new Error("bad ES256 key");
    jwk = { kty: "EC", crv: "P-256", x: b64u(x), y: b64u(y) };
  } else if (kty === 1 && alg === -8) {
    const x = cose.get(-2);
    if (cose.get(-1) !== 6 || !Buffer.isBuffer(x) || x.length !== 32) throw new Error("bad Ed25519 key");
    jwk = { kty: "OKP", crv: "Ed25519", x: b64u(x) };
  } else if (kty === 3 && alg === -257) {
    const n = cose.get(-1), e = cose.get(-2);
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e) || n.length < 256 || n.length > 1024 || e.length < 1 || e.length > 8) throw new Error("bad RS256 key");
    jwk = { kty: "RSA", n: b64u(n), e: b64u(e) };
  } else throw new Error("unsupported passkey algorithm");
  return { alg, spki: crypto.createPublicKey({ key: jwk, format: "jwk" }).export({ type: "spki", format: "der" }) };
}
function verifySig(alg, spki, data, sig) {
  const key = crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
  return crypto.verify(alg === -8 ? null : "sha256", data, key, sig);
}

function checkClientData(clientDataJSON, type, challenge, origins) {
  let cd; try { cd = JSON.parse(Buffer.from(clientDataJSON).toString("utf8")); } catch { throw new Error("bad clientDataJSON"); }
  if (cd.type !== type) throw new Error("wrong ceremony type");
  if (typeof cd.challenge !== "string" || !eq(cd.challenge, challenge)) throw new Error("challenge mismatch");
  if (!origins.includes(cd.origin)) throw new Error("origin not allowed");
  if (cd.crossOrigin) throw new Error("cross-origin ceremony refused");
}
function checkAuthData(ad, rpId) {
  const p = parseAuthData(ad);
  if (!p.rpIdHash.equals(sha256(Buffer.from(rpId)))) throw new Error("rpId mismatch");
  if (!(p.flags & 0x01)) throw new Error("user presence missing");
  if (!(p.flags & 0x04)) throw new Error("user verification (biometric / PIN / master password) is required");
  return p;
}

// Pure verification (no storage) so it is easy to test.
function verifyRegistration({ clientDataJSON, attestationObject }, { challenge, origins, rpId }) {
  checkClientData(clientDataJSON, "webauthn.create", challenge, origins);
  const [att] = cborDecode(attestationObject); if (!(att instanceof Map)) throw new Error("bad attestationObject");
  const p = checkAuthData(att.get("authData"), rpId);
  if (!p.cred) throw new Error("no credential in response");
  const k = coseToKey(p.cred.cose);
  return { credentialId: p.cred.id, alg: k.alg, spki: k.spki, signCount: p.signCount };
}
function verifyAssertion({ clientDataJSON, authenticatorData, signature }, cred, { challenge, origins, rpId }) {
  checkClientData(clientDataJSON, "webauthn.get", challenge, origins);
  const p = checkAuthData(authenticatorData, rpId);
  const data = Buffer.concat([authenticatorData, sha256(Buffer.from(clientDataJSON))]);
  let good = false; try { good = verifySig(cred.alg, Buffer.from(cred.spki, "base64"), data, signature); } catch { good = false; }
  if (!good) throw new Error("bad signature");
  // Clone detection: if either counter is non-zero it must go up. (Synced passkeys such as Dashlane's keep it at 0, which is fine.)
  if ((p.signCount !== 0 || cred.signCount !== 0) && p.signCount <= cred.signCount) throw new Error("signature counter went backwards (cloned key?)");
  return { signCount: p.signCount };
}

// ---- storage + challenges
// `onEvent` (optional) receives { type: "passkey_registered", ident, name, count } and { type: "passkey_removed", ident, count } for the audit log; `log` stays free text.
function createPasskeys({ file, now = Date.now, log = () => {}, onEvent = () => {}, rpName = "byx" }) {
  const emit = (e) => { try { onEvent(e); } catch { /* the audit tap must never break registration */ } };
  let cache = { at: -1e12, data: undefined };                        // undefined = no file, null = unreadable (fail closed), object = good
  const brokenSecret = crypto.randomBytes(32).toString("hex");       // unknowable cookie material while the store is unreadable
  const load = () => {
    if (now() - cache.at < 1500) return cache.data;
    let data;
    try { const j = JSON.parse(fs.readFileSync(file, "utf8")); data = j && typeof j.cookieSecret === "string" && Array.isArray(j.credentials) ? j : null; }
    catch (e) { data = e && e.code === "ENOENT" ? undefined : null; }
    cache = { at: now(), data }; return data;
  };
  function save(d) {
    writeSecretFile(file, JSON.stringify(d, null, 1)); cache = { at: -1e12, data: undefined };      // owner-only before the cookie secret is written (secure-file.js)
  }
  const enabled = () => { const d = load(); return d === null || (!!d && d.credentials.length > 0); };
  const material = () => { const d = load(); if (d === null) return brokenSecret; return d ? d.cookieSecret + "|" + d.credentials.map((c) => c.id).join(",") : ""; };
  const list = () => { const d = load(); return d ? d.credentials.map((c) => ({ id: c.id, name: c.name, createdAt: c.createdAt, lastUsed: c.lastUsed || null })) : []; };
  const broken = () => load() === null;

  const chal = new Map();                                            // challenge -> { kind, who, exp }
  const mint = (kind, who) => { const t = now(); for (const [k, v] of chal) if (v.exp < t) chal.delete(k); if (chal.size > 200) chal.clear();
    const c = b64u(crypto.randomBytes(32)); chal.set(c, { kind, who, exp: t + 120000 }); return c; };
  const take = (c, kind, who) => { const v = chal.get(c); chal.delete(c); if (!v || v.kind !== kind || v.who !== who || v.exp < now()) throw new Error("challenge expired or not issued to you, try again"); };

  function registrationOptions(who, ctx) {
    const d = load(); if (d === null) throw new Error("passkey store is unreadable");
    return { challenge: mint("create", who), rp: { id: ctx.rpId, name: rpName }, user: { id: b64u(d ? d.userId : crypto.randomBytes(16)), name: "byx", displayName: "byx" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -8 }, { type: "public-key", alg: -257 }], timeout: 120000, attestation: "none",
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      excludeCredentials: list().map((c) => ({ type: "public-key", id: c.id })) };
  }
  function register(who, body, ctx) {
    const d0 = load(); if (d0 === null) throw new Error("passkey store is unreadable");
    const r = body && body.response; if (!r || typeof r.clientDataJSON !== "string" || typeof r.attestationObject !== "string") throw new Error("bad request");
    const cd = unb64u(r.clientDataJSON); let challenge; try { challenge = JSON.parse(cd.toString("utf8")).challenge; } catch { throw new Error("bad clientDataJSON"); }
    take(challenge, "create", who);
    const v = verifyRegistration({ clientDataJSON: cd, attestationObject: unb64u(r.attestationObject) }, { challenge, origins: ctx.origins, rpId: ctx.rpId });
    const id = b64u(v.credentialId); if (body.id && body.id !== id) throw new Error("credential id mismatch");
    const d = d0 ? { ...d0, credentials: [...d0.credentials] } : { cookieSecret: b64u(crypto.randomBytes(32)), userId: b64u(crypto.randomBytes(16)), credentials: [] };      // a copy: a failed save leaves the cached store as it was
    if (d.credentials.length >= 10) throw new Error("too many passkeys (max 10): remove one first");
    if (d.credentials.some((c) => c.id === id)) throw new Error("that passkey is already registered");
    const name = String((body && body.name) || "").replace(/[^\w .()'-]/g, "").trim().slice(0, 40) || "Passkey " + (d.credentials.length + 1);
    d.credentials.push({ id, name, alg: v.alg, spki: v.spki.toString("base64"), signCount: v.signCount, createdAt: new Date(now()).toISOString() });
    save(d); log("passkey: registered \"" + name + "\" (" + d.credentials.length + " total)"); emit({ type: "passkey_registered", ident: who, name, count: d.credentials.length }); return { name };
  }
  // kind: what the challenge is for. "get" is signing in at /unlock; stepup.js confirmPasskey mints "confirm:<purpose>" (approving one Byx Desktop's link), so an
  // assertion made for one action can never be spent on another, nor on a sign-in.
  function authOptions(who, ctx, kind = "get") {
    const l = list(); if (!l.length) throw new Error("no passkeys registered");
    return { challenge: mint(kind, who), rpId: ctx.rpId, timeout: 120000, userVerification: "required", allowCredentials: l.map((c) => ({ type: "public-key", id: c.id })) };
  }
  function authenticate(who, body, ctx, kind = "get") {
    const d = load(); if (!d) throw new Error("no passkeys registered");
    const r = body && body.response; if (!r || ["clientDataJSON", "authenticatorData", "signature"].some((k) => typeof r[k] !== "string") || typeof body.id !== "string") throw new Error("bad request");
    const cd = unb64u(r.clientDataJSON); let challenge; try { challenge = JSON.parse(cd.toString("utf8")).challenge; } catch { throw new Error("bad clientDataJSON"); }
    take(challenge, kind, who);
    const cred = d.credentials.find((c) => c.id === body.id); if (!cred) throw new Error("unknown passkey");
    const v = verifyAssertion({ clientDataJSON: cd, authenticatorData: unb64u(r.authenticatorData), signature: unb64u(r.signature) }, cred, { challenge, origins: ctx.origins, rpId: ctx.rpId });
    cred.signCount = v.signCount; cred.lastUsed = new Date(now()).toISOString();
    try { save(d); } catch (e) { log("passkey: could not store the new counter: " + e.message); }
    return { name: cred.name };
  }
  function remove(id, who = "") {
    const d0 = load(); if (!d0) throw new Error("no passkeys registered");
    const d = { ...d0, credentials: d0.credentials.filter((c) => c.id !== id) }; if (d.credentials.length === d0.credentials.length) throw new Error("no such passkey");
    if (d.credentials.length) save(d); else fs.unlinkSync(file);       // last one gone: the store goes away, passkey step-up is off
    cache = { at: -1e12, data: undefined }; log("passkey: removed one (" + d.credentials.length + " left)"); emit({ type: "passkey_removed", ident: who, count: d.credentials.length });
  }
  return { enabled, material, list, broken, registrationOptions, register, authOptions, authenticate, remove, _reset: () => { cache.at = -1e12; } };
}

module.exports = { createPasskeys, cborDecode, parseAuthData, coseToKey, verifyRegistration, verifyAssertion };
