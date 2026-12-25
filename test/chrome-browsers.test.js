// Settings > Accounts > Find Chrome browsers (src/accounts/chrome-browsers.ts), against a stand-in claude (test/fixtures/chrome-mcp.js): what is sent, what comes back,
// which accounts start nothing, and the route on the real server.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const { pidsWith } = require("./helpers/procs");
const { startServer, request, ID } = require("./helpers/server");
const { newDevice } = require("./helpers/device-client");
const P = require("../src/protocol.ts");

const STAND_IN = path.join(__dirname, "fixtures", "chrome-mcp.js");
const load = () => require("../src/accounts/chrome-browsers.ts");
const BROWSER = { name: "device-a", osPlatform: "Windows", isLocal: true, connectedAt: Date.UTC(2026, 0, 2, 3, 4, 5) };
const SHOWN = { name: "device-a", os: "Windows", local: null, connectedAt: "2026-01-02T03:04:05.000Z" };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const WIN = process.platform === "win32";
const until = async (ok, ms = 10000) => { for (const end = Date.now() + ms; !ok(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) return false; return true; };
// accounts: { id: { mode, browsers } plus row fields }. The first one is the default login (no folder of its own).
function world(t, accounts, o = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "byx-chrome-")), logFile = path.join(home, "log.jsonl"), data = path.join(home, "data");
  fs.mkdirSync(data);
  const dirs = {}, rows = [];
  Object.entries(accounts).forEach(([id, a], n) => {
    const { mode, browsers, ...row } = a, dir = path.join(home, n ? ".claude-" + id : ".claude");
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "stand-in.json"), JSON.stringify({ mode, browsers }));
    dirs[id] = n ? dir : null; rows.push({ id, kind: "claude", signedIn: true, ...row });
  });
  const env = { ...process.env, HOME: home, USERPROFILE: home, FAKE_CHROME_LOG: logFile, BYX_SECRET_THING: "no", ANTHROPIC_API_KEY: "no" };
  delete env.CLAUDE_CONFIG_DIR;
  const spawned = [];
  const chrome = load().createChromeBrowsers({ accounts: () => rows, find: () => STAND_IN, env, dirOf: (id) => dirs[id], cwd: data,
    spawn: (program, args, opts) => { const child = cp.spawn(process.execPath, [program, ...args], opts); spawned.push({ program, args, opts, child }); return child; }, ...o });
  const log = () => { try { return fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
  const leftovers = new Set();      // pids a test expects to outlive its check, besides the helpers in the log
  // One hook, in this order: everything that runs in the folder is gone before the folder is removed. Windows refuses to remove a folder a process still works in.
  t.after(async () => {
    chrome.stop();
    for (const l of log()) if (l.helper) leftovers.add(l.helper);
    const pids = [...leftovers], started = spawned.map((s) => s.child);
    for (const p of pids) try { process.kill(p, "SIGKILL"); } catch { /* gone */ }
    assert.ok(await until(() => pids.every((p) => !alive(p)) && started.every((c) => !c.pid || c.exitCode !== null || c.signalCode !== null)), "every process of this test is gone");
    // Windows lets go of a dead process's working folder a moment later and answers EPERM meanwhile, which rmSync's own maxRetries did not wait out
    let held;
    assert.ok(await until(() => { try { fs.rmSync(home, { recursive: true, force: true }); return true; } catch (e) { held = e; return false; } }), String(held));
  });
  return { home, data, dirs, rows, env, chrome, spawned, log, leftovers };
}
const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));
const goneAll = (w) => { for (const l of w.log()) if (l.start) assert.equal(alive(l.pid), false, "no process is left"); if (process.platform !== "win32") assert.deepEqual(pidsWith(STAND_IN, "--claude-in-chrome-mcp").filter((p) => w.log().some((l) => l.pid === p)), []); };

