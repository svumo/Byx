"use strict";
// npm start: the whole install. git clone, npm install, npm start.
//   node server/start.js                 first run: a short wizard (checks, one config file); every run: checks, then the server under the supervisor (restarts it if it exits)
//   node server/start.js --yes           no questions: defaults, the detected Tailscale login, and BYX_* / PORT from the environment (also what happens with no terminal)
//   node server/start.js --reconfigure   run the wizard again (the saved answers are the defaults)
//   node server/start.js --doctor        print the checks only (npm run doctor); on Linux and macOS also the server-profile checks (src/service/doctor.ts)
//   node server/start.js --install-service    Linux: write the systemd user unit and ~/.config/byx/env; macOS: the launchd agent ~/Library/LaunchAgents/com.byx.server.plist and its log;
//                                      then print the next steps (src/service/install.ts; npm run install-service)
//   node server/start.js --uninstall-service  Linux and macOS: stop and remove that service (the data folder and the authenticator stay)
//   node server/start.js --enrol [--reset]    set up the authenticator from this terminal: a QR drawn here, then the first code (src/enrol.ts; for a machine with no browser)
// Config is <data folder>/config.json (BYX_DATA, else src/platform/dirs.ts), written owner-only through secure-file.js. It holds no secret: the allowed login(s), an optional device allowlist, the port, the
// projects folder and the https name. Environment variables ALWAYS win over it (a variable that is set and not empty). The server itself still refuses to start with no allowed login.
// Everything outside this machine's own files is run with execFile (no shell): claude --version, tailscale status --json, and, only after an explicit y, tailscale serve and explorer.exe.
// Nothing is ever started or changed on the tailnet without a typed y (the default is always No).
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process"), readline = require("readline");
const { forPlatform, resolveDirs } = require("../src/platform/index.ts");
const { profileOf } = require("../src/profile.ts");      // unset / server / desktop; anything else throws, and run()'s caller prints it
const { installService, uninstallService } = require("../src/service/install.ts");      // Linux server profile: the systemd user unit (src/service)
const { linuxChecks, darwinChecks } = require("../src/service/doctor.ts");
const { servicePaths } = require("../src/service/systemd.ts");
const { agentPaths } = require("../src/service/launchd.ts");      // macOS server profile: the launchd user agent
const { underService, underLaunchd } = require("../src/service/profile.ts");
const { engineArgs, optsFromEnv } = require("./prestrip");      // BYX_PRESTRIP / BYX_SIZE_FLAGS: the service starts server.js on the pre-stripped TypeScript, with the V8 size flags
const { PACKAGES } = require("../src/desktop/clis.ts");      // the npm package each CLI ships as
const { enrol } = require("../src/enrol.ts");      // the authenticator from a terminal, for a machine with no browser      // what differs per operating system (src/platform); start.js asks for the one its deps name, so a test can be any OS

const ROOT = path.join(__dirname, "..");      // the checkout folder: node_modules, public/, data/, and the service's working folder
const MIN_NODE = 24, DEFAULT_PORT = 8601, HTTPS_PORT = 8443;
const CLAUDE_HELP = "Install Claude Code from https://docs.claude.com/en/docs/claude-code/setup (for example: npm install -g @anthropic-ai/claude-code), run claude once to sign in, then restart. If it is installed somewhere unusual, set BYX_CLAUDE_BIN to its full path.";
// The one-time second-factor setup address the server prints. Only this exact loopback shape is ever opened in a browser.
const SETUP_URL = /(http:\/\/127\.0\.0\.1:(\d{1,5})\/setup\?token=[A-Za-z0-9_-]+)/;

const usage = () => "usage: npm start [-- --yes] [-- --reconfigure]    npm run doctor\n  --yes          no questions (defaults, the detected Tailscale login, BYX_* variables)\n  --reconfigure  run the first-run questions again\n  --doctor       print the checks only"
  + "\n  --install-service    Linux: install Byx as a systemd user service; macOS: as a launchd user agent (prints the steps to start it)\n  --uninstall-service  Linux and macOS: stop and remove that service\n  --enrol [--reset]    set up the authenticator from this terminal (no browser needed)";
