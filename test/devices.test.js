// Paired devices (devices.js), in process: pairing requests, approval, the device cap, the challenge-response, access tokens, revoke, the 30-day re-confirm,
// BYX_DEVICES auto-add, socket tickets and the panic switch. The clock is injected; the Desktop half (key pair, signing) is the small client in helpers/device-client.js.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { createPairing, proofText, shortCode, publicKeyOf, PENDING_MS, TOKEN_MS, RECONFIRM_MS, CHALLENGE_MS, TICKET_MS } = require("../devices");
const P = require("../src/protocol.ts");
const { newDevice } = require("./helpers/device-client");

const T0 = Date.UTC(2026, 10, 27, 12, 0, 0);
const ME = { login: "me@example.com", device: "laptop" };
function rig(t, o = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-dev-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { now: T0 }, events = [], file = path.join(dir, "devices.json");
  const make = () => createPairing({ file, deviceList: o.deviceList || [], now: () => clock.now, onEvent: (e) => events.push(e), log: () => {} });
  return { dir, file, clock, events, make, p: make() };
}
// Pairs one device end to end: start, approve. -> { dev, deviceId }
function pair(r, { name = "Laptop", os = "windows", who = ME } = {}) {
  const dev = newDevice(); r.clock.now += 2 * 60 * 1000;      // two minutes apart, under the ten-a-ten-minutes limit on pairing requests
  const s = r.p.start({ name, os, publicKey: dev.publicKey }, who); assert.equal(s.ok, true, JSON.stringify(s));
  const a = r.p.approve(s.requestId, "me@example.com"); assert.equal(a.ok, true, JSON.stringify(a));
  return { dev, deviceId: a.device.id, requestId: s.requestId };
}
const tokenFor = (r, dev, deviceId, who = ME, purpose = "token") => { const c = r.p.challenge(deviceId, who); return r.p.prove({ deviceId, challenge: c.challenge, signature: dev.sign(purpose, deviceId, c.challenge), purpose }, who); };

test("the proof text is the protocol's, and codes are short, unambiguous and random", () => {
  assert.equal(proofText("token", "abcdefgh", "xyz"), P.deviceProof("token", "abcdefgh", "xyz"));
  const seen = new Set(); for (let i = 0; i < 200; i++) { const c = shortCode(); assert.match(c, /^[2-9A-HJKMNP-Z]{3}-[2-9A-HJKMNP-Z]{3}$/); seen.add(c); }
  assert.ok(seen.size > 195, "codes do not repeat");
  assert.equal(publicKeyOf("x"), null); assert.equal(publicKeyOf(Buffer.alloc(31).toString("base64url")), null); assert.ok(publicKeyOf(newDevice().publicKey));
});

test("a pairing request: checked fields, a code, pending for 10 minutes, then expired; status only for the same login and machine", (t) => {
  const r = rig(t), dev = newDevice();
  for (const bad of [{}, { name: "", os: "windows", publicKey: dev.publicKey }, { name: "L", os: "beos", publicKey: dev.publicKey }, { name: "L", os: "linux", publicKey: "short" }]) assert.equal(r.p.start(bad, ME).code, "bad_request", JSON.stringify(bad));
  assert.equal(r.p.start({ name: "L", os: "linux", publicKey: dev.publicKey }, { login: "me@example.com", device: "unknown" }).code, "bad_request", "a machine with no tailnet name cannot pair");
  const s = r.p.start({ name: "  Laptop\u0007\n  one ", os: "windows", publicKey: dev.publicKey }, ME);
  assert.equal(s.ok, true); assert.match(s.code, /^...-...$/); assert.equal(s.expiresAt, T0 + PENDING_MS);
  assert.deepEqual(r.p.pending().map((x) => [x.name, x.osName, x.code, x.tailnetDevice]), [["Laptop one", "Windows", s.code, "laptop"]], "the name is cleaned to one line");
  assert.equal(JSON.stringify(r.p.pending()).includes(dev.publicKey), false, "no key in what the page gets");
  assert.equal(r.p.status(s.requestId, ME).state, "pending");
  assert.equal(r.p.status(s.requestId, { login: "me@example.com", device: "phone" }).ok, false, "another machine cannot read it");
  r.clock.now += PENDING_MS;
  assert.equal(r.p.status(s.requestId, ME).state, "expired"); assert.equal(r.p.pending().length, 0);
  assert.equal(r.p.approve(s.requestId).code, "not_found", "an expired request cannot be approved");
  assert.ok(r.events.some((e) => e.action === "requested") && r.events.some((e) => e.action === "expired"));
});

