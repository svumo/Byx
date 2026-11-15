// An account that is not in the table (accounts.js) is never typed into a chat as "/acc <name>": neither the new-chat account pill nor a
// "/acc <name>" line sent in a chat. Real server.js on a free port with a fake pi CLI that records every command it is given.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), net = require("net");
const http = require("http");
const { spawn } = require("child_process");
const { WebSocket } = require("ws");

const ID = { "tailscale-user-login": "me@x.com", "x-forwarded-for": "100.1.1.1" };
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const up = (port) => new Promise((resolve) => { const r = http.get({ host: "127.0.0.1", port, path: "/ver", headers: ID }, (res) => { res.resume(); resolve(true); }); r.on("error", () => resolve(false)); });

const FAKE_PI = `
const fs = require("fs"); let buf = "";
process.stdin.on("data", (d) => {
  buf += d; let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue;
    const c = JSON.parse(line); fs.appendFileSync(process.env.FAKE_PI_LOG, line + "\\n");
    process.stdout.write(JSON.stringify({ type: "response", id: c.id, command: c.type, success: true, data: {} }) + "\\n");
  }
});
process.stdin.on("end", () => process.exit(0));
`;

async function boot(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "acc-http-")), log = path.join(home, "pi-commands.log");
  fs.writeFileSync(path.join(home, ".pi-web-token"), "tok-" + "x".repeat(30)); fs.mkdirSync(path.join(home, ".pi/agent"), { recursive: true });
  const cli = path.join(home, "npm", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");
  fs.mkdirSync(path.dirname(cli), { recursive: true }); fs.writeFileSync(cli, FAKE_PI); fs.writeFileSync(log, "");
  const port = await free();
  const p = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, FAKE_PI_LOG: log, PI_WEB_DEVICES: "", USERPROFILE: home, APPDATA: home, HOME: home, PORT: String(port), PI_WEB_DATA: path.join(home, "data"), PI_WEB_ALLOWED: "me@x.com", PI_WEB_TOTP: path.join(home, "totp"), PI_WEB_PASSKEYS: path.join(home, "passkeys.json"), PI_PROJECTS: path.join(home, "none"), PI_LIBRARY: path.join(home, "lib"), PI_SSH_DIR: path.join(home, "ssh"), PI_TERMINALS_DIR: path.join(home, "terms") }, stdio: "ignore" });
  for (let i = 0; i < 100 && !(await up(port)); i++) await wait(100);
  const ws = new WebSocket("ws://127.0.0.1:" + port + "/ws", { headers: { ...ID, origin: "http://127.0.0.1:" + port, host: "127.0.0.1:" + port } });
  const msgs = []; ws.on("message", (d) => { try { msgs.push(JSON.parse(String(d))); } catch {} });
  t.after(() => { try { ws.close(); } catch {} p.kill(); setTimeout(() => fs.rmSync(home, { recursive: true, force: true }), 300).unref(); });
  for (let i = 0; i < 100 && ws.readyState !== 1; i++) await wait(100);
  assert.equal(ws.readyState, 1, "ws connected");
  const sent = () => fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const until = async (f, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = f(); if (v) return v; await wait(50); } return null; };
  return { home, ws, msgs, sent, until, send: (m) => ws.send(JSON.stringify(m)) };
}
const slashAcc = (R) => R.sent().filter((c) => c.type === "prompt" && /^\/acc /.test(c.message)).map((c) => c.message);

test("new chat: a known account is switched with /acc, an unknown one is ignored with an error to the client", async (t) => {
  const R = await boot(t);
  R.send({ type: "create", cwd: R.home, name: "known", acc: "work" });
  assert.ok(await R.until(() => slashAcc(R).includes("/acc work")), "work is a known account: the /acc command is sent as before");
  R.send({ type: "create", cwd: R.home, name: "glm chat", acc: "glm" });
  assert.ok(await R.until(() => slashAcc(R).includes("/acc glm")), "glm is allowed here");
  R.send({ type: "create", cwd: R.home, name: "bad", acc: "nobody" });
  const note = await R.until(() => R.msgs.find((m) => m.type === "notify" && /Unknown account.*nobody/.test(m.message)));
  assert.ok(note, "the client is told"); assert.equal(note.level, "error");
  await wait(500);
  assert.deepEqual(slashAcc(R), ["/acc work", "/acc glm"], "nothing was typed into the chat for the unknown account");
  const created = R.msgs.filter((m) => m.type === "created"); assert.equal(created.length, 3, "the chat itself is still created");
});

test("/acc in a chat: a known account is passed on and remembered, an unknown one is neither", async (t) => {
  const R = await boot(t);
  R.send({ type: "create", cwd: R.home, name: "c" });
  const id = (await R.until(() => R.msgs.find((m) => m.type === "created"))).id;
  await wait(800);
  R.send({ type: "send", id, message: "/acc personal" });
  assert.ok(await R.until(() => slashAcc(R).includes("/acc personal")), "known: sent to pi");
  const remembered = await R.until(() => { const l = [...R.msgs].reverse().find((m) => m.type === "sessions"); const s = l && l.sessions.find((x) => x.id === id); return s && s.acc === "personal" && s.accKnown ? s : null; });
  assert.ok(remembered, "known: remembered for this chat");
  R.send({ type: "send", id, message: "/acc nobody" });
  const note = await R.until(() => R.msgs.find((m) => m.type === "notify" && /Unknown account: nobody/.test(m.message)));
  assert.ok(note && note.level === "error" && /spare, work, personal, glm/.test(note.message), "the client is told which accounts exist");
  await wait(400);
  assert.deepEqual(slashAcc(R), ["/acc personal"], "unknown: not sent to pi");
  const last = [...R.msgs].reverse().find((m) => m.type === "sessions"); assert.equal(last.sessions.find((x) => x.id === id).acc, "personal", "the chat's account did not change");
});
