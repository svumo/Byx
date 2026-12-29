// npm start (start.js): the first-run wizard, the config file, the server environment, and the prebuilt-UI check. Every outside program is a fake here:
// no real tailscale, claude, browser, ACL tool or server is started.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const { EventEmitter } = require("events");
const start = require("../server/start");
const { supervise } = require("../server/supervise");
const { compareDirs } = require("../scripts/web-check");

const ROOT = path.join(__dirname, "..");
const TS_BIN = "tailscale-fake";
const tsJson = (o = {}) => JSON.stringify({ BackendState: "Running", Self: { UserID: 7, DNSName: "box.example.ts.net." }, User: { 7: { LoginName: "Me@Example.com" } }, CertDomains: ["box.example.ts.net"], ...o });
const SETUP = "http://127.0.0.1:8601/setup?token=abc_DEF-123";

// One run of start.run() with everything fake. h.out / h.err are what it printed, h.calls every execFile, h.sup the supervisor options it was started with.
function harness(t, o = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "byx-start-")); t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, "Documents", "github"), { recursive: true });
  const h = { home, dataDir: path.join(home, "data"), out: [], err: [], calls: [], sup: null, stopped: 0, saved: [], asked: [], builds: [] };
  const answers = o.answers || [];
  const tsReply = o.tailscale === undefined ? { stdout: tsJson() } : o.tailscale;
  const lines = o.lines || ["byx on 127.0.0.1:8601", "SETUP REQUIRED: the second factor is not set up, so Byx is closed. On THIS computer open  " + SETUP + "  (one-time address)", "security: logins=me@example.com devices=ANY second-factor=off"];
  h.deps = {
    env: { PATH: "x", TAILSCALE_BIN: TS_BIN, ...(o.env || {}) }, platform: o.platform || "linux", nodeVersion: o.node || "24.1.0", home, dataDir: h.dataDir,
    isTTY: !!o.tty, out: (s) => h.out.push(s), err: (s) => h.err.push(s), readyMs: 500,
    findClaude: () => (o.claude === null ? null : "claude"),
    findAgent: (name) => (o.agents || {})[name] || null,
    execFile: async (file, args, opts = {}) => {
      h.calls.push({ file, args, opts });
      assert.ok(Array.isArray(args), "arguments are an array, never a command string"); assert.ok(!opts.shell, "no shell");
      if (file === "claude") { if (o.claudeFails) throw Object.assign(new Error("boom"), { code: 1 }); return { stdout: "2.1.0 (Claude Code)\n", stderr: "" }; }
      if (file === TS_BIN && args[0] === "status") { if (tsReply instanceof Error) throw tsReply; return tsReply; }
      return { stdout: "", stderr: "" };                                // tailscale serve, explorer.exe
    },
    prompter: o.tty ? { ask: async (q, def = "") => { h.asked.push(q); const a = answers.shift(); return a === undefined ? def : (String(a).trim() || def); }, close() {} } : { ask() { throw new Error("must not ask"); }, close() {} },
    startSupervisor: (opts) => { h.sup = opts; setImmediate(() => lines.forEach((l) => opts.onLine(l))); return { stop() { h.stopped++; }, pid: () => 1 }; },
    secure: { lockDownDir: (d) => h.saved.push(["dir", d]), writeSecretFile: (f, data) => { h.saved.push(["file", f]); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); } },
    ui: { state: () => o.uiState || "ok", build: (opts) => { h.builds.push(opts); return o.buildFails ? 1 : 0; } },
    ...(o.deps || {}),
  };
  h.run = (argv = []) => start.run(argv, h.deps);
  h.text = () => h.out.join("\n") + "\n" + h.err.join("\n");
  h.config = () => JSON.parse(fs.readFileSync(path.join(h.dataDir, "config.json"), "utf8"));
  return h;
}

test("Node older than 24 stops at once, says so, and starts nothing", async (t) => {
  const h = harness(t, { node: "22.11.0" });
  const r = await h.run(["--yes"]);
  assert.equal(r.code, 1); assert.match(h.text(), /Node 22\.11\.0 is too old/); assert.match(h.text(), /Node 24/);
  assert.equal(h.sup, null); assert.equal(h.calls.length, 0, "no other check ran"); assert.equal(fs.existsSync(path.join(h.dataDir, "config.json")), false);
});

