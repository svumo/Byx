const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), { EventEmitter } = require("events");
const { createServers, parseConfig, CMD, classify, opensshVersion, probeOptions } = require("../server/servers");

const CONFIG = `
# comment
Host host-a
    HostName 203.0.113.11
    User ubuntu
    IdentityFile C:/Users/you/.ssh/id_example_a
Host *
    ServerAliveInterval 30
Host web1 web2
    HostName 10.0.0.5
    Port 2222
    IdentityFile "D:\\keys\\web.key"
Host jump-target
    HostName 10.9.9.9
    ProxyJump bastion
Host bad;rm -rf /
    HostName evil
Host *.wild !neg
Match host foo
    User nope
host Lower
    hostname lower.example
`;
function mkdir() { const d = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-")); fs.writeFileSync(path.join(d, "config"), CONFIG); return d; }

// fake ssh: `script` maps a substring of the remote command to { out, err, code } (or a function). Records every argv but the ssh -V, which script["-V"] answers
// (an OpenSSH 9.6 by default; `versions` counts them).
function fakeSpawn(script, calls = [], versions = []) {
  return (bin, argv) => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => { c.killed = true; c.emit("close", null); };
    if (argv.length === 1 && argv[0] === "-V") { versions.push(bin); const v = script["-V"] === undefined ? "OpenSSH_9.6p1 Ubuntu-3ubuntu13, OpenSSL 3.0.13 30 Jan 2024\n" : script["-V"]; setImmediate(() => { if (v) c.stderr.emit("data", Buffer.from(v)); c.emit("close", v ? 0 : 255); }); return c; }
    calls.push({ bin, argv });
    const cmd = argv[argv.length - 1], alias = argv[argv.length - 2];
    const key = Object.keys(script).find((k) => cmd.includes(k) || k === alias + "|" + (cmd.startsWith("powershell") ? "win" : "posix") || k === alias);
    const r = typeof script[key] === "function" ? script[key](cmd) : script[key] || { code: 255, err: "ssh: connect to host x port 22: Connection refused" };
    if (r.hang) return c;
    setImmediate(() => { if (r.out) c.stdout.emit("data", Buffer.from(r.out)); if (r.err) c.stderr.emit("data", Buffer.from(r.err)); c.emit("close", r.code == null ? 0 : r.code); });
    return c;
  };
}

test("parseConfig: aliases, wildcards/negations/injection skipped, key NAME only, proxy flag, case-insensitive keywords", () => {
  const h = parseConfig(CONFIG); const names = h.map((x) => x.alias);
  assert.deepEqual(names, ["host-a", "web1", "web2", "jump-target", "Lower"]);
  const mc = h.find((x) => x.alias === "host-a"); assert.deepEqual([mc.host, mc.user, mc.port, mc.key], ["203.0.113.11", "ubuntu", 22, "id_example_a"]);
  const w = h.find((x) => x.alias === "web2"); assert.deepEqual([w.host, w.port, w.key], ["10.0.0.5", 2222, "web.key"]);
  assert.equal(h.find((x) => x.alias === "jump-target").proxied, true);
  assert.equal(h.find((x) => x.alias === "Lower").host, "lower.example");
  assert.ok(!JSON.stringify(h).includes("C:/Users") && !JSON.stringify(h).includes("D:\\"), "no key paths leak");
});

test("ssh argv is fixed: stdin closed, BatchMode, host-key check ON, alias then ONE remote command", async () => {
  const calls = [], s = createServers({ sshDir: mkdir(), spawnFn: fakeSpawn({ mc: { out: "Linux\nNOCLAUDE\n" } }, calls) });
  await s.check("host-a");
  const a = calls[0].argv; assert.deepEqual(a.slice(0, 7), ["-n", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "StrictHostKeyChecking=yes"]);
  assert.equal(a[a.length - 2], "host-a"); assert.equal(a[a.length - 1], CMD.posixProbe);
});

