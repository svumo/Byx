// src/platform/darwin.ts: the ps process table, lstart start times, process-group kills, the Chrome profile holders, case folding, tailscale and open.
// The first tests run on every OS against a fake ps (makeDarwin takes execFileSync / execFile / statSync / exists, our uid, our pid and kill()); the last ones use the
// real ps, real processes and a real PTY, on macOS only.
const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("child_process");
const { makeDarwin, parseLstart, parseTable, detectFoldsCase } = require("../src/platform/darwin.ts");
const PLAT = require("../src/platform/index.ts");

const DARWIN = process.platform === "darwin";
const ME = 501, SELF = 999, OWN_PGID = 900;

// A fake process table: rows { pid, ppid, pgid, uid, stat, tty, rss, command, lstart }. ps -axww prints them all; ps -o uid=,lstart= -p <pid> prints one or exits 1.
function rig(procs, { stubborn = [], foldsCase = true } = {}) {
  const live = new Map([{ pid: SELF, pgid: OWN_PGID, tty: "ttys000", command: "node server.js" }, { pid: OWN_PGID, tty: "ttys000", command: "-zsh" }, ...procs]
    .map((p) => [p.pid, { ppid: 1, pgid: p.pid, uid: ME, stat: "S", tty: "", rss: 1000, command: "x", lstart: "Thu Nov  5 09:03:07 2026", ...p }]));
  const calls = [], sent = [];
  const out = () => [...live.values()].map((r) => [String(r.pid).padStart(5), r.ppid, r.pgid, r.uid, r.stat, r.tty || "??", r.rss, r.command].join(" ")).join("\n") + "\n";
  const one = (args) => { const r = live.get(Number(args[3])); if (!r) throw Object.assign(new Error("exit 1"), { status: 1 }); return "  " + r.uid + " " + r.lstart + "\n"; };
  const execFileSync = (file, args, opts) => { calls.push({ file, args, env: opts.env }); assert.equal(file, "/bin/ps"); return args[0] === "-axww" ? out() : one(args); };
  const execFile = (file, args, opts, cb) => { calls.push({ file, args, env: opts.env }); let r, e = null; try { r = one(args); } catch (x) { e = x; } setImmediate(() => cb(e, r || "")); };
  const kill = (pid, sig) => {
    sent.push([pid, sig]);
    if (pid < 0) return;
    if (!live.has(pid)) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    if (sig === "SIGKILL" || !stubborn.includes(pid)) live.delete(pid);
  };
  const D = makeDarwin({ execFileSync, execFile, uid: ME, self: SELF, kill, sleep: () => Promise.resolve(), pollMs: 1, foldsCase });
  return { D, sent, calls, live };
}

test("parseLstart: ps -o lstart= text read as UTC to epoch seconds; one- and two-digit days; anything else is null", () => {
  assert.equal(parseLstart("Thu Nov  5 09:03:07 2026"), String(Date.UTC(2026, 10, 5, 9, 3, 7) / 1000));
  assert.equal(parseLstart("Wed Nov 25 10:12:33 2026"), String(Date.UTC(2026, 10, 25, 10, 12, 33) / 1000));
  assert.equal(parseLstart("  Wed Nov 25 10:12:33 2026\n"), String(Date.UTC(2026, 10, 25, 10, 12, 33) / 1000), "surrounding blanks are trimmed");
  for (const bad of ["", null, undefined, "1764065553", "Wed Nov 25 10:12:33 2026 UTC", "Wed, Nov 25 10:12:33 2026", "wed Nov 25 10:12:33 2026", "Wed Nov 25 10:12 2026",
    "Wed Nov 31 10:12:33 2026", "Wed Nov 25 25:12:33 2026", "Thu Nov 25 10:12:33 2026", "Thu Nov   5 09:03:07 2026", "2026-11-25T10:12:33Z"]) assert.equal(parseLstart(bad), null, JSON.stringify(bad));
});

test("parseTable: the command keeps its spaces, no tty becomes \"\", a stray line is skipped", () => {
  const rows = parseTable("  412     1   412   501 Ss   ??          5120 /usr/bin/ssh-agent -l\n 4242   412  4242   501 S+   ttys003    81920 claude --resume x y\nnoise\n 77 1 77 0 Z ?? 0\n");
  assert.deepEqual(rows[0], { pid: 412, ppid: 1, pgid: 412, uid: 501, stat: "Ss", tty: "", rss: 5120, command: "/usr/bin/ssh-agent -l" });
  assert.equal(rows[1].command, "claude --resume x y"); assert.equal(rows[1].tty, "ttys003");
  assert.equal(rows.length, 3); assert.equal(rows[2].command, "", "a zombie with no command still parses (the table drops zombies)");
});

