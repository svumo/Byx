"use strict";
// The tmux backend's pure parts (src/terminals/tmux.ts), the slice unit (src/service/systemd.ts) and the doctor's tmux check, on every platform.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const TX = require("../src/terminals/tmux.ts");
const S = require("../src/service/systemd.ts");

test("parseVersion / versionOk: 3.2 or newer", () => {
  assert.deepEqual(TX.parseVersion("tmux 3.5a\n"), [3, 5]); assert.deepEqual(TX.parseVersion("tmux next-3.6"), [3, 6]); assert.equal(TX.parseVersion("bash"), null);
  assert.ok(TX.versionOk([3, 2])); assert.ok(TX.versionOk([4, 0])); assert.ok(!TX.versionOk([3, 1])); assert.ok(!TX.versionOk([2, 9])); assert.ok(!TX.versionOk(null));
});

test("tmuxWanted: never on Windows; BYX_TMUX=0 off; off outside the server profile unless BYX_TMUX=1", () => {
  assert.equal(TX.tmuxWanted({ BYX_TMUX: "1" }, "win32").on, false);
  assert.equal(TX.tmuxWanted({ BYX_TMUX: "0", BYX_PROFILE: "server" }, "linux").on, false);
  assert.match(TX.tmuxWanted({}, "linux").why, /outside the server profile/);
  const none = TX.tmuxWanted({ BYX_PROFILE: "server", PATH: "", BYX_TMUX_BIN: "" }, "linux"); assert.equal(none.on, false); assert.match(none.why, /not installed/);
  assert.ok(TX.serverProfile({ BYX_PROFILE: "server" })); assert.ok(TX.serverProfile({ INVOCATION_ID: "abc" })); assert.ok(!TX.serverProfile({}));
});

test("macOS: tmux is looked for in Homebrew (arm64, Intel) and MacPorts after PATH; nowhere extra on Linux", { skip: process.platform === "win32" && "a POSIX executable" }, (t) => {
  assert.deepEqual(TX.tmuxDirs("darwin"), ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"]); assert.deepEqual(TX.tmuxDirs("linux"), []); assert.deepEqual(TX.tmuxDirs("win32"), []);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-tmuxbin-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const brew = path.join(dir, "brew"), other = path.join(dir, "other"); fs.mkdirSync(brew); fs.mkdirSync(other);
  const fake = (d, ver) => { const f = path.join(d, "tmux"); fs.writeFileSync(f, "#!/bin/sh\necho 'tmux " + ver + "'\n"); fs.chmodSync(f, 0o755); return f; };      // (test only: a stand-in tmux)
  const inBrew = fake(brew, "3.5a");
  assert.equal(TX.findTmux({ PATH: "" }, "darwin", [brew]), inBrew, "found in the brew folder with an empty PATH (a launchd PATH)");
  assert.equal(TX.findTmux({ PATH: "" }, "darwin", []), null);
  const onPath = fake(other, "3.4"); assert.equal(TX.findTmux({ PATH: other }, "darwin", [brew]), onPath, "PATH comes first");
  assert.equal(TX.findTmux({ PATH: "", BYX_TMUX_BIN: onPath }, "darwin", [brew]), onPath, "BYX_TMUX_BIN comes first of all");
  const w = TX.tmuxWanted({ PATH: "", BYX_PROFILE: "server" }, "darwin", [brew]); assert.equal(w.on, true); assert.equal(w.bin, inBrew);
  const none = TX.tmuxWanted({ PATH: "", BYX_PROFILE: "server" }, "darwin", []); assert.equal(none.on, false); assert.match(none.why, /not installed/);
  fake(brew, "3.1c"); const old = TX.tmuxWanted({ PATH: "", BYX_TMUX: "1" }, "darwin", [brew]); assert.equal(old.on, false); assert.match(old.why, /3\.1 is older than 3\.2/);
});

test("socketDir: macOS gets <data>/tmux, made owner-only through secure-file, unless TMUX_TMPDIR is set or the socket path would pass sun_path; other systems keep tmux's own", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-tsock-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const locked = [], lockDown = (d) => locked.push(d);
  assert.equal(TX.socketDir({ dataDir: dir, socket: "byx", env: {}, platform: "linux", lockDown }).dir, null);
  assert.equal(TX.socketDir({ dataDir: dir, socket: "byx", env: { TMUX_TMPDIR: "/x" }, platform: "darwin", lockDown }).dir, null, "the person's own TMUX_TMPDIR is kept");
  const typical = path.join("/Users/someone/Library/Application Support/byx/terminals", "tmux");      // the default data folder fits with room to spare
  assert.ok(Buffer.byteLength(TX.socketPath(typical, 501, "byx")) < TX.sunPathMax("darwin"));
  const r = TX.socketDir({ dataDir: dir, socket: "byx", env: {}, platform: "darwin", uid: 501, lockDown });
  assert.equal(r.dir, path.join(dir, "tmux")); assert.deepEqual(locked, [path.join(dir, "tmux")]); assert.ok(fs.statSync(r.dir).isDirectory());
  assert.equal(TX.socketPath(r.dir, 501, "byx"), path.join(dir, "tmux", "tmux-501", "byx"));
  const long = path.join(dir, "x".repeat(90)), far = TX.socketDir({ dataDir: long, socket: "byx", env: {}, platform: "darwin", uid: 501, lockDown });
  assert.equal(far.dir, null); assert.match(far.why, /^\/tmp: .* is longer than a socket path may be \(103 bytes\)$/); assert.equal(fs.existsSync(long), false, "nothing made for a path tmux cannot use");
  const bad = TX.socketDir({ dataDir: dir, socket: "byx", env: {}, platform: "darwin", uid: 501, lockDown: () => { throw new Error("EOWNER"); } });
  assert.equal(bad.dir, null); assert.match(bad.why, /could not be made owner-only \(EOWNER\)/);
  assert.equal(TX.sunPathMax("darwin"), 104); assert.equal(TX.sunPathMax("linux"), 108);
});

