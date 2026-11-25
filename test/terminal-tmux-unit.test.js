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
