const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { createStepUp, cookieNameFor, b32encode, b32decode, hotp, totpMatch } = require("../server/stepup");
const { qrSvg, otpauthUri, renderTwofa } = require("../server/twofa-page");

const KEY = Buffer.from("12345678901234567890"); // RFC 6238 SHA-1 test key
const req = (login = "me@example.com", ip = "100.1.1.1", cookie = "") => ({ headers: { "tailscale-user-login": login, "x-forwarded-for": ip, cookie } });
function mk(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stepup-"));
  const file = path.join(dir, "totp"); let t = Date.UTC(2026, 10, 14, 12, 0, 0);
  const clock = { t, adv(ms) { this.t += ms; } };
  const su = createStepUp({ file, now: () => clock.t, ...over });
  return { su, file, clock, dir };
}

test("base32 round-trips and matches the RFC 4648 examples", () => {
  assert.equal(b32encode(Buffer.from("foobar")), "MZXW6YTBOI");
  assert.equal(b32decode("MZXW6YTBOI").toString(), "foobar");
  assert.equal(b32decode("mzxw 6ytb-oi==").toString(), "foobar");
  for (let n = 1; n < 40; n++) { const b = require("crypto").randomBytes(n); assert.deepEqual(b32decode(b32encode(b)), b); }
  assert.throws(() => b32decode("not*base32"));
});

test("HOTP matches RFC 4226 vectors", () => {
  const exp = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
  exp.forEach((e, i) => assert.equal(hotp(KEY, i), e));
});

test("TOTP matches RFC 6238 SHA-1 vectors (6 digit tail of the 8 digit values)", () => {
  const v = [[59, "287082"], [1111111109, "081804"], [1111111111, "050471"], [1234567890, "005924"], [2000000000, "279037"], [20000000000, "353130"]];
  for (const [sec, code] of v) assert.ok(totpMatch(KEY, code, sec * 1000, { window: 0 }) >= 0, sec + " -> " + code);
  assert.equal(totpMatch(KEY, "000000", 59000, { window: 0 }), -1);
});

test("TOTP window accepts one step of drift, not two; rejects junk", () => {
  const now = 1111111109 * 1000;
  const prev = hotp(KEY, Math.floor(now / 30000) - 1), old2 = hotp(KEY, Math.floor(now / 30000) - 2);
  assert.ok(totpMatch(KEY, prev, now) >= 0);
  assert.equal(totpMatch(KEY, old2, now), -1);
  for (const bad of ["", "12345", "1234567", "abcdef", null, undefined, "12 34 5x"]) assert.equal(totpMatch(KEY, bad, now), -1);
});

test("off: nobody is unlocked (SG-2), attempts say off; only a unit test can ask for the old open behaviour with allowOff", () => {
  const { su } = mk();
  assert.equal(su.enabled(), false); assert.equal(su.valid(req()), false);
  assert.equal(su.attempt(req(), "123456").reason, "off");
  assert.equal(mk({ allowOff: true }).su.valid(req()), true);
});

test("pending secret does nothing until the first correct code, then step-up turns on", () => {
  const { su, file, clock } = mk();
  fs.writeFileSync(file + ".pending", b32encode(KEY));
  assert.equal(su.enabled(), false); assert.equal(su.pending(), true); assert.equal(su.valid(req()), false);
  assert.equal(su.attempt(req(), "000000", { setup: true }).ok, false);
  assert.equal(su.enabled(), false);
  const good = hotp(KEY, Math.floor(clock.t / 30000));
  assert.equal(su.attempt(req(), good).reason, "setup_required", "the first factor is only switched on through the setup page, never by a code typed at /unlock");
  assert.equal(su.enabled(), false);
  const r = su.attempt(req(), good, { setup: true });
  assert.equal(r.ok, true); assert.equal(fs.existsSync(file), true); assert.equal(fs.existsSync(file + ".pending"), false);
  su.refresh(); assert.equal(su.enabled(), true);
  assert.equal(su.valid(req()), false, "no cookie -> locked");
});

function enabled() { const m = mk(); fs.writeFileSync(m.file, b32encode(KEY)); return m; }
const code = (m, d = 0) => hotp(KEY, Math.floor(m.clock.t / 30000) + d);