test("a plain start builds a missing or stale console before the checks print; not for --doctor, --install-service or under a service", async (t) => {
  for (const uiState of ["missing", "stale"]) {
    const h = harness(t, { uiState });
    assert.equal((await h.run(["--yes"])).code, 0); assert.equal(h.builds.length, 1, uiState);
  }
  const current = harness(t); await current.run(["--yes"]); assert.equal(current.builds.length, 0);
  for (const [argv, env] of [[["--doctor"], {}], [["--install-service"], {}], [["--help"], {}], [["--yes"], { INVOCATION_ID: "x" }], [["--yes"], { XPC_SERVICE_NAME: "com.byx.server" }]]) {
    const h = harness(t, { uiState: "stale", env, platform: env.XPC_SERVICE_NAME ? "darwin" : "linux" });
    await h.run(argv); assert.equal(h.builds.length, 0, argv[0] + " " + Object.keys(env));
  }
});

test("a failed build only warns: the server starts anyway", async (t) => {
  const h = harness(t, { uiState: "missing", buildFails: true });
  const r = await h.run(["--yes"]);
  assert.equal(r.code, 0); assert.ok(h.sup); assert.match(h.text(), /\[warn\].*could not be built.*starts anyway/);
});

test("the doctor says the console build is present, out of date or missing, and names npm ci", async (t) => {
  for (const [uiState, status, re] of [["ok", "ok", /present and current/], ["stale", "warn", /out of date.*npm ci/], ["missing", "warn", /missing.*npm ci/]]) {
    const r = await harness(t, { uiState }).run(["--doctor"]), ui = r.checks.find((c) => c.id === "ui");
    assert.equal(ui.status, status, uiState); assert.match(ui.text, re);
  }
});

test("a console build that cannot be checked is a warning: --doctor finishes and the server starts", async (t) => {
  const ui = { state() { throw Object.assign(new Error("EACCES: permission denied, open 'web/src/main.js'"), { code: "EACCES" }); }, build: () => 1 };
  const r = await harness(t, { deps: { ui } }).run(["--doctor"]), c = r.checks.find((x) => x.id === "ui");
  assert.equal(c.status, "warn"); assert.match(c.text, /could not be checked.*EACCES.*main\.js/);
  const h = harness(t, { deps: { ui } });
  assert.equal((await h.run(["--yes"])).code, 0); assert.ok(h.sup);
});

test("claude missing: how to install it is printed, and the run goes on with only a warning", async (t) => {
  const h = harness(t, { claude: null });
  const r = await h.run(["--yes"]);
  assert.equal(r.code, 0); assert.match(h.text(), /\[warn\].*claude command was not found/); assert.match(h.text(), /npm install -g @anthropic-ai\/claude-code/); assert.match(h.text(), /BYX_CLAUDE_BIN/);
  assert.ok(h.sup, "the server was started anyway"); assert.equal(h.calls.some((c) => c.file === "claude"), false, "nothing to run when it is not found");
});

test("claude found: it is asked --version through execFile, no shell", async (t) => {
  const h = harness(t);
  await h.run(["--yes"]);
  const c = h.calls.find((x) => x.file === "claude"); assert.deepEqual(c.args, ["--version"]); assert.match(h.text(), /Claude Code 2\.1\.0/);
  const bad = harness(t, { claudeFails: true }); const r = await bad.run(["--yes"]);
  assert.equal(r.code, 0); assert.match(bad.text(), /did not answer --version/);
});

test("claude, copilot and codex are all checked, on Windows too; copilot and codex are optional and say how to install them", async (t) => {
  const h = harness(t, { platform: "win32", agents: { codex: "C:\\tools\\codex.cmd" } });
  const r = await h.run(["--doctor"]), by = (id) => r.checks.find((c) => c.id === id) || {};
  assert.equal(by("claude").status, "ok");
  assert.deepEqual(by("copilot"), { id: "copilot", status: "ok", text: "copilot: not found (optional) - npm i -g @github/copilot" });
  assert.deepEqual(by("codex"), { id: "codex", status: "ok", text: "codex: C:\\tools\\codex.cmd" });
  assert.equal(h.calls.some((c) => /codex|copilot/.test(c.file)), false, "only looked for, never run");
  const none = harness(t, { platform: "win32" }); const r2 = await none.run(["--doctor"]);
  assert.match(r2.checks.find((c) => c.id === "codex").text, /not found \(optional\) - npm i -g @openai\/codex/);
});

