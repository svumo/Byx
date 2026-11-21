// BYX_HTTPS_ORIGIN: a plain-http visit that came through `tailscale serve` is redirected to the https address, not served a second time.
const test = require("node:test");
const assert = require("node:assert");
const { startServer, request, ID } = require("./helpers/server");

const req = (port, p, headers = {}, method = "GET") => request(port, method, p, headers);
async function boot(t, origin) { return (await startServer(t, { prefix: "byx-rd-", env: { BYX_HTTPS_ORIGIN: origin } })).port; }

test("with BYX_HTTPS_ORIGIN set: http through tailscale serve is redirected (308, same path and query); https and loopback calls are served as usual", async (t) => {
  const port = await boot(t, "https://pc.example.ts.net:8443");
  const r = await req(port, "/some/page?a=1", { ...ID, accept: "text/html" });
  assert.equal(r.status, 308); assert.equal(r.headers.location, "https://pc.example.ts.net:8443/some/page?a=1"); assert.equal(r.headers["cache-control"], "no-store");
  assert.equal((await req(port, "/api/x", ID, "POST")).status, 308, "308 keeps the method");
  const https = await req(port, "/ver", { ...ID, "x-forwarded-proto": "https" }); assert.notEqual(https.status, 308, "already https: served");
  const loop = await req(port, "/ver"); assert.notEqual(loop.status, 308, "no Tailscale identity (the host's own loopback): never redirected");
  assert.equal((await req(port, "/", { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.1.1.1" })).status, 403, "the identity gate still comes first");
});

test("off by default, and a value that is not a plain https origin is ignored", async (t) => {
  for (const origin of [undefined, "", "http://pc.example.ts.net", "https://pc.example.ts.net/path", "https://evil.com@pc.example.ts.net", "javascript:alert(1)"]) {
    const port = await boot(t, origin);
    const r = await req(port, "/ver", { ...ID, accept: "text/html" }); assert.notEqual(r.status, 308, String(origin));
  }
});
