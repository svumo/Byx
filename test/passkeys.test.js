const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto");
const { createPasskeys, cborDecode } = require("../server/passkeys");
const { SoftAuth, enc } = require("./softauth");

const CTX = { rpId: "box.example.ts.net", origins: ["https://box.example.ts.net:8443"] }, ORIGIN = CTX.origins[0], WHO = "me@example.com|100.1.1.1";
function mk() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pk-")); const file = path.join(dir, "pk.json"); let t = 1e12; const clock = { adv: (ms) => (t += ms) }; return { file, clock, pk: createPasskeys({ file, now: () => t }) }; }
const reg = (m, a, who = WHO, tweak) => { const o = m.pk.registrationOptions(who, CTX); return m.pk.register(who, a.create(o, ORIGIN, tweak && { ...tweak, challenge: tweak.challenge === "SAME" ? o.challenge : tweak.challenge }), CTX); };
const login = (m, a, who = WHO, tweak) => { const o = m.pk.authOptions(who, CTX); return m.pk.authenticate(who, a.get(o, ORIGIN, tweak), CTX); };

for (const kind of ["es256", "eddsa", "rs256"]) {
  test("register + sign in works for " + kind, () => {
    const m = mk(), a = new SoftAuth(kind);
    assert.equal(m.pk.enabled(), false); assert.equal(m.pk.material(), "");
    const r = reg(m, a); assert.match(r.name, /^Passkey 1$/);
    assert.equal(m.pk.enabled(), true); assert.equal(m.pk.list().length, 1); assert.equal(m.pk.list()[0].id, a.id);
    assert.equal(login(m, a).name, "Passkey 1");
    assert.equal(login(m, a).name, "Passkey 1", "second sign in (counter goes up)");
    assert.ok(m.pk.list()[0].lastUsed);
  });
}

test("registration options never repeat a challenge and exclude existing passkeys", () => {
  const m = mk(), a = new SoftAuth(); reg(m, a);
  const o1 = m.pk.registrationOptions(WHO, CTX), o2 = m.pk.registrationOptions(WHO, CTX);
  assert.notEqual(o1.challenge, o2.challenge); assert.equal(o1.excludeCredentials[0].id, a.id);
  assert.equal(o1.authenticatorSelection.userVerification, "required"); assert.equal(o1.attestation, "none"); assert.equal(o1.rp.id, CTX.rpId);
});

test("challenge is single-use, bound to who asked, and expires", () => {
  const m = mk(), a = new SoftAuth(); reg(m, a);
  const o = m.pk.authOptions(WHO, CTX), resp = a.get(o, ORIGIN);
  assert.doesNotThrow(() => m.pk.authenticate(WHO, resp, CTX));
  assert.throws(() => m.pk.authenticate(WHO, resp, CTX), /challenge/, "replay of the same response");
  const o2 = m.pk.authOptions(WHO, CTX);
  assert.throws(() => m.pk.authenticate("evil@example.com|100.9.9.9", a.get(o2, ORIGIN), CTX), /challenge/, "issued to someone else");
  const o3 = m.pk.authOptions(WHO, CTX); m.clock.adv(121000);
  assert.throws(() => m.pk.authenticate(WHO, a.get(o3, ORIGIN), CTX), /challenge/, "expired");
});

test("refuses: wrong origin, wrong rpId, wrong ceremony type, no user verification, no presence, tampered signature, unknown credential", () => {
  const m = mk(), a = new SoftAuth(); reg(m, a);
  const tryGet = (auth, tweak, who = WHO) => { const o = m.pk.authOptions(who, CTX); return m.pk.authenticate(who, auth.get(o, ORIGIN, tweak), CTX); };
  assert.throws(() => tryGet(a, { origin: "https://evil.example" }), /origin/);
  assert.throws(() => tryGet(a, { origin: "http://box.example.ts.net:8443" }), /origin/, "plain http origin");
  assert.throws(() => tryGet(a, { rpId: "evil.example" }), /rpId/);
  assert.throws(() => tryGet(a, { type: "webauthn.create" }), /ceremony/);
  assert.throws(() => tryGet(a, { challenge: "AAAA" }), /challenge/);
  assert.throws(() => tryGet(a, { badSig: true }), /signature/);
  const noUv = new SoftAuth(); noUv.credId = a.credId; noUv.pub = a.pub; noUv.priv = a.priv; noUv.uv = false;
  assert.throws(() => tryGet(noUv), /verification/, "needs biometric / PIN / master password");
  const noUp = new SoftAuth(); noUp.credId = a.credId; noUp.pub = a.pub; noUp.priv = a.priv; noUp.up = false;
  assert.throws(() => tryGet(noUp), /presence/);
  assert.throws(() => tryGet(new SoftAuth()), /unknown passkey/);
  assert.doesNotThrow(() => tryGet(a), "and the real one still works after all those failures");
});

test("a signature made with a DIFFERENT key but the right credential id is refused", () => {
  const m = mk(), a = new SoftAuth(); reg(m, a);
  const forger = new SoftAuth(); forger.credId = a.credId;
  const o = m.pk.authOptions(WHO, CTX);
  assert.throws(() => m.pk.authenticate(WHO, forger.get(o, ORIGIN), CTX), /signature/);
});

test("registration refuses bad inputs and a response for another ceremony", () => {
  const m = mk(), a = new SoftAuth();
  assert.throws(() => reg(m, a, WHO, { origin: "https://evil.example" }), /origin/);
  assert.throws(() => reg(m, a, WHO, { rpId: "evil.example" }), /rpId/);
  assert.throws(() => reg(m, a, WHO, { type: "webauthn.get" }), /ceremony/);
  assert.throws(() => reg(m, a, WHO, { challenge: "AAAA" }), /challenge/);
  const noUv = new SoftAuth("es256", { uv: false }); assert.throws(() => reg(m, noUv), /verification/);
  assert.equal(m.pk.enabled(), false, "nothing was stored by any failed attempt");
  reg(m, a); assert.throws(() => reg(m, a), /already registered/);
  assert.throws(() => m.pk.register(WHO, { response: {} }, CTX), /bad request/);
  assert.throws(() => m.pk.register(WHO, null, CTX), /bad request/);
});