function parseArgs(argv) {
  const a = { yes: false, reconfigure: false, doctor: false, help: false, install: false, uninstall: false, enrol: false, reset: false, bad: [] };
  for (const x of argv) {
    if (x === "--yes" || x === "-y") a.yes = true;
    else if (x === "--reconfigure") a.reconfigure = true;
    else if (x === "--doctor") a.doctor = true;
    else if (x === "--help" || x === "-h") a.help = true;
    else if (x === "--install-service") a.install = true;
    else if (x === "--uninstall-service") a.uninstall = true;
    else if (x === "--enrol" || x === "--enroll") a.enrol = true;
    else if (x === "--reset") a.reset = true;
    else a.bad.push(x);
  }
  if (a.reset && !a.enrol) a.conflict = "--reset goes with --enrol";
  if ([a.install, a.uninstall, a.enrol, a.doctor].filter(Boolean).length > 1) a.conflict = "--install-service, --uninstall-service, --enrol and --doctor work one at a time";
  return a;
}

// ---- the real dependencies (tests pass fakes for any of these: no real tailscale, claude, browser, or ACL tool is needed)
function makeDeps(over = {}) {
  const env = over.env || process.env, platform = over.platform || process.platform;
  const scrub = () => require("./child-env").scrubEnv(env);          // programs started from here never see BYX_* / TAILSCALE_* values
  const d = {
    env, platform, nodeVersion: process.versions.node, root: ROOT, home: forPlatform(platform).defaultDirs(env).home,      // USERPROFILE on Windows, HOME elsewhere, else the OS's answer
    isTTY: !!(process.stdin.isTTY && process.stdout.isTTY),
    out: (s) => console.log(s), err: (s) => console.error(s),
    execFile: (file, args, opts = {}) => new Promise((resolve, reject) => cp.execFile(file, args, { windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024, encoding: "utf8", ...opts, shell: false, env: scrub() },
      (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout: String(stdout || ""), stderr: String(stderr || "") })) : resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") })))),
    findClaude: (e) => require("./terminals").findClaude(e),          // the same lookup the server uses, so "found here" means "found there"
    hasModule: (name) => { try { require.resolve(name, { paths: [ROOT] }); return true; } catch { return false; } },
    secure: require("./secure-file"), secureOpts: undefined,
    startSupervisor: (o) => require("./supervise").supervise(o),
    prompter: null, readyMs: 20000,
    ui: require("./build-console"),          // the console build (public/v2 from web/)
    nodePath: process.execPath, uid: typeof process.getuid === "function" ? process.getuid() : null,
    user: (() => { try { return os.userInfo().username; } catch { return env.USER || ""; } })(),
    findAgent: (name, e) => { const T = require("./terminals"); return (name === "copilot" ? T.findCopilot : name === "codex" ? T.findCodex : T.findClaude)(e); },
    ...over,
  };
  if (!d.dataDir) d.dataDir = forPlatform(d.platform).defaultDirs(env, { root: d.root }).data;
  return d;
}

const userShell = (env) => { try { const s = os.userInfo().shell; if (s && path.isAbsolute(s)) return s; } catch { /* no passwd entry */ } return env.SHELL && path.isAbsolute(env.SHELL) ? env.SHELL : "/bin/zsh"; };
const serviceDeps = (d) => ({ env: d.env, home: d.home, root: d.root, nodePath: d.nodePath, uid: d.uid, out: d.out, err: d.err, execFile: d.execFile, secure: d.secure, secureOpts: d.secureOpts,
  platform: forPlatform(d.platform).name, loginShell: d.loginShell || userShell(d.env), nodeArgs: engineArgs({ ...optsFromEnv(d.env), root: d.root }) });

