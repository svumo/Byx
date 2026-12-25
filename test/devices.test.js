// Paired devices (devices.js), in process: pairing requests, approval, the device cap, the challenge-response, access tokens, revoke, the 30-day re-confirm,
// BYX_DEVICES auto-add, socket tickets and the panic switch. The clock is injected; the Desktop half (key pair, signing) is the small client in helpers/device-client.js.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { createPairing, windowLimit, shortCode, publicKeyOf, PENDING_MS, TOKEN_MS, RECONFIRM_MS, CHALLENGE_MS, TICKET_MS } = require("../server/devices");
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

test("codes are short, unambiguous and random", () => {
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

test("pairing requests: per caller (login and machine) 5 in ten minutes and 2 waiting at once; 10 per login; 5 waiting in all", (t) => {
  const r = rig(t), ask = (who, name = "D") => r.p.start({ name, os: "linux", publicKey: newDevice().publicKey }, who);
  const at = (device) => ({ login: "me@example.com", device });
  const mine = []; for (let i = 0; i < 5; i++) mine.push(ask(ME, "D" + i));
  assert.ok(mine.every((s) => s.ok), "five from one machine");
  assert.deepEqual(mine.map((s) => r.p.status(s.requestId, ME).state), ["expired", "expired", "expired", "pending", "pending"], "two waiting per machine: its own oldest goes");
  const sixth = ask(ME, "D5"); assert.equal(sixth.code, "rate_limited", "five in ten minutes per machine"); assert.equal(sixth.retryMs, 10 * 60 * 1000, "when the oldest leaves the window");
  assert.ok(r.events.some((e) => e.action === "refused" && e.why === "rate_limited" && e.who === "me@example.com via laptop"), "audited");
  // another machine of the same login is not held up by this one, and does not push its requests out
  const other = ask(at("desk")); assert.equal(other.ok, true);
  assert.equal(r.p.status(mine[4].requestId, ME).state, "pending");
  // five waiting in all: the oldest goes
  for (const m of ["m1", "m2", "m3"]) assert.equal(ask(at(m)).ok, true, m);
  assert.equal(r.p.pending().length, 5); assert.equal(r.p.status(mine[3].requestId, ME).state, "expired");
  // ten per login in ten minutes, whatever the machine (the refused sixth did not count)
  assert.equal(ask(at("m4")).ok, true);
  const over = ask(at("m5")); assert.equal(over.code, "rate_limited", "ten per login"); assert.ok(over.retryMs > 0 && over.retryMs <= 10 * 60 * 1000);
  r.clock.now += 10 * 60 * 1000 + 1;
  assert.equal(ask(ME, "G").ok, true); assert.equal(ask(at("m5")).ok, true);
  // a request refused anyway (already paired) uses no slot of the machine's five
  const q = rig(t), { dev } = pair(q);
  for (let i = 0; i < 8; i++) assert.equal(q.p.start({ name: "Again", os: "linux", publicKey: dev.publicKey }, ME).code, "already_paired");
  for (let i = 0; i < 4; i++) assert.equal(q.p.start({ name: "N" + i, os: "linux", publicKey: newDevice().publicKey }, ME).ok, true, "new " + i);
});

test("challenges: ten a minute per machine, then rate_limited with retryMs; another machine is not affected; a refresh every 15 minutes never meets it", (t) => {
  const r = rig(t), { dev, deviceId } = pair(r), OTHER = { login: "me@example.com", device: "desk" };
  for (let i = 0; i < 10; i++) assert.equal(r.p.challenge(deviceId, ME).ok, true, "challenge " + i);
  const no = r.p.challenge(deviceId, ME); assert.equal(no.code, "rate_limited"); assert.equal(no.retryMs, CHALLENGE_MS); assert.equal(no.challenge, undefined);
  assert.ok(r.events.some((e) => e.action === "refused" && e.why === "challenge_limit"), "audited under its own reason");
  assert.equal(r.p.challenge("nosuchdevice", OTHER).ok, true, "another machine has its own count");
  r.clock.now += 30 * 1000; assert.equal(r.p.challenge(deviceId, ME).retryMs, 30 * 1000, "the refused ones do not count");
  r.clock.now += 30 * 1000; assert.equal(tokenFor(r, dev, deviceId).ok, true, "a minute later");
  // real use: a token every 15 minutes for a day, each with a retry, plus the re-confirm proof
  const real = rig(t), p = pair(real);
  for (let i = 0; i < 96; i++) { real.clock.now += 15 * 60 * 1000; assert.equal(real.p.challenge(p.deviceId, ME).ok, true); assert.equal(tokenFor(real, p.dev, p.deviceId).ok, true, "refresh " + i); }
  assert.equal(tokenFor(real, p.dev, p.deviceId, ME, "reconfirm").ok, true);
  assert.equal(real.events.some((e) => e.why === "rate_limited" || e.why === "challenge_limit"), false);
});

test("the window limit: with too many keys, those with nothing left in the window are forgotten before a held-back one", () => {
  let t = T0; const w = windowLimit(1, 60000, () => t, 3);
  assert.equal(w.hit("a"), 0); t += 1000; assert.equal(w.hit("b"), 0); assert.equal(w.hit("c"), 0);
  t += 49000; assert.equal(w.hit("x"), 0); assert.equal(w.hit("x"), 60000, "x is held back");
  t += 11000; assert.equal(w.hit("d"), 0, "a has left its window");
  assert.equal(w.hit("x"), 49000, "x is still held back: a went, not x");
  t += 49000; assert.equal(w.hit("x"), 0, "and let through once its minute is over");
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
  // asked for another device: both ids are paired from this machine, and the signature is the right one for the id it is used with
  const two = pair(r, { name: "Second" }), c7 = r.p.challenge(two.deviceId, ME);
  assert.equal(r.p.prove({ deviceId, challenge: c7.challenge, signature: dev.sign("token", deviceId, c7.challenge) }, ME).code, "bad_proof", "a challenge is for the device id it was asked with");
  assert.equal(r.p.prove({ deviceId: two.deviceId, challenge: c7.challenge, signature: two.dev.sign("token", two.deviceId, c7.challenge) }, ME).code, "bad_proof", "and is spent");
  assert.equal(tokenFor(r, two.dev, two.deviceId).ok, true, "the other device itself is fine");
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
  const no = r.p.challenge(deviceId, ME); assert.equal(no.code, "rate_limited"); assert.equal(no.retryMs, 10 * 60 * 1000);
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
  assert.deepEqual(r.p.confirmed(deviceId), { ok: true });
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

test("autoAdded is worked out live from BYX_DEVICES: a device paired while the list was empty keeps working when a list is set later", (t) => {
  const r = rig(t), { deviceId } = pair(r);
  assert.equal(r.p.list()[0].autoAdded, false, "no list: any device, nothing added");
  assert.equal(JSON.parse(fs.readFileSync(r.file, "utf8")).devices[0].autoAdded, undefined, "never stored");
  const later = createPairing({ file: r.file, deviceList: ["phone"], now: () => r.clock.now, log: () => {} });
  assert.deepEqual(later.tailnetNames(), ["laptop"], "the next start with a list that leaves its machine out: its device routes still take it");
  assert.equal(later.get(deviceId).autoAdded, true, "and the Security page says so");
  const listed = createPairing({ file: r.file, deviceList: ["laptop"], now: () => r.clock.now, log: () => {} });
  assert.deepEqual(listed.tailnetNames(), [], "listed by name: nothing extra");
});

test("an unreadable devices.json: every device request is refused 'broken', never 'device_removed' (a Desktop deletes its key on that)", (t) => {
  const r = rig(t), { dev, deviceId } = pair(r), tk = r.p.issue(deviceId);
  fs.writeFileSync(r.file, "{ not json");
  const b = r.make();
  assert.equal(b.challenge(deviceId, ME).code, "broken");
  assert.equal(b.prove({ deviceId, challenge: "x", signature: dev.sign("token", deviceId, "x") }, ME).code, "broken");
  assert.equal(b.verifyToken(tk.token, ME).code, "broken");
  assert.equal(b.verifyToken("byxd1.nosuchdevice." + (T0 + 1e6) + ".abc." + "A".repeat(43), ME).code, "broken");
});

test("confirmed() reports a failed save and changes nothing", (t) => {
  const r = rig(t), { deviceId } = pair(r), before = r.p.get(deviceId).confirmedAt;
  r.clock.now += 1000; fs.rmSync(r.file); fs.mkdirSync(r.file);      // the file cannot be written now
  const c = r.p.confirmed(deviceId); assert.equal(c.ok, false); assert.equal(c.code, "save_failed");
  assert.equal(r.p.get(deviceId).confirmedAt, before, "the re-confirm did not take");
  assert.equal(r.p.confirmed("nosuchdevice").code, "device_removed");
});

test("socket tickets work once, for 30 seconds", (t) => {
  const r = rig(t), { deviceId } = pair(r);
  const a = r.p.issueTicket(deviceId, T0 + 999999); assert.equal(a.expiresInMs, TICKET_MS);
  const got = r.p.redeemTicket(a.ticket); assert.equal(got.device.id, deviceId); assert.equal(got.tokenExp, T0 + 999999, "the access token's expiry travels with the ticket (the socket ends with it)");
  assert.equal(r.p.redeemTicket(a.ticket), null, "once");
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