test("a terminal that cannot find claude says how to install it, like copilot and codex", () => {
  const { createClaude } = require("../src/terminals/agents/claude.ts");
  const a = createClaude({ nodeBin: "node", hookScript: "h", permScript: "p", permHook: false, permDir: () => "d", modes: () => [], allowBypass: false, accountEnv: () => ({}), browser: null, log() {}, fail: (m) => new Error(m) });
  assert.match(a.notFound, /npm i -g @anthropic-ai\/claude-code/);
  assert.match(a.notFound, /BYX_CLAUDE_BIN/);
});

test("tailscale missing: warned, and with no login to default to nothing is written and the server is not started", async (t) => {
  const h = harness(t, { tailscale: Object.assign(new Error("nope"), { code: "ENOENT" }) });
  const r = await h.run(["--yes"]);
  assert.equal(r.code, 1); assert.match(h.text(), /Tailscale was not found/); assert.match(h.text(), /tailscale\.com\/download/); assert.match(h.text(), /No allowed login/);
  assert.equal(h.sup, null); assert.equal(fs.existsSync(path.join(h.dataDir, "config.json")), false);
});

test("tailscale logged out: says so, and BYX_ALLOWED from the environment still lets the setup finish", async (t) => {
  const out = JSON.stringify({ BackendState: "NeedsLogin" });
  const h = harness(t, { tailscale: Object.assign(new Error("exit 1"), { code: 1, stdout: out }), env: { BYX_ALLOWED: "Env@Example.com" } });
  const r = await h.run(["--yes"]);
  assert.match(h.text(), /not signed in/); assert.equal(r.code, 0);
  assert.deepEqual(h.config().allowed, ["env@example.com"]); assert.deepEqual(h.config().hosts, []);
  const h2 = harness(t, { tailscale: { stdout: out } }); assert.equal((await h2.run(["--yes"])).code, 1);
});

test("first run with --yes: the config is created from the detected Tailscale login and the defaults, and the server starts", async (t) => {
  const h = harness(t, { tty: true });                               // a terminal, but --yes: no question may be asked
  const r = await h.run(["--yes"]);
  assert.equal(r.code, 0); assert.equal(h.asked.length, 0);
  assert.deepEqual(h.config(), { version: 1, allowed: ["me@example.com"], devices: [], port: 8601, projects: path.join(h.home, "Documents", "github"), hosts: ["box.example.ts.net"] });
  assert.match(h.text(), /signed in as me@example\.com, this machine is box\.example\.ts\.net/);
  assert.ok(h.sup && r.supervisor, "the supervisor was started");
  const bare = harness(t); fs.rmSync(path.join(bare.home, "Documents"), { recursive: true });
  await bare.run(["--yes"]); assert.equal(bare.config().projects, bare.home, "no Documents/github: the home folder");
});

test("no terminal behaves like --yes", async (t) => {
  const h = harness(t, { tty: false }); const r = await h.run([]);
  assert.equal(r.code, 0); assert.match(h.text(), /no terminal/); assert.deepEqual(h.config().allowed, ["me@example.com"]);
});

test("the config file is written through the ACL helper (owner-only) and the data folder is locked", async (t) => {
  const h = harness(t); await h.run(["--yes"]);
  assert.deepEqual(h.saved, [["dir", h.dataDir], ["file", path.join(h.dataDir, "config.json")]]);
  // and the real helper, with a recording icacls: the file is locked while still empty, by SID, inheritance removed, before it is filled
  const real = harness(t); const calls = [];
  real.deps.secure = require("../server/secure-file"); real.deps.secureOpts = { platform: "win32", sid: "S-1-5-21-1-2-3-1001", execFileSync: (f, a) => { calls.push([path.basename(f).toLowerCase(), a]); } };
  await real.run(["--yes"]);
  const lock = calls.filter(([f]) => f === "icacls.exe");
  assert.ok(lock.some(([, a]) => /config\.json\.\d+\.tmp$/.test(a[0]) && a.includes("/inheritance:r") && a.includes("*S-1-5-21-1-2-3-1001:F")), "icacls restricted the config file: " + JSON.stringify(lock));
  assert.ok(lock.some(([, a]) => a[0] === real.dataDir), "and the data folder");
  assert.ok(fs.existsSync(path.join(real.dataDir, "config.json")));
});

