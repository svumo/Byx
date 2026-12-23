// outside-sessions.js: which Claude Code sessions are really running outside Byx, read from <config>/sessions/<pid>.json.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { createOutside, sameProcess } = require("../server/outside-sessions");
const PLAT = require("../src/platform/index.ts");

const sid = (n) => String(n).padStart(8, "0") + "-0000-4000-8000-000000000000";
const FT = (n) => String(134000000000000000n + BigInt(n) * 10000000n);      // a FILETIME, n seconds apart
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "outside-"));

function setup(over = {}) {
  const dirs = { default: tmp(), work: tmp(), spare: tmp() }, aliveSet = new Set(), times = new Map(); let t = 1000000, own = { pids: new Set(), sids: new Set() };
  const reads = { sync: 0, async: 0 }, later = [];
  const startTime = { sync: (pid) => { reads.sync++; return times.has(pid) ? times.get(pid) : null; }, async: (pid) => { reads.async++; return new Promise((res) => later.push(() => res(times.has(pid) ? times.get(pid) : null))); } };
  const o = createOutside({ profiles: Object.entries(dirs).map(([account, dir]) => ({ account, dir })), ownPids: () => own.pids, ownSids: () => own.sids, alive: (pid) => aliveSet.has(pid), startTime, now: () => t, ...over });
  const S = {
    o, dirs, reads, later,
    tick: (ms) => { t += ms; },
    own: (x) => { own = { pids: new Set(x.pids || []), sids: new Set(x.sids || []) }; },
    // a running process: alive, with its creation time known
    run(account, pid, n, extra = {}) { aliveSet.add(pid); times.set(pid, FT(pid)); return S.file(account, pid, n, { procStart: FT(pid), ...extra }); },
    file(account, pid, n, extra = {}) {
      const d = path.join(dirs[account], "sessions"); fs.mkdirSync(d, { recursive: true });
      const f = path.join(d, pid + ".json"); fs.writeFileSync(f, JSON.stringify({ pid, sessionId: sid(n), cwd: "C:\\proj", startedAt: 1700000000000 + n, kind: "interactive", entrypoint: "cli", name: "chat " + n, ...extra })); return f;
    },
    die: (pid) => aliveSet.delete(pid), setTime: (pid, v) => times.set(pid, v),
  };
  return S;
}
const sids = (S, opts) => S.o.list(opts).map((x) => x.sid).sort();

test("lists a running session with its account, folder, name and start", () => {
  const S = setup(); S.run("work", 11, 1);
  const [x] = S.o.list();
  assert.deepEqual(x, { sid: sid(1), pid: 11, account: "work", cwd: "C:\\proj", name: "chat 1", startedAt: 1700000000001, entrypoint: "cli" });
  assert.equal(S.o.get(sid(1).toUpperCase()).pid, 11, "an id is matched whatever its case");
  assert.equal(S.o.get(sid(2)), null);
});

test("a session whose process is gone is not running (a crash or a kill leaves its file behind)", () => {
  const S = setup(); S.run("default", 21, 2); S.run("spare", 22, 3); S.die(21);
  assert.deepEqual(sids(S, { fresh: true }), [sid(3)]);
});

test("pid reuse: a live process that is not the one that wrote the file does not count (checked on the spot with fresh)", () => {
  const S = setup(); S.run("work", 31, 4); S.setTime(31, FT(99999));          // the pid now belongs to a newer process
  assert.deepEqual(sids(S, { fresh: true }), [], "the creation time differs: stale file");
  S.run("work", 32, 5); assert.deepEqual(sids(S, { fresh: true }), [sid(5)], "the creation time matches: really running");
});

test("pid reuse is also caught without fresh: it counts at first, the background check then drops it", async () => {
  const S = setup(); S.run("work", 41, 6); S.setTime(41, FT(88888));
  assert.deepEqual(sids(S), [sid(6)], "not checked yet: the safe answer is running");
  assert.equal(S.reads.async, 1); sids(S); assert.equal(S.reads.async, 1, "one check per process, not one per read");
  S.later.forEach((f) => f()); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.deepEqual(sids(S), [], "the answer arrived: the file is stale");
  S.run("spare", 42, 7); S.o.list({ fresh: true }); S.later.forEach((f) => f()); await new Promise((r) => setImmediate(r));
  assert.deepEqual(sids(S), [sid(7)], "a matching process stays");
});

test("a creation time that cannot be read, or a file without procStart, is trusted while the pid is alive", () => {
  const S = setup(); S.run("work", 51, 8); S.setTime(51, null); S.run("spare", 52, 9, { procStart: undefined });
  assert.deepEqual(sids(S, { fresh: true }), [sid(8), sid(9)]);
});