test("approve stores the device owner-only with its public key only; deny; the same key twice; at most 10 devices", (t) => {
  const r = rig(t);
  const { deviceId, requestId, dev } = pair(r);
  assert.deepEqual(r.p.status(requestId, ME), { ok: true, state: "approved", deviceId, expiresAt: r.clock.now + PENDING_MS });
  const j = JSON.parse(fs.readFileSync(r.file, "utf8"));
  assert.equal(j.devices.length, 1); assert.equal(j.devices[0].publicKey, dev.publicKey); assert.equal(j.devices[0].tailnetDevice, "laptop");
  assert.ok(!/token|secret|private/i.test(fs.readFileSync(r.file, "utf8")), "nothing secret in the file");
  if (process.platform !== "win32") assert.equal(fs.statSync(r.file).mode & 0o077, 0, "owner-only");
  assert.equal(r.p.start({ name: "Again", os: "windows", publicKey: dev.publicKey }, ME).code, "already_paired");
  const d2 = newDevice(), s2 = r.p.start({ name: "Other", os: "linux", publicKey: d2.publicKey }, ME);
  assert.equal(r.p.deny(s2.requestId).ok, true); assert.equal(r.p.status(s2.requestId, ME).state, "denied"); assert.equal(r.p.approve(s2.requestId).code, "not_found");
  for (let i = 0; i < 9; i++) pair(r, { name: "D" + i, os: "linux", who: { login: "me@example.com", device: "m" + i } });
  assert.equal(r.p.list().length, 10);
  const last = r.p.start({ name: "Eleventh", os: "macos", publicKey: newDevice().publicKey }, ME); assert.equal(last.code, "device_limit");
  // a request made under the cap cannot be approved over it
  const r2 = rig(t); for (let i = 0; i < 9; i++) pair(r2, { name: "D" + i, who: { login: "me@example.com", device: "m" + i } });
  const a = r2.p.start({ name: "A", os: "linux", publicKey: newDevice().publicKey }, ME), b = r2.p.start({ name: "B", os: "linux", publicKey: newDevice().publicKey }, ME);
  assert.equal(r2.p.approve(a.requestId).ok, true); assert.equal(r2.p.approve(b.requestId).code, "device_limit");
  // the store survives a restart
  const again = r.make(); assert.equal(again.list().length, 10); assert.ok(again.get(deviceId));
});

test("pairing requests are capped and rate-limited per login", (t) => {
  const r = rig(t);
  const ids = []; for (let i = 0; i < 6; i++) ids.push(r.p.start({ name: "D" + i, os: "linux", publicKey: newDevice().publicKey }, ME));
  assert.equal(r.p.pending().length, 5, "at most five waiting: the oldest goes");
  assert.equal(r.p.status(ids[0].requestId, ME).state, "expired");
  for (let i = 0; i < 4; i++) r.p.start({ name: "E" + i, os: "linux", publicKey: newDevice().publicKey }, ME);
  assert.equal(r.p.start({ name: "F", os: "linux", publicKey: newDevice().publicKey }, ME).code, "rate_limited", "ten in ten minutes");
  r.clock.now += 10 * 60 * 1000 + 1;
  assert.equal(r.p.start({ name: "G", os: "linux", publicKey: newDevice().publicKey }, ME).ok, true);
});

