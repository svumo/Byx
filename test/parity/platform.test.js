"use strict";
// Parity: the platform facts Byx branches on, seen on THIS OS and compared with test/parity/differences.js. Each one is observed (a real call where that is safe:
// a real process group, a real secret file, the service command with a recording execFile), not read back from the same constant the table names.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const PLAT = require("../../src/platform/index.ts");
const { expect } = require("./differences");
const P = require("./helpers");

const tmp = (t, p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test("parity: the platform layer's facts are the ones the table gives this OS", () => {
  assert.equal(PLAT.name, expect("platform.name"));
  assert.equal(PLAT.foldsCase, expect("platform.foldsCase"));
  assert.equal(PLAT.eol, expect("platform.eol"));
  assert.equal(PLAT.dirLinkType, expect("platform.dirLinkType"));
  assert.equal(typeof PLAT.processTable === "function", expect("platform.processTable"));
  assert.equal(typeof PLAT.memoryPressure === "function", expect("platform.memoryPressure"));
  assert.deepEqual(PLAT.chromeArgs(), expect("platform.chromeArgs"));
  if (expect("platform.processTable")) { const rows = PLAT.processTable(); assert.ok(rows.some((r) => r.pid === process.pid), "the table lists this process"); }
  if (expect("platform.memoryPressure")) { const v = PLAT.memoryPressure(); assert.ok(v === null || [1, 2, 4].includes(v)); }
});

test("parity: a terminal's process group gets the exit path's signal only where the table says (platform.groupKill)", { timeout: 20000 }, async (t) => {
  // a child that leads its own process group, as a PTY's first process does
  const kid = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)", "parity-group"], { detached: process.platform !== "win32", stdio: "ignore" });
  t.after(() => { try { kid.kill("SIGKILL"); } catch { /* gone */ } });
  await P.until(() => kid.pid && P.alive(kid.pid), 5000, "the child");
  const signalled = PLAT.killPtyGroupSync(kid.pid);
  assert.equal(signalled, expect("platform.groupKill"));
  if (signalled) await P.until(() => !P.alive(kid.pid), 5000, "the group to end");
  else assert.ok(P.alive(kid.pid), "nothing was signalled");
});

test("parity: the default data folder (no BYX_DATA, no <repo>/data) is the table's (platform.dataDefault)", (t) => {
  const home = tmp(t, "byx-par-home-"), root = tmp(t, "byx-par-root-");
  const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH || "" };
  const d = PLAT.defaultDirs(env, { root });
  const rel = d.data.replace(root, "<repo>").replace(home, "~").split(path.sep).join("/");
  assert.equal(rel, expect("platform.dataDefault"));
  assert.equal(d.terminals, path.join(d.data, "terminals"), "the terminals folder is inside it everywhere");
});

test("parity: a secret file ends up owner-only, through the table's mechanism (platform.secureFile)", (t) => {
  const SF = require("../../server/secure-file");
  const d = tmp(t, "byx-par-sec-"), f = path.join(d, "secret.json"), tools = new Set();
  const opts = {
    execFileSync: (file, args, o) => { tools.add(path.basename(String(file)).toLowerCase().replace(/\.exe$/, "") + (args.includes("-N") ? " -N" : "")); return cp.execFileSync(file, args, o); },
    chmodSync: (p, m) => { tools.add("chmod"); return fs.chmodSync(p, m); },      // (test only: a recording pass-through to the real call)
  };
  SF.writeSecretFile(f, "{\"k\":1}", opts);
  assert.equal(fs.readFileSync(f, "utf8"), "{\"k\":1}");
  const how = tools.has("icacls") ? "icacls" : tools.has("chmod -N") ? "chmod+acl-strip" : tools.has("chmod") ? "chmod" : [...tools].join(",") || "nothing";
  assert.equal(how, expect("platform.secureFile"));
  if (process.platform !== "win32") assert.equal(fs.statSync(f).mode & 0o077, 0, "group and others have no bits");
});

test("parity: --install-service / --uninstall-service use the table's service manager (platform.service); nothing real is run", async (t) => {
  const { run } = require("../../server/start");
  const home = tmp(t, "byx-par-svc-"), calls = [], out = [];
  // an installed service in the temp home (the unit or the plist), so that uninstall reaches the service manager; execFile is a fake, so nothing real runs
  for (const f of [path.join(home, ".config", "systemd", "user", "byx.service"), path.join(home, "Library", "LaunchAgents", "com.byx.server.plist")]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, "test\n"); }
  const r = await run(["--uninstall-service"], { platform: process.platform, env: { HOME: home, USERPROFILE: home, PATH: "" }, home, dataDir: path.join(home, "data"), out: (s) => out.push(s), err: (s) => out.push(s),
    execFile: async (file, args) => { calls.push(path.basename(String(file))); return { stdout: "", stderr: "" }; }, uid: 1000 });
  const how = r.code === 2 && /is for Linux \(a systemd user service\) and macOS \(a launchd user agent\)/.test(out.join("\n")) ? "refused"
    : calls.includes("launchctl") ? "launchd" : calls.includes("systemctl") ? "systemd" : "unknown: " + calls.join(",") + " " + out.join(" ").slice(0, 200);
  assert.equal(how, expect("platform.service"));
});

test("parity: the terminal backend and the memory watchdog default are the table's (terminals.backend, terminals.watchdog)", (t) => {
  const TM = require("../../src/terminals/tmux.ts"), CAP = require("../../src/terminals/capacity.ts");
  const w = TM.tmuxWanted({ ...process.env, BYX_TMUX: "1" });
  const backend = w.on ? "tmux" : process.platform === "win32" ? "conpty" : "direct (" + w.why + ")";
  if (expect("terminals.backend") === "tmux" && !w.on && !w.bin) { t.skip("tmux is not installed here; the table expects it (" + w.why + ")"); return; }
  assert.equal(backend, expect("terminals.backend"));
  const lim = CAP.readMemLimits({}, { server: false, totalmem: 16 * 2 ** 30, platform: process.platform });
  const watchdog = typeof PLAT.processTable === "function" && (lim.perTerminal > 0 || lim.total > 0 || typeof PLAT.memoryPressure === "function") ? "on" : "off";
  assert.equal(watchdog, expect("terminals.watchdog"));
});