test("the config holds no secret: only login(s), devices, port, projects folder, https name", async (t) => {
  const h = harness(t, { env: { ANTHROPIC_API_KEY: "sk-ant-api03-" + "a".repeat(40), BYX_TOTP: "C:\\secret\\totp" } }); await h.run(["--yes"]);
  assert.deepEqual(Object.keys(h.config()).sort(), ["allowed", "devices", "hosts", "port", "projects", "version"]);
  assert.doesNotMatch(fs.readFileSync(path.join(h.dataDir, "config.json"), "utf8"), /sk-ant|secret|totp/i);
});

test("the server gets the config as BYX_* environment (and the data folder)", async (t) => {
  const h = harness(t, { tty: true, answers: ["a@example.com, B@example.com", "pc-one, pc-two", "8610", path.join(os.tmpdir())] });
  await h.run(["--reconfigure"]);
  const e = h.sup.env;
  assert.equal(e.BYX_ALLOWED, "a@example.com,b@example.com"); assert.equal(e.BYX_DEVICES, "pc-one,pc-two"); assert.equal(e.PORT, "8610");
  assert.equal(e.BYX_PROJECTS, os.tmpdir()); assert.equal(e.BYX_HOSTS, "box.example.ts.net"); assert.equal(e.BYX_DATA, h.dataDir);
  assert.equal(h.sup.cwd, ROOT); assert.equal(h.sup.logFile, path.join(h.dataDir, "server.log"));
});

test("environment variables always win over the config (a set, non-empty variable); an empty one does not", async (t) => {
  const h = harness(t); await h.run(["--yes"]); h.sup = null;
  const cfg = h.config(); cfg.devices = ["from-config"]; cfg.port = 8700; fs.writeFileSync(path.join(h.dataDir, "config.json"), JSON.stringify(cfg));
  h.deps.env = { ...h.deps.env, BYX_ALLOWED: "Boss@Example.com", PORT: "9000", BYX_DEVICES: "", BYX_PROJECTS: "C:\\elsewhere" };
  const r = await h.run([]);
  assert.equal(r.code, 0); assert.equal(h.sup.env.BYX_ALLOWED, "Boss@Example.com"); assert.equal(h.sup.env.PORT, "9000"); assert.equal(h.sup.env.BYX_PROJECTS, "C:\\elsewhere");
  assert.equal(h.sup.env.BYX_DEVICES, "from-config", "empty means unset");
});

test("a second run skips the wizard (even on a terminal), checks again, and starts the server", async (t) => {
  const h = harness(t, { tty: true });
  await h.run(["--yes"]); const before = fs.readFileSync(path.join(h.dataDir, "config.json"), "utf8"); const savedBefore = h.saved.length; h.out.length = 0; h.calls.length = 0; h.sup = null;
  const r = await h.run([]);
  assert.equal(r.code, 0); assert.equal(h.saved.length, savedBefore, "nothing rewritten"); assert.equal(fs.readFileSync(path.join(h.dataDir, "config.json"), "utf8"), before);
  assert.equal(h.asked.filter((q) => /login|Port|Folder|devices/i.test(q)).length, 0, "no setup question");
  assert.ok(h.calls.some((c) => c.file === "claude") && h.calls.some((c) => c.file === TS_BIN), "the checks ran again"); assert.ok(h.sup, "and the server started");
  assert.doesNotMatch(h.text(), /First-run setup/);
});

test("--reconfigure asks again, with the saved answers as the defaults", async (t) => {
  const h = harness(t, { tty: true, answers: ["first@example.com", "", "8650"] });
  await h.run(["--reconfigure"]); assert.deepEqual(h.config().allowed, ["first@example.com"]); assert.equal(h.config().port, 8650);
  const h2 = harness(t, { tty: true }); h2.dataDir = h.dataDir; h2.deps.dataDir = h.dataDir; h2.deps.env.BYX_DATA = undefined;
  await h2.run(["--reconfigure"]);
  assert.deepEqual(h.config().allowed, ["first@example.com"], "Enter kept the saved login (not the detected one)"); assert.equal(h.config().port, 8650);
});