test("check: linux with claude, linux without, windows via the PowerShell fallback, macOS", async () => {
  const dir = mkdir();
  let s = createServers({ sshDir: dir, spawnFn: fakeSpawn({ "host-a": { out: "Linux\n2.1.4 (Claude Code)\n" } }) });
  assert.deepEqual((await s.check("host-a")).status.claude, { installed: true, version: "2.1.4 (Claude Code)" });
  s = createServers({ sshDir: dir, spawnFn: fakeSpawn({ "host-a": { out: "Linux\nNOCLAUDE\n" } }) });
  let r = (await s.check("host-a")).status; assert.equal(r.os, "linux"); assert.equal(r.claude.installed, false);
  s = createServers({ sshDir: dir, spawnFn: fakeSpawn({ "uname -s": { code: 1, err: "'uname' is not recognized" }, "-EncodedCommand": { out: "2.0.9 (Claude Code)\r\n" } }) });
  r = (await s.check("web1")).status; assert.equal(r.os, "windows"); assert.equal(r.claude.version, "2.0.9 (Claude Code)");
  s = createServers({ sshDir: dir, spawnFn: fakeSpawn({ "uname -s": { out: "Darwin\nNOCLAUDE\n" } }) });
  assert.equal((await s.check("web1")).status.os, "macos");
});

test("check: connection failures become readable offline states; a hang is cut off", async () => {
  const dir = mkdir();
  for (const [err, want] of [["user@h: Permission denied (publickey).", /Key rejected/], ["ssh: connect to host h port 22: Connection timed out", /timed out/], ["Host key verification failed.", /Host key/], ["ssh: connect to host h port 22: Connection refused", /Unreachable/]]) {
    const s = createServers({ sshDir: dir, spawnFn: fakeSpawn({ "host-a": { code: 255, err } }) });
    const st = (await s.check("host-a")).status; assert.equal(st.state, "offline"); assert.match(st.error, want);
  }
  assert.match(classify(""), /ssh failed/);
});

test("unknown or malformed aliases are refused before ssh is ever started", async () => {
  const calls = [], s = createServers({ sshDir: mkdir(), spawnFn: fakeSpawn({}, calls) });
  for (const bad of ["nope", "bad;rm -rf /", "../x", "", "-oProxyCommand=evil", "web1 web2"]) {
    assert.equal((await s.check(bad)).ok, false, bad);
  }
  assert.equal(calls.length, 0, "ssh was never spawned");
});

test("list never exposes key paths or contents, and carries cached status", async () => {
  const s = createServers({ sshDir: mkdir(), spawnFn: fakeSpawn({ "host-a": { out: "Linux\nNOCLAUDE\n" } }) });
  assert.equal(s.list().find((x) => x.alias === "host-a").status, null);
  await s.check("host-a"); assert.equal(s.list().find((x) => x.alias === "host-a").status.os, "linux");
  assert.ok(!JSON.stringify(s.list()).match(/C:\/Users|D:\\|PRIVATE KEY/));
});

