const test = require("node:test"), assert = require("node:assert");
const { makeAuth, shortName } = require("../server/auth");
const req = (login, ip, remote = "127.0.0.1") => ({ socket: { remoteAddress: remote }, headers: { ...(login ? { "tailscale-user-login": login } : {}), ...(ip ? { "x-forwarded-for": ip } : {}) } });
const who = (map) => (ip) => { if (!map[ip]) throw new Error("no such peer"); return map[ip]; };

test("shortName strips tailnet suffix and trailing dot", () => assert.equal(shortName("Host-A.example.ts.net."), "host-a"));

test("login allowlist only (devices off): the right login passes ONLY when whois agrees; a wrong, missing or unproven login fails (SG-1)", () => {
  const a = makeAuth({ logins: ["Me@example.com"], whois: who({ "100.1.1.1": { login: "me@example.com", device: "d" }, "100.4.4.4": { login: "other@example.com", device: "d" } }) });
  assert.equal(a(req("me@example.com", "100.1.1.1")), true);
  assert.equal(a(req("ME@example.com", "100.1.1.1")), true, "the header's case does not matter");
  assert.equal(a(req("me@example.com")), false, "no address to check: refused");
  assert.equal(a(req("me@example.com", "100.8.8.8")), false, "whois has no answer for that address");
  assert.equal(a(req("me@example.com", "100.4.4.4")), false, "the address belongs to someone else");
  assert.equal(a(req("other@example.com", "100.4.4.4")), false, "not on the allowlist");
  assert.equal(a(req(null, "100.1.1.1")), false);
});

test("devices off: connections are logged once per (login, ip) with the device name", () => {
  const logs = []; const a = makeAuth({ logins: ["me@example.com"], whois: who({ "100.1.1.1": { login: "me@example.com", device: "phone-a" } }), log: (s) => logs.push(s) });
  a(req("me@example.com", "100.1.1.1")); a(req("me@example.com", "100.1.1.1"));
  assert.equal(logs.length, 1); assert.match(logs[0], /phone-a/);
});

test("devices on: only listed devices pass, and the whois login must match the header login", () => {
  const m = { "100.1.1.1": { login: "me@example.com", device: "phone-a" }, "100.2.2.2": { login: "me@example.com", device: "old-laptop" }, "100.3.3.3": { login: "evil@example.com", device: "phone-a" } };
  const a = makeAuth({ logins: ["me@example.com", "evil@example.com"], devices: ["Phone-A"], whois: who(m) });
  assert.equal(a(req("me@example.com", "100.1.1.1")), true);
  assert.equal(a(req("me@example.com", "100.2.2.2")), false, "device not listed");
  assert.equal(a(req("me@example.com", "100.3.3.3")), false, "ip belongs to a different user than the header claims");
});

test("devices on fails closed: no ip, unknown ip, whois error", () => {
  const a = makeAuth({ logins: ["me@example.com"], devices: ["phone-a"], whois: who({}) });
  assert.equal(a(req("me@example.com")), false); assert.equal(a(req("me@example.com", "100.9.9.9")), false);
});

test("whois results are cached within the ttl and refreshed after it", () => {
  let calls = 0, t = 0; const a = makeAuth({ logins: ["me@example.com"], devices: ["d"], now: () => t, ttlMs: 1000, whois: () => { calls++; return { login: "me@example.com", device: "d" }; } });
  a(req("me@example.com", "100.1.1.1")); a(req("me@example.com", "100.1.1.1")); assert.equal(calls, 1);
  t = 2000; a(req("me@example.com", "100.1.1.1")); assert.equal(calls, 2);
});
