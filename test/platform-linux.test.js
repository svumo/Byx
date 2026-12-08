// src/platform/linux.ts: /proc start times, process-group kills and the Chrome profile holders. The first tests run on every OS against a fake /proc
// (makeLinux takes its root, our uid, our pid and kill()); the last ones use the real /proc, real processes and a real PTY, on Linux only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const { makeLinux } = require("../src/platform/linux.ts");
const PLAT = require("../src/platform/index.ts");

const LINUX = process.platform === "linux";
const ME = 1000, SELF = 999;
// A fake /proc: one folder per process with stat (fields 3.. after the name), status (Uid:) and cmdline (NUL separated).
function fakeProc(t, procs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "byx-proc-")); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const add = ({ pid, comm = "x", state = "S", ppid = 1, pgid = pid, sid = pgid, start = "5000", uid = ME, argv = [comm], tty = 34816, rss = null }) => {
    const d = path.join(root, String(pid)); fs.mkdirSync(d, { recursive: true });
    const rest = [state, ppid, pgid, sid, tty, pgid, 4194560, 1, 0, 0, 0, 2, 1, 0, 0, 20, 0, 1, 0, start, 1000000, 100].join(" ");
    fs.writeFileSync(path.join(d, "stat"), pid + " (" + comm + ") " + rest + "\n");
    if (uid !== null) fs.writeFileSync(path.join(d, "status"), "Name:\t" + comm + "\nState:\t" + state + "\nUid:\t" + uid + "\t" + uid + "\t" + uid + "\t" + uid + "\nGid:\t" + uid + "\n" + (rss != null ? "VmRSS:\t  " + rss + " kB\n" : ""));
    fs.writeFileSync(path.join(d, "cmdline"), argv.join("\0") + "\0");
  };
  [{ pid: SELF, pgid: 900, comm: "node" }, { pid: 900, comm: "bash" }, ...procs].forEach(add);
  fs.mkdirSync(path.join(root, "self")); fs.writeFileSync(path.join(root, "stat"), "cpu 1 2 3\nbtime 1700000000\n");      // non-pid entries are skipped
  return root;
}
// kill() that records and makes the process go (unless it is stubborn, then only SIGKILL does).
function rig(t, procs, { stubborn = [] } = {}) {
  const root = fakeProc(t, procs), sent = [];
  const kill = (pid, sig) => { sent.push([pid, sig]); const d = path.join(root, String(pid)); if (!fs.existsSync(d)) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" }); if (sig === "SIGKILL" || !stubborn.includes(pid)) fs.rmSync(d, { recursive: true }); };
  const L = makeLinux({ root, uid: ME, self: SELF, kill, sleep: () => Promise.resolve(), pollMs: 1 });
  return { root, sent, L };
}

test("procStartTime: field 22 of /proc/<pid>/stat as Claude Code writes it, after the LAST ')' of the name; another user's process says so; null when it cannot be read", (t) => {
  const { L } = rig(t, [{ pid: 4242, comm: "evil) S 1 2 3 (x", start: "8123456" }, { pid: 4243, start: "77", uid: 0 }, { pid: 4244, start: "99", uid: null }, { pid: 4245, start: "abc" }]);
  assert.equal(L.procStartTime.sync(4242), "8123456", "a name with ') ' in it does not shift the fields");
  assert.equal(L.procStartTime.sync(4243), PLAT.OTHER_USER, "root's process (pid reused by another user)");
  assert.equal(L.procStartTime.sync(4244), null, "no status file: the owner cannot be checked");
  assert.equal(L.procStartTime.sync(4245), null, "not a number");
  for (const pid of [4999, 0, 1, -5, 1.5, NaN, "4242"]) assert.equal(L.procStartTime.sync(pid), null, String(pid));
  assert.equal(L.procStartTime.tolerance, 0);
  const noOwner = makeLinux({ root: rig(t, [{ pid: 4243, start: "77", uid: 0 }]).root, uid: null });
  assert.equal(noOwner.procStartTime.sync(4243), "77", "uid null: no owner check");
});
test("procStartTime.async gives the same answer", async (t) => {
  const { L } = rig(t, [{ pid: 4242, start: "31337" }]);
  assert.equal(await L.procStartTime.async(4242), "31337"); assert.equal(await L.procStartTime.async(4999), null);
});

test("killTree: a process that leads its own group takes the group down with it; otherwise only the process; SIGTERM first", async (t) => {
  const { L, sent } = rig(t, [{ pid: 5000 }, { pid: 5001, pgid: 5000, ppid: 5000 }, { pid: 5002, pgid: 5000, ppid: 5001 }, { pid: 5003, pgid: 5003 }, { pid: 6000, pgid: 5003, ppid: 5003 }, { pid: 7000, pgid: 7000 }]);
  assert.equal(await L.killTree(5000), true);
  assert.deepEqual(sent.map(([p]) => p).sort(), [5000, 5001, 5002], "the group of 5000, nothing else"); assert.ok(sent.every(([, s]) => s === "SIGTERM"));
  sent.length = 0; assert.equal(await L.killTree(6000), true); assert.deepEqual(sent, [[6000, "SIGTERM"]], "6000 is in someone else's group: only 6000");
});
test("killTree: what is still there after the grace period gets SIGKILL", async (t) => {
  const { L, sent } = rig(t, [{ pid: 5000 }, { pid: 5001, pgid: 5000 }], { stubborn: [5001] });
  assert.equal(await L.killTree(5000, { graceMs: 20 }), true);
  assert.deepEqual(sent, [[5000, "SIGTERM"], [5001, "SIGTERM"], [5001, "SIGKILL"]]);
});
test("killTree and killPtyGroup refuse bad pids, Byx itself, Byx's own process group, a zombie, another user's process and a pid that is gone", async (t) => {
  const { L, sent } = rig(t, [{ pid: 5100, state: "Z" }, { pid: 5200, uid: 0 }]);
  for (const pid of [0, -1, 1, 1.5, NaN, SELF, 900, 5100, 5200, 5999]) assert.equal(await L.killTree(pid), false, "killTree " + pid);
  for (const pid of [0, -1, 1, SELF, 900, 5999]) assert.equal(await L.killPtyGroup(pid), false, "killPtyGroup " + pid);
  assert.deepEqual(sent, [], "nothing was signalled");
});

test("killPtyGroup: every process in the PTY's session or group, a background job in a group of its own included; others are left alone", async (t) => {
  const { L, sent } = rig(t, [{ pid: 8001, pgid: 8000, sid: 8000, ppid: 1 }, { pid: 8002, pgid: 8002, sid: 8000 }, { pid: 8003, pgid: 8003, sid: 8003 }, { pid: 8004, pgid: 8000, sid: 8000, uid: 0 }],
    { stubborn: [8002] });
  // 8000 (the PTY's first process) has already gone; its session lives on in 8001 and 8002
  assert.equal(await L.killPtyGroup(8000, { graceMs: 20 }), true);
  assert.deepEqual(sent, [[8001, "SIGTERM"], [8002, "SIGTERM"], [8002, "SIGKILL"]], "8003 is another session; 8004 is not ours");
  assert.equal(await L.killPtyGroup(8000), false, "nothing left: nothing signalled");
});

test("processTable: our own live processes with ppid, pgid, tty (tty_nr, \"\" for none), VmRSS in KiB and the command; zombies, another user's and unreadable ones are left out", (t) => {
  const { L } = rig(t, [{ pid: 7000, ppid: 900, rss: 204800, argv: ["claude", "--resume", "x"] }, { pid: 7001, ppid: 7000, pgid: 7001, tty: 0, rss: 51200 }, { pid: 7002, state: "Z" }, { pid: 7003, uid: 0 }, { pid: 7004, uid: null }, { pid: 7005 }]);
  const rows = L.processTable(), by = new Map(rows.map((r) => [r.pid, r]));
  assert.deepEqual(by.get(7000), { pid: 7000, ppid: 900, pgid: 7000, uid: ME, stat: "S", tty: "34816", rss: 204800, command: "claude --resume x" });
  assert.equal(by.get(7001).tty, "", "tty_nr 0: no terminal"); assert.equal(by.get(7001).rss, 51200);
  assert.equal(by.get(7005).rss, 0, "no VmRSS line (a kernel thread): 0");
  for (const pid of [7002, 7003, 7004]) assert.ok(!by.has(pid), String(pid));
  assert.ok(by.has(SELF), "Byx itself is listed (it is never signalled from this table)");
  assert.deepEqual(makeLinux({ root: path.join(os.tmpdir(), "byx-no-such-proc-" + process.pid) }).processTable(), [], "no /proc: an empty table");
});

test("Linux, real: processTable lists this process with its memory", { skip: !LINUX }, () => {
  const me = PLAT.forPlatform("linux").processTable().find((r) => r.pid === process.pid);
  assert.ok(me && me.rss > 1000 && me.command.includes("node"), JSON.stringify(me));
});

test("killPtyGroupSync: SIGTERM and SIGHUP to the whole group (-pid) at once, for the exit path; Byx itself and its own group are refused", (t) => {
  const sent = [], root = fakeProc(t, [{ pid: 8000 }]);
  const L = makeLinux({ root, uid: ME, self: SELF, kill: (pid, sig) => { sent.push([pid, sig]); } });
  assert.equal(L.killPtyGroupSync(8000), true);
  assert.deepEqual(sent, [[-8000, "SIGTERM"], [-8000, "SIGHUP"]]);
  sent.length = 0; for (const pid of [0, -1, 1, 1.5, SELF, 900]) assert.equal(L.killPtyGroupSync(pid), false, String(pid));
  assert.deepEqual(sent, [], "nothing was signalled");
  const gone = makeLinux({ root, uid: ME, self: SELF, kill: () => { throw Object.assign(new Error("ESRCH"), { code: "ESRCH" }); } });
  assert.equal(gone.killPtyGroupSync(8000), false, "a group that has gone: false, no throw");
});

test("killProfileHolders: only a command line with exactly --user-data-dir=<dir> (or the two-word form), not a folder that merely starts the same, nor another user's", async (t) => {
  const dir = "/home/you/.byx/chrome-profiles/live";
  const { L, sent } = rig(t, [
    { pid: 9001, argv: ["/usr/bin/chromium", "--headless=new", "--user-data-dir=" + dir, "about:blank"] },
    { pid: 9002, argv: ["/usr/bin/chromium", "--user-data-dir=" + dir + "-2"] },
    { pid: 9003, argv: ["/usr/bin/chromium", "--user-data-dir", dir] },
    { pid: 9004, argv: ["/usr/bin/vim", dir] },
    { pid: 9005, argv: ["/usr/bin/chromium", "--user-data-dir=" + dir], uid: 0 },
    { pid: 9006, argv: ["sh", "-c", "x --user-data-dir=" + dir] },
  ]);
  await L.killProfileHolders(dir);
  assert.deepEqual(sent, [[9001, "SIGTERM"], [9003, "SIGTERM"]]);
  sent.length = 0; await L.killProfileHolders(""); assert.deepEqual(sent, [], "no folder: nothing");
});

test("Chrome on Linux: the usual places (Google Chrome stable, Chromium, the snap) and --disable-dev-shm-usage; no Linux-only flag elsewhere", () => {
  const c = PLAT.forPlatform("linux").chromeCandidates();
  for (const p of ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"]) assert.ok(c.includes(p), p);
  assert.deepEqual(PLAT.forPlatform("linux").chromeArgs(), ["--disable-dev-shm-usage"]);
  assert.deepEqual(PLAT.forPlatform("win32").chromeArgs(), []); assert.deepEqual(PLAT.forPlatform("darwin").chromeArgs(), []);
});

// ---- the real thing (Linux only)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Live (not zombie) processes whose command line is exactly argv.
function running(argv) {
  const want = argv.join("\0") + "\0", out = [];
  for (const n of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(n)) continue;
    try { if (fs.readFileSync("/proc/" + n + "/cmdline", "utf8") !== want) continue; const st = fs.readFileSync("/proc/" + n + "/stat", "utf8"); if (st.slice(st.lastIndexOf(")") + 2)[0] !== "Z") out.push(+n); } catch { /* gone */ }
  }
  return out;
}
const until = async (cond, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await sleep(50); } return cond(); };
const uniqueSleep = () => ["sleep", "987." + process.pid + String(Date.now() % 1000).padStart(3, "0")];      // a sleep nobody else runs

