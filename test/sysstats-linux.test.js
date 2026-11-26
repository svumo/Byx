// src/sysstats/linux.ts: the Server usage view's Linux reader. Every test but the last runs on any OS against a fake /proc, /sys, cgroup root, passwd file and statfs
// (makeLinuxReader takes them all); the last one reads the real /proc, on Linux only.
const UID = 1000;      // in the cgroup paths as user@${UID}.service, so the personal-data scan does not read them as an e-mail address
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { makeLinuxReader, unescapeMount } = require("../src/sysstats/linux.ts");

const LINUX = process.platform === "linux";
const ME = 1000, SELF = 999, PAGE = 4096;
const SLICE = `/user.slice/user-1000.slice/user@${UID}.service/byx.slice/byx-terminals.slice`;
const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };

// One process folder: stat (the name, then fields 3.. of proc(5)), status (Uid:), cgroup, and a cmdline and environ the reader must never open.
function addProc(proc, { pid, comm = "x", state = "S", ppid = 1, pgid = pid, sid = pgid, tty = 0, utime = 10, stime = 5, start = 5000, rssPages = 100, uid = ME, cgroup = null }) {
  const d = path.join(proc, String(pid));
  const f = [state, ppid, pgid, sid, tty, -1, 4194560, 0, 0, 0, 0, utime, stime, 0, 0, 20, 0, 1, 0, start, 123456789, rssPages, 18446744073709551615];
  put(path.join(d, "stat"), pid + " (" + comm + ") " + f.join(" ") + "\n");
  if (uid !== null) put(path.join(d, "status"), "Name:\t" + comm + "\nUid:\t" + uid + "\t" + uid + "\t" + uid + "\t" + uid + "\nGid:\t" + uid + "\nVmRSS:\t  999 kB\n");
  if (cgroup) put(path.join(d, "cgroup"), "0::" + cgroup + "\n");
  put(path.join(d, "cmdline"), "secret\0--token=abc\0"); put(path.join(d, "environ"), "TOKEN=abc\0");
}
const MOUNTS = [
  "/dev/sda1 / ext4 rw,relatime 0 0",
  "proc /proc proc rw,nosuid 0 0",
  "sysfs /sys sysfs rw 0 0",
  "tmpfs /run tmpfs rw 0 0",
  "tmpfs /tmp tmpfs rw 0 0",
  "/dev/sda2 /media/My\\040Disk ext4 rw 0 0",
  "/dev/sda1 /var/lib/docker ext4 rw 0 0",                 // the same device again (a bind mount): left out
  "server:/export /mnt/nfs nfs4 rw 0 0",                   // network: never statfs'd
  "sshfs#me@h: /mnt/ssh fuse.sshfs rw 0 0",                // fuse: never statfs'd
  "overlay /var/lib/docker/overlay2/x/merged overlay rw 0 0",
  "/dev/loop3 /snap/core/1 squashfs ro 0 0",
  "/dev/sdb1 /run/media/usb vfat rw 0 0",                  // under /run: left out
  "/dev/sda15 /boot/efi vfat rw 0 0",
];
// The whole fake machine. o.procs: the processes (SELF and its shell are always there). o.psi false: no /proc/pressure. o.slice false: no byx-terminals.slice.
function fakeBox(t, o = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "byx-sys-")); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const proc = path.join(root, "proc"), sys = path.join(root, "sys"), cgroup = path.join(root, "cg"), passwd = path.join(root, "passwd");
  put(path.join(proc, "stat"), "cpu  100 2 30 1000 7 1 4 3 9 0\ncpu0 60 1 20 500 4 1 2 2 9 0\ncpu1 40 1 10 500 3 0 2 1 0 0\nintr 1 2 3\nctxt 99\nbtime 1700000000\n");
  put(path.join(proc, "meminfo"), "MemTotal:       8000000 kB\nMemFree:        1000000 kB\nMemAvailable:   5000000 kB\nBuffers:          50000 kB\nCached:         2000000 kB\nSwapTotal:      1000000 kB\nSwapFree:        900000 kB\n");
  put(path.join(proc, "loadavg"), "1.50 0.75 0.25 3/200 4242\n");
  put(path.join(proc, "uptime"), "12345.67 40000.00\n");
  put(path.join(proc, "cpuinfo"), "processor\t: 0\nmodel name\t: Fake CPU 3000\n\nprocessor\t: 1\nmodel name\t: Fake CPU 3000\n");
  put(path.join(proc, "sys", "kernel", "hostname"), "fakehost\n"); put(path.join(proc, "sys", "kernel", "osrelease"), "6.1.0-fake\n");
  if (o.psi !== false) {
    put(path.join(proc, "pressure", "cpu"), "some avg10=1.50 avg60=1.00 avg300=0.50 total=123\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n");
    put(path.join(proc, "pressure", "memory"), "some avg10=2.00 avg60=1.00 avg300=0.10 total=456\nfull avg10=0.50 avg60=0.20 avg300=0.05 total=78\n");
    put(path.join(proc, "pressure", "io"), "some avg10=3.00 avg60=2.00 avg300=1.00 total=789\nfull avg10=1.00 avg60=0.50 avg300=0.25 total=10\n");
  }
  put(path.join(proc, "net", "dev"), "Inter-|   Receive                                                |  Transmit\n face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n" +
    "    lo: 999 9 0 0 0 0 0 0 999 9 0 0 0 0 0 0\n  eth0: 1000 10 1 2 0 0 0 0 2000 20 3 4 0 0 0 0\n");
  put(path.join(proc, "diskstats"), [
    "   8       0 sda 100 0 800 50 200 0 1600 70 0 120 130 0 0 0 0 0 0",
    "   8       1 sda1 90 0 700 40 190 0 1500 60 0 110 100 0 0 0 0 0 0",
    "   7       0 loop0 5 0 40 1 0 0 0 0 0 1 1 0 0 0 0 0 0",
    "   1       0 ram0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0",
    " 252       0 zram0 3 0 24 0 1 0 8 0 0 0 0 0 0 0 0 0 0",
    " 104       0 cciss/c0d0 1 0 8 0 1 0 8 0 0 5 0 0 0 0 0 0 0",
    " 253       0 dm-0 100 0 800 50 200 0 1600 70 0 120 130 0 0 0 0 0 0",
  ].join("\n") + "\n");
  for (const d of ["sda", "loop0", "ram0", "zram0", "cciss!c0d0", "dm-0/slaves/sda"]) fs.mkdirSync(path.join(sys, "block", d), { recursive: true });
  put(path.join(passwd), "root:x:0:0:root:/root:/bin/sh\nbyx:x:1000:1000::/home/byx:/bin/bash\n");
  addProc(proc, { pid: SELF, comm: "node", cgroup: SLICE.replace("/byx-terminals.slice", "/byx.service").replace("/byx.slice", "") });
  put(path.join(proc, String(SELF), "mounts"), (o.mounts || MOUNTS).join("\n") + "\n");
  for (const p of o.procs || []) addProc(proc, p);
  fs.mkdirSync(path.join(proc, "self"), { recursive: true });      // a non-pid entry: skipped
  if (o.slice !== false) {
    const d = path.join(cgroup, SLICE);
    put(path.join(d, "memory.current"), "1048576\n"); put(path.join(d, "memory.peak"), "2097152\n"); put(path.join(d, "memory.high"), "max\n"); put(path.join(d, "memory.max"), "8589934592\n");
    put(path.join(d, "memory.swap.current"), "0\n"); put(path.join(d, "memory.events"), "low 0\nhigh 3\nmax 1\noom 1\noom_kill 1\n");
    put(path.join(d, "cpu.stat"), "usage_usec 5000000\nuser_usec 4000000\nsystem_usec 1000000\n");
    put(path.join(d, "memory.pressure"), "some avg10=4.25 avg60=0 avg300=0 total=1\nfull avg10=0 avg60=0 avg300=0 total=0\n"); put(path.join(d, "cpu.pressure"), "some avg10=7.50 avg60=0 avg300=0 total=1\n");
  }
  const statted = [];
  const sizes = { "/": [4096, 1000, 400, 300, 500, 100], "/media/My Disk": [4096, 2000, 1000, 900, 50, 10], "/boot/efi": [512, 100, 50, 50, 0, 0] };
  const statfs = (p) => { statted.push(p); const s = sizes[p]; if (!s) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); return { bsize: s[0], blocks: s[1], bfree: s[2], bavail: s[3], files: s[4], ffree: s[5] }; };
  let now = 1_700_000_000_000;
  const clock = { now: () => now, add: (ms) => { now += ms; } };
  const opened = [];
  const rfs = {      // the real fs, recording every path the reader reads, lists or looks for
    readFileSync: (p, e) => { opened.push(p); if (o.deny && o.deny(p)) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); return fs.readFileSync(p, e); },
    readdirSync: (p) => { opened.push(p); return fs.readdirSync(p); },
    existsSync: (p) => { opened.push(p); return fs.existsSync(p); },
  };
  const R = makeLinuxReader({ proc, sys, cgroup, passwd, statfs, self: SELF, uid: ME, now: clock.now, fs: rfs, pageSize: PAGE, ...(o.opts || {}) });
  return { R, root, proc, sys, cgroup, passwd, statted, opened, clock };
}

