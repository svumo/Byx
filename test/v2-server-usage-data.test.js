// Pure logic behind Settings > Server usage (web/src/lib/usageData.js) and its route (#/settings/usage in lib/group.js).
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

test("parseRoute: #/settings/usage is the Server usage sub-page, routeHash round-trips it, and other Settings routes keep their old shape", async () => {
  const { parseRoute, routeHash } = await lib("group.js");
  assert.deepEqual(parseRoute("#/settings/usage"), { dest: "settings", id: null, draft: false, project: "", sub: "usage" });
  assert.equal(routeHash(parseRoute("#/settings/usage")), "#/settings/usage");
  assert.deepEqual(parseRoute("#/settings"), { dest: "settings", id: null, draft: false, project: "" });
  assert.deepEqual(parseRoute("#/settings/nonsense"), { dest: "settings", id: null, draft: false, project: "" }, "an unknown sub-page is plain Settings");
  assert.equal(routeHash(parseRoute("#/settings")), "#/settings");
  assert.equal(parseRoute("#/sessions/usage").sub, undefined, "only Settings has sub-pages");
  assert.equal(routeHash({ dest: "sessions", id: "t1" }), "#/sessions/t1");
});

test("fmtBytes, fmtRate, fmtPct, fmtUptime", async () => {
  const U = await lib("usageData.js");
  assert.equal(U.fmtBytes(0), "0 B"); assert.equal(U.fmtBytes(512), "512 B"); assert.equal(U.fmtBytes(1536), "1.5 KiB");
  assert.equal(U.fmtBytes(16 * 1024 ** 3), "16 GiB"); assert.equal(U.fmtBytes(9.94 * 1024 ** 3), "9.9 GiB"); assert.equal(U.fmtBytes(3 * 1024 ** 4), "3.0 TiB");
  assert.equal(U.fmtBytes(null), "–"); assert.equal(U.fmtBytes(NaN), "–"); assert.equal(U.fmtBytes(-5), "0 B");
  assert.equal(U.fmtRate(2 * 1024 ** 2), "2.0 MiB/s"); assert.equal(U.fmtRate(undefined), "–");
  assert.equal(U.fmtPct(33.6), "34%"); assert.equal(U.fmtPct(null), "–");
  assert.equal(U.fmtUptime(42), "0m"); assert.equal(U.fmtUptime(12 * 60 + 5), "12m"); assert.equal(U.fmtUptime(4 * 3600 + 12 * 60), "4h 12m");
  assert.equal(U.fmtUptime(3 * 86400 + 4 * 3600 + 59 * 60), "3d 4h"); assert.equal(U.fmtUptime(null), "–");
});

test("levelOf follows the meter (amber from 75%, red from 90%); not known is plain", async () => {
  const U = await lib("usageData.js");
  assert.deepEqual([U.levelOf(10), U.levelOf(75), U.levelOf(90), U.levelOf(null), U.levelOf(undefined)], ["ok", "warn", "hot", "ok", "ok"]);
});

test("sparkPoints: whole numbers, 0 at the bottom, max at the top, a null splits the line, values past max sit on the edge", async () => {
  const U = await lib("usageData.js");
  assert.deepEqual(U.sparkPoints([0, 50, 100], { w: 100, h: 40, max: 100 }), [[[0, 40], [50, 20], [100, 0]]]);
  assert.deepEqual(U.sparkPoints([10, null, 30, 40], { w: 90, h: 10, max: 40 }), [[[0, 8]], [[60, 3], [90, 0]]]);
  assert.deepEqual(U.sparkPoints([200, -5], { w: 10, h: 10, max: 100 }), [[[0, 0], [10, 10]]]);
  const auto = U.sparkPoints([1, 3], { w: 3, h: 7 }); assert.deepEqual(auto, [[[0, 5], [3, 0]]], "max defaults to the largest value");
  for (const run of U.sparkPoints([1.234, 7.77, 3.3333], { w: 101, h: 33 })) for (const [x, y] of run) assert.ok(Number.isInteger(x) && Number.isInteger(y));
  assert.deepEqual(U.sparkPoints([], {}), []); assert.deepEqual(U.sparkPoints([null, null]), []); assert.deepEqual(U.sparkPoints(null), []);
  assert.deepEqual(U.sparkPoints([0, 0], { w: 10, h: 10 }), [[[0, 10], [10, 10]]], "all zero: a flat line on the floor, no division by zero");
});

test("minuteSeries places each point by its minute: a missing minute is a gap", async () => {
  const U = await lib("usageData.js"), now = 10_000_000;
  const pts = [{ t: now - 3 * 60000, cpu: 30 }, { t: now - 60000, cpu: 10 }, { t: now - 120 * 60000, cpu: 99 }, { t: now - 2 * 60000, cpu: null }];
  assert.deepEqual(U.minuteSeries(pts, "cpu", now, 4), [null, 30, null, 10]);
  assert.equal(U.minuteSeries([], "cpu", now).length, 60);
});