test("headless and non-interactive sessions, and Byx's own processes, are left out", () => {
  const S = setup(); S.run("default", 61, 10, { entrypoint: "sdk-cli" }); S.run("default", 62, 11, { kind: "headless" }); S.run("work", 63, 12); S.run("work", 64, 13); S.run("spare", 65, 14);
  S.own({ pids: [63], sids: [sid(13)] });
  assert.deepEqual(sids(S, { fresh: true }), [sid(14)], "own pid (63) and own session id (13) are Byx's, the other two are not conversations");
});

test("damaged or foreign files are ignored without breaking the rest", () => {
  const S = setup(); S.run("work", 71, 15);
  const d = path.join(S.dirs.work, "sessions");
  fs.writeFileSync(path.join(d, "72.json"), "{oops"); fs.writeFileSync(path.join(d, "notes.json"), "{}"); fs.writeFileSync(path.join(d, "73.json"), JSON.stringify({ pid: 73, sessionId: "not-a-uuid" })); fs.writeFileSync(path.join(d, "74.json"), JSON.stringify({ pid: "74", sessionId: sid(16) }));
  S.file("work", 75, 17, { pid: -5 }); fs.writeFileSync(path.join(d, "76.json"), "\uFEFF" + JSON.stringify({ pid: 76, sessionId: sid(18), cwd: "C:\\p" })); S.run("default", 76, 18);
  assert.deepEqual(sids(S, { fresh: true }), [sid(15), sid(18)]);
  assert.deepEqual(createOutside({ profiles: [{ account: "x", dir: path.join(os.tmpdir(), "no-such-profile") }], alive: () => true }).list({ fresh: true }), [], "a missing folder is just empty");
});

test("one conversation resumed twice leaves two files and is listed once", () => {
  const S = setup(); S.run("work", 81, 19); S.run("work", 82, 19);
  assert.equal(S.o.list({ fresh: true }).length, 1);
});

test("reads are cached for the ttl; fresh always reads the files again", () => {
  const S = setup(); const f = S.run("work", 91, 20);
  assert.equal(S.o.list().length, 1); fs.unlinkSync(f);
  assert.equal(S.o.list().length, 1, "inside the ttl the cached answer is used"); S.tick(1900); assert.equal(S.o.list().length, 1);
  assert.equal(S.o.list({ fresh: true }).length, 0, "fresh sees the closed session at once");
  const g = S.run("work", 92, 21); S.tick(2500); assert.equal(S.o.get(sid(21)).pid, 92, "after the ttl a normal read sees it too"); fs.unlinkSync(g);
});

test("sameProcess compares FILETIMEs within two seconds and says null when it cannot tell", () => {
  assert.equal(sameProcess(FT(5), FT(5)), true); assert.equal(sameProcess(FT(5), String(BigInt(FT(5)) + 15000000n)), true); assert.equal(sameProcess(FT(5), FT(9)), false);
  assert.equal(sameProcess(FT(5), null), null); assert.equal(sameProcess("", FT(5)), null); assert.equal(sameProcess("abc", FT(5)), null);
});

test("sameProcess on Linux readings: clock ticks compared exactly (tolerance 0), and another user's process is never the session", () => {
  assert.equal(sameProcess("123456", "123456", 0), true); assert.equal(sameProcess("123456", "123457", 0), false, "one tick apart is another process");
  assert.equal(sameProcess("123456", PLAT.OTHER_USER, 0), false); assert.equal(sameProcess("", PLAT.OTHER_USER, 0), null, "no procStart in the file: still cannot tell");
  const T = setup({ startTime: { sync: () => "5000", async: async () => "5000", tolerance: 0 }, alive: () => true }); T.file("work", 62, 41, { procStart: "5001" }); T.file("work", 63, 42, { procStart: "5000" });
  assert.deepEqual(sids(T, { fresh: true }), [sid(42)], "the reader's own tolerance is used: ticks one apart do not match");
  const U = setup({ startTime: { sync: () => PLAT.OTHER_USER, async: async () => PLAT.OTHER_USER, tolerance: 0 }, alive: () => true }); U.file("work", 64, 43, { procStart: "5000" });
  assert.equal(U.o.list({ fresh: true }).length, 0, "a pid that is now another user's process is stale");
});