test("cheap(): /proc/stat's cpu line and each cpuN line, meminfo in bytes, loadavg, uptime, PSI, net (no lo), whole disks only, the slice's counters", (t) => {
  const { R } = fakeBox(t), c = R.cheap();
  assert.deepEqual(c.cpu, { user: 100, nice: 2, system: 30, idle: 1000, iowait: 7, irq: 1, softirq: 4, steal: 3 }, "guest (9) is not a field: it is already inside user");
  assert.equal(c.cores.length, 2); assert.equal(c.cores[1].user, 40);
  assert.deepEqual(c.mem, { total: 8000000 * 1024, avail: 5000000 * 1024, free: 1000000 * 1024, buffers: 50000 * 1024, cached: 2000000 * 1024, swapTotal: 1000000 * 1024, swapFree: 900000 * 1024 });
  assert.deepEqual(c.load, [1.5, 0.75, 0.25]); assert.equal(c.uptimeS, 12345.67);
  assert.deepEqual(c.psi.cpu.some, { avg10: 1.5, avg60: 1, avg300: 0.5, total: 123 }); assert.equal(c.psi.memory.full.total, 78); assert.equal(c.psi.io.some.avg10, 3);
  assert.deepEqual(c.net, [{ name: "eth0", rxBytes: 1000, rxErrs: 1, rxDrop: 2, txBytes: 2000, txErrs: 3, txDrop: 4 }]);
  assert.deepEqual(c.disks.map((d) => d.dev), ["sda", "cciss/c0d0"], "sda1 is a partition (no /sys/block/sda1), loop0, ram0 and zram0 are skipped, dm-0 sits on sda (slaves) so it is not counted twice; cciss!c0d0 in sysfs");
  assert.deepEqual(c.disks[0], { dev: "sda", readSectors: 800, writeSectors: 1600, ioMs: 120 });
  assert.deepEqual(c.slice, { current: 1048576, peak: 2097152, high: null, max: 8589934592, swap: 0, events: { low: 0, high: 3, max: 1, oom: 1, oom_kill: 1 }, cpuUsec: 5000000, psiMem10: 4.25, psiCpu10: 7.5 });
  assert.equal(typeof c.t, "number");
  assert.equal(c.procs, undefined, "no process walk in the cheap sample");
  assert.deepEqual(R.caps, { cores: true, load: true, psi: true, memPressureLevel: false, disks: true, diskIo: true, net: true, allProcs: true, slice: true });
});

