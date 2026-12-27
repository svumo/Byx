// GET and POST /api/v2/crosstalk (v2/crosstalk.js) over a stand-in engine: refused fields, the Read only view, audit lines, and nothing started by a GET.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { createRoutes } = require("../server/http-kit");
const { crosstalkRoutes } = require("../v2/crosstalk");

function rig() {
  const asked = [], audit = [];
  const view = () => ({ accounts: [{ id: "work", label: "work", state: "installed", version: "1.10.0", guard: { state: "off" } }], checkedAt: 5, folder: "/secret/folder" });
  const crosstalk = { view, check: async () => { asked.push("check"); return view(); }, start: (op, id) => {
      if (op === "update") throw Object.assign(new Error("Another Crosstalk change is still running."), { code: "busy" });
      asked.push(op + " " + id);
      return { seq: 7, done: Promise.resolve({ id, ok: false, error: "/secret/path went wrong" }) };
    }, guard: (id, on) => { asked.push("guard " + on); return { id, ok: true }; } };
  const table = createRoutes({ writeAllowed: () => true, deviceScope: (req) => req.headers["x-device"] || "" });
  crosstalkRoutes({ crosstalk, record: (e) => audit.push(e) })(table);
  const call = async (method, body, headers = {}) => {
    const res = { statusCode: 200, setHeader() {}, end(b) { this.body = JSON.parse(b); } };
    await table.handle(Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method, headers }), res, new URL("/api/v2/crosstalk", "http://x"));
    return res;
  };
  return { asked, audit, call };
}

test("GET starts nothing, and a Read only device gets account names and states only", async () => {
  const r = rig();
  assert.equal((await r.call("GET")).body.folder, "/secret/folder");
  const ro = (await r.call("GET", null, { "x-device": "read" })).body;
  assert.deepEqual(ro, { ok: true, device: true, access: "read", accounts: [{ id: "work", label: "work", state: "installed" }] });
  assert.deepEqual(r.asked, []);
});

test("extra fields, unknown ops and unknown accounts are refused; a change leaves one audit line without paths or CLI text", async () => {
  const r = rig();
  for (const body of [{ op: "nope" }, { op: "check", id: "work" }, { op: "install", id: "other" }, { op: "install", id: "work", args: "-y" }, { op: "guard", id: "work", on: "yes" }]) assert.equal((await r.call("POST", body)).statusCode, 400, JSON.stringify(body));
  assert.deepEqual(r.asked, []);
  const started = await r.call("POST", { op: "install", id: "work" });
  assert.deepEqual([started.statusCode, started.body.started], [202, 7]);      // answered before the change ends
  const busy = await r.call("POST", { op: "update", id: "work" });
  assert.deepEqual([busy.statusCode, busy.body.code], [409, "busy"]);
  await r.call("POST", { op: "guard", id: "work", on: false });
  assert.deepEqual(r.audit.map((a) => a.res), ["fail", "ok"]);
  assert.ok(!JSON.stringify(r.audit).includes("secret"));
});

// ---- the real server: nothing starts claude but a POST, and a Read only device cannot make one
const fs = require("fs"), path = require("path");
const { startServer, request } = require("./helpers/server");
const { newDevice } = require("./helpers/device-client");
const P = require("../src/protocol.ts");
const WIN = process.platform === "win32", STAND_IN = path.join(__dirname, "fixtures", "crosstalk-claude.js"), URL_ = "/api/v2/crosstalk", JSON_H = { "content-type": "application/json", "x-byx": "1" };

