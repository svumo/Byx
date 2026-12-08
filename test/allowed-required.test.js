// BYX_ALLOWED has no default: the server must refuse to start without it (fail closed).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { startServer, runOnce, request } = require("./helpers/server");

const run = (allowed) => runOnce({ env: { BYX_ALLOWED: allowed } });       // undefined removes it

test("a fresh home with only env vars starts and enforces the login gate (no local token file is made)", async (t) => {
  const s = await startServer(t, { prefix: "byx-fresh-", token: false, session: false, env: { BYX_ALLOWED: "me@example.com", BYX_TEST_WHOIS: JSON.stringify({ "100.64.0.1": { login: "me@example.com", device: "pc" }, "100.64.0.2": { login: "other@example.com", device: "pc" } }) } });
  const get = async (login) => (await request(s.port, "GET", "/unlock", { "tailscale-user-login": login, "x-forwarded-for": login === "me@example.com" ? "100.64.0.1" : "100.64.0.2" })).status;
  assert.equal(await get("me@example.com"), 200); assert.equal(await get("other@example.com"), 403);
  assert.equal(fs.existsSync(path.join(s.home, ".byx-token")), false, "there is no local Bearer token any more");
});

test("the spawn helper fails fast when the server exits before it is ready, and the error carries what it printed", async (t) => {
  const t0 = Date.now();
  await assert.rejects(startServer(t, { prefix: "byx-exit-", env: { BYX_ALLOWED: undefined } }), (e) => /exited before it was ready \(code 1/.test(e.message) && /BYX_ALLOWED is not set/.test(e.message));
  assert.ok(Date.now() - t0 < 8000, "well before the 10 s readiness poll runs out");
});

for (const [label, value] of [["unset", undefined], ["empty", ""], ["only blanks and commas", " , ,"]]) {
  test("server refuses to start when BYX_ALLOWED is " + label, () => {
    const r = run(value);
    assert.equal(r.status, 1, "exit code 1, got " + r.status + " / signal " + r.signal);
    assert.match(r.stderr, /BYX_ALLOWED is not set/);
    assert.doesNotMatch(r.stdout, /listening|security:/i, "must not get as far as listening");
  });
}