test("procStartTime: one ps call by absolute path with LC_ALL=C TZ=UTC, epoch seconds; another user's process says so; null when gone, unparsable or a bad pid", async () => {
  const { D, calls } = rig([{ pid: 4242, lstart: "Wed Nov 25 10:12:33 2026" }, { pid: 4243, uid: 0 }, { pid: 4244, lstart: "garbage" }]);
  const want = String(Date.UTC(2026, 10, 25, 10, 12, 33) / 1000);
  assert.equal(D.procStartTime.sync(4242), want);
  assert.deepEqual(calls[0].args, ["-o", "uid=,lstart=", "-p", "4242"]); assert.equal(calls[0].env.LC_ALL, "C"); assert.equal(calls[0].env.TZ, "UTC");
  assert.equal(D.procStartTime.sync(4243), PLAT.OTHER_USER, "root's process (the pid was reused by another user)");
  assert.equal(D.procStartTime.sync(4244), null);
  assert.equal(D.procStartTime.sync(5999), null, "no such process: ps exits 1");
  for (const pid of [0, 1, -5, 1.5, NaN, 99999, "4242"]) assert.equal(D.procStartTime.sync(pid), null, String(pid));
  assert.equal(await D.procStartTime.async(4242), want); assert.equal(await D.procStartTime.async(5999), null); assert.equal(await D.procStartTime.async(0), null);
  assert.equal(D.procStartTime.tolerance, 1); assert.equal(D.procStartTime.tzStep, 900);
  assert.equal(D.procStartTime.fromFile("Wed Nov 25 10:12:33 2026"), want, "fromFile: what Claude Code wrote, in the same seconds");
  assert.equal(D.procStartTime.fromFile("1764065553"), null, "digits are not lstart text (outside-sessions falls back to them as they are)");
  const nobody = makeDarwin({ execFileSync: () => "    0 Wed Nov 25 10:12:33 2026\n", uid: null, foldsCase: true });
  assert.equal(nobody.procStartTime.sync(4243), want, "uid null: no owner check");
  const broken = makeDarwin({ execFileSync: () => { throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); }, execFile: () => { throw new Error("ENOENT"); }, foldsCase: true });
  assert.equal(broken.procStartTime.sync(4242), null); assert.equal(await broken.procStartTime.async(4242), null, "no ps at all: null, no throw");
});

test("processTable: our own live processes only (another user's and zombies are left out)", () => {
  const { D } = rig([{ pid: 5000, uid: 0 }, { pid: 5001, stat: "Z" }, { pid: 5002, command: "zsh -l" }]);
  const pids = D.processTable().map((r) => r.pid);
  assert.ok(pids.includes(5002) && !pids.includes(5000) && !pids.includes(5001), String(pids));
});