test("two signed-in accounts: one lists its browser with only name, os, local and connectedAt, the other says none; three messages only", async (t) => {
  const w = world(t, { default: { browsers: [BROWSER] }, work: { browsers: [] } });
  const got = byId(await w.chrome.check());
  assert.deepEqual(got.default, { id: "default", state: "ok", browsers: [SHOWN] });
  assert.deepEqual(got.work, { id: "work", state: "none", browsers: [] });
  const starts = w.log().filter((l) => l.start);
  assert.equal(starts.length, 2);
  for (const s of starts) {
    assert.deepEqual(s.args, ["--claude-in-chrome-mcp"]);
    assert.equal(fs.realpathSync(s.cwd), fs.realpathSync(w.data));
    assert.deepEqual(s.envNames.filter((n) => /^(BYX_|ANTHROPIC_)/i.test(n)), []);
    const sent = w.log().filter((l) => l.pid === s.pid && l.got).map((l) => l.got);
    assert.deepEqual(sent.map((m) => m.method), ["initialize", "notifications/initialized", "tools/call"]);
    assert.deepEqual(sent[2].params, { name: "list_connected_browsers", arguments: {} });
  }
  assert.deepEqual(starts.map((s) => s.configDir).sort(), [w.dirs.work, null].sort(), "CLAUDE_CONFIG_DIR is unset for the default account");
  assert.ok(w.spawned.every((s) => !s.opts.shell && s.opts.windowsHide));
  goneAll(w);
});

test("local is left out when claude does not say, and several browsers keep their places", async (t) => {
  const w = world(t, { default: { browsers: [{ name: "a\u0007\u202e<b>", osPlatform: "Linux", isLocal: true }, { name: "b", osPlatform: "macOS", isLocal: false }, { name: "c", onThisComputer: false }, { name: "d", isLocal: true, onThisComputer: true }] } });
  const [r] = await w.chrome.check();
  assert.deepEqual(r.browsers.map((b) => [b.name, b.local, b.connectedAt]), [["a<b>", null, ""], ["b", false, ""], ["c", false, ""], ["d", true, ""]]);
  assert.ok(!JSON.stringify(r).includes("secret-device-id") && !JSON.stringify(r).includes("inUse"));
});

test("a bad answer is timeout or unsupported for that account only, never none, and leaves no process", async (t) => {
  const bad = { garbage: "unsupported", shape: "unsupported", error: "unsupported", exit: "unsupported", "unknown-flag": "unsupported", flood: "unsupported", "bad-init": "unsupported" };
  const w = world(t, { default: { browsers: [BROWSER] }, ...Object.fromEntries(Object.keys(bad).map((m) => [m, { mode: m, browsers: [BROWSER] }])) });
  const got = byId(await w.chrome.check());
  assert.equal(got.default.state, "ok");
  for (const [m, state] of Object.entries(bad)) assert.deepEqual(got[m], { id: m, state, browsers: [] }, m);
  const initPid = w.log().find((l) => l.start && l.configDir === w.dirs["bad-init"]).pid;
  assert.deepEqual(w.log().filter((l) => l.pid === initPid && l.got).map((l) => l.got.method), ["initialize"], "nothing more after a bad initialize");
  goneAll(w);
});

// a check of its own: only the account that never answers gets a short limit, so a slow computer cannot turn the other answers into "timeout"
test("an account that never answers is timeout, and leaves no process", async (t) => {
  const w = world(t, { default: { mode: "hang", browsers: [BROWSER] } }, { limits: { ms: 2000 } });
  assert.deepEqual(await w.chrome.check(), [{ id: "default", state: "timeout", browsers: [] }]);
  goneAll(w);
});

test("an authentication error ends at once", async (t) => {
  const w = world(t, { default: { mode: "auth" } }, { limits: { retryMs: 20 } });
  assert.deepEqual(await w.chrome.check(), [{ id: "default", state: "auth", browsers: [] }]);
  assert.equal(w.log().filter((l) => l.got && l.got.method === "tools/call").length, 1);
  goneAll(w);
});

test("each account gets 25 seconds: a cold start of claude can take over 10", () => {
  assert.equal(load().LIMITS.ms, 25000);
});