test("challenge-response: a good signature gets a 15-minute token; a bad, replayed, expired, wrong-purpose or wrong-machine proof does not", (t) => {
  const r = rig(t), { dev, deviceId } = pair(r);
  const pr = tokenFor(r, dev, deviceId); assert.equal(pr.ok, true);
  const at = r.clock.now, tk = r.p.issue(deviceId); assert.equal(tk.expiresAt, at + TOKEN_MS); assert.equal(tk.reconfirmBy, at + RECONFIRM_MS);
  assert.equal(r.p.verifyToken(tk.token, ME).ok, true);
  // a replayed challenge
  const c = r.p.challenge(deviceId, ME), sig = dev.sign("token", deviceId, c.challenge);
  assert.equal(r.p.prove({ deviceId, challenge: c.challenge, signature: sig }, ME).ok, true);
  assert.equal(r.p.prove({ deviceId, challenge: c.challenge, signature: sig }, ME).code, "bad_proof", "a challenge works once");
  // another key
  const c2 = r.p.challenge(deviceId, ME); assert.equal(r.p.prove({ deviceId, challenge: c2.challenge, signature: newDevice().sign("token", deviceId, c2.challenge) }, ME).code, "bad_proof");
  // signed for the other purpose
  const c3 = r.p.challenge(deviceId, ME); assert.equal(r.p.prove({ deviceId, challenge: c3.challenge, signature: dev.sign("reconfirm", deviceId, c3.challenge), purpose: "token" }, ME).code, "bad_proof");
  // expired
  const c4 = r.p.challenge(deviceId, ME); r.clock.now += CHALLENGE_MS; assert.equal(r.p.prove({ deviceId, challenge: c4.challenge, signature: dev.sign("token", deviceId, c4.challenge) }, ME).code, "bad_proof");
  // another tailnet machine (a copied key, or a relay)
  const OTHER = { login: "me@example.com", device: "desk" };
  const c5 = r.p.challenge(deviceId, OTHER); assert.equal(r.p.prove({ deviceId, challenge: c5.challenge, signature: dev.sign("token", deviceId, c5.challenge) }, OTHER).code, "wrong_machine");
  assert.equal(r.p.verifyToken(tk.token, OTHER).code, "wrong_machine", "a token is bound to the machine too");
  // an unknown device
  const c6 = r.p.challenge("nosuchdevice", ME); assert.equal(r.p.prove({ deviceId: "nosuchdevice", challenge: c6.challenge, signature: "x" }, ME).code, "device_removed");
  // tampered and expired tokens
  assert.equal(r.p.verifyToken(tk.token.slice(0, -2) + "AA", ME).code, "token_expired");
  assert.equal(r.p.verifyToken("garbage", ME).code, "token_expired");
  r.clock.now = at + TOKEN_MS; assert.equal(r.p.verifyToken(tk.token, ME).code, "token_expired");
  assert.ok(r.events.filter((e) => e.action === "refused").length >= 5, "refusals are audited");
});

test("too many bad proofs from one machine: refused for a while", (t) => {
  const r = rig(t), { dev, deviceId } = pair(r);
  for (let i = 0; i < 10; i++) { const c = r.p.challenge(deviceId, ME); r.p.prove({ deviceId, challenge: c.challenge, signature: "AAAA" }, ME); }
  assert.equal(r.p.challenge(deviceId, ME).code, "rate_limited");
  r.clock.now += 10 * 60 * 1000 + 1;
  assert.equal(tokenFor(r, dev, deviceId).ok, true);
});

test("revoke is immediate: the token, the proof and the socket tickets stop at once, listeners are told, and a restart does not bring it back", (t) => {
  const r = rig(t), { dev, deviceId } = pair(r), tk = r.p.issue(deviceId), ticket = r.p.issueTicket(deviceId);
  const told = []; r.p.onRevoke((id) => told.push(id));
  assert.equal(r.p.revoke(deviceId, "me@example.com").ok, true);
  assert.deepEqual(told.map((d) => [d.id, d.tailnetDevice]), [[deviceId, "laptop"]], "listeners get the device (its machine, for the sockets to close)");
  assert.equal(r.p.verifyToken(tk.token, ME).code, "device_removed", "the very next request is refused");
  assert.equal(r.p.redeemTicket(ticket.ticket), null);
  assert.equal(tokenFor(r, dev, deviceId).code, "device_removed");
  assert.equal(r.make().list().length, 0);
  assert.equal(r.p.revoke(deviceId).code, "not_found");
});

test("the 30-day re-confirm: tokens stop after 30 days until confirmed() (a fresh code, checked by the caller)", (t) => {
  const r = rig(t), { dev, deviceId } = pair(r), at = r.clock.now, tk = r.p.issue(deviceId);
  r.clock.now = at + RECONFIRM_MS - 1; assert.equal(r.p.verifyToken(r.p.issue(deviceId).token, ME).ok, true, "a day before: fine");
  r.clock.now = at + RECONFIRM_MS;
  const fresh = r.p.issue(deviceId);
  assert.equal(r.p.verifyToken(fresh.token, ME).code, "reconfirm_required", "even a new token is refused once the 30 days are up");
  assert.equal(tokenFor(r, dev, deviceId, ME, "reconfirm").ok, true, "the proof itself still works (the re-confirm needs it)");
  assert.equal(r.p.confirmed(deviceId), true);
  assert.equal(r.p.verifyToken(r.p.issue(deviceId).token, ME).ok, true);
  assert.equal(r.make().get(deviceId).confirmedAt, at + RECONFIRM_MS, "saved");
  void tk;
});

