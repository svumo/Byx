// PI_WEB_ALLOWED has no default: the server must refuse to start without it (fail closed).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { spawnSync } = require("child_process");

const run = (allowed) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "piweb-allowed-"));
  const env = { ...process.env, USERPROFILE: home, APPDATA: home, HOME: home, PORT: "0", PI_PROJECTS: path.join(home, "none"), PI_LIBRARY: path.join(home, "lib"), PI_SSH_DIR: path.join(home, "ssh") };
  delete env.PI_WEB_ALLOWED; if (allowed !== undefined) env.PI_WEB_ALLOWED = allowed;
  try { return spawnSync(process.execPath, [path.join(__dirname, "..", "server.js")], { env, encoding: "utf8", timeout: 4000 }); }
  finally { fs.rmSync(home, { recursive: true, force: true }); }
};

test("a fresh home with only env vars starts, creates the local token file and enforces the login gate", async (t) => {
  const net = require("net"), http = require("http"), { spawn } = require("child_process");
  const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "piweb-fresh-")); fs.mkdirSync(path.join(home, ".pi/agent"), { recursive: true });
  const p = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, USERPROFILE: home, APPDATA: home, HOME: home, PORT: String(port), PI_WEB_ALLOWED: "me@example.com", PI_PROJECTS: path.join(home, "none"), PI_LIBRARY: path.join(home, "lib"), PI_SSH_DIR: path.join(home, "ssh") }, stdio: "ignore" });
  t.after(() => { p.kill(); fs.rmSync(home, { recursive: true, force: true }); });
  const get = (login) => new Promise((resolve, reject) => { const r = http.get({ host: "127.0.0.1", port, path: "/ver", headers: { host: "127.0.0.1:" + port, "tailscale-user-login": login, "x-forwarded-for": "100.64.0.1" } }, (x) => { x.resume(); resolve(x.statusCode); }); r.on("error", reject); });
  let ok = null; for (let i = 0; i < 100 && ok === null; i++) { try { ok = await get("me@example.com"); } catch { await new Promise((r) => setTimeout(r, 100)); } }
  assert.equal(ok, 200); assert.equal(await get("other@example.com"), 403);
  assert.match(fs.readFileSync(path.join(home, ".pi-web-token"), "utf8"), /^[0-9a-f]{64}$/);
});

for (const [label, value] of [["unset", undefined], ["empty", ""], ["only blanks and commas", " , ,"]]) {
  test("server refuses to start when PI_WEB_ALLOWED is " + label, () => {
    const r = run(value);
    assert.equal(r.status, 1, "exit code 1, got " + r.status + " / signal " + r.signal);
    assert.match(r.stderr, /PI_WEB_ALLOWED is not set/);
    assert.doesNotMatch(r.stdout, /listening|security:/i, "must not get as far as listening");
  });
}