test("mergeLive and mergeMinute: the push becomes current, joins its history once, oldest first, capped", async () => {
  const U = await lib("usageData.js");
  const snap = (t) => ({ t, cpu: { pct: t } });
  const data = { ok: true, supported: true, now: 10, snapshot: snap(10), history: { minute: [{ t: 1 }], live: [snap(5), snap(10)] } };
  const a = U.mergeLive(data, snap(15));
  assert.equal(a.snapshot.t, 15); assert.equal(a.now, 15); assert.deepEqual(a.history.live.map((s) => s.t), [5, 10, 15]); assert.deepEqual(a.history.minute, [{ t: 1 }]);
  assert.deepEqual(data.history.live.map((s) => s.t), [5, 10], "the old copy is not changed");
  const b = U.mergeLive(a, { t: 15, cpu: { pct: 99 } }); assert.deepEqual(b.history.live.map((s) => s.t), [5, 10, 15]); assert.equal(b.history.live[2].cpu.pct, 99, "the same moment again replaces it");
  const c = U.mergeLive(b, snap(12)); assert.equal(c.snapshot.t, 15, "a late push never replaces a newer current sample");
  const capped = U.mergeLive(a, snap(20), 2); assert.deepEqual(capped.history.live.map((s) => s.t), [15, 20]);
  const m = U.mergeMinute(data, { t: 2, cpu: 4 }); assert.deepEqual(m.history.minute.map((p) => p.t), [1, 2]); assert.equal(m.history.live.length, 2);
  assert.deepEqual(U.mergeMinute(m, { t: 2, cpu: 5 }).history.minute.map((p) => p.cpu), [undefined, 5]);
  // a minute point newer than the last live sample moves now on, so the hour chart keeps the minute before it in its own slot
  const T0 = 10 * 60000, base = { now: T0 - 5000, history: { live: [], minute: [{ t: T0 - 120000, cpu: 1 }, { t: T0 - 60000, cpu: 2 }] } };
  const after = U.mergeMinute(base, { t: T0, cpu: 3 }); assert.equal(after.now, T0);
  assert.deepEqual(U.minuteSeries(after.history.minute, "cpu", after.now).slice(-3), [1, 2, 3]);
  assert.deepEqual(U.mergeMinute(m, { t: 3 }, 2).history.minute.map((p) => p.t), [2, 3]);
  assert.equal(U.mergeLive(null, snap(1)), null); assert.equal(U.mergeMinute(data, null), data);
});

test("sortProcs: by CPU or by memory, the other one and then the pid settle a tie", async () => {
  const U = await lib("usageData.js");
  const top = [{ pid: 3, cpu: 5, rss: 100 }, { pid: 1, cpu: 50, rss: 10 }, { pid: 2, cpu: 5, rss: 900 }, { pid: 4, cpu: null, rss: 50 }, { pid: 0, cpu: 5, rss: 100 }];
  assert.deepEqual(U.sortProcs(top, "cpu").map((p) => p.pid), [1, 2, 0, 3, 4]);
  assert.deepEqual(U.sortProcs(top, "mem").map((p) => p.pid), [2, 0, 3, 4, 1]);
  assert.equal(top[0].pid, 3, "the input is not sorted in place"); assert.deepEqual(U.sortProcs(null), []);
});

test("diskRows: used as df counts it, the root first, then the fullest", async () => {
  const U = await lib("usageData.js");
  const rows = U.diskRows([{ mount: "/data", fs: "xfs", total: 100, used: 50, avail: 50, inodesPct: 3 }, { mount: "/home", fs: "ext4", total: 100, used: 90, avail: 5, inodesPct: null }, { mount: "/", fs: "ext4", total: 100, used: 30, avail: 60 }, { mount: "/empty", fs: "vfat", total: 0, used: 0, avail: 0 }]);
  assert.deepEqual(rows.map((r) => r.mount), ["/", "/home", "/data", "/empty"]);
  assert.equal(Math.round(rows[1].pct), 95); assert.equal(rows[1].level, "hot"); assert.equal(rows[0].level, "ok");
  assert.equal(rows[3].pct, null); assert.equal(rows[0].inodesPct, null); assert.equal(rows[2].inodesPct, 3);
  assert.deepEqual(U.diskRows(undefined), []);
});

test("psiRows: some and full for each resource the kernel gives, nothing when PSI is off", async () => {
  const U = await lib("usageData.js");
  const rows = U.psiRows({ cpu: { some: [12, 9, 7] }, memory: { some: [1, 0.5, 0.2], full: null }, io: { some: [4, 3, 2], full: [50, 20, 10] } });
  assert.deepEqual(rows.map((r) => r.name + " " + r.kind), ["CPU some", "Memory some", "IO some", "IO full"]);
  assert.deepEqual([rows[0].avg10, rows[0].avg60, rows[0].avg300], [12, 9, 7]); assert.equal(rows[3].level, "hot"); assert.equal(rows[0].level, "ok");
  assert.deepEqual(U.psiRows(null), []);
});