test("the fallback line: why, what to install on each system, and that terminals then run directly", () => {
  const { fallbackText } = require("../src/terminals/index.ts");
  assert.match(fallbackText("tmux is not installed", null, "darwin"), /^terminals: tmux backend off: tmux is not installed \(brew install tmux, or MacPorts: sudo port install tmux\); terminals run directly with node-pty/);
  assert.match(fallbackText("tmux is not installed", null, "linux"), /\(sudo apt install tmux\)/);
  assert.doesNotMatch(fallbackText("tmux 3.1 is older than 3.2", "/opt/homebrew/bin/tmux", "darwin"), /brew install/, "found but too old: no install hint");
});

test("lockMatches: the same process (pid and start time) is this terminal's own, also when its conversation changed since; another start time is not", { skip: process.platform !== "linux" && "reads /proc" }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-lock-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tx = TX.createTmux({ bin: "/nonexistent/tmux", dataDir: dir, socket: "byx-lock-test", env: {}, log: () => {}, platform: "linux" });
  const pid = process.pid, stat = fs.readFileSync("/proc/" + pid + "/stat", "utf8"), start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  const p = { name: "byx-t1", pid }, l = { session: "byx-t1", sid: "old", pid, procStart: start, at: 1 };
  assert.ok(tx.lockMatches(p, l, "old")); assert.ok(tx.lockMatches(p, l, "new"), "after /clear");
  assert.ok(!tx.lockMatches(p, { ...l, procStart: "1" }, "old"), "a reused pid"); assert.ok(!tx.lockMatches(p, { ...l, pid: pid + 1 }, "old")); assert.ok(!tx.lockMatches(p, null, "old"));
  assert.ok(!tx.lockMatches(p, { ...l, procStart: "" }, "new"), "no start time to compare: the conversation decides"); assert.ok(tx.lockMatches(p, { ...l, procStart: "" }, "old"));
});