test("Linux, real: procStartTime of this process is field 22 of its own /proc stat, and a child started later has a later one", { skip: !LINUX }, () => {
  const st = fs.readFileSync("/proc/self/stat", "utf8"), mine = st.slice(st.lastIndexOf(")") + 2).split(" ")[19];
  assert.equal(PLAT.procStartTime.sync(process.pid), mine); assert.match(mine, /^\d+$/);
  const c = cp.spawn("sleep", ["5"]); try { assert.ok(BigInt(PLAT.procStartTime.sync(c.pid)) >= BigInt(mine)); } finally { c.kill(); }
});

test("Linux, real: killTree on a group leader ends its background children too, and refuses Byx's own group", { skip: !LINUX, timeout: 20000 }, async () => {
  const argv = uniqueSleep();
  const c = cp.spawn("bash", ["-c", "trap '' HUP; " + argv.join(" ") + " & " + argv.join(" ") + " & wait"], { detached: true, stdio: "ignore" });      // detached: setsid, its own group
  try {
    assert.ok(await until(() => running(argv).length === 2), "two sleeps started");
    const own = Number(fs.readFileSync("/proc/self/stat", "utf8").split(") ")[1].split(" ")[2]);
    assert.equal(await PLAT.killTree(own), false, "Byx's own process group is never signalled");
    assert.equal(await PLAT.killTree(c.pid), true);
    assert.ok(await until(() => running(argv).length === 0), "no sleep is left");
  } finally { try { process.kill(-c.pid, "SIGKILL"); } catch { /* gone */ } }
});