function makePrompter() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let pending = null;
  rl.on("close", () => { if (pending) { const p = pending; pending = null; p(null); } });       // input ended (EOF): answer every later question with its default
  return {
    ask: (q, def = "") => new Promise((resolve) => { pending = (a) => resolve(a === null ? def : (String(a).trim() || def)); rl.question(q + (def ? " [" + def + "] " : " "), (a) => { const p = pending; pending = null; if (p) p(a); }); }),
    close: () => rl.close(),
  };
}
const yes = (a) => /^y(es)?$/i.test(String(a).trim());

// ---- the checks. Each is { id, status: "ok" | "warn" | "fail", text, ... }
const defaultTailscaleBin = (env, platform) => forPlatform(platform).tailscaleBin(env);

function checkNode(d) {
  const major = parseInt(String(d.nodeVersion).split(".")[0], 10);
  return major >= MIN_NODE ? { id: "node", status: "ok", text: "Node " + d.nodeVersion }
    : { id: "node", status: "fail", text: "Node " + d.nodeVersion + " is too old: Byx needs Node " + MIN_NODE + " or newer. Install it from https://nodejs.org and run this again." };
}
function checkModules(d) {
  const missing = ["ws", "@lydell/node-pty"].filter((m) => !d.hasModule(m));
  return missing.length ? { id: "modules", status: "fail", text: "Dependencies are not installed (" + missing.join(", ") + " missing): run  npm install  in this folder, then try again." } : { id: "modules", status: "ok", text: "Dependencies installed" };
}
async function checkClaude(d) {
  let bin = null; try { bin = d.findClaude(d.env); } catch { bin = null; }
  if (!bin) return { id: "claude", status: "warn", text: "The claude command was not found on this computer. Byx starts, but no terminal can open until it is installed. " + CLAUDE_HELP };
  try {
    const r = await d.execFile(bin, ["--version"]);
    return { id: "claude", status: "ok", text: "Claude Code " + (String(r.stdout).trim().split(/\r?\n/)[0] || "found").slice(0, 60) };
  } catch (e) {
    return { id: "claude", status: "warn", text: "claude was found but did not answer --version (" + String((e && (e.code || e.message)) || e).split("\n")[0].slice(0, 60) + "). Terminals may not open. " + CLAUDE_HELP };
  }
}
// Copilot and Codex are optional: only looked for (the server's own lookup), never run
function checkAgent(d, name) {
  let bin = null; try { bin = d.findAgent(name, d.env); } catch { bin = null; }
  return { id: name, status: "ok", text: name + ": " + (bin || "not found (optional) - npm i -g " + PACKAGES[name]) };
}
// tailscale status --json: signed in? who am I (the login), what is this machine's https name (Self.DNSName)
async function checkTailscale(d) {
  const bin = defaultTailscaleBin(d.env, d.platform);
  let raw;
  try { raw = (await d.execFile(bin, ["status", "--json"])).stdout; }
  catch (e) {
    if (e && e.code === "ENOENT") return { id: "tailscale", status: "warn", bin, state: "missing", text: "Tailscale was not found (" + bin + "). Byx is reached only through Tailscale: install it from https://tailscale.com/download and sign in, or set TAILSCALE_BIN to its full path." };
    raw = e && e.stdout;                                                  // a signed-out tailscale may exit non-zero and still print its state
  }
  let j = null; try { j = JSON.parse(raw); } catch { j = null; }
  if (!j) return { id: "tailscale", status: "warn", bin, state: "unreadable", text: "Tailscale did not give a readable status. Is the Tailscale app running? Try  tailscale status  in a terminal." };
  if (j.BackendState !== "Running") return { id: "tailscale", status: "warn", bin, state: "loggedout", text: "Tailscale is installed but not signed in (state: " + String(j.BackendState || "unknown").slice(0, 30) + "). Open the Tailscale app and sign in, or run  tailscale up." };
  const self = j.Self || {}, user = (j.User && j.User[String(self.UserID)]) || {};
  const login = String(user.LoginName || "").trim().toLowerCase(), dns = String(self.DNSName || "").replace(/\.$/, "").toLowerCase();
  const httpsOn = Array.isArray(j.CertDomains) ? j.CertDomains.length > 0 : true;
  const ip = Array.isArray(self.TailscaleIPs) ? String(self.TailscaleIPs[0] || "") : "";
  const text = "Tailscale: " + (login ? "signed in as " + login : "signed in (a tagged machine: no login name)") + (dns ? ", this machine is " + dns : "")
    + (httpsOn ? "" : ". HTTPS certificates are not enabled for your tailnet: turn them on at https://login.tailscale.com/admin/dns before using the https address");
  return { id: "tailscale", status: httpsOn ? "ok" : "warn", bin, state: "ok", login, dns, ip, text };
}