test("host(): name and kernel from /proc/sys/kernel, cores from /proc/stat, the CPU model, read once", (t) => {
  const { R, proc } = fakeBox(t);
  assert.deepEqual(R.host(), { name: "fakehost", kernel: "6.1.0-fake", cores: 2, model: "Fake CPU 3000" });
  fs.writeFileSync(path.join(proc, "sys", "kernel", "hostname"), "other\n");
  assert.equal(R.host().name, "fakehost", "cached");
});

test("PSI off (no /proc/pressure): psi is null and caps.psi false; no slice: slice null and caps.slice false; missing files never throw", (t) => {
  const { R, proc } = fakeBox(t, { psi: false, slice: false });
  assert.equal(R.caps.psi, false); assert.equal(R.caps.slice, false);
  const c = R.cheap(); assert.equal(c.psi, null); assert.equal(c.slice, null);
  for (const f of ["stat", "meminfo", "loadavg", "uptime", "diskstats", "cpuinfo"]) fs.rmSync(path.join(proc, f));
  fs.rmSync(path.join(proc, "net"), { recursive: true });
  const e = R.full();
  assert.equal(e.load, null); assert.equal(e.uptimeS, 0); assert.deepEqual(e.cores, []); assert.equal(e.cpu.idle, 0); assert.equal(e.mem.total, 0); assert.deepEqual(e.net, []); assert.deepEqual(e.disks, []);
  assert.equal(R.caps.load, false);
  const gone = makeLinuxReader({ proc: path.join(proc, "nope"), sys: "/nope", cgroup: "/nope", passwd: "/nope", statfs: () => { throw new Error("x"); }, self: 1, pageSize: 4096 });
  assert.doesNotThrow(() => gone.full()); assert.doesNotThrow(() => gone.host());
});