test("sameProcess on macOS readings: the lstart text Claude Code writes becomes epoch seconds (tolerance 1 s); a reused pid is stale; another user's never matches", () => {
  const { makeDarwin } = require("../src/platform/darwin.ts");
  const mac = makeDarwin({ foldsCase: true }).procStartTime, at = Date.UTC(2026, 10, 25, 10, 12, 33) / 1000, file = "Wed Nov 25 10:12:33 2026";
  assert.strictEqual(sameProcess(file, String(at), mac.tolerance, mac), true);
  assert.strictEqual(sameProcess(file, String(at + 1), mac.tolerance, mac), true, "one second: the same process");
  assert.strictEqual(sameProcess(file, String(at + 2), mac.tolerance, mac), false, "a pid reused two seconds later is another process");
  assert.strictEqual(sameProcess(file, String(at + 7200 + 600), mac.tolerance, mac, (at + 5) * 1000), false, "far off and not a quarter-hour multiple: stale");
  assert.strictEqual(sameProcess(file, PLAT.OTHER_USER, mac.tolerance, mac), false);
  assert.strictEqual(sameProcess("not a date", String(at), mac.tolerance, mac), null, "unreadable text: cannot tell");
  assert.strictEqual(sameProcess(String(at), String(at), mac.tolerance, mac), true, "digits in the file are still compared as they are");
  assert.strictEqual(sameProcess(file, String(at), 0), null, "without the reader's fromFile, lstart text is not digits: cannot tell (the old behaviour)");
});

test("sameProcess on macOS: readings a whole number of quarter hours apart are a time-zone mix-up, and startedAt decides (live start no later than the session's)", () => {
  const { makeDarwin } = require("../src/platform/darwin.ts");
  const mac = makeDarwin({ foldsCase: true }).procStartTime, at = Date.UTC(2026, 10, 25, 10, 12, 33) / 1000, file = "Wed Nov 25 10:12:33 2026";
  // the file was written in local time (UTC+1, an older CLI): it reads an hour later than the real start
  const live = String(at - 3600), startedAt = (at - 3600 + 2) * 1000;      // the session started two seconds after its process
  assert.strictEqual(sameProcess(file, live, mac.tolerance, mac, startedAt), true, "the live process started before the session: its own");
  assert.strictEqual(sameProcess(file, String(at - 5 * 3600 - 1800), mac.tolerance, mac, (at - 5 * 3600 - 1800 + 3) * 1000), true, "a half-hour zone (UTC+5:30)");
  assert.strictEqual(sameProcess(file, String(at + 3600), mac.tolerance, mac, (at - 3600) * 1000), false, "the live process started after the session: the pid was reused");
  assert.strictEqual(sameProcess(file, live, mac.tolerance, mac, 0), null, "no startedAt: cannot tell (trusted)");
  assert.strictEqual(sameProcess(file, String(at - 20 * 3600), mac.tolerance, mac, (at + 5) * 1000), false, "more than 14 hours off is no time zone");
  const T = setup({ startTime: { sync: () => live, async: async () => live, fromFile: mac.fromFile, tolerance: 1, tzStep: 900 }, alive: () => true });
  T.file("work", 71, 51, { procStart: file, startedAt });
  T.file("work", 72, 52, { procStart: file, startedAt: (at - 7200) * 1000 });
  assert.deepEqual(T.o.list({ fresh: true }).map((x) => x.sid), [sid(51)], "the list uses the reader and each file's startedAt");
});

test("macOS, real: a session file with this machine's lstart text for a live process is listed; a forged one for a reused pid is not", { skip: process.platform !== "darwin" }, () => {
  const home = tmp(), d = path.join(home, "sessions"); fs.mkdirSync(d);
  const pid = process.ppid, cp = require("child_process");
  const lstart = cp.execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }).trim();
  fs.writeFileSync(path.join(d, pid + ".json"), JSON.stringify({ pid, sessionId: sid(32), cwd: home, procStart: lstart, startedAt: Date.now(), kind: "interactive" }));
  assert.deepEqual(createOutside({ profiles: [{ account: "work", dir: home }] }).list({ fresh: true }).map((x) => x.sid), [sid(32)], lstart);
  fs.writeFileSync(path.join(d, pid + ".json"), JSON.stringify({ pid, sessionId: sid(33), cwd: home, procStart: "Mon Jan  5 01:02:03 2026", startedAt: Date.UTC(2026, 0, 5, 1, 2, 4), kind: "interactive" }));
  assert.equal(createOutside({ profiles: [{ account: "work", dir: home }] }).list({ fresh: true }).length, 0, "an older session's file for a pid now used by a later process: stale");
});