test("Chrome not reached yet: the same call is made again; still not reached is unreachable, never unsupported; a sentence for an empty list is none", async (t) => {
  const w = world(t, { default: { mode: "late", browsers: [BROWSER] }, off: { mode: "not-connected" }, empty: { mode: "empty-sentence" } }, { limits: { retryMs: 20 } });
  const got = byId(await w.chrome.check());
  assert.deepEqual(got.default, { id: "default", state: "ok", browsers: [SHOWN] });
  assert.deepEqual(got.off, { id: "off", state: "unreachable", browsers: [] });
  assert.equal(got.empty.state, "none");
  const calls = (id) => { const pid = w.log().find((l) => l.start && l.configDir === w.dirs[id]).pid; return w.log().filter((l) => l.pid === pid && l.got && l.got.method === "tools/call").length; };
  assert.deepEqual([calls("default"), calls("off"), calls("empty")], [2, 4, 1]);
  goneAll(w);
});

test("skipped, signed-out and other tools' accounts start nothing; no claude at all says so", async (t) => {
  const w = world(t, { default: { signedIn: false }, routed: { route: { provider: "x" } }, keyed: {}, gpt: { kind: "codex" } }, { ownKey: (dir) => !!dir && dir.endsWith("keyed") });
  const got = await w.chrome.check();
  assert.deepEqual(got.map((r) => [r.id, r.state]), [["default", "signed_out"], ["routed", "skipped"], ["keyed", "skipped"]]);
  assert.equal(w.spawned.length, 0);
  const none = world(t, { default: {} }, { find: () => null });
  assert.equal((await none.chrome.check())[0].state, "not_installed");
});

test("two callers share one check, and a later one starts a new one", async (t) => {
  const w = world(t, { default: { browsers: [BROWSER] } });
  const [a, b] = await Promise.all([w.chrome.check(), w.chrome.check()]);
  assert.deepEqual(a, b); assert.equal(w.spawned.length, 1);
  await w.chrome.check(); assert.equal(w.spawned.length, 2);
});

test("stop() kills a check that is still running", async (t) => {
  const w = world(t, { default: { mode: "hang" } });
  const running = w.chrome.check();
  while (!w.log().some((l) => l.got)) await new Promise((r) => setTimeout(r, 20));
  w.chrome.stop();
  assert.equal((await running)[0].state, "unsupported");
  goneAll(w);
});

test("Windows: a .cmd starts from a path with spaces, and a path with a percent sign is refused", { skip: process.platform !== "win32" }, async (t) => {
  const w = world(t, { default: {} });
  const bin = path.join(w.home, "with spaces", "claude.cmd"); fs.mkdirSync(path.dirname(bin));
  fs.writeFileSync(bin, '@"' + process.execPath + '" "' + STAND_IN + '" %*\r\n');
  const env = { ...process.env, HOME: w.home, USERPROFILE: w.home };
  delete env.CLAUDE_CONFIG_DIR;
  const make = (find) => load().createChromeBrowsers({ accounts: () => [{ id: "default", kind: "claude", signedIn: true }], find: () => find, env, dirOf: () => null, cwd: w.data });
  assert.equal((await make(bin).check())[0].state, "none");
  assert.equal((await make(path.join(w.home, "100%", "claude.cmd")).check())[0].state, "unsupported");
});

test("a claude that exits and leaves a helper holding its output settles at once, not after the limit", async (t) => {
  const w = world(t, { default: { mode: "orphan" }, away: { mode: "orphan-away" } }, { limits: { ms: 8000 } });
  const got = byId(await w.chrome.check());
  assert.deepEqual([got.default.state, got.away.state], ["unsupported", "unsupported"]);
  assert.equal(w.log().filter((l) => l.helper).length, 2);      // world() ends them
  // the one still in claude's process group goes with it (one that left the group, and any on Windows, is out of reach)
  if (!WIN) { const own = w.log().find((l) => l.start && !l.configDir).pid; assert.ok(await until(() => !alive(w.log().find((l) => l.pid === own && l.helper).helper), 3000), "the helper is gone"); }
});