test("the wizard asks the four questions, shows defaults, re-asks a bad port, and refuses an empty login", async (t) => {
  const h = harness(t, { tty: true, answers: ["", "", "not-a-port", "70000", "8611", ""] });
  const r = await h.run([]);
  assert.equal(r.code, 0); assert.equal(h.config().port, 8611); assert.deepEqual(h.config().allowed, ["me@example.com"], "Enter confirmed the detected login");
  assert.equal(h.asked.filter((q) => /Port/.test(q)).length, 3);
  const none = harness(t, { tty: true, tailscale: Object.assign(new Error("x"), { code: "ENOENT" }), answers: ["", "", ""] });
  const r2 = await none.run([]); assert.equal(r2.code, 1); assert.match(none.text(), /Setup stopped/); assert.equal(none.sup, null);
});

test("the server must still refuse to start with no allowed login: an empty config does not start it", async (t) => {
  const h = harness(t, { tailscale: { stdout: tsJson() } });
  fs.mkdirSync(h.dataDir, { recursive: true }); fs.writeFileSync(path.join(h.dataDir, "config.json"), JSON.stringify({ allowed: [], port: 8601 }));
  const r = await h.run([]); assert.equal(r.code, 1); assert.equal(h.sup, null); assert.match(h.text(), /No allowed login/);
  const bad = harness(t); fs.mkdirSync(bad.dataDir, { recursive: true }); fs.writeFileSync(path.join(bad.dataDir, "config.json"), "{nope");
  const r2 = await bad.run([]); assert.equal(r2.code, 1); assert.match(bad.text(), /not valid JSON/);
});

test("--doctor prints the checks only: no config written, nothing started", async (t) => {
  const h = harness(t); const r = await h.run(["--doctor"]);
  assert.equal(r.code, 0); assert.match(h.text(), /\[ok\]\s+Node 24/); assert.match(h.text(), /No config yet/); assert.equal(h.sup, null); assert.equal(fs.existsSync(h.dataDir), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts.doctor, "node server/start.js --doctor");
  const bad = await harness(t, { node: "20.0.0" }).run(["--doctor"]); assert.equal(bad.code, 1);
});

test("an unknown option is an error with the usage text", async (t) => {
  const h = harness(t); const r = await h.run(["--wat"]); assert.equal(r.code, 2); assert.match(h.text(), /unknown option: --wat/); assert.match(h.text(), /--reconfigure/); assert.equal(h.sup, null);
  assert.match(h.text(), /--install-service {4}Linux: [^\n]*systemd[^\n]*macOS: as a launchd user agent/, "the usage names both service systems"); assert.match(h.text(), /--uninstall-service {2}Linux and macOS/);
});

test("--install-service refuses on Windows only: Linux and macOS take it, and a refusal runs nothing", async (t) => {
  const win = harness(t, { platform: "win32", env: { BYX_ALLOWED: "a@example.com" } }); assert.equal((await win.run(["--install-service"])).code, 2); assert.match(win.text(), /Linux \(a systemd user service\) and macOS \(a launchd user agent\)/); assert.equal(win.calls.length, 0);
  for (const platform of ["linux", "darwin"]) {
    const h = harness(t, { platform, env: { BYX_ALLOWED: "a@example.com" }, deps: { uid: 1000, nodePath: "/opt/node/bin/node", loginShell: "/bin/zsh" } });
    Object.assign(h.deps.secure, { createLockedFile: (f) => { h.saved.push(["new", f]); fs.writeFileSync(f, ""); return true; }, lockDownFile: (f) => h.saved.push(["lock", f]) });
    assert.equal((await h.run(["--install-service"])).code, 0, platform + ": " + h.text()); assert.doesNotMatch(h.text(), /is for Linux/, platform + " is not refused");
    assert.ok(fs.existsSync(platform === "darwin" ? path.join(h.home, "Library", "LaunchAgents", "com.byx.server.plist") : path.join(h.home, ".config", "systemd", "user", "byx.service")), platform + ": its own service file");
  }
});