// The test after this one skips when the reader has no reading (a slow machine). This one keeps that skip honest: a reader that is broken, not slow, fails here.
test("the creation-time reader of this machine has a reading for a live process when it is given time (Windows: 60 s instead of the app's 8 s)", { skip: !["win32", "linux", "darwin"].includes(process.platform) }, async () => {
  const reader = process.platform === "win32" ? require("../src/platform/win32.ts").startTimeReader(60000) : PLAT.procStartTime;
  const want = process.platform === "win32" ? /^\d{15,20}$/ : /^\d{1,20}$/;
  const now = reader.sync(process.pid); assert.match(String(now), want, "sync: digits for this very process");
  assert.match(String(reader.sync(process.ppid)), want, "sync: the parent too (the pid the next test uses)");
  assert.equal(await reader.async(process.pid), now, "async reads the same value");
  assert.equal(sameProcess(now, reader.sync(process.pid), reader.tolerance, reader), true, "two readings of one process are the same process");
  if (process.platform === "win32") { const ms = Number((BigInt(now) - 116444736000000000n) / 10000n); assert.ok(ms > Date.now() - 86400000 && ms <= Date.now() + 5000, "a FILETIME of today: " + now); }
});

test("on this machine a real running process matches its own creation time (Windows, Linux, macOS) and is trusted elsewhere", (t) => {
  const home = tmp(), d = path.join(home, "sessions"); fs.mkdirSync(d);
  const o = createOutside({ profiles: [{ account: "work", dir: home }] });
  // The test process itself is excluded (Byx never lists its own pid), so use its parent, a process that is certainly alive.
  const pid = process.ppid;
  fs.writeFileSync(path.join(d, pid + ".json"), JSON.stringify({ pid, sessionId: sid(30), cwd: home, procStart: "134000000000000001", kind: "interactive" }));
  let found = o.list({ fresh: true });
  if (["win32", "linux", "darwin"].includes(process.platform)) {
    // A creation time that cannot be read is trusted by design (the pid stays listed). On a loaded machine the reader itself can time out (Windows starts PowerShell for
    // it, 8 s at most), and that is not the wrong answer this test is about. So when the pid is still listed, ask the module's own reader: if it had no reading either, try
    // again, and skip only when it never had one. A reading that was there with the pid still listed afterwards is the real failure.
    let unread = 0, tries = 1;
    for (; found.length && tries < 4; tries++) {
      if (PLAT.procStartTime.sync(pid) === null) unread++;
      found = o.list({ fresh: true });
    }
    if (found.length && unread === tries - 1 && PLAT.procStartTime.sync(pid) === null) return t.skip("the creation time of pid " + pid + " could not be read in " + (tries + 1) + " tries on this machine (the reader timed out or has no access), so the pid is trusted as designed and there is nothing to compare");
    assert.equal(found.length, 0, "a wrong creation time is stale on the real process table (the reader had a reading in " + (tries - unread) + " of " + tries + " tries)");
  } else assert.equal(found.length, 1, "without a way to read the creation time the live pid is trusted");
  if (process.platform === "linux") {      // the real procStart (field 22 of /proc/<pid>/stat, as Claude Code writes it) is the same process
    const st = fs.readFileSync("/proc/" + pid + "/stat", "utf8"), start = st.slice(st.lastIndexOf(")") + 2).split(" ")[19];
    fs.writeFileSync(path.join(d, pid + ".json"), JSON.stringify({ pid, sessionId: sid(31), cwd: home, procStart: start, kind: "interactive" }));
    assert.deepEqual(createOutside({ profiles: [{ account: "work", dir: home }] }).list({ fresh: true }).map((x) => x.sid), [sid(31)]);
  }
});

test("two accounts on one folder: the session belongs to the account that names that folder, not the default one that follows CLAUDE_CONFIG_DIR", () => {
  const dir = tmp(), pid = 31, n = 9;
  fs.mkdirSync(path.join(dir, "sessions"), { recursive: true });
  fs.writeFileSync(path.join(dir, "sessions", pid + ".json"), JSON.stringify({ pid, sessionId: sid(n), cwd: "C:\\proj", startedAt: 1700000000000, kind: "interactive", entrypoint: "cli" }));
  const o = createOutside({ profiles: [{ account: "default", dir, own: false }, { account: "work", dir: path.join(dir, "."), own: true }], alive: (p) => p === pid, startTime: { sync: () => null, async: async () => null } });
  const rows = o.list();
  assert.equal(rows.length, 1, "the folder is read once");
  assert.equal(rows[0].account, "work");
});