test("cookie: issued on success, accepted, bound to login and IP, expires, dies on secret change", () => {
  const m = enabled(); const { su, clock } = m;
  assert.equal(su.valid(req()), false);
  assert.equal(su.attempt(req(), code(m)).ok, true);
  const ck = su.issue(req()).split(";")[0];
  assert.match(su.issue(req(), true), /HttpOnly; SameSite=Strict/); assert.match(su.issue(req(), true), /; Secure$/); assert.doesNotMatch(su.issue(req(), false), /Secure/);
  assert.equal(su.valid(req("me@example.com", "100.1.1.1", ck)), true);
  assert.equal(su.valid(req("me@example.com", "100.9.9.9", ck)), false, "other device");
  assert.equal(su.valid(req("evil@example.com", "100.1.1.1", ck)), false, "other login");
  assert.equal(su.valid(req("me@example.com", "100.1.1.1", ck.replace(/.$/, (c) => (c === "A" ? "B" : "A")))), false, "tampered");
  assert.equal(su.valid(req("me@example.com", "100.1.1.1", "byx_step=9999999999999.abc")), false, "forged far-future");
  clock.adv(23 * 3600 * 1000); assert.equal(su.valid(req("me@example.com", "100.1.1.1", ck)), true);
  clock.adv(2 * 3600 * 1000); assert.equal(su.valid(req("me@example.com", "100.1.1.1", ck)), false, "expired");
  clock.adv(-2 * 3600 * 1000);
  fs.writeFileSync(m.file, b32encode(Buffer.from("another-secret-value"))); su.refresh();
  assert.equal(su.valid(req("me@example.com", "100.1.1.1", ck)), false, "rotated secret invalidates cookies");
});

test("a code works once (replay) but the next step's code works", () => {
  const m = enabled(); const { su } = m;
  const c = code(m);
  assert.equal(su.attempt(req(), c).ok, true);
  assert.equal(su.attempt(req(), c).reason, "replay");
  assert.equal(su.attempt(req(), code(m, 1)).ok, true);
  assert.equal(su.attempt(req(), code(m, -1)).reason, "replay", "older step after a newer one");
});

test("5 wrong codes lock that caller for 5 minutes, even for the right code; others unaffected", () => {
  const m = enabled(); const { su, clock } = m;
  for (let i = 0; i < 5; i++) assert.equal(su.attempt(req(), "000000").reason, "bad");
  const r = su.attempt(req(), code(m)); assert.equal(r.reason, "locked"); assert.ok(r.retryMs > 0);
  assert.equal(su.attempt(req("me@example.com", "100.2.2.2"), code(m)).ok, true, "different device not locked");
  clock.adv(5 * 60 * 1000 + 1000);
  assert.equal(su.attempt(req(), code(m, 1)).ok, true, "after lock expires");
});

test("global lockout after 20 wrong codes from many callers", () => {
  const m = enabled(); const { su } = m;
  for (let i = 0; i < 20; i++) su.attempt(req("me@example.com", "100.5.5." + i), "000000");
  assert.equal(su.attempt(req("me@example.com", "100.7.7.7"), code(m)).reason, "locked");
});

test("createPending writes a usable pending secret; pendingSeed/cancelPending work", () => {
  const m = mk(); assert.equal(m.su.pendingSeed(), null);
  const seed = m.su.createPending();
  assert.match(seed, /^[A-Z2-7]{32}$/); assert.equal(m.su.pendingSeed(), seed); assert.equal(m.su.pending(), true); assert.equal(m.su.enabled(), false);
  assert.equal(m.su.createPending() === seed, false, "a new call makes a new secret");
  m.su.cancelPending(); assert.equal(m.su.pendingSeed(), null); assert.equal(m.su.pending(), false);
});

