// A software passkey for tests: builds the same bytes a real authenticator (Dashlane, Face ID, a security key) sends, with real keys and signatures.
const crypto = require("crypto");
const sha256 = (b) => crypto.createHash("sha256").update(b).digest();
const b64u = (b) => Buffer.from(b).toString("base64url");

// ---- tiny CBOR encoder (just what COSE keys and attestation objects need)
function head(major, n) { if (n < 24) return Buffer.from([(major << 5) | n]); if (n < 256) return Buffer.from([(major << 5) | 24, n]); if (n < 65536) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b; } const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(n, 1); return b; }
function enc(v) {
  if (v === false) return Buffer.from([0xf4]); if (v === true) return Buffer.from([0xf5]); if (v === null) return Buffer.from([0xf6]);
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") { const s = Buffer.from(v); return Buffer.concat([head(3, s.length), s]); }
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(enc)]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [enc(k), enc(x)])]);
  throw new Error("enc: unsupported");
}

class SoftAuth {
  constructor(kind = "es256", opts = {}) {
    this.kind = kind; this.credId = crypto.randomBytes(32); this.count = opts.startCount || 0; this.bumpCount = opts.bumpCount !== false; this.uv = opts.uv !== false; this.up = opts.up !== false;
    if (kind === "es256") ({ publicKey: this.pub, privateKey: this.priv } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" }));
    else if (kind === "eddsa") ({ publicKey: this.pub, privateKey: this.priv } = crypto.generateKeyPairSync("ed25519"));
    else if (kind === "rs256") ({ publicKey: this.pub, privateKey: this.priv } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }));
    else throw new Error("kind");
  }
  get id() { return b64u(this.credId); }
  cose() {
    const j = this.pub.export({ format: "jwk" }), d = (s) => Buffer.from(s, "base64url");
    if (this.kind === "es256") return enc(new Map([[1, 2], [3, -7], [-1, 1], [-2, d(j.x)], [-3, d(j.y)]]));
    if (this.kind === "eddsa") return enc(new Map([[1, 1], [3, -8], [-1, 6], [-2, d(j.x)]]));
    return enc(new Map([[1, 3], [3, -257], [-1, d(j.n)], [-2, d(j.e)]]));
  }
  flags(extra = 0) { return (this.up ? 1 : 0) | (this.uv ? 4 : 0) | extra; }
  authData(rpId, withCred) {
    const head37 = Buffer.concat([sha256(Buffer.from(rpId)), Buffer.from([this.flags(withCred ? 0x40 : 0)]), Buffer.alloc(4)]);
    head37.writeUInt32BE(this.count, 33);
    if (!withCred) return head37;
    const len = Buffer.alloc(2); len.writeUInt16BE(this.credId.length);
    return Buffer.concat([head37, Buffer.alloc(16), len, this.credId, this.cose()]);
  }
  // options = what the server sent (challenge is a base64url string). Returns the JSON the browser would POST back.
  create(options, origin, tweak = {}) {
    const clientData = Buffer.from(JSON.stringify({ type: tweak.type || "webauthn.create", challenge: tweak.challenge || options.challenge, origin: tweak.origin || origin, crossOrigin: false }));
    const att = enc(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", this.authData(tweak.rpId || options.rp.id, true)]]));
    return { id: this.id, response: { clientDataJSON: b64u(clientData), attestationObject: b64u(att) } };
  }
  get(options, origin, tweak = {}) {
    if (this.bumpCount) this.count += 1;
    const clientData = Buffer.from(JSON.stringify({ type: tweak.type || "webauthn.get", challenge: tweak.challenge || options.challenge, origin: tweak.origin || origin, crossOrigin: false }));
    const ad = this.authData(tweak.rpId || options.rpId, false);
    const data = Buffer.concat([ad, sha256(clientData)]);
    let sig = this.kind === "eddsa" ? crypto.sign(null, data, this.priv) : crypto.sign("sha256", data, this.priv);
    if (tweak.badSig) { sig = Buffer.from(sig); sig[sig.length - 1] ^= 1; }
    return { id: this.id, response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(ad), signature: b64u(sig) } };
  }
}
module.exports = { SoftAuth, enc };