test("Linux, real: a PTY's background jobs outlive node-pty's kill(), and killPtyGroup ends them", { skip: !LINUX, timeout: 30000 }, async () => {
  let pty; try { pty = require("@lydell/node-pty"); } catch { return; }
  const argv = uniqueSleep();
  // set -m: job control, so each background job gets a process group of its own (as in an interactive shell); trap '' HUP: they ignore the hang-up, as many servers do
  const p = pty.spawn("bash", ["-c", "set -m; trap '' HUP; " + argv.join(" ") + " & " + argv.join(" ") + " & wait"], { cols: 80, rows: 24, cwd: os.tmpdir(), env: { PATH: process.env.PATH, HOME: os.tmpdir() } });
  const pid = p.pid;
  try {
    assert.ok(await until(() => running(argv).length === 2), "two sleeps started");
    p.kill(); await sleep(500);
    assert.equal(running(argv).length, 2, "node-pty's kill() alone leaves them running (what this fixes)");
    assert.equal(await PLAT.killPtyGroup(pid), true);
    assert.ok(await until(() => running(argv).length === 0), "no sleep is left");
  } finally { for (const x of running(argv)) { try { process.kill(x, "SIGKILL"); } catch { /* gone */ } } }
});

test("Linux, real: killPtyGroupSync (the exit path) ends a PTY's background jobs that stay in its group", { skip: !LINUX, timeout: 30000 }, async () => {
  let pty; try { pty = require("@lydell/node-pty"); } catch { return; }
  const argv = uniqueSleep();
  // no job control: the jobs stay in the PTY's group (what a non-interactive shell or an agent's child does); they ignore SIGHUP, so only the SIGTERM ends them
  const p = pty.spawn("bash", ["-c", "trap '' HUP; " + argv.join(" ") + " & " + argv.join(" ") + " & wait"], { cols: 80, rows: 24, cwd: os.tmpdir(), env: { PATH: process.env.PATH, HOME: os.tmpdir() } });
  const pid = p.pid;
  try {
    assert.ok(await until(() => running(argv).length === 2), "two sleeps started");
    assert.equal(PLAT.killPtyGroupSync(pid), true, "signalled at once, no promise");
    assert.ok(await until(() => running(argv).length === 0), "no sleep is left");
  } finally { for (const x of running(argv)) { try { process.kill(x, "SIGKILL"); } catch { /* gone */ } } try { p.kill(); } catch {} }
});