test("replacing the authenticator: old keeps working until the first code of the new one, which then takes over and kills old cookies", () => {
  const m = enabled(); const { su, clock } = m;
  assert.equal(su.attempt(req(), code(m)).ok, true);
  const oldCookie = su.issue(req()).split(";")[0];
  const seed = su.createPending(); const NEW = b32decode(seed);
  assert.equal(su.enabled(), true); assert.equal(su.pending(), false, "pending() is for first-time set-up only"); assert.equal(su.hasPending(), true);
  clock.adv(60000);
  assert.equal(su.valid(req("me@example.com", "100.1.1.1", oldCookie)), true, "old cookie still fine while replacement is pending");
  assert.equal(su.attempt(req("me@example.com", "100.2.2.2"), hotp(KEY, Math.floor(clock.t / 30000))).ok, true, "old authenticator still works");
  clock.adv(60000);
  assert.equal(su.attempt(req(), hotp(NEW, Math.floor(clock.t / 30000))).ok, true, "new authenticator's first code");
  assert.equal(fs.existsSync(m.file + ".pending"), false); assert.equal(su.hasPending(), false);
  assert.equal(su.valid(req("me@example.com", "100.1.1.1", oldCookie)), false, "old cookies die with the old secret");
  assert.ok(su.issue(req()), "can issue a cookie for the new secret");
  clock.adv(60000);
  assert.equal(su.attempt(req("me@example.com", "100.3.3.3"), hotp(KEY, Math.floor(clock.t / 30000))).ok, false, "old authenticator no longer works");
  assert.equal(su.attempt(req("me@example.com", "100.3.3.3"), hotp(NEW, Math.floor(clock.t / 30000))).ok, true);
});