function checkUi(d) {
  let state;
  try { state = d.ui.state({ root: d.root }); }
  catch (e) { return { id: "ui", status: "warn", text: "The console build (public/v2) could not be checked: " + String((e && e.message) || e).split("\n")[0].slice(0, 200) }; }
  if (state === "ok" || (state === "no-source" && fs.existsSync(path.join(d.root, "public", "v2", "index.html")))) return { id: "ui", status: "ok", text: "Console build present and current (public/v2)" };
  if (state === "stale") return { id: "ui", status: "warn", text: "The console build (public/v2) is out of date: run  npm ci  in this folder, then restart." };
  return { id: "ui", status: "warn", text: "The console build (public/v2) is missing, so the page will answer 503 until you run  npm ci  in this folder." };
}
// A plain npm start builds the console when it is missing or out of date. A failure only warns: an older build is still served.
function buildConsole(d) {
  try {
    const state = d.ui.state({ root: d.root });
    if (state !== "missing" && state !== "stale") return;
    if (d.ui.build({ root: d.root, env: d.env, log: d.out }) === 0) return;
  } catch (e) { d.err("  " + String((e && e.message) || e).split("\n")[0].slice(0, 200)); }
  d.err("  [warn] The console could not be built. Byx starts anyway, with the older console if there is one.");
}

async function runChecks(d) {
  const node = checkNode(d);
  if (node.status === "fail") return [node];                              // nothing else is worth checking on a Node that cannot run the server
  const [claude, tailscale] = await Promise.all([checkClaude(d), checkTailscale(d)]);
  const out = [node, checkModules(d), claude, checkAgent(d, "copilot"), checkAgent(d, "codex"), tailscale];
  out.push(checkUi(d));
  return out;
}
const tag = { ok: "[ok]  ", warn: "[warn]", fail: "[FAIL]" };
const printChecks = (d, checks) => { for (const c of checks) (c.status === "fail" ? d.err : d.out)("  " + tag[c.status] + " " + c.text); };