test("over the real server: starting it, its pages' data and GET start no claude; a press does; a Read only device is refused", async (t) => {
  const dev = newDevice(), id = "devReadOnly1", machine = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.5.5.5" };      // helpers/whois-stub.js: d-100-5-5-5
  let log = "";
  const s = await startServer(t, {
    env: (home) => { log = path.join(home, "log.jsonl"); return { BYX_CLAUDE_BIN: path.join(home, WIN ? "claude.cmd" : "claude"), STANDIN_LOG: log, STANDIN_DEFAULT: path.join(home, ".claude"), CLAUDE_CROSSTALK_USAGE_STOP: undefined, CLAUDE_CROSSTALK_NAME: undefined }; },
    setup: (home) => {
      fs.writeFileSync(path.join(home, WIN ? "claude.cmd" : "claude"), WIN ? '@"' + process.execPath + '" "' + STAND_IN + '" %*\r\n' : "#!/bin/sh\nexec '" + process.execPath + "' '" + STAND_IN + "' \"$@\"\n", { mode: 0o755 });
      fs.mkdirSync(path.join(home, ".claude"), { recursive: true }); fs.mkdirSync(path.join(home, "data"), { recursive: true });
      fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "acc-1", emailAddress: "you@example.com" } }));
      fs.writeFileSync(path.join(home, "data", "devices.json"), JSON.stringify({ v: 1, devices: [{ id, name: "Tablet", os: "linux", publicKey: dev.publicKey, login: "me@example.com", tailnetDevice: "d-100-5-5-5", pairedAt: Date.now(), confirmedAt: Date.now(), lastSeen: null, scope: "read" }] }));
    },
  });
  const plugin = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []).filter((c) => c.args[0] === "plugin");
  for (const p of ["/api/v2/logins", "/api/v2/settings", "/api/v2/setup", URL_]) assert.equal((await s.req("GET", p)).status, 200, p);
  const before = (await s.req("GET", URL_)).json;
  assert.deepEqual([before.checkedAt, before.accounts.map((a) => a.state)], [0, ["unchecked"]]);

  const post = (p, headers, body) => request(s.port, "POST", p, { ...machine, ...JSON_H, ...headers }, body);
  const c = await post(P.DEVICE_ROUTES.challenge, {}, JSON.stringify({ deviceId: id })); assert.equal(c.status, 200, c.body);
  const tk = await post(P.DEVICE_ROUTES.token, {}, JSON.stringify({ deviceId: id, challenge: c.json.challenge, signature: dev.sign("token", id, c.json.challenge) })); assert.equal(tk.status, 200, tk.body);
  assert.equal((await post(URL_, { authorization: "Bearer " + tk.json.token }, JSON.stringify({ op: "check" }))).status, 403);
  assert.deepEqual(plugin(), [], "nothing has started claude's plugin command");

  const r = await s.req("POST", URL_, JSON_H, JSON.stringify({ op: "check" }));
  assert.equal(r.status, 200, r.body);
  assert.deepEqual(r.json.accounts.map((a) => a.state), ["not_installed"]);
  assert.deepEqual(plugin().map((x) => x.args.join(" ")), ["plugin list --json"]);
  assert.equal(fs.realpathSync(plugin()[0].cwd), fs.realpathSync(s.data));
});

test("over the real server: an account added under Other providers has a row, and Crosstalk goes into that account's own folder", async (t) => {
  let log = "", root = "";
  const s = await startServer(t, {
    env: (home) => { root = home; log = path.join(home, "log.jsonl"); return { BYX_CLAUDE_BIN: path.join(home, WIN ? "claude.cmd" : "claude"), STANDIN_LOG: log, STANDIN_DEFAULT: path.join(home, ".claude"), CLAUDE_CROSSTALK_DIR: path.join(home, "shared"), CLAUDE_CROSSTALK_USAGE_STOP: undefined, CLAUDE_CROSSTALK_NAME: undefined }; },
    setup: (home) => {
      fs.writeFileSync(path.join(home, WIN ? "claude.cmd" : "claude"), WIN ? '@"' + process.execPath + '" "' + STAND_IN + '" %*\r\n' : "#!/bin/sh\nexec '" + process.execPath + "' '" + STAND_IN + "' \"$@\"\n", { mode: 0o755 });
      for (const d of [".claude", "data", path.join(".byx", "providers", "madeup")]) fs.mkdirSync(path.join(home, d), { recursive: true });
      fs.writeFileSync(path.join(home, "data", "custom-providers.json"), JSON.stringify({ providers: [{ id: "madeup", label: "Made up", baseUrl: "https://api.example.com/anthropic", key: "k-made-up-000", models: { haiku: "m-1", sonnet: "m-1", opus: "m-1" }, modelList: [], color: "#ff9d5c" }] }));
    },
  });
  const row = (r) => r.json.accounts.find((a) => a.id === "madeup");
  const first = await s.req("GET", URL_);
  assert.deepEqual([row(first).label, row(first).billed, row(first).state], ["Made up", true, "unchecked"]);
  assert.equal((await s.req("POST", URL_, JSON_H, JSON.stringify({ op: "install", id: "madeup" }))).status, 202);
  let r; for (let i = 0; i < 200; i++) { r = await s.req("GET", URL_); if (!row(r).change.running) break; await new Promise((res) => setTimeout(res, 50)); }
  assert.deepEqual([row(r).change.ok, row(r).state], [true, "installed"], r.body);
  const install = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((c) => c.args[1] === "install");
  assert.equal(path.relative(fs.realpathSync(root), fs.realpathSync(install.configDir)), path.join(".byx", "providers", "madeup"));
  assert.ok(!fs.readFileSync(log, "utf8").includes("k-made-up-000") && !r.body.includes("k-made-up-000"), "the key is in neither");
});