test("memoryPressure: sysctl -n kern.memorystatus_vm_pressure_level by absolute path, as a number; null when it fails or prints something else", () => {
  const calls = [], at = (out) => makeDarwin({ foldsCase: true, execFileSync: (file, args) => { calls.push([file, args]); if (out instanceof Error) throw out; return out; } });
  assert.equal(at("4\n").memoryPressure(), 4); assert.deepEqual(calls[0], ["/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]]);
  assert.equal(at("1").memoryPressure(), 1);
  assert.equal(at("unknown oid").memoryPressure(), null); assert.equal(at(new Error("ENOENT")).memoryPressure(), null);
});

test("macOS, real: memoryPressure reads a level", { skip: !DARWIN }, () => {
  assert.ok([1, 2, 4].includes(PLAT.forPlatform("darwin").memoryPressure()));
});

test("ptyMembers (posix-kill.ts): the group, the same tty and the descendants, from one table", () => {
  const { ptyMembers } = require("../src/platform/posix-kill.ts");
  const rows = [{ pid: 10, ppid: 1, pgid: 10, tty: "ttys004" }, { pid: 11, ppid: 10, pgid: 10, tty: "ttys004" }, { pid: 12, ppid: 1, pgid: 12, tty: "ttys004" }, { pid: 13, ppid: 11, pgid: 13, tty: "" }, { pid: 14, ppid: 1, pgid: 14, tty: "ttys005" }];
  assert.deepEqual(ptyMembers(rows, 10).map((r) => r.pid), [10, 11, 12, 13]);
  assert.deepEqual(ptyMembers(rows, 10, "").map((r) => r.pid), [10, 11, 13], "no tty given: the group and the tree only");
  assert.deepEqual(ptyMembers(rows, 99).map((r) => r.pid), [], "nothing of it is left");
});

test("killTree: a group leader takes its group down; otherwise only the process; SIGTERM first, SIGKILL after the grace period", async () => {
  const { D, sent } = rig([{ pid: 5000 }, { pid: 5001, pgid: 5000, ppid: 5000 }, { pid: 5002, pgid: 5000, ppid: 5001 }, { pid: 5003, pgid: 5003 }, { pid: 6000, pgid: 5003, ppid: 5003 }, { pid: 7000 }]);
  assert.equal(await D.killTree(5000), true);
  assert.deepEqual(sent.map(([p]) => p).sort(), [5000, 5001, 5002], "the group of 5000, nothing else"); assert.ok(sent.every(([, s]) => s === "SIGTERM"));
  sent.length = 0; assert.equal(await D.killTree(6000), true); assert.deepEqual(sent, [[6000, "SIGTERM"]], "6000 is in someone else's group: only 6000");
  const s = rig([{ pid: 5000 }, { pid: 5001, pgid: 5000 }], { stubborn: [5001] });
  assert.equal(await s.D.killTree(5000, { graceMs: 20 }), true);
  assert.deepEqual(s.sent, [[5000, "SIGTERM"], [5001, "SIGTERM"], [5001, "SIGKILL"]]);
});

test("killTree, killPtyGroup and killPtyGroupSync refuse bad pids, Byx itself, Byx's own group, another user's process and a pid that is gone", async () => {
  const { D, sent } = rig([{ pid: 5200, uid: 0 }, { pid: 5300, pgid: OWN_PGID }]);
  for (const pid of [0, -1, 1, 1.5, NaN, 99999, SELF, OWN_PGID, 5200, 5999]) assert.equal(await D.killTree(pid), false, "killTree " + pid);
  for (const pid of [0, -1, 1, SELF, OWN_PGID, 5999]) assert.equal(await D.killPtyGroup(pid), false, "killPtyGroup " + pid);
  for (const pid of [0, -1, 1, 1.5, SELF, OWN_PGID]) assert.equal(D.killPtyGroupSync(pid), false, "killPtyGroupSync " + pid);
  assert.equal(await D.killTree(5300), true, "5300 is in Byx's group but does not lead it: the one process");
  assert.deepEqual(sent, [[5300, "SIGTERM"]], "nothing else was signalled");
});

test("killPtyGroup: the PTY's group, everything on its terminal (a background job in a group of its own) and its descendants; others are left alone", async () => {
  const { D, sent } = rig([
    { pid: 8000, tty: "ttys009", command: "claude" },
    { pid: 8001, pgid: 8000, ppid: 8000, tty: "ttys009", command: "node mcp-server.js" },
    { pid: 8002, pgid: 8002, ppid: 8000, tty: "ttys009", command: "sleep 999" },          // a background job: its own group, the same tty
    { pid: 8003, pgid: 8003, ppid: 8001, tty: "", command: "node child-of-mcp.js" },      // no tty, its own group: found as a descendant
    { pid: 8004, pgid: 8004, ppid: 1, tty: "ttys010", command: "other terminal" },
    { pid: 8005, pgid: 8000, ppid: 8000, tty: "ttys009", uid: 0, command: "root's" },
  ], { stubborn: [8002] });
  assert.equal(await D.killPtyGroup(8000, { graceMs: 20 }), true);
  const term = sent.filter(([, s]) => s === "SIGTERM").map(([p]) => p).sort();
  assert.deepEqual(term, [8000, 8001, 8002, 8003], "8004 is another terminal; 8005 is not ours");
  assert.deepEqual(sent.filter(([, s]) => s === "SIGKILL"), [[8002, "SIGKILL"]], "the stubborn one after the grace period");
  sent.length = 0; assert.equal(await D.killPtyGroup(8000), false, "nothing left: nothing signalled");
});

test("killPtyGroup: the first process has already gone; its group lives on and still names the terminal", async () => {
  const { D, sent } = rig([{ pid: 8101, pgid: 8100, ppid: 1, tty: "ttys011" }, { pid: 8102, pgid: 8102, ppid: 1, tty: "ttys011" }, { pid: 8103, pgid: 8103, tty: "ttys012" }]);
  assert.equal(await D.killPtyGroup(8100, { graceMs: 5 }), true);
  assert.deepEqual(sent.map(([p]) => p).sort(), [8101, 8102]);
});

test("killPtyGroup: the tty is matched from the first table only; a new PTY that gets the same tty during the grace period is never signalled", async () => {
  const { D, sent, live } = rig([{ pid: 8300, tty: "ttys013" }, { pid: 8302, pgid: 8302, ppid: 1, tty: "ttys013", command: "sleep 999" }], { stubborn: [8302] });
  const done = D.killPtyGroup(8300, { graceMs: 20 });
  // the terminal's first process is gone; macOS hands ttys013 to the next PTY (a restarted chat): its processes are ours too
  live.set(9000, { pid: 9000, ppid: 1, pgid: 9000, uid: ME, stat: "S", tty: "ttys013", rss: 1000, command: "claude (the next chat)", lstart: "Thu Nov  5 09:03:07 2026" });
  assert.equal(await done, true);
  assert.ok(sent.some(([p, s]) => p === 8302 && s === "SIGKILL"), "the stubborn job of the stopped terminal still gets SIGKILL");
  assert.ok(!sent.some(([p]) => p === 9000), "the new terminal on the reused tty is left alone: " + JSON.stringify(sent));
});

test("killPtyGroupSync: SIGTERM and SIGHUP to -pid at once (the exit path)", () => {
  const { D, sent } = rig([{ pid: 8200 }]);
  assert.equal(D.killPtyGroupSync(8200), true);
  assert.deepEqual(sent, [[-8200, "SIGTERM"], [-8200, "SIGHUP"]]);
});

test("killProfileHolders: only ' --user-data-dir=<dir>' ending at a space or the end of the line; not <dir>-old, not another user's; never a pattern", async () => {
  const dir = "/Users/you/Library/Caches/byx/chrome-profiles/live";
  const { D, sent } = rig([
    { pid: 9001, command: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless=new --user-data-dir=" + dir + " about:blank" },
    { pid: 9002, command: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=" + dir + "-old" },
    { pid: 9003, command: "Google Chrome Helper --type=renderer --user-data-dir=" + dir },
    { pid: 9004, uid: 0, command: "chrome --user-data-dir=" + dir },
    { pid: 9005, command: "chrome --user-data-dir " + dir + " x" },
    { pid: 9006, command: "chrome --user-data-dir=/Users/you/Library/Caches/byx/chrome-profiles/l.ve" },
  ]);
  await D.killProfileHolders(dir);
  assert.deepEqual(sent.map(([p]) => p).sort(), [9001, 9003, 9005]); assert.ok(sent.every(([, s]) => s === "SIGTERM"));
  sent.length = 0; await D.killProfileHolders("/Users/you/Library/Caches/byx/chrome-profiles/l.ve".replace("l.ve", "l.*")); assert.deepEqual(sent, [], "a regex-looking folder matches only itself");
  await D.killProfileHolders(""); assert.deepEqual(sent, []);
});

test("foldsCase: detected from the home folder's inode under the other spelling; ENOENT means case-sensitive; unclear means the default (true)", () => {
  const same = (p) => ({ dev: 1, ino: 42 }), enoent = (p) => { if (p !== "/Users/you") throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); return { dev: 1, ino: 42 }; };
  assert.equal(detectFoldsCase("/Users/you", same), true);
  assert.equal(detectFoldsCase("/Users/you", enoent), false);
  assert.equal(detectFoldsCase("/Users/you", (p) => (p === "/Users/you" ? { dev: 1, ino: 42 } : { dev: 1, ino: 43 })), false, "another folder under the other spelling");
  assert.equal(detectFoldsCase("/Users/you", (p) => { if (p !== "/Users/you") throw Object.assign(new Error("EACCES"), { code: "EACCES" }); return { dev: 1, ino: 1 }; }), true);
  assert.equal(detectFoldsCase("/1/2", same), true, "no letters: nothing to compare");
  assert.equal(makeDarwin({ statSync: enoent, home: "/Users/you" }).foldsCase, false);
  assert.equal(makeDarwin({ statSync: same, home: "/Users/you" }).foldsCase, true);
  assert.equal(makeDarwin({ foldsCase: false }).foldsCase, false, "a test's own answer");
});

test("tailscaleBin: TAILSCALE_BIN, else the app, else Homebrew (arm64, then Intel), else the bare name; sshBin, Chrome and the profile folder are absolute", () => {
  const order = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"];
  for (let i = 0; i < order.length; i++) assert.equal(makeDarwin({ foldsCase: true, exists: (p) => order.slice(i).includes(p) }).tailscaleBin({}), order[i]);
  const none = makeDarwin({ foldsCase: true, exists: () => false });
  assert.equal(none.tailscaleBin({}), "tailscale"); assert.equal(none.tailscaleBin({ TAILSCALE_BIN: "/x/ts" }), "/x/ts");
  assert.equal(none.sshBin({}), "/usr/bin/ssh"); assert.equal(none.sshBin({ BYX_SSH_BIN: "s" }), "s");
  assert.equal(none.chromeProfileBase({ HOME: "/Users/a b" }), "/Users/a b/Library/Caches/byx/chrome-profiles", "a space in the home folder is kept as it is");
  const c = none.chromeCandidates();
  assert.equal(c[0], "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"); assert.ok(c[1].endsWith("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
  assert.ok(c.some((x) => x.includes("Chromium.app")) && c.some((x) => x.includes("Microsoft Edge.app")));
  if (process.platform !== "win32") assert.ok(c.every((x) => x.startsWith("/")));      // the ~/Applications ones join this machine's home folder, a C:\ path on Windows
  assert.deepEqual(none.chromeArgs(), []); assert.equal(none.homeDir({ HOME: "/Users/you" }), "/Users/you");
});

test("openUrl: /usr/bin/open with the address as one argument; only http(s); false when open fails (no GUI session over ssh)", async () => {
  const D = makeDarwin({ foldsCase: true }), calls = [];
  const ok = async (file, args) => { calls.push([file, args]); }, fails = async () => { throw new Error("exit 1"); };
  assert.equal(await D.openUrl("http://127.0.0.1:8601/setup?token=abc", { execFile: ok }), true);
  assert.deepEqual(calls, [["/usr/bin/open", ["http://127.0.0.1:8601/setup?token=abc"]]]);
  for (const bad of ["-a Calculator", "file:///etc/passwd", "javascript:alert(1)", "", "/Applications/x.app"]) assert.equal(await D.openUrl(bad, { execFile: ok }), false, bad);
  assert.equal(calls.length, 1, "a refused address runs nothing");
  assert.equal(await D.openUrl("https://x", { execFile: fails }), false);
  assert.equal(D.canOpenUrl, true);
});

// ---- real, macOS only
test("macOS, real: procStartTime(this process) is ps -o lstart= read as UTC, and a process started later is later", { skip: !DARWIN }, async () => {
  const lstart = cp.execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(process.pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }).trim();
  assert.equal(PLAT.procStartTime.sync(process.pid), parseLstart(lstart), lstart);
  assert.equal(PLAT.procStartTime.fromFile(lstart), PLAT.procStartTime.sync(process.pid));
  assert.equal(await PLAT.procStartTime.async(process.pid), parseLstart(lstart));
  await new Promise((r) => setTimeout(r, 1100));
  const c = cp.spawn("/bin/sleep", ["30"], { stdio: "ignore" });
  try { await new Promise((r) => setTimeout(r, 200)); assert.ok(Number(PLAT.procStartTime.sync(c.pid)) > Number(PLAT.procStartTime.sync(process.pid))); }
  finally { c.kill("SIGKILL"); }
});

test("macOS, real: a PTY's background job outlives node-pty's kill(), and killPtyGroup ends it", { skip: !DARWIN, timeout: 30000 }, async () => {
  const pty = require("@lydell/node-pty"), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const p = pty.spawn("/bin/zsh", ["-f", "-c", "trap '' HUP; /bin/sleep 999 & /bin/sleep 998 & wait"],{ name: "xterm-256color", cols: 80, rows: 24, cwd: process.cwd(), env: { PATH: "/usr/bin:/bin" } });
  const pid = p.pid, mine = () => PLAT.processTable().filter((r) => r.pgid === pid || r.ppid === pid).map((r) => r.pid);
  // the jobs' pids while zsh is still their parent: once zsh is gone they are re-parented and mine() no longer finds them, and a job left alive
  // holds the PTY open, so the test file would never end (a hang of the whole suite instead of one failure)
  let jobs = [];
  try {
    await sleep(800); jobs = mine(); assert.ok(jobs.length >= 2, "the jobs started: " + jobs);
    p.kill(); await sleep(500);
    assert.equal(await PLAT.killPtyGroup(pid, { graceMs: 2000 }), true);
    await sleep(300); assert.deepEqual(mine(), [], "nothing of the terminal is left");
  } finally {
    for (const q of new Set([...jobs, ...mine()])) { try { process.kill(q, "SIGKILL"); } catch {} }
    try { p.kill("SIGKILL"); } catch {} try { if (p.destroy) p.destroy(); } catch {}
  }
});