test("--install-service: the unit starts server.js on the pre-stripped TypeScript (ts-hook.js) unless BYX_PRESTRIP=0", { skip: process.platform === "win32" && "systemd and launchd files hold POSIX paths and only exist on Linux and macOS" }, async (t) => {
  for (const [env, hook] of [[{}, true], [{ BYX_PRESTRIP: "0" }, false]]) {
    const h = harness(t, { env: { BYX_ALLOWED: "a@example.com", ...env }, deps: { uid: 1000, nodePath: "/opt/node/bin/node" } });
    Object.assign(h.deps.secure, { createLockedFile: (f) => { fs.writeFileSync(f, ""); return true; }, lockDownFile: () => {} });
    assert.equal((await h.run(["--install-service"])).code, 0, h.text());
    const exec = /^ExecStart=(.*)$/m.exec(fs.readFileSync(path.join(h.home, ".config", "systemd", "user", "byx.service"), "utf8"))[1];
    assert.equal(/--require \S*server\/ts-hook\.js /.test(exec), hook, JSON.stringify(env) + ": " + exec);
    assert.match(exec, /server\.js"?$/);
  }
});

test("setup address: printed prominently with 3 short steps; the browser is opened only after y, only on Windows, only for the exact loopback address", async (t) => {
  const explorer = (h) => h.calls.filter((c) => /explorer\.exe$/i.test(c.file));
  const yes = harness(t, { tty: true, platform: "win32", env: { SystemRoot: "C:\\Windows" }, answers: ["", "", "", "", "y", "n"] });
  await yes.run(["--reconfigure"]);
  assert.match(yes.text(), /={20,}\n\s+ONE MORE THING[\s\S]*http:\/\/127\.0\.0\.1:8601\/setup\?token=abc_DEF-123[\s\S]*\n\s+1\. [\s\S]*\n\s+2\. [\s\S]*\n\s+3\. [\s\S]*={20,}/);
  assert.equal(explorer(yes).length, 1); assert.deepEqual(explorer(yes)[0].args, [SETUP]); assert.equal(path.win32.basename(explorer(yes)[0].file).toLowerCase(), "explorer.exe");
  const no = harness(t, { tty: true, platform: "win32", env: { SystemRoot: "C:\\Windows" } }); await no.run(["--reconfigure"]);
  assert.equal(explorer(no).length, 0, "the default is No");
  const linux = harness(t, { tty: true, platform: "linux", answers: ["", "", "", "", "y"] }); await linux.run(["--reconfigure"]);
  assert.equal(linux.asked.some((q) => /browser/i.test(q)), false, "no browser question off Windows"); assert.equal(explorer(linux).length, 0);
  const nonTty = harness(t, { platform: "win32" }); await nonTty.run(["--yes"]); assert.equal(explorer(nonTty).length, 0, "--yes never opens a browser");
  for (const bad of ["SETUP REQUIRED: open http://evil.example/setup?token=abc", "SETUP REQUIRED: open http://127.0.0.1:9999/setup?token=abc", "SETUP REQUIRED: open https://127.0.0.1:8601/setup?token=abc", "SETUP REQUIRED: open http://127.0.0.1:8601/other?token=abc"]) {
    const h = harness(t, { tty: true, platform: "win32", env: { SystemRoot: "C:\\Windows" }, answers: ["", "", "", "", "y", "y"], lines: ["byx on 127.0.0.1:8601", bad, "security: x"] });
    await h.run(["--reconfigure"]); assert.equal(explorer(h).length, 0, "not opened: " + bad); assert.doesNotMatch(h.text(), /ONE MORE THING/);
  }
});

test("the exact tailscale serve line is printed with the https name; it runs only after an explicit y", async (t) => {
  const h = harness(t); await h.run(["--yes"]);
  assert.match(h.text(), /tailscale serve --bg --https=8443 http:\/\/127\.0\.0\.1:8601/); assert.match(h.text(), /https:\/\/box\.example\.ts\.net:8443\//);
  assert.equal(h.calls.some((c) => c.args[0] === "serve"), false, "--yes does not publish");
  const def = harness(t, { tty: true }); await def.run(["--reconfigure"]); assert.equal(def.calls.some((c) => c.args[0] === "serve"), false, "default N");
  const go = harness(t, { tty: true, answers: ["", "", "8620", "", "y"] }); await go.run(["--reconfigure"]);
  const s = go.calls.find((c) => c.args[0] === "serve"); assert.ok(s, "ran after y"); assert.equal(s.file, TS_BIN); assert.deepEqual(s.args, ["serve", "--bg", "--https=8443", "http://127.0.0.1:8620"]);
  assert.match(go.text(), /tailscale serve --bg --https=8443 http:\/\/127\.0\.0\.1:8620/);
  const failing = harness(t, { tty: true, answers: ["", "", "", "", "y"], deps: { execFile: async (f, a) => { if (a[0] === "serve") throw Object.assign(new Error("denied"), { stderr: "serve: not allowed\nmore" }); if (a[0] === "status") return { stdout: tsJson() }; return { stdout: "1.0" }; } } });
  const r = await failing.run(["--reconfigure"]); assert.equal(r.code, 0); assert.match(failing.text(), /tailscale serve did not work: serve: not allowed/);
});

test("already set up: no setup box, it says so", async (t) => {
  const h = harness(t, { lines: ["byx on 127.0.0.1:8601", "security: logins=me@example.com devices=ANY second-factor=on"] }); await h.run(["--yes"]);
  assert.doesNotMatch(h.text(), /ONE MORE THING/); assert.match(h.text(), /second factor is already set up/);
});

test("it never prints secrets from the environment, and the programs it runs do not inherit them", async (t) => {
  const secrets = ["sk-ant-api03-" + "s".repeat(30), "tskey-auth-" + "t".repeat(20), "totp-secret-value-1234", "ghp_" + "g".repeat(30)];
  const h = harness(t, { tty: true, env: { ANTHROPIC_API_KEY: secrets[0], TS_AUTHKEY: secrets[1], BYX_TOTP: secrets[2], GITHUB_TOKEN: secrets[3] } });
  await h.run(["--reconfigure"]);
  for (const s of secrets) { assert.ok(!h.text().includes(s), "printed a secret"); assert.ok(!fs.readFileSync(path.join(h.dataDir, "config.json"), "utf8").includes(s)); }
  // the real execFile helper: no shell (an argument stays one argument) and no BYX_* / TAILSCALE_* / TOTP in the child's environment
  const d = start.makeDeps({ env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, BYX_ALLOWED: "x@example.com", BYX_TOTP: "p", TAILSCALE_BIN: "t", TS_AUTHKEY: "k", KEEP_ME: "1" } });
  const r = await d.execFile(process.execPath, ["-e", "process.stdout.write(JSON.stringify({a:process.argv[1],k:Object.keys(process.env)}))", "x & echo injected"]);
  const j = JSON.parse(r.stdout); assert.equal(j.a, "x & echo injected");
  for (const k of ["BYX_ALLOWED", "BYX_TOTP", "TAILSCALE_BIN", "TS_AUTHKEY"]) assert.ok(!j.k.includes(k), k + " must not reach the child");
  assert.ok(j.k.includes("KEEP_ME"));
});

test("start.js and supervise.js use execFile/spawn with argument arrays only: no shell strings", () => {
  for (const f of ["server/start.js", "server/supervise.js"]) {
    const src = fs.readFileSync(path.join(ROOT, f), "utf8");
    assert.doesNotMatch(src, /\bcp\.exec(?:Sync)?\(|\bchild_process\.exec(?:Sync)?\(/, f + " has no exec()"); assert.doesNotMatch(src, /shell:\s*true/, f + " has no shell:true");
  }
});

test("the old launcher flow is gone and the scripts are the short ones", () => {
  assert.equal(fs.existsSync(path.join(ROOT, "run.example.bat")), false);
  const p = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts;
  for (const k of ["start", "doctor", "test", "web:install", "web:build", "web:check"]) assert.ok(p[k], "script " + k);
  assert.equal(p.start, "node server/start.js"); assert.equal(p["web:check"], "node scripts/web-check.js");
  const ig = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8").split(/\r?\n/).map((l) => l.trim());
  for (const e of ["data/", "run.bat", "local/"]) assert.ok(ig.includes(e), ".gitignore has " + e);
  assert.ok(ig.some((l) => /config\.json$/.test(l)), ".gitignore covers config.json"); assert.ok(ig.includes("public/v2/"), ".gitignore keeps the built console out");
  assert.equal(p.postinstall, "node server/build-console.js"); assert.equal(p["web:build"], "node server/build-console.js --force");
});

// ---- the supervisor
test("supervise: pipes the server's output line by line, restarts it after it exits, and stop() ends the loop", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-sup-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kids = [], spawnFn = (bin, args, opts) => { const k = new EventEmitter(); k.stdout = new EventEmitter(); k.stderr = new EventEmitter(); k.pid = kids.length + 1; k.kill = () => k.emit("exit", 0); k.opts = opts; k.args = args; kids.push(k); return k; };
  const lines = []; const s = supervise({ cwd: dir, env: { PORT: "8123", BYX_ALLOWED: "a@example.com" }, logFile: path.join(dir, "server.log"), onLine: (l) => lines.push(l), delayMs: 5, spawn: spawnFn });
  assert.equal(kids.length, 1); assert.deepEqual(kids[0].args, ["--require", path.join(dir, "server", "ts-hook.js"), "server/server.js"], "on the pre-stripped TypeScript by default"); assert.equal(kids[0].opts.env.PORT, "8123"); assert.equal(kids[0].opts.env.BYX_ALLOWED, "a@example.com");
  kids[0].stdout.emit("data", Buffer.from("byx on 127.0.0.1:8123\nSETUP RE")); kids[0].stdout.emit("data", Buffer.from("QUIRED x\r\npartial")); kids[0].stderr.emit("data", Buffer.from("err line\n"));
  assert.deepEqual(lines, ["byx on 127.0.0.1:8123", "SETUP REQUIRED x", "err line"]);
  kids[0].emit("exit", 1); await new Promise((r) => setTimeout(r, 40)); assert.equal(kids.length, 2, "restarted");
  s.stop(); kids[1].emit("exit", 0); await new Promise((r) => setTimeout(r, 40)); assert.equal(kids.length, 2, "not restarted after stop()");
  assert.match(fs.readFileSync(path.join(dir, "server.log"), "utf8"), /byx on 127\.0\.0\.1:8123/);
  const noPort = supervise({ cwd: dir, env: {}, logFile: null, spawn: spawnFn }); assert.equal(kids[2].opts.env.PORT, "8601", "default port"); noPort.stop();
});

// ---- the built console
test("compareDirs: identical folders pass; a changed, missing or extra file is named", (t) => {
  const mk = (files) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "byx-cmp-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); for (const [n, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, n)), { recursive: true }); fs.writeFileSync(path.join(d, n), c); } return d; };
  const a = mk({ "index.html": "<p>x</p>\n", "assets/a.js": "1" });
  assert.deepEqual(compareDirs(a, mk({ "index.html": "<p>x</p>\r\n", "assets/a.js": "1" })), [], "line endings alone do not count");
  assert.deepEqual(compareDirs(a, mk({ "index.html": "<p>x</p>\r\r\n", "assets/a.js": "1" })), [], "a checkout with autocrlf makes Vite write \\r\\r\\n: still only line endings");
  assert.deepEqual(compareDirs(a, mk({ "index.html": "<p>y</p>\n", "assets/a.js": "1" })), [{ file: "index.html", why: "content differs" }]);
  assert.deepEqual(compareDirs(a, mk({ "index.html": "<p>x</p>\n" })).map((d) => d.file), ["assets/a.js"]);
  assert.deepEqual(compareDirs(a, mk({ "index.html": "<p>x</p>\n", "assets/a.js": "1", "z.js": "2" })).map((d) => d.file), ["z.js"]);
});

test("the built console is not in git: public/v2 is ignored and no file in it is tracked", () => {
  assert.equal(cp.spawnSync("git", ["check-ignore", "--no-index", "-q", "public/v2/index.html"], { cwd: ROOT }).status, 0, "git ignores public/v2");
  const tracked = cp.spawnSync("git", ["ls-files", "public/v2"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(tracked.status, 0); assert.equal(tracked.stdout, "");
});

test("npm run web:check: the local public/v2 equals a fresh build of web/ (skipped when web/node_modules is not installed)", { skip: !fs.existsSync(path.join(ROOT, "web", "node_modules", "vite")) && "web/node_modules is not installed (npm ci)", timeout: 170000 }, () => {
  const r = cp.spawnSync(process.execPath, [path.join(ROOT, "scripts", "web-check.js")], { cwd: ROOT, encoding: "utf8", timeout: 160000 });
  assert.equal(r.status, 0, "web:check failed. Run  npm run web:build.\n" + r.stdout + r.stderr);
});