test("security page: QR is one valid svg, otpauth uri is right, nothing from outside is injected unescaped", () => {
  const uri = otpauthUri("JBSWY3DPEHPK3PXP", "my<pc>");
  assert.equal(uri, "otpauth://totp/byx%3Amy%3Cpc%3E?secret=JBSWY3DPEHPK3PXP&issuer=byx&algorithm=SHA1&digits=6&period=30");
  const svg = qrSvg(uri); assert.match(svg, /^<svg [^>]*viewBox="0 0 \d+ \d+"/); assert.match(svg, /<path d="M\d+ \d+h1v1h-1z/); assert.equal((svg.match(/<svg/g) || []).length, 1);
  for (const state of ["off", "on", "pending"]) {
    const html = renderTwofa({ state, seed: state === "off" ? null : "JBSWY3DPEHPK3PXP", name: "x\"><script>alert(1)</script>", message: "<b>hi</b>" });
    assert.doesNotMatch(html, /<script>alert/); assert.doesNotMatch(html, /<b>hi<\/b>/);
  }
  const off = renderTwofa({ state: "off" }); assert.doesNotMatch(off, /<svg/); assert.match(off, /setup address printed in its console/, "off: no create button, the QR is only ever made on the host's own /setup page (SG-2)");
  const withSeed = renderTwofa({ state: "pending", seed: "JBSWY3DPEHPK3PXP" }); assert.match(withSeed, /<svg/); assert.match(withSeed, /JBSW Y3DP EHPK 3PXP/); assert.match(withSeed, /href="otpauth:\/\//);
  assert.doesNotMatch(renderTwofa({ state: "on" }), /<svg/, "no secret shown unless a new one was just made");
});

test("a corrupt secret file FAILS CLOSED: locked, nothing can unlock it", () => {
  const m = mk(); fs.writeFileSync(m.file, "!!!");
  assert.equal(m.su.enabled(), true); assert.equal(m.su.broken(), true);
  assert.equal(m.su.valid(req()), false); assert.equal(m.su.issue(req()), null);
  assert.equal(m.su.attempt(req(), "123456").reason, "broken");
  fs.writeFileSync(m.file, "AB"); m.su.refresh(); assert.equal(m.su.valid(req()), false, "too-short secret also locked");
});

// A code works once, also across a restart: the newest accepted time-step is kept beside the secret (file + ".last").
const codeAt = (clock) => hotp(KEY, Math.floor(clock.t / 30000));
const restart = (file, clock, over = {}) => createStepUp({ file, now: () => clock.t, ...over });      // what a server restart does: a new object over the same files

test("replay: a code used to unlock or to confirm stays refused after a restart; the next one works", () => {
  for (const first of ["attempt", "confirm"]) {
    const { su, file, clock } = mk();
    fs.writeFileSync(file, b32encode(KEY));
    const code = codeAt(clock);
    assert.equal(su[first](req(), code).ok, true);
    for (const again of ["attempt", "confirm"]) assert.equal(restart(file, clock)[again](req(), code).reason, "replay", first + " then restart then " + again);
    clock.adv(30000);
    assert.equal(restart(file, clock)[first](req(), codeAt(clock)).ok, true);
    if (process.platform !== "win32") assert.equal(fs.statSync(file + ".last").mode & 0o077, 0, "owner only");
  }
});

test("replay: the first code of a new authenticator (promoted from pending) stays used after a restart", () => {
  const { su, file, clock } = mk();
  fs.writeFileSync(file + ".pending", b32encode(KEY));
  const code = codeAt(clock);
  assert.equal(su.attempt(req(), code, { setup: true }).ok, true);
  assert.equal(restart(file, clock).attempt(req(), code).reason, "replay");
});

test("replay: a missing, unreadable, junk or far-future record of the last code locks nobody out; a record that cannot be written is logged and the code still works", () => {
  for (const content of ["", "junk", "-5", String(Math.floor(Date.UTC(2030, 0, 1) / 30000))]) {
    const { file, clock } = mk();
    fs.writeFileSync(file, b32encode(KEY)); fs.writeFileSync(file + ".last", content);
    assert.equal(restart(file, clock).attempt(req(), codeAt(clock)).ok, true, JSON.stringify(content));
  }
  const { file, clock } = mk(), logs = [];
  fs.writeFileSync(file, b32encode(KEY)); fs.mkdirSync(file + ".last");      // cannot be read or replaced
  const su = restart(file, clock, { log: (m) => logs.push(m) });
  assert.equal(su.attempt(req(), codeAt(clock)).ok, true);
  assert.equal(su.attempt(req(), codeAt(clock)).reason, "replay", "still once per run");
  assert.ok(logs.some((m) => /could not save the last used code/.test(m)), logs.join("\n"));
});

test("cookieNameFor: one name per data folder, the same through a link, another for a copy", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stepup-name-")); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const a = path.join(root, "Data"), copy = path.join(root, "copy"), link = path.join(root, "link");
  fs.mkdirSync(a); fs.writeFileSync(path.join(a, "terminals.json"), "[]"); fs.cpSync(a, copy, { recursive: true });
  fs.symlinkSync(a, link, process.platform === "win32" ? "junction" : "dir");
  const name = cookieNameFor(a);
  assert.match(name, /^byx_step_[0-9a-f]{12}$/);
  assert.equal(cookieNameFor(a + path.sep), name); assert.equal(cookieNameFor(link), name);
  assert.notEqual(cookieNameFor(copy), name);
  if (process.platform === "win32") assert.equal(cookieNameFor(a.toUpperCase()), cookieNameFor(a.toLowerCase()));
  // the folder's own name in another case: one folder on Windows and macOS, two on Linux
  const same = cookieNameFor(path.join(root, "DATA")) === cookieNameFor(path.join(root, "data")); assert.equal(same, process.platform === "win32" || process.platform === "darwin");
});

test("the unlock cookie is read by its exact name, and its signature covers the name", () => {
  const { su: a, file, clock } = mk({ cookieName: "byx_step_aaaaaaaaaaaa" });
  fs.writeFileSync(file, b32encode(KEY));
  const b = createStepUp({ file, now: () => clock.t, cookieName: "byx_step_bbbbbbbbbbbb" });      // same files, so the same key
  const pair = a.issue(req(), false).split(";")[0], value = pair.slice(pair.indexOf("=") + 1);
  const as = (cookie) => req("me@example.com", "100.1.1.1", cookie);
  assert.equal(a.valid(as(pair)), true);
  assert.equal(a.valid(as("byx_step=1.x; " + pair + "; byx_step_bbbbbbbbbbbb=2.y")), true, "other cookies around it");
  for (const other of ["byx_step=", "xbyx_step_aaaaaaaaaaaa=", "byx_step_aaaaaaaaaaaax="]) assert.equal(a.valid(as(other + value)), false, other);
  assert.equal(b.valid(as("byx_step_bbbbbbbbbbbb=" + value)), false, "a's value under b's name");
  assert.match(b.clearCookie(false), /^byx_step_bbbbbbbbbbbb=; .*Max-Age=0$/);
});
