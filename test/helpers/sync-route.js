// --require'd into a desktop engine by test/sync-desktop.test.js (never by Byx itself): the engine's requests to the test Server's https://<name>.ts.net address go to
// the test Server on 127.0.0.1 instead, from the Desktop's tailnet machine (the identity headers helpers/whois-stub.js reads), and each one is written to a log file
// (method, path, body) so the test can check what really left the engine. Every other request is the real fetch.
//   BYX_TEST_SYNC_ROUTE = JSON { origin, port, headers, log }
const http = require("http"), fs = require("fs");
const { origin, port, headers: who, log } = JSON.parse(process.env.BYX_TEST_SYNC_ROUTE || "{}");
const real = globalThis.fetch;
globalThis.fetch = (url, init = {}) => {
  const u = new URL(String(url));
  if (u.origin !== origin) return real(url, init);
  const body = init.body === undefined || init.body === null ? null : Buffer.isBuffer(init.body) ? init.body : Buffer.from(String(init.body));
  fs.appendFileSync(log, JSON.stringify({ method: init.method || "GET", path: u.pathname + u.search, headers: init.headers || {}, body: body ? body.toString("latin1") : null }) + "\n");
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, method: init.method || "GET", path: u.pathname + u.search, headers: { ...(init.headers || {}), ...who, host: "127.0.0.1:" + port } }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(new Response(res.statusCode === 204 ? null : Buffer.concat(chunks), { status: res.statusCode, headers: Object.entries(res.headers).filter(([, v]) => typeof v === "string") })));
    });
    r.on("error", reject); if (body) r.write(body); r.end();
  });
};