test("stop() kills the whole group before it returns, also a claude that already answered", { skip: WIN }, async (t) => {
  for (const mode of ["stubborn", "linger"]) {
    const w = world(t, { default: { mode, browsers: [BROWSER] } });
    // a process of its own that exits right after stop(), as the server does: nothing asynchronous runs after it
    const script = `const fs = require("fs"), cp = require("child_process");
const [mod, standIn, data, logFile] = process.argv.slice(1);
const chrome = require(mod).createChromeBrowsers({ accounts: () => [{ id: "default", kind: "claude", signedIn: true }], find: () => standIn, dirOf: () => null, cwd: data,
  spawn: (program, args, opts) => cp.spawn(process.execPath, [program, ...args], opts) });
chrome.check();
const read = () => { try { return fs.readFileSync(logFile, "utf8"); } catch { return ""; } };
setInterval(() => { if (read().includes('"tools/call"') || (read().includes('"got"') && process.env.STUBBORN)) setTimeout(() => { chrome.stop(); process.exit(0); }, 100); }, 20);`;
    const r = cp.spawnSync(process.execPath, ["-e", script, path.join(__dirname, "..", "src", "accounts", "chrome-browsers.ts"), STAND_IN, w.data, w.env.FAKE_CHROME_LOG], { env: { ...w.env, STUBBORN: mode === "stubborn" ? "1" : "" }, timeout: 15000 });
    const pid = w.log().find((l) => l.start)?.pid; if (pid) w.leftovers.add(pid);
    assert.equal(r.status, 0, String(r.stderr));
    assert.ok(await until(() => !alive(pid), 2000), mode);
  }
});

test("a check running for an older list of accounts is not shared with a caller after an account was added", async (t) => {
  const w = world(t, { default: { browsers: [BROWSER] } });
  const first = w.chrome.check();
  w.dirs.work = path.join(w.home, ".claude-work"); fs.mkdirSync(w.dirs.work);
  w.rows.push({ id: "work", kind: "claude", signedIn: true });
  const second = w.chrome.check(), third = w.chrome.check();
  assert.deepEqual((await second).map((r) => r.id), ["default", "work"]);
  assert.deepEqual((await first).map((r) => r.id), ["default"]);
  assert.deepEqual(await third, await second);
  assert.equal(w.spawned.length, 3, "the same list shares one check");
});

test("under WSL, 'another operating system' does not mean another computer", async (t) => {
  const browsers = [{ name: "a", isLocal: false }, { name: "b", onThisComputer: false }];
  const w = world(t, { default: { browsers } }, { wsl: true });
  assert.deepEqual((await w.chrome.check())[0].browsers.map((b) => b.local), [null, false]);
  const { isWsl } = load();
  assert.equal(isWsl({ WSL_DISTRO_NAME: "Ubuntu" }, "6.6.0", "linux"), true);
  assert.equal(isWsl({}, "5.15.0-microsoft-standard-WSL2", "linux"), true);
  assert.equal(isWsl({}, "6.12.0-amd64", "linux"), false);
  assert.equal(isWsl({ WSL_DISTRO_NAME: "Ubuntu" }, "10.0.26100", "win32"), false);
});