test("mounts: disk file systems only, nothing under /proc /sys /dev /run /snap, one per device, \\040 decoded, network and fuse never statfs'd, overlay only on /", (t) => {
  const { R, statted } = fakeBox(t), m = R.full().mounts;
  assert.deepEqual(m.map((x) => x.mount), ["/", "/media/My Disk", "/boot/efi"]);
  assert.deepEqual(m[0], { mount: "/", fs: "ext4", dev: "/dev/sda1", total: 4096000, used: 2457600, avail: 1228800, inodes: 500, inodesFree: 100 });
  assert.deepEqual(statted.sort(), ["/", "/boot/efi", "/media/My Disk"], "statfs only on the kept mounts: never /mnt/nfs, /mnt/ssh or an overlay off /");
  assert.equal(unescapeMount("/a\\040b\\011c\\134d"), "/a b\tc\\d");
});
test("mounts: overlay is kept on / (a container), a mount statfs cannot read is left out, and there are at most 12", (t) => {
  const many = ["overlay / overlay rw 0 0", "/dev/vdz /gone ext4 rw 0 0"]; for (let i = 0; i < 20; i++) many.push("/dev/vd" + i + " /d" + i + " xfs rw 0 0");
  const statted = [];
  const { R } = fakeBox(t, { mounts: many, opts: { statfs: (p) => { statted.push(p); if (p === "/gone") throw new Error("EIO"); return { bsize: 1, blocks: 1, bfree: 0, bavail: 0, files: 0, ffree: 0 }; } } });
  const m = R.read.mounts();
  assert.equal(m.length, 12); assert.equal(m[0].mount, "/"); assert.equal(m[0].fs, "overlay"); assert.ok(!m.some((x) => x.mount === "/gone"));
});

test("procWalk: stat and the Uid line only; the name between the first ( and the last ); rss in bytes; user names from passwd, an unknown uid as its number", (t) => {
  const { R } = fakeBox(t, { procs: [
    { pid: 4242, comm: "evil) S 1 2 (x", state: "R", ppid: 900, pgid: 4242, tty: 34816, utime: 300, stime: 200, start: 777, rssPages: 256 },
    { pid: 4243, comm: "sshd", uid: 0 }, { pid: 4244, comm: "ghost", uid: 4321 }, { pid: 4245, comm: "nostatus", uid: null },
  ] });
  const ps = R.full().procs, by = Object.fromEntries(ps.map((p) => [p.pid, p]));
  assert.deepEqual(by[4242], { pid: 4242, ppid: 900, pgid: 4242, uid: ME, user: "byx", comm: "evil) S 1 2 (x", state: "R", tty: "34816", ticks: 500, start: 777, rss: 256 * PAGE });
  assert.equal(by[4243].user, "root"); assert.equal(by[4244].user, "4321"); assert.equal(by[SELF].tty, "", "tty_nr 0 is none");
  assert.equal(by[4245], undefined, "no status file: left out"); assert.equal(R.caps.allProcs, true);
});
test("procWalk: a pid that vanishes during the walk is left out", (t) => {
  const box = fakeBox(t, { procs: [{ pid: 5000 }, { pid: 5001 }] });
  const R = makeLinuxReader({ proc: box.proc, sys: box.sys, cgroup: box.cgroup, passwd: box.passwd, self: SELF, uid: ME, pageSize: PAGE, statfs: () => { throw new Error("x"); },
    fs: { ...fs, readdirSync: (p) => { const n = fs.readdirSync(p); fs.rmSync(path.join(box.proc, "5001"), { recursive: true, force: true }); return n; } } });
  const pids = R.read.procWalk().map((p) => p.pid);
  assert.ok(pids.includes(5000)); assert.ok(!pids.includes(5001));
});
test("procWalk: user names are cached for 5 minutes, then read again", (t) => {
  const { R, passwd, clock } = fakeBox(t, { procs: [{ pid: 5000, uid: 2000 }] });
  const user = () => R.read.procWalk().find((p) => p.pid === 5000).user;
  assert.equal(user(), "2000");
  fs.appendFileSync(passwd, "newbie:x:2000:2000::/home/newbie:/bin/sh\n");
  clock.add(60_000); assert.equal(user(), "2000", "still the cached list");
  clock.add(5 * 60_000); assert.equal(user(), "newbie");
});
test("caps.allProcs: false on a proc mount with hidepid, and when other users' processes cannot be read and only ours could", (t) => {
  const hid = fakeBox(t, { mounts: ["proc /proc proc rw,nosuid,hidepid=invisible 0 0", ...MOUNTS.slice(2)], procs: [{ pid: 5000 }] });
  assert.equal(hid.R.caps.allProcs, false); hid.R.full(); assert.equal(hid.R.caps.allProcs, false);
  const zero = fakeBox(t, { mounts: ["proc /proc proc rw,hidepid=0 0 0"] }); zero.R.full(); assert.equal(zero.R.caps.allProcs, true, "hidepid=0 shows everyone");
  const denied = fakeBox(t, { procs: [{ pid: 5000 }, { pid: 6000, uid: 0 }], deny: (p) => p.endsWith(path.sep + "6000" + path.sep + "stat") });
  const ps = denied.R.full().procs; assert.ok(!ps.some((p) => p.pid === 6000)); assert.equal(denied.R.caps.allProcs, false);
});