test("sign counter: synced passkeys that stay at 0 are fine; a counter that goes backwards is refused", () => {
  const m = mk(), synced = new SoftAuth("es256", { bumpCount: false }); reg(m, synced);
  login(m, synced); login(m, synced);
  const m2 = mk(), hw = new SoftAuth(); reg(m2, hw); login(m2, hw); login(m2, hw);
  hw.count = 0; assert.throws(() => login(m2, hw), /counter/);
});

test("names are cleaned, at most 10 passkeys, remove works and the last removal switches passkeys off", () => {
  const m = mk(); const A = [];
  for (let i = 0; i < 10; i++) { const a = new SoftAuth(); A.push(a); const o = m.pk.registrationOptions(WHO, CTX); m.pk.register(WHO, { ...a.create(o, ORIGIN), name: i === 0 ? "<b>Dash\u0000lane</b>" : "" }, CTX); }
  assert.equal(m.pk.list()[0].name, "bDashlaneb", "markup and control characters stripped");
  assert.throws(() => reg(m, new SoftAuth()), /too many/);
  const mat = m.pk.material(); m.pk.remove(A[0].id); assert.notEqual(m.pk.material(), mat, "cookies die when the set of passkeys changes");
  assert.throws(() => m.pk.remove("nope"), /no such/);
  for (const a of A.slice(1)) m.pk.remove(a.id);
  assert.equal(m.pk.enabled(), false); assert.equal(fs.existsSync(m.file), false);
});

test("material (cookie key) is stable until the passkey set changes and is unguessable", () => {
  const m = mk(), a = new SoftAuth(); reg(m, a);
  const x = m.pk.material(); assert.equal(m.pk.material(), x); assert.ok(x.length > 60);
  const m2 = mk(); reg(m2, new SoftAuth()); assert.notEqual(m2.pk.material().split("|")[0], x.split("|")[0]);
});

test("a corrupt passkey file FAILS CLOSED: counts as enabled, nothing can sign in, cookie key unknowable", () => {
  const m = mk(), a = new SoftAuth(); reg(m, a);
  fs.writeFileSync(m.file, "{not json"); m.pk._reset();
  assert.equal(m.pk.enabled(), true); assert.equal(m.pk.broken(), true);
  assert.throws(() => m.pk.authOptions(WHO, CTX), /no passkeys/);
  assert.throws(() => m.pk.registrationOptions(WHO, CTX), /unreadable/);
  const k1 = m.pk.material(); assert.equal(m.pk.material(), k1); assert.ok(k1.length >= 64);
  assert.notEqual(createPasskeys({ file: m.file }).material(), k1, "different per process, never a constant");
});

test("CBOR decoder: round-trips what we need and rejects junk without hanging", () => {
  const v = new Map([[1, 2], [-1, Buffer.from("ab")], ["k", [1, -5, 300, 70000, "é", false, null]]]);
  const [d] = cborDecode(enc(v)); assert.equal(d.get(1), 2); assert.deepEqual(d.get(-1), Buffer.from("ab")); assert.deepEqual(d.get("k"), [1, -5, 300, 70000, "é", false, null]);
  for (const bad of [Buffer.alloc(0), Buffer.from([0x5f]), Buffer.from([0x58, 0xff, 1]), Buffer.from([0x9b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), Buffer.from([0xf9, 0, 0]), Buffer.from([0x82, 1])]) assert.throws(() => cborDecode(bad));
  let deep = Buffer.alloc(0); for (let i = 0; i < 50; i++) deep = Buffer.concat([Buffer.from([0x81]), deep]); assert.throws(() => cborDecode(Buffer.concat([deep, Buffer.from([1])])), /deep/);
  for (let i = 0; i < 3000; i++) { try { cborDecode(crypto.randomBytes(1 + (i % 40))); } catch (e) { assert.ok(e instanceof Error); } }
});

test("malformed attestation / authenticator data is rejected cleanly", () => {
  const m = mk(), a = new SoftAuth(); const o = m.pk.registrationOptions(WHO, CTX); const good = a.create(o, ORIGIN);
  const cut = Buffer.from(good.response.attestationObject, "base64url").subarray(0, 40).toString("base64url");
  assert.throws(() => m.pk.register(WHO, { ...good, response: { ...good.response, attestationObject: cut } }, CTX));
  const o2 = m.pk.registrationOptions(WHO, CTX); const g2 = a.create(o2, ORIGIN);
  assert.throws(() => m.pk.register(WHO, { ...g2, response: { ...g2.response, clientDataJSON: Buffer.from("nope").toString("base64url") } }, CTX), /clientDataJSON/);
});

test("a store that cannot be written changes nothing: no passkey appears or disappears in memory", () => {
  const m = mk(), a = new SoftAuth(), b = new SoftAuth("eddsa"); reg(m, a); reg(m, b);
  assert.equal(m.pk.list().length, 2);                                    // read once, so the store is cached
  fs.rmSync(m.file); fs.mkdirSync(m.file);                                // writing over a folder fails on every system
  assert.throws(() => reg(m, new SoftAuth()));
  assert.equal(m.pk.list().length, 2, "the passkey that was not saved is not listed");
  assert.throws(() => m.pk.remove(a.id));
  assert.equal(m.pk.list().length, 2, "the removal that was not saved did not happen");
});