// ---- config
const configFile = (d) => path.join(d.dataDir, "config.json");
function readConfig(d) {
  let text; try { text = fs.readFileSync(configFile(d), "utf8"); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
  let j; try { j = JSON.parse(text); } catch { throw new Error("config.json is not valid JSON. Run  npm start -- --reconfigure  to write it again."); }
  const list = (v) => (Array.isArray(v) ? v : String(v || "").split(",")).map((s) => String(s).trim()).filter(Boolean);
  const port = Number(j.port);
  return { allowed: list(j.allowed).map((s) => s.toLowerCase()), devices: list(j.devices), port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_PORT, projects: String(j.projects || "").trim(), hosts: list(j.hosts) };
}
function saveConfig(d, cfg) {
  const body = JSON.stringify({ version: 1, allowed: cfg.allowed, devices: cfg.devices, port: cfg.port, projects: cfg.projects, hosts: cfg.hosts }, null, 2) + "\n";
  try { fs.mkdirSync(d.dataDir, { recursive: true }); d.secure.lockDownDir(d.dataDir, d.secureOpts); } catch { /* the server locks the folder again when it starts; the file below is locked by itself */ }
  d.secure.writeSecretFile(configFile(d), body, d.secureOpts);             // owner-only before it holds anything (fails closed: if the permissions cannot be set, nothing is written)
}
const envSet = (env, k) => String(env[k] === undefined ? "" : env[k]).trim() !== "";
// The environment for the server: the config's values for every setting the environment does not already set. Environment always wins.
function serverEnv(env, cfg, dataDir) {
  const out = { ...env }, put = (k, v) => { if (!envSet(env, k) && v !== "" && v !== undefined) out[k] = v; };
  put("BYX_ALLOWED", cfg.allowed.join(",")); put("BYX_DEVICES", cfg.devices.join(",")); put("PORT", String(cfg.port));
  put("BYX_PROJECTS", cfg.projects); put("BYX_HOSTS", cfg.hosts.join(","));
  out.BYX_DATA = dataDir;                                                  // the server and this file must agree on where config.json and the logs live
  return out;
}
const splitList = (s) => String(s || "").split(",").map((x) => x.trim()).filter(Boolean);
// The platform's projects root for this home (src/platform/dirs.ts: ~/Documents/github on Windows; ~/projects, ~/src or ~/Documents/github on Linux), else the home folder itself.
const defaultProjects = (d) => { const g = resolveDirs({ name: forPlatform(d.platform).name, env: {}, home: d.home, root: d.root }).projects; try { if (fs.statSync(g).isDirectory()) return g; } catch { /* no such folder */ } return d.home; };

// The questions. Interactive: ask, with the default shown. Not interactive: the defaults, and fail when there is no allowed login to default to.
async function wizard(d, checks, existing, interactive, say) {
  const ts = checks.find((c) => c.id === "tailscale") || {};
  const def = {
    allowed: splitList(d.env.BYX_ALLOWED).length ? splitList(d.env.BYX_ALLOWED).map((s) => s.toLowerCase()) : (existing && existing.allowed.length ? existing.allowed : (ts.login ? [ts.login] : [])),
    devices: envSet(d.env, "BYX_DEVICES") ? splitList(d.env.BYX_DEVICES) : (existing ? existing.devices : []),
    port: +d.env.PORT || (existing ? existing.port : DEFAULT_PORT),
    projects: d.env.BYX_PROJECTS || (existing && existing.projects) || defaultProjects(d),
  };
  const hosts = ts.dns ? [ts.dns] : (existing ? existing.hosts : []);
  let ask = null; if (interactive) { d.prompter = d.prompter || makePrompter(); ask = d.prompter.ask; }
  const cfg = { allowed: def.allowed, devices: def.devices, port: def.port, projects: def.projects, hosts };
  if (!interactive) return cfg;
  say("");
  say("First-run setup. Press Enter to accept the answer in [brackets].");
  for (let tries = 0; ; tries++) {
    const a = splitList(await ask("Which Tailscale login(s) may open Byx? (comma separated; only these people get in)", def.allowed.join(",")));
    if (a.length && a.every((s) => /^\S+$/.test(s))) { cfg.allowed = a.map((s) => s.toLowerCase()); break; }
    say("  A login is needed (for example you@example.com): without one Byx will not start.");
    if (tries >= 2) throw new Error("no allowed login given");
  }
  cfg.devices = splitList(await ask("Limit to certain devices? Device names from  tailscale status , comma separated. Enter = any of your devices", def.devices.join(",")));
  for (let tries = 0; ; tries++) {
    const p = Number(await ask("Port (Byx listens on this computer only, 127.0.0.1)", String(def.port)));
    if (Number.isInteger(p) && p >= 1 && p <= 65535) { cfg.port = p; break; }
    say("  The port must be a number from 1 to 65535.");
    if (tries >= 2) throw new Error("no valid port given");
  }
  cfg.projects = (await ask("Folder that holds your projects (Byx lists the git repos in it)", def.projects)) || def.projects;
  try { if (!fs.statSync(cfg.projects).isDirectory()) say("  Note: that is not a folder."); } catch { say("  Note: that folder does not exist yet; Byx will list no projects until it does."); }
  return cfg;
}

// ---- the run
async function run(argv, over = {}) {
  // start.js sets up and runs a Server. Byx Desktop's shell runs server.js itself (src/profile.ts): its engine never goes through the wizard, the service or --enrol,
  // which would write the Server's ~/.byx-totp.
  if (profileOf(over.env || process.env) === "desktop") { (over.err || ((s) => console.error(s)))("byx: start.js sets up a Server; BYX_PROFILE=desktop is Byx Desktop's engine, which its app starts. Refusing to start."); return { code: 1 }; }
  const d = makeDeps(over), args = parseArgs(argv), say = d.out;
  if (args.conflict && !args.bad.length) { d.err(args.conflict + "\n" + usage()); return { code: 2 }; }
  if (args.help || args.bad.length) { (args.bad.length ? d.err : say)((args.bad.length ? "unknown option: " + args.bad[0].slice(0, 40) + "\n" : "") + usage()); return { code: args.bad.length ? 2 : 0 }; }
  // The service commands: Linux (a systemd user service) and macOS (a launchd user agent). Elsewhere (Windows) Byx runs with npm start.
  const serviceOs = (what) => { if (["linux", "darwin"].includes(forPlatform(d.platform).name)) return false; d.err(what + " is for Linux (a systemd user service) and macOS (a launchd user agent). On this system run Byx with  npm start ."); return true; };
  if (args.enrol) {      // the authenticator, from this terminal (src/enrol.ts): no checks, no config, no server
    d.prompter = d.prompter || (d.isTTY ? makePrompter() : null);
    const code = await enrol({ file: d.env.BYX_TOTP || path.join(d.home, ".byx-totp"), isTTY: d.isTTY && !!d.prompter, ask: (q) => d.prompter.ask(q, ""), out: d.out, err: d.err,
      secure: d.secure, secureOpts: d.secureOpts, name: forPlatform(d.platform).hostname(), ansi: !d.env.NO_COLOR && d.env.TERM !== "dumb" }, { reset: args.reset });
    if (d.prompter) d.prompter.close();
    return { code };
  }
  if (args.uninstall) { if (serviceOs("--uninstall-service")) return { code: 2 }; return { code: await uninstallService(serviceDeps(d)) }; }
  const version = (() => { try { return require("../package.json").version; } catch { return ""; } })();
  say("Byx " + version + (args.doctor ? " - checks" : args.install ? " - install the service" : ""));
  if (args.install && serviceOs("--install-service")) return { code: 2 };
  // before the checks print; never for --doctor or --install-service, nor under systemd / launchd (a restart must not wait for the network)
  if (!args.doctor && !args.install && !underService(d.env) && checkNode(d).status === "ok") buildConsole(d);
  const checks = await runChecks(d);
  printChecks(d, checks);
  if (checks.some((c) => c.status === "fail")) { d.err("Fix the line marked FAIL and run this again."); return { code: 1, checks }; }

  let cfg;
  try { cfg = readConfig(d); } catch (e) { d.err("  [FAIL] " + e.message); return { code: 1, checks }; }
  if (args.doctor) {
    // The service reads its settings from there, not from config.json: systemd from its environment file, launchd from the plist's EnvironmentVariables.
    const osName = forPlatform(d.platform).name, svcEnv = osName === "linux" ? servicePaths(d.env, d.home).envFile : osName === "darwin" ? agentPaths(d.home).plist : "";
    say("  " + (cfg ? "[ok]   Config: " + configFile(d) + " (login(s): " + (cfg.allowed.join(", ") || "none") + "; port " + cfg.port + ")"
      : svcEnv && fs.existsSync(svcEnv) ? "[ok]   No config.json: the service reads its settings from " + svcEnv : "[warn] No config yet: run  npm start  to set it up."));
    if (cfg && !splitList(serverEnv(d.env, cfg, d.dataDir).BYX_ALLOWED).length) { d.err("  [FAIL] The config has no allowed login (and BYX_ALLOWED is not set): Byx will refuse to start. Run  npm start -- --reconfigure."); return { code: 1, checks }; }
    if (forPlatform(d.platform).name === "linux") {      // the server profile: reports only, changes nothing
      say("  Linux server profile:");
      const more = await linuxChecks({ ...serviceDeps(d), dataDir: d.dataDir, user: d.user, findAgent: d.findAgent, readText: d.readText, isFile: d.isFile }, checks.find((c) => c.id === "tailscale") || {});
      printChecks(d, more); checks.push(...more);
    } else if (osName === "darwin") {      // the launchd agent: reports only, changes nothing (no sudo, no Keychain, no TCC.db)
      say("  macOS server profile (launchd agent):");
      const projects = (d.env.BYX_PROJECTS || "") || (cfg && cfg.projects) || defaultProjects(d);
      const more = await darwinChecks({ ...serviceDeps(d), dataDir: d.dataDir, user: d.user, findAgent: d.findAgent, readText: d.readText, isFile: d.isFile, stat: d.stat, projects, arch: d.arch },
        checks.find((c) => c.id === "tailscale") || {});
      printChecks(d, more); checks.push(...more);
    }
    return { code: 0, checks };
  }
  if (args.install) {      // the environment file gets what the server would get from npm start: the config's values, the environment's when set, and the data folder
    const env = serverEnv(d.env, cfg || { allowed: [], devices: [], port: DEFAULT_PORT, projects: "", hosts: [] }, d.dataDir), port = +env.PORT || DEFAULT_PORT;
    const vars = { BYX_ALLOWED: splitList(env.BYX_ALLOWED).map((s) => s.toLowerCase()).join(","), PORT: String(port), BYX_DATA: d.dataDir, BYX_DEVICES: env.BYX_DEVICES, BYX_PROJECTS: env.BYX_PROJECTS, BYX_HOSTS: env.BYX_HOSTS, BYX_TS_CACHE: env.BYX_TS_CACHE };
    return { code: await installService(serviceDeps(d), { vars, port, httpsPort: HTTPS_PORT }), checks };
  }

  const interactive = d.isTTY && !args.yes;
  try {
    if (!cfg || args.reconfigure) {
      if (!interactive) say("Setting up with the defaults (no questions: " + (args.yes ? "--yes" : "no terminal") + ").");
      cfg = await wizard(d, checks, cfg, interactive, say);
      if (!cfg.allowed.length) {
        d.err("No allowed login. Byx only lets in the logins you name, and none was found. Sign in to Tailscale and run this again, or set BYX_ALLOWED=you@example.com.");
        return { code: 1, checks };
      }
      saveConfig(d, cfg);
      say("Saved " + configFile(d) + " (owner-only). Change it any time with  npm start -- --reconfigure.");
    }
  } catch (e) {
    d.err("Setup stopped: " + String((e && e.message) || e).slice(0, 200));
    if (d.prompter) d.prompter.close();
    return { code: 1, checks };
  }

  const env = serverEnv(d.env, cfg, d.dataDir);
  if (!splitList(env.BYX_ALLOWED).length) { d.err("No allowed login (BYX_ALLOWED is empty and config.json has none): Byx will not start. Run  npm start -- --reconfigure."); if (d.prompter) d.prompter.close(); return { code: 1, checks }; }
  const port = +env.PORT || DEFAULT_PORT;

  // start the server and wait (briefly) until it has said what it needs the person to do
  let setupUrl = "", started = false, resolveReady; const ready = new Promise((r) => { resolveReady = r; });
  const onLine = (l) => {
    const m = SETUP_URL.exec(l);
    if (m && /SETUP REQUIRED/.test(l) && +m[2] === port && !setupUrl) setupUrl = m[1];
    if (/^byx on 127\.0\.0\.1:/.test(l)) started = true;
    if (/^security:/.test(l)) resolveReady();
  };
  say("Starting Byx...");
  // Under a service (systemd: INVOCATION_ID is set for every unit; Byx's launchd agent: XPC_SERVICE_NAME) the service's log is the log (the journal, or ~/Library/Logs/byx/byx.log):
  // the server's lines go to stdout and no server.log is kept.
  const underSvc = underService(d.env), launchd = underLaunchd(d.env);
  const svcLog = (follow) => (launchd ? (follow ? "tail -f " : "") + agentPaths(d.home).log : "journalctl --user -u byx " + (follow ? "-f" : "-e"));
  const sup = d.startSupervisor({ cwd: d.root, env, logFile: underSvc ? null : path.join(d.dataDir, "server.log"), onLine: underSvc ? (l) => { d.out(l); onLine(l); } : onLine, warn: d.err });
  const timer = setTimeout(resolveReady, d.readyMs); await ready; clearTimeout(timer);

  const ts = checks.find((c) => c.id === "tailscale") || {};
  const serveLine = "tailscale serve --bg --https=" + HTTPS_PORT + " http://127.0.0.1:" + port;
  const address = ts.dns ? "https://" + ts.dns + ":" + HTTPS_PORT + "/" : "";
  say("");
  if (started) say("Byx is running on this computer: http://127.0.0.1:" + port + "  (it is not reachable from anywhere else until you publish it with Tailscale, below)");
  else say("Byx has not said it started yet. Look at the log, it says why: " + (underSvc ? svcLog(false) : path.join(d.dataDir, "server.log")));
  say("");
  if (setupUrl) {
    say("============================================================================");
    say("  ONE MORE THING: switch on the second factor. On THIS computer open:");
    say("");
    say("    " + setupUrl);
    say("");
    say("  1. Open that address in a browser on this computer (it works only here, only once).");
    say("  2. Scan the QR code with an authenticator app and type the 6-digit code it shows.");
    say("  3. Publish Byx to your tailnet with the tailscale serve line below, then open " + (address || "your https address") + " on your phone.");
    say("============================================================================");
    if (interactive && forPlatform(d.platform).canOpenUrl) {
      d.prompter = d.prompter || makePrompter();
      if (yes(await d.prompter.ask("Open the setup address in your default browser now? (y/N)", "N"))) {
        await forPlatform(d.platform).openUrl(setupUrl, { env: d.env, execFile: d.execFile });      // Windows: explorer.exe <address> (src/platform)
      }
    }
  } else if (started) {
    say("The second factor is already set up. Open Byx from your phone at " + (address || "your tailscale https address") + ".");
  }
  say("");
  say("To make Byx reachable from your own devices (and nobody else), publish it with Tailscale:");
  say("    " + serveLine);
  if (address) say("  then open  " + address);
  if (!interactive) say("  NOT usable yet: Byx is only reachable once you run the line above (--yes does not run it for you).");
  if (interactive && ts.state === "ok") {
    d.prompter = d.prompter || makePrompter();
    if (yes(await d.prompter.ask("Run that tailscale serve command for you now? (y/N)", "N"))) {
      try { await d.execFile(ts.bin, ["serve", "--bg", "--https=" + HTTPS_PORT, "http://127.0.0.1:" + port]); say("  Done. " + (address ? "Open " + address : "")); }
      catch (e) { d.err("  tailscale serve did not work: " + String((e && (e.stderr || e.message)) || e).split("\n")[0].slice(0, 160) + "  (run the line above yourself to see why)"); }
    }
  }
  if (d.prompter) d.prompter.close();
  say("");
  if (launchd) say("Running under launchd: the log is " + agentPaths(d.home).log + " (" + svcLog(true) + ").");
  else if (underSvc) say("Running under systemd: the log is in the journal (journalctl --user -u byx -f).");
  else say("Leave this window open. Press Ctrl+C to stop Byx. Log: " + path.join(d.dataDir, "server.log"));
  return { code: 0, checks, supervisor: sup, config: cfg, env, setupUrl };
}

module.exports = { run, parseArgs, runChecks, checkNode, checkClaude, checkTailscale, readConfig, saveConfig, serverEnv, configFile, makeDeps, SETUP_URL };

if (require.main === module) {
  run(process.argv.slice(2)).then((r) => {
    if (r.code !== 0) { process.exitCode = r.code; return; }
    if (!r.supervisor) return;                                            // --doctor: nothing is running
    const stop = () => { try { r.supervisor.stop(); } catch { /* already stopped */ } process.exit(0); };
    process.on("SIGINT", stop); process.on("SIGTERM", stop);
  }, (e) => { console.error("byx: " + String((e && e.message) || e).slice(0, 300)); process.exitCode = 1; });
}
