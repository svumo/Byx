// A pi dialog (extension_ui_request select/confirm/input/editor) cannot be shown by the console, so the server cancels it at once and the
// agent does not wait for an answer that never comes. Boots the real server.js with a FAKE pi (a cli.js at the path server.js spawns,
// speaking the line-JSON rpc protocol) in a temp home. notify requests are still broadcast.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http"), net = require("net");
const { spawn } = require("child_process");
const { WebSocket } = require("ws");

const ID = { "tailscale-user-login": "me@x.com", "x-forwarded-for": "100.1.1.1" };
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const get = (port, p) => new Promise((resolve, reject) => { const r = http.request({ host: "127.0.0.1", port, method: "GET", path: p, headers: { host: "127.0.0.1:" + port, ...ID } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); }); r.on("error", reject); r.end(); });

const FAKE_PI = `
const fs = require("fs"), log = process.env.FAKE_PI_LOG;
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let buf = ""; process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l) continue; fs.appendFileSync(log, l + "\\n"); const m = JSON.parse(l); if (m.id && m.type !== "extension_ui_response") out({ type: "response", id: m.id, success: true, data: {} }); } });
setTimeout(() => {
  out({ type: "extension_ui_request", id: "d1", method: "confirm", title: "Allow?", message: "really?" });
  out({ type: "extension_ui_request", id: "d2", method: "select", title: "Pick", options: ["a", "b"], timeout: 60000 });
  out({ type: "extension_ui_request", id: "d3", method: "input", title: "Name" });
  out({ type: "extension_ui_request", id: "d4", method: "editor", title: "Text" });
  out({ type: "extension_ui_request", id: "n1", method: "notify", message: "heads up", notifyType: "info" });
}, 300);
process.stdin.on("end", () => process.exit(0));   // the server went away: stop, so the temp folder can be removed
setInterval(() => {}, 1000);
`;

test("pi dialogs are cancelled immediately (select, confirm, input, editor); notify still reaches the browser; nothing is held for an answer", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "piweb-dlg-")), log = path.join(home, "fake-pi.log");
  fs.writeFileSync(path.join(home, ".pi-web-token"), "tok-" + "x".repeat(30)); fs.mkdirSync(path.join(home, ".pi/agent"), { recursive: true });
  const cli = path.join(home, "npm/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"); fs.mkdirSync(path.dirname(cli), { recursive: true }); fs.writeFileSync(cli, FAKE_PI);
  const port = await free();
  const p = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, USERPROFILE: home, APPDATA: home, HOME: home, PORT: String(port), FAKE_PI_LOG: log, PI_WEB_ALLOWED: "me@x.com", PI_WEB_TOTP: path.join(home, "none"), PI_WEB_PASSKEYS: path.join(home, "pk.json"), PI_WEB_DATA: path.join(home, "data"), PI_TERMINALS_DIR: path.join(home, "terms"), PI_PROJECTS: path.join(home, "proj"), PI_LIBRARY: path.join(home, "lib"), PI_SSH_DIR: path.join(home, "ssh"), PI_TERMINAL_GUARD: "0" }, stdio: "ignore" });
  t.after(async () => { p.kill(); await new Promise((r) => setTimeout(r, 500)); try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {} });
  for (let i = 0; ; i++) { try { await get(port, "/ver"); break; } catch { if (i > 100) assert.fail("server did not start"); await new Promise((r) => setTimeout(r, 100)); } }
  const ws = new WebSocket("ws://127.0.0.1:" + port + "/ws", { headers: { ...ID, origin: "http://127.0.0.1:" + port, host: "127.0.0.1:" + port } });
  const got = []; ws.on("message", (d) => got.push(JSON.parse(String(d))));
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  ws.send(JSON.stringify({ type: "create", cwd: home, name: "dlg" }));
  const answered = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((m) => m.type === "extension_ui_response") : []);
  for (let i = 0; i < 100 && answered().length < 4; i++) await new Promise((r) => setTimeout(r, 100));
  const r = answered(); ws.close();
  assert.deepEqual(r.map((m) => m.id).sort(), ["d1", "d2", "d3", "d4"], "every dialog got a reply on the agent's stdin");
  for (const m of r) assert.deepEqual(m, { type: "extension_ui_response", id: m.id, cancelled: true });
  assert.ok(got.some((m) => m.type === "notify" && m.message === "heads up"), "notify requests are still broadcast");
  assert.equal(got.filter((m) => m.type === "ui" || m.type === "ui_done").length, 0, "no dialog is broadcast for anyone to answer");
  assert.ok(got.filter((m) => m.type === "snapshot").every((m) => !("ui" in m)), "snapshots carry no dialog list");
});