test("the tmux config: no status bar, no prefix, no bindings, remain-on-exit off, a history limit; nothing that runs a command", () => {
  for (const l of ["set -g status off", "set -g prefix None", "unbind-key -a", "set -g remain-on-exit off", "set -g escape-time 0", "set -g window-size latest"]) assert.ok(TX.CONF.split("\n").includes(l), l);
  assert.match(TX.CONF, /history-limit \d+/);
  assert.ok(!/run-shell|if-shell|default-command|default-shell|source-file/.test(TX.CONF));
});

test("instanceLock: one holder; a stale lock (a pid that is gone, or another process's start time) is taken over; release removes only its own", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-ilock-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = path.join(dir, "byx.lock"), ps = () => "100";
  const a = TX.instanceLock(f, { procStart: ps }); assert.ok(a);
  const again = TX.instanceLock(f, { procStart: ps }); assert.ok(again, "this same process may take its own lock again (a second core in one process, as the tests make)");
  again.release(); a.release(); assert.equal(fs.existsSync(f), false);
  fs.writeFileSync(f, JSON.stringify({ pid: 2 ** 22 + 12345, procStart: "1" }));      // a pid that does not exist
  const b = TX.instanceLock(f, { procStart: ps }); assert.ok(b, "a dead holder's lock is taken over"); b.release();
  fs.writeFileSync(f, JSON.stringify({ pid: process.ppid, procStart: "other" }));       // a live pid with another start time: the pid was reused
  const c = TX.instanceLock(f, { procStart: (pid) => (pid === process.ppid ? "now" : "100") }); assert.ok(c, "a reused pid does not hold it"); c.release();
  fs.writeFileSync(f, JSON.stringify({ pid: process.ppid, procStart: "same" }));
  assert.equal(TX.instanceLock(f, { procStart: () => "same" }), null, "a live other Byx holds it");
});

test("sliceText: byx-terminals.slice with MemoryHigh and MemoryMax; a bad size falls back to the default", () => {
  const s = S.sliceText().split("\n");
  for (const l of ["[Slice]", "MemoryAccounting=yes", "MemoryHigh=75%", "MemoryMax=85%"]) assert.ok(s.includes(l), l);
  const o = S.sliceText({ memoryHigh: "6G", memoryMax: "8G\nExecStart=/bin/x" }).split("\n"); assert.ok(o.includes("MemoryHigh=6G")); assert.ok(o.includes("MemoryMax=85%")); assert.ok(!o.some((l) => l.startsWith("ExecStart")));
  assert.equal(S.SLICE_NAME, "byx-terminals.slice"); assert.equal(S.slicePath(S.servicePaths({}, "/h")), "/h/.config/systemd/user/byx-terminals.slice");
  const u = S.unitText({ node: "/n/node", root: "/r", envFile: "/e", path: "/usr/bin" }); assert.match(u, /^Environment="BYX_PROFILE=server"$/m);
});

test("the doctor's tmux check: 3.2 or newer is ok; older, missing or BYX_TMUX=0 says so", async () => {
  const D = require("../src/service/doctor.ts");
  const run = async (exec, env = {}) => (await D.linuxChecks({ env, home: "/h", root: "/r", nodePath: "/n/node", dataDir: "/nonexistent-byx", user: "me", uid: 1000, findAgent: () => null, readText: () => null, isFile: () => false, execFile: async (f, a) => exec(f, a) }, {})).find((c) => c.id === "tmux");
  const no = () => { throw Object.assign(new Error("x"), { stderr: "not found" }); };
  assert.equal((await run((f, a) => (f === "tmux" && a[0] === "-V" ? { stdout: "tmux 3.5a\n" } : no()))).status, "ok");
  const old = await run((f) => (f === "tmux" ? { stdout: "tmux 3.1c\n" } : no())); assert.equal(old.status, "warn"); assert.match(old.text, /older than 3\.2/);
  const none = await run(no); assert.equal(none.status, "warn"); assert.match(none.text, /apt install tmux/);
  assert.match((await run(no, { BYX_TMUX: "0" })).text, /off \(BYX_TMUX=0\)/);
});

