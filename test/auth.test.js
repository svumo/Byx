const test = require("node:test"), assert = require("node:assert");
const { makeAuth, shortName } = require("../auth");
const req = (login, ip) => ({ headers: { ...(login ? { "tailscale-user-login": login } : {}), ...(ip ? { "x-forwarded-for": ip } : {}) } });
const who = (map) => (ip) => { if (!map[ip]) throw new Error("no such peer"); return map[ip]; };

test("shortName strips tailnet suffix and trailing dot", () => assert.equal(shortName("Host-A.tailnet-example.ts.net."), "host-a"));

test("login allowlist only (devices off): right login passes, wrong/missing fails", () => {
  const a = makeAuth({ logins: ["Me@x.com"], whois: who({}) });
  assert.equal(a(req("me@x.com")), true);
  assert.equal(a(req("other@x.com")), false);
  assert.equal(a(req(null)), false);
});

test("devices off: connections are logged once per (login, ip) with the device name", () => {
  const logs = []; const a = makeAuth({ logins: ["me@x.com"], whois: who({ "100.1.1.1": { login: "me@x.com", device: "phone-a" } }), log: (s) => logs.push(s) });
  a(req("me@x.com", "100.1.1.1")); a(req("me@x.com", "100.1.1.1"));
  assert.equal(logs.length, 1); assert.match(logs[0], /phone-a/);
});

test("devices on: only listed devices pass, and the whois login must match the header login", () => {
  const m = { "100.1.1.1": { login: "me@x.com", device: "phone-a" }, "100.2.2.2": { login: "me@x.com", device: "old-laptop" }, "100.3.3.3": { login: "evil@x.com", device: "phone-a" } };
  const a = makeAuth({ logins: ["me@x.com", "evil@x.com"], devices: ["Phone-A"], whois: who(m) });
  assert.equal(a(req("me@x.com", "100.1.1.1")), true);
  assert.equal(a(req("me@x.com", "100.2.2.2")), false, "device not listed");
  assert.equal(a(req("me@x.com", "100.3.3.3")), false, "ip belongs to a different user than the header claims");
});

test("devices on fails closed: no ip, unknown ip, whois error", () => {
  const a = makeAuth({ logins: ["me@x.com"], devices: ["phone-a"], whois: who({}) });
  assert.equal(a(req("me@x.com")), false); assert.equal(a(req("me@x.com", "100.9.9.9")), false);
});

test("whois results are cached within the ttl and refreshed after it", () => {
  let calls = 0, t = 0; const a = makeAuth({ logins: ["me@x.com"], devices: ["d"], now: () => t, ttlMs: 1000, whois: () => { calls++; return { login: "me@x.com", device: "d" }; } });
  a(req("me@x.com", "100.1.1.1")); a(req("me@x.com", "100.1.1.1")); assert.equal(calls, 1);
  t = 2000; a(req("me@x.com", "100.1.1.1")); assert.equal(calls, 2);
});