const URL_ = "/api/v2/logins/chrome-browsers", JSON_H = { "content-type": "application/json", "x-byx": "1" };
// The real server.js with one signed-in account and the stand-in as its claude.
async function serve(t, { mode, devices } = {}) {
  let logFile = "";
  const s = await startServer(t, {
    env: (home) => {
      logFile = path.join(home, "log.jsonl");
      return { BYX_CLAUDE_BIN: path.join(home, WIN ? "claude.cmd" : "claude"), FAKE_CHROME_LOG: logFile };
    },
    setup: (home) => {
      const bin = path.join(home, WIN ? "claude.cmd" : "claude");
      fs.writeFileSync(bin, WIN ? '@"' + process.execPath + '" "' + STAND_IN + '" %*\r\n' : "#!/bin/sh\nexec '" + process.execPath + "' '" + STAND_IN + "' \"$@\"\n", { mode: 0o755 });
      fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
      fs.writeFileSync(path.join(home, ".claude", "stand-in.json"), JSON.stringify({ mode, browsers: [BROWSER] }));
      fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "acc-1", emailAddress: "you@example.com" } }));
      if (devices) { fs.mkdirSync(path.join(home, "data"), { recursive: true }); fs.writeFileSync(path.join(home, "data", "devices.json"), JSON.stringify({ v: 1, devices })); }
    },
  });
  const log = () => { try { return fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
  return { s, log, starts: () => log().filter((l) => l.start).length };
}

test("the route: asks, ignores the body, needs CSRF and write access, and audits without names", async (t) => {
  const { s, starts } = await serve(t);
  const url = URL_, json = JSON_H;
  assert.equal((await s.req("GET", "/api/v2/logins")).status, 200);
  assert.equal(starts(), 0, "loading the page's data starts no claude");
  const noCsrf = await request(s.port, "POST", url, { ...ID, ...json, "x-csrf-token": "wrong" }, "{}");
  assert.equal(noCsrf.status, 403);
  assert.equal((await s.req("POST", url, { "content-type": "application/json" }, "{}")).status, 403, "no write header");
  assert.equal(starts(), 0);
  const r = await s.req("POST", url, json, JSON.stringify({ accounts: [{ id: "x", folder: "/nowhere" }] }));
  assert.equal(r.status, 200, r.body);
  assert.deepEqual(r.json, { ok: true, accounts: [{ id: "default", state: "ok", browsers: [SHOWN] }] });
  const audit = fs.readdirSync(s.data, { recursive: true }).map((f) => path.join(s.data, String(f))).filter((f) => /audit/i.test(f) && fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, "utf8")).join("");
  assert.match(audit, /Asked 1 Claude account which Chrome browsers are connected/);
  assert.ok(!audit.includes("device-a") && !audit.includes("secret-device-id"));
  assert.ok(!s.output().includes("device-a"));
});

test("the route: a Read only paired device cannot make the POST, and nothing starts", async (t) => {
  const dev = newDevice(), id = "devReadOnly1", machine = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.5.5.5" };      // helpers/whois-stub.js: d-100-5-5-5
  const { s, starts } = await serve(t, { devices: [{ id, name: "Tablet", os: "linux", publicKey: dev.publicKey, login: "me@example.com", tailnetDevice: "d-100-5-5-5", pairedAt: Date.now(), confirmedAt: Date.now(), lastSeen: null, scope: "read" }] });
  const post = (p, headers, body) => request(s.port, "POST", p, { ...machine, ...JSON_H, ...headers }, body);
  const c = await post(P.DEVICE_ROUTES.challenge, {}, JSON.stringify({ deviceId: id })); assert.equal(c.status, 200, c.body);
  const tk = await post(P.DEVICE_ROUTES.token, {}, JSON.stringify({ deviceId: id, challenge: c.json.challenge, signature: dev.sign("token", id, c.json.challenge) })); assert.equal(tk.status, 200, tk.body);
  const r = await post(URL_, { authorization: "Bearer " + tk.json.token }, "{}");
  assert.equal(r.status, 403, r.body);
  assert.match(r.body, /Read only/);
  assert.equal(starts(), 0);
});

test("ending the real server during a check leaves no stand-in running", async (t) => {
  // on Linux and macOS one that ignores SIGTERM and a closed input; Windows has neither a SIGTERM nor an exit handler here, so one that leaves when its input closes
  const { s, log } = await serve(t, { mode: WIN ? "hang" : "stubborn" });
  s.req("POST", URL_, JSON_H, "{}").catch(() => { /* the server goes away first */ });
  assert.ok(await until(() => log().some((l) => l.got)), "the check started");
  const pid = log().find((l) => l.start).pid;
  try {
    const exited = new Promise((r) => s.proc.once("exit", r));
    s.proc.kill("SIGTERM"); await exited;
    assert.ok(await until(() => !alive(pid), 5000), "the stand-in is gone");
  } finally {      // before startServer's own cleanup removes the folder it runs in
    if (alive(pid)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } await until(() => !alive(pid), 5000); }
  }
});