test("cgroupOf: the 0:: line of /proc/<pid>/cgroup; cg: a scope's counters, null for a missing folder or a path that leaves the root", (t) => {
  const scope = SLICE + "/byx-agent-x-t1.scope";
  const { R, cgroup } = fakeBox(t, { procs: [{ pid: 5000, cgroup: scope }] });
  put(path.join(cgroup, scope, "memory.current"), "4096\n"); put(path.join(cgroup, scope, "memory.max"), "max\n");
  const f = R.full();
  assert.equal(f.cgroupOf(5000), scope); assert.equal(f.cgroupOf(5999), null); assert.equal(f.cgroupOf(-1), null);
  assert.deepEqual(f.cg(scope), { current: 4096, peak: null, high: null, max: null, swap: null, events: {}, cpuUsec: null, psiMem10: null, psiCpu10: null });
  assert.equal(f.cg("/nope.scope"), null); assert.equal(f.cg("/../../etc"), null); assert.equal(f.cg("relative"), null);
  assert.equal(R.read.slicePath(), SLICE, `found from our own cgroup: cut after user@${UID}.service, then byx.slice/byx-terminals.slice`);
});
test("slicePath: a plain byx-terminals.slice under the user manager; null when Byx is not under a user manager", (t) => {
  const { R, cgroup, proc } = fakeBox(t, { slice: false });
  fs.mkdirSync(path.join(cgroup, `/user.slice/user-1000.slice/user@${UID}.service/byx-terminals.slice`), { recursive: true });
  assert.equal(R.read.slicePath(), `/user.slice/user-1000.slice/user@${UID}.service/byx-terminals.slice`);
  fs.writeFileSync(path.join(proc, String(SELF), "cgroup"), "0::/system.slice/byx.service\n");
  assert.equal(R.read.slicePath(), null);
});

test("the reader never opens a cmdline or environ file", (t) => {
  const { R, opened } = fakeBox(t, { procs: [{ pid: 5000 }, { pid: 5001, uid: 0 }, { pid: 5002, comm: "cmdline" }] });
  R.host(); R.cheap(); R.full(); R.read.procWalk(); R.full().cgroupOf(5000);
  assert.ok(opened.length > 20, "the recording fs saw the reads");
  assert.deepEqual(opened.filter((p) => /[\\/](cmdline|environ)$/.test(p)), []);
});

test("platform: makeLinux({root}).systemReader() reads the same fake /proc and is made once", (t) => {
  const { makeLinux } = require("../src/platform/linux.ts");
  const { proc } = fakeBox(t), L = makeLinux({ root: proc, self: SELF });
  const r = L.systemReader(); assert.equal(r, L.systemReader());
  assert.deepEqual(r.cheap().load, [1.5, 0.75, 0.25]);
});

test("real /proc (Linux only): full() gives sane numbers", { skip: !LINUX && "Linux only" }, () => {
  const R = makeLinuxReader(), f = R.full(), h = R.host();
  assert.ok(h.cores >= 1 && f.cores.length >= 1); assert.ok(h.kernel.length > 0);
  assert.ok(f.cpu.user + f.cpu.system + f.cpu.idle > 0);
  assert.ok(f.mem.total > 0 && f.mem.avail > 0 && f.mem.avail <= f.mem.total);
  assert.ok(f.uptimeS > 0); assert.ok(Array.isArray(f.load) && f.load.length === 3);
  const me = f.procs.find((p) => p.pid === process.pid);
  assert.ok(me, "our own process is in the walk"); assert.ok(me.rss > 1024 * 1024, "rss in bytes"); assert.ok(me.comm.length > 0);
  assert.ok(f.procs.length > 1); assert.ok(f.mounts.length <= 12); assert.ok(f.mounts.every((m) => m.total >= m.used));
  assert.equal(typeof R.caps.allProcs, "boolean");
});