test("BYX_DEVICES: pairing adds the tailnet name only when the list is in use and the machine is not in it; revoke takes it out", (t) => {
  const open = rig(t); pair(open); assert.deepEqual(open.p.tailnetNames(), [], "an empty list means any device: nothing is added");
  const listed = rig(t, { deviceList: ["laptop", "phone"] }); pair(listed); assert.deepEqual(listed.p.tailnetNames(), [], "already listed");
  const r = rig(t, { deviceList: ["phone"] }), { deviceId } = pair(r);
  assert.deepEqual(r.p.tailnetNames(), ["laptop"]); assert.equal(r.p.list()[0].autoAdded, true);
  assert.ok(r.events.some((e) => e.action === "approved" && e.autoAdded));
  r.p.revoke(deviceId); assert.deepEqual(r.p.tailnetNames(), []);
});

test("socket tickets work once, for 30 seconds", (t) => {
  const r = rig(t), { deviceId } = pair(r);
  const a = r.p.issueTicket(deviceId); assert.equal(a.expiresInMs, TICKET_MS);
  assert.equal(r.p.redeemTicket(a.ticket).id, deviceId); assert.equal(r.p.redeemTicket(a.ticket), null, "once");
  const b = r.p.issueTicket(deviceId); r.clock.now += TICKET_MS; assert.equal(r.p.redeemTicket(b.ticket), null, "30 seconds");
  assert.equal(r.p.redeemTicket(undefined), null);
});

test("the panic switch: every token dies, waiting requests expire and every device must re-confirm", (t) => {
  const r = rig(t), { dev, deviceId } = pair(r), tk = r.p.issue(deviceId);
  const waiting = r.p.start({ name: "Waiting", os: "linux", publicKey: newDevice().publicKey }, ME);
  assert.deepEqual(r.p.panic(), { devices: 1, saved: true });
  assert.equal(r.p.isPending(waiting.requestId), false); assert.equal(r.p.approve(waiting.requestId).code, "not_found", "a request from before the panic cannot be approved after it");
  assert.equal(r.p.verifyToken(tk.token, ME).code, "token_expired");
  assert.equal(r.p.verifyToken(r.p.issue(deviceId).token, ME).code, "reconfirm_required");
  assert.equal(tokenFor(r, dev, deviceId, ME, "reconfirm").ok, true);
});

test("an unreadable device file fails closed: nothing pairs and nothing is overwritten", (t) => {
  const r = rig(t); fs.writeFileSync(r.file, "{not json");
  const p = r.make(); assert.equal(p.broken(), true);
  assert.equal(p.start({ name: "L", os: "linux", publicKey: newDevice().publicKey }, ME).code, "broken");
  assert.equal(fs.readFileSync(r.file, "utf8"), "{not json");
});

test("an unreadable device file: a device that was paired is told broken, never device_removed (its shell deletes its key on that answer)", (t) => {
  const r = rig(t), { dev, deviceId } = pair(r);
  const tk = r.p.issue(deviceId).token;
  fs.writeFileSync(r.file, "{not json");
  const p = r.make(); assert.equal(p.broken(), true);
  const c = p.challenge(deviceId, ME); assert.equal(c.code, "broken"); assert.equal(c.challenge, undefined);
  assert.equal(p.prove({ deviceId, challenge: "x".repeat(43), signature: dev.sign("token", deviceId, "x".repeat(43)) }, ME).code, "broken");
  assert.equal(p.removed(deviceId, ME).code, "broken");
  assert.notEqual(p.verifyToken(tk, ME).code, "device_removed", "a token from before: not ours any more (a restart), never device_removed");
  assert.ok(!r.events.some((e) => e.why === "device_removed"));
});

test("removed(): device_removed only about a device id this Server does not have; counted as a failed proof", (t) => {
  const r = rig(t), { deviceId } = pair(r);
  assert.equal(r.p.removed(deviceId, ME), null, "a known device: the caller refuses it as the gate would");
  assert.equal(r.p.removed("devNotHere01", ME).code, "device_removed");
  for (let i = 0; i < 12; i++) r.p.removed("devNotHere01", ME);
  assert.equal(r.p.removed("devNotHere01", ME).code, "rate_limited", "probing ids from one machine runs into the failed-proof limit");
});

test("pair/start: an already-paired key is told its device id only from the login and machine it paired from", (t) => {
  const r = rig(t), { dev, deviceId } = pair(r);
  const same = r.p.start({ name: "Laptop", os: "windows", publicKey: dev.publicKey }, ME);
  assert.equal(same.code, "already_paired"); assert.equal(same.deviceId, deviceId);
  const other = r.p.start({ name: "Laptop", os: "windows", publicKey: dev.publicKey }, { login: "me@example.com", device: "desktop2" });
  assert.equal(other.code, "already_paired"); assert.equal(other.deviceId, undefined);
});
