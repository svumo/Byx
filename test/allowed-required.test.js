// PI_WEB_ALLOWED has no default: the server must refuse to start without it (fail closed).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { startServer, runOnce, request } = require("./helpers/server");

const run = (allowed) => runOnce({ env: { PI_WEB_ALLOWED: allowed } });       // undefined removes it

test("a fresh home with only env vars starts, creates the local token file and enforces the login gate", async (t) => {
  const s = await startServer(t, { prefix: "piweb-fresh-", token: false, env: { PI_WEB_ALLOWED: "me@example.com" } });
  const get = async (login) => (await request(s.port, "GET", "/ver", { "tailscale-user-login": login, "x-forwarded-for": "100.64.0.1" })).status;
  assert.equal(await get("me@example.com"), 200); assert.equal(await get("other@example.com"), 403);
  assert.match(fs.readFileSync(path.join(s.home, ".pi-web-token"), "utf8"), /^[0-9a-f]{64}$/);
});

test("the spawn helper fails fast when the server exits before it is ready, and the error carries what it printed", async (t) => {
  const t0 = Date.now();
  await assert.rejects(startServer(t, { prefix: "piweb-exit-", env: { PI_WEB_ALLOWED: undefined } }), (e) => /exited before it was ready \(code 1/.test(e.message) && /PI_WEB_ALLOWED is not set/.test(e.message));
  assert.ok(Date.now() - t0 < 8000, "well before the 10 s readiness poll runs out");
});

for (const [label, value] of [["unset", undefined], ["empty", ""], ["only blanks and commas", " , ,"]]) {
  test("server refuses to start when PI_WEB_ALLOWED is " + label, () => {
    const r = run(value);
    assert.equal(r.status, 1, "exit code 1, got " + r.status + " / signal " + r.signal);
    assert.match(r.stderr, /PI_WEB_ALLOWED is not set/);
    assert.doesNotMatch(r.stdout, /listening|security:/i, "must not get as far as listening");
  });
}