test("the doctor's psi check: ok when /proc/pressure/cpu reads, a warning with the fix when it does not", async () => {
  const D = require("../src/service/doctor.ts");
  const run = async (readText) => (await D.linuxChecks({ env: {}, home: "/h", root: "/r", nodePath: "/n/node", dataDir: "/nonexistent-byx", user: "me", uid: 1000, findAgent: () => null, readText, isFile: () => false, execFile: async () => { throw new Error("x"); } }, {})).find((c) => c.id === "psi");
  const on = await run((p) => (p === "/proc/pressure/cpu" ? "some avg10=0.00 avg60=0.00 avg300=0.00 total=0\n" : null));
  assert.equal(on.status, "ok"); assert.match(on.text, /Server usage/);
  const off = await run(() => null);
  assert.equal(off.status, "warn"); assert.match(off.text, /psi=1/); assert.match(off.text, /CONFIG_PSI/); assert.match(off.text, /Pressure section/);
});

test("each agent's memory limit: a percentage, a size or infinity; anything else is the default (40%)", () => {
  assert.equal(TX.AGENT_MEMORY_MAX, "40%");
  for (const ok of ["40%", "100%", "3G", "512M", "2048", "infinity"]) assert.equal(TX.memMax(ok), ok, ok);
  for (const bad of ["", null, undefined, "101%", "3GB", "1;rm -rf", "-1G", "max"]) assert.equal(TX.memMax(bad), "40%", String(bad));
});

test("one agent killed for memory stops only its own terminal: agents get a scope of their own, the tmux server's scope does not stop on an OOM kill", () => {
  const tmuxSrc = fs.readFileSync(path.join(__dirname, "..", "src", "terminals", "tmux.ts"), "utf8"), exec = fs.readFileSync(path.join(__dirname, "..", "src", "terminals", "tmux-exec.js"), "utf8");
  assert.match(tmuxSrc, /"--slice=byx-terminals\.slice", "--property=OOMPolicy=continue"/, "the tmux server's scope keeps running when the kernel kills one process in it");
  assert.match(tmuxSrc, /unit: "byx-agent-" \+ socket \+ "-" \+ id/, "the launch file names the agent's own scope");
  assert.match(exec, /process\.execve\(SYSTEMD_RUN, scopeArgv\(SYSTEMD_RUN, sc, ENV_BIN, spec\.file, spec\.args\), env\)/, "the pane execs systemd-run --scope with the built argv");
  assert.doesNotMatch(exec, /shell:\s*true|\bexec\(/, "no shell");
});

test("the scope's argv: systemd-run --scope, then env -u for the service markers, then the agent (same pid); a program path with = skips env", async () => {
  const { scopeArgv, unmarkArgv } = await import("../src/terminals/scope-argv.js");
  const sc = { unit: "byx-agent-x-1.scope", slice: "byx-terminals.slice", memoryMax: "40%" };
  assert.deepEqual(scopeArgv("/usr/bin/systemd-run", sc, "/usr/bin/env", "/opt/agent/cli", ["--a", "b"]), [
    "/usr/bin/systemd-run", "--user", "--scope", "--quiet", "--collect", "--slice=byx-terminals.slice", "--unit=byx-agent-x-1.scope", "--property=MemoryMax=40%", "--property=OOMPolicy=stop", "--",
    "/usr/bin/env", "-u", "INVOCATION_ID", "-u", "JOURNAL_STREAM", "-u", "SYSTEMD_EXEC_PID", "/opt/agent/cli", "--a", "b"]);
  const odd = scopeArgv("/usr/bin/systemd-run", sc, "/usr/bin/env", "/opt/a=b/cli", []);
  assert.deepEqual(odd.slice(odd.indexOf("--") + 1), ["/opt/a=b/cli"], "env would read the path as NAME=VALUE, so it is left out");
  assert.deepEqual(unmarkArgv(undefined, "/opt/agent/cli"), [], "no env program: nothing is prepended");
});