test("a failing server keeps its full ssh result, counts failures, and every state change is logged with the reason", async () => {
  const lines = []; let up = false;
  const s = createServers({ sshDir: mkdir(), log: (l) => lines.push(l), spawnFn: fakeSpawn({ "host-a": () => (up ? { out: "Linux\nclaude 2.1.0\n" } : { code: 255, err: "host-a: Permission denied (publickey).\r\n" }) }) });
  await s.check("host-a"); await s.check("host-a"); await s.check("host-a");
  const st = s.list().find((x) => x.alias === "host-a").status;
  assert.equal(st.state, "offline"); assert.equal(st.error, "Key rejected, or it needs a passphrase"); assert.equal(st.fails, 3);
  assert.ok(!("detail" in st), "the list stays small: the full output is only in detail()");
  const d = s.detail("host-a");
  assert.equal(d.ok, true); assert.equal(d.status.detail.code, 255); assert.match(d.status.detail.stderr, /Permission denied \(publickey\)/); assert.equal(d.status.detail.probe, "posix");
  assert.match(d.status.detail.command, /^ssh -n -o BatchMode=yes .* host-a uname -s/); assert.match(d.hint, /BatchMode|passphrase/);
  assert.equal(lines.filter((l) => /servers host-a/.test(l)).length, 1, "three identical failures log once, not three times");
  assert.match(lines[0], /unchecked -> offline \(Key rejected.*ssh said: host-a: Permission denied/);
  up = true; await s.check("host-a");
  const ok = s.list().find((x) => x.alias === "host-a").status;
  assert.equal(ok.state, "online"); assert.equal(ok.fails, 0); assert.ok(ok.lastOk > 0); assert.ok(ok.since >= st.since);
  assert.match(lines[1], /offline -> online/);
  assert.deepEqual(s.detail("host-a").history.map((e) => e.state), ["online", "offline"], "newest first");
  assert.equal(s.detail("../etc").ok, false); assert.equal(s.detail("nope").ok, false);
});

test("a server that changes its failure reason is logged again; a long outage reminds every 30 checks", async () => {
  const lines = []; let err = "ssh: connect to host x port 22: Connection refused";
  const s = createServers({ sshDir: mkdir(), log: (l) => lines.push(l), spawnFn: fakeSpawn({ "host-a": () => ({ code: 255, err }) }) });
  await s.check("host-a"); err = "ssh: connect to host x port 22: Connection timed out"; await s.check("host-a");
  assert.equal(lines.length, 2); assert.match(lines[1], /offline -> offline \(Unreachable \(timed out\)\)/);
  for (let i = 0; i < 27; i++) await s.check("host-a");
  assert.equal(lines.length, 2); await s.check("host-a");
  assert.equal(lines.length, 3); assert.match(lines[2], /still offline after 30 checks/);
});

test("parseConfig: a RemoteCommand alias is a project, with the folder it opens; the probe turns RemoteCommand off", async () => {
  const cfg = "Host plain\n  HostName 10.0.0.1\nHost stack\n  HostName 10.0.0.2\n  RequestTTY yes\n  RemoteCommand cd /srv/stacks/photos && exec bash -l\n" +
    "Host winproj\n  HostName 10.0.0.3\n  RemoteCommand powershell -NoLogo -NoExit -Command Set-Location C:/Users/you/Documents/github/Byx\n" +
    "Host other\n  HostName 10.0.0.4\n  RemoteCommand tmux attach\nHost off\n  HostName 10.0.0.5\n  RemoteCommand none\n";
  const h = Object.fromEntries(parseConfig(cfg).map((x) => [x.alias, x]));
  assert.ok(!("project" in h.plain) && !("project" in h.off));
  assert.equal(h.stack.project, "/srv/stacks/photos");
  assert.equal(h.winproj.project, "C:/Users/you/Documents/github/Byx");
  assert.equal(h.other.project, "");
  const q = Object.fromEntries(parseConfig("Host q1\n  RemoteCommand powershell -NoExit -Command \"Set-Location C:/work/app\"\nHost q2\n  RemoteCommand pwsh -c \"cd C:/work/app\"\nHost q3\n  RemoteCommand bash -c 'cd /srv/app && exec bash'\nHost q4\n  RemoteCommand bash -c 'tmux attach'\n").map((x) => [x.alias, x]));
  assert.equal(q.q1.project, "C:/work/app"); assert.equal(q.q2.project, "C:/work/app"); assert.equal(q.q3.project, "/srv/app"); assert.equal(q.q4.project, "");
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-")); fs.writeFileSync(path.join(d, "config"), cfg);
  const calls = [], s = createServers({ sshDir: d, spawnFn: fakeSpawn({ stack: { out: "Linux\nNOCLAUDE\n" } }, calls) });
  await s.check("stack");
  const a = calls[0].argv; assert.ok(a.includes("RemoteCommand=none") && a.includes("RequestTTY=no")); assert.equal(a[a.length - 2], "stack");
  assert.equal(s.list().find((x) => x.alias === "stack").project, "/srv/stacks/photos");
  assert.equal(s.detail("stack").server.project, "/srv/stacks/photos");
});

test("opensshVersion / probeOptions: RemoteCommand=none only from OpenSSH 7.6, RequestTTY=no from 5.9; a version it cannot read keeps both", () => {
  assert.deepEqual(opensshVersion("OpenSSH_9.6p1 Ubuntu-3ubuntu13, OpenSSL 3.0.13 30 Jan 2024"), [9, 6]);
  assert.deepEqual(opensshVersion("OpenSSH_for_Windows_8.1p1, LibreSSL 3.0.2"), [8, 1]);
  assert.deepEqual(opensshVersion("OpenSSH_7.4p1, OpenSSL 1.0.2k-fips  26 Jan 2017"), [7, 4]);
  assert.equal(opensshVersion("plink: Release 0.81"), null); assert.equal(opensshVersion(""), null);
  const both = ["-o", "RemoteCommand=none", "-o", "RequestTTY=no"];
  assert.deepEqual(probeOptions("OpenSSH_9.6p1"), both);
  assert.deepEqual(probeOptions("OpenSSH_7.6p1, OpenSSL 1.0.2n"), both, "7.6 is the first with RemoteCommand");
  assert.deepEqual(probeOptions("OpenSSH_7.4p1, OpenSSL 1.0.2k-fips"), ["-o", "RequestTTY=no"], "7.4 (RHEL/CentOS 7) has no RemoteCommand");
  assert.deepEqual(probeOptions("OpenSSH_6.6.1p1 Ubuntu-2ubuntu2"), ["-o", "RequestTTY=no"]);
  assert.deepEqual(probeOptions("OpenSSH_5.3p1, OpenSSL 1.0.1e-fips"), [], "older than 5.9: neither");
  assert.deepEqual(probeOptions("OpenSSH_10.0p2"), both, "a two-digit major");
  assert.deepEqual(probeOptions("something else"), both, "unreadable: as before");
});

test("check: the local ssh -V runs once, at the first check (never on a list), and an OpenSSH older than 7.6 gets no RemoteCommand=none", async () => {
  const calls = [], versions = [], d = mkdir();
  const s = createServers({ sshDir: d, spawnFn: fakeSpawn({ "-V": "OpenSSH_7.4p1, OpenSSL 1.0.2k-fips  26 Jan 2017\n", "host-a": { out: "Linux\nNOCLAUDE\n" } }, calls, versions) });
  s.list(); s.detail("host-a"); assert.equal(versions.length, 0, "listing never runs ssh, not even ssh -V");
  const r = await s.check("host-a"); assert.equal(r.status.state, "online");
  await s.check("host-a"); await s.check("web1");
  assert.equal(versions.length, 1, "asked once, then kept");
  for (const c of calls) { assert.ok(!c.argv.includes("RemoteCommand=none"), "7.4 would stop at RemoteCommand"); assert.ok(c.argv.includes("RequestTTY=no")); assert.ok(c.argv.includes("BatchMode=yes") && c.argv.includes("StrictHostKeyChecking=yes"), "the safety options stay"); }
  const lines = [], calls2 = [], versions2 = [];
  const s2 = createServers({ sshDir: d, log: (l) => lines.push(l), spawnFn: fakeSpawn({ "-V": "", "host-a": { out: "Linux\nNOCLAUDE\n" } }, calls2, versions2) });
  await s2.check("host-a");
  assert.ok(calls2[0].argv.includes("RemoteCommand=none") && calls2[0].argv.includes("RequestTTY=no"), "no answer from ssh -V: both, as before");
  await s2.check("host-a"); assert.equal(versions2.length, 2, "a version it could not read is asked again at the next check");
  assert.equal(lines.filter((l) => /could not read the ssh version/.test(l)).length, 1, "and said once");
  const stubbed = [], s4 = createServers({ sshDir: d, stub: "stub.js", spawnFn: (bin, argv) => { stubbed.push(argv); return fakeSpawn({ "host-a": { out: "Linux\nNOCLAUDE\n" } })(bin, argv); } });
  await s4.check("host-a"); assert.equal(stubbed.length, 1, "the test stub is not asked for a version"); assert.ok(stubbed[0].includes("RemoteCommand=none"));
  const s3 = createServers({ sshDir: d, spawnFn: (bin, argv) => { if (argv[0] === "-V") throw new Error("spawn failed"); return fakeSpawn({ "host-a": { out: "Linux\nNOCLAUDE\n" } })(bin, argv); } });
  assert.equal((await s3.check("host-a")).status.state, "online", "an ssh -V that cannot start does not break the check");
});
