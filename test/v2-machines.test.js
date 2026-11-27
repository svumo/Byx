// Server switching (web/src/lib/machines.js, lib/machinesMock.js): the gate (desktop profile, setting off by default, mock only behind the dev flag),
// the Linked Server data model, remote chat ids, the rows, toasts and "where" choices it feeds, and the split view holding chats from any machine.
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path"), { pathToFileURL } = require("url");
const load = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const NOW = 1_800_000_000_000;

test("the gate: desktop profile only, the setting off by default, the mock only with the dev flag", async () => {
  const M = await load("machines.js");
  assert.equal(M.switchingAvailable("desktop"), true); assert.equal(M.switchingAvailable("browser"), false);
  assert.equal(M.switchingOn({ mode: "desktop", setting: null }), false, "off by default");
  assert.equal(M.switchingOn({ mode: "desktop", setting: "0" }), false);
  assert.equal(M.switchingOn({ mode: "desktop", setting: "1" }), true);
  assert.equal(M.switchingOn({ mode: "browser", setting: "1" }), false, "a Server's Web console never shows it, whatever is stored");
  assert.equal(M.mockOn({ on: true, flag: "1" }), true);
  assert.equal(M.mockOn({ on: true, flag: null }), false, "no dev flag: no made-up machines");
  assert.equal(M.mockOn({ on: false, flag: "1" }), false, "the flag alone does nothing while switching is off");
  assert.notEqual(M.SETTING_KEY, M.MOCK_KEY);
});

test("remote chat ids never look like a local terminal id", async () => {
  const M = await load("machines.js"), T = await load("termData.js");
  const id = M.remoteId("studio", "t12");
  assert.equal(id, "studio~t12"); assert.equal(M.isRemoteId(id), true); assert.equal(T.isTermId(id), false);
  assert.equal(encodeURIComponent(id), id, "safe in a #/sessions/<id> route as it is");
  assert.deepEqual(M.parseRemoteId(id), { machine: "studio", term: "t12" });
  for (const bad of ["t12", "Studio~t1", "studio~x1", "~t1", "studio~t1~t2", "a b~t1", null, 7]) assert.equal(M.isRemoteId(bad), false, String(bad));
});

test("a provider's list is cleaned: bad machines and chats dropped, unknown states read safely, local id reserved", async () => {
  const M = await load("machines.js");
  const list = M.normalizeMachines([
    { id: "studio", name: " Studio ", baseUrl: "https://studio.example.ts.net", status: "connected", level: 2, minLevel: 1, version: "1.4.0", sync: { on: true, waiting: 2 }, sshHosts: ["gpu", "gpu", 5],
      chats: [{ id: "t1", name: "A", status: "needs_you" }, { id: "t1", name: "dup" }, { id: "x", name: "bad" }, { id: "t2", status: "weird", lastAt: -4 }] },
    { id: "studio", name: "Again" }, { id: "local", name: "Not allowed" }, { id: "BAD", name: "x" }, { id: "nameless" }, null, "x",
    { id: "old", name: "Old", baseUrl: "http://plain.example", status: "gone" },
  ]);
  assert.deepEqual(list.map((m) => m.id), ["studio", "old"]);
  const [s, o] = list;
  assert.equal(s.name, "Studio"); assert.equal(s.level, 2); assert.equal(s.minLevel, 1); assert.deepEqual(s.sshHosts, ["gpu"]);
  assert.deepEqual(s.sync, { on: true, waiting: 2, records: 0, lastAt: 0 });
  assert.deepEqual(s.chats.map((c) => [c.id, c.term, c.machine, c.status, c.lastAt]), [["studio~t1", "t1", "studio", "needs_you", 0], ["studio~t2", "t2", "studio", "idle", 0]]);
  assert.equal(o.baseUrl, "", "only an https base URL is kept");
  assert.equal(o.status, "offline", "an unknown status reads as offline (read only)");
  assert.equal(o.sync.on, false, "sync is off unless the provider says it is on");
  assert.equal(M.normalizeMachines(Array.from({ length: 40 }, (_, i) => ({ id: "m" + i, name: "M" + i }))).length, M.MAX_MACHINES);
});

test("reading a machine: counts, connection and sync in words, the dot", async () => {
  const M = await load("machines.js");
  const [on, off] = M.normalizeMachines([
    { id: "a", name: "A", status: "connected", sync: { on: true, lastAt: NOW - 120000 }, chats: [{ id: "t1", status: "needs_you" }, { id: "t2", status: "running" }, { id: "t3", status: "stopped" }] },
    { id: "b", name: "B", status: "offline", lastSeen: NOW - 2 * 3600000, sync: { on: true, waiting: 3 }, chats: [{ id: "t1", status: "needs_you" }] },
  ]);
  assert.equal(M.needsCount(on), 1); assert.equal(M.liveCount(on), 2);
  assert.equal(M.needsCount(off), 0, "an offline Server's last copies never count as waiting"); assert.equal(M.liveCount(off), 0);
  assert.equal(M.statusText(on), "Connected"); assert.equal(M.statusText(off, NOW), "Offline · last seen 2 h ago");
  assert.equal(M.syncText(on, NOW), "Sync up to date · 2 min ago"); assert.equal(M.syncText(off), "Sync paused while offline · 3 records waiting");
  assert.equal(M.syncText({ ...on, sync: { ...on.sync, on: false } }), "Sync off");
  assert.deepEqual([on, off, { ...on, status: "reconnecting" }, { ...on, status: "revoked" }].map(M.statusDotClass), ["dot--live", "dot--stopped", "dot--wait", "dot--failed"]);
  assert.equal(M.reachable({ ...on, status: "reconnecting" }), false);
});

test("sidebar rows: remote chats with their location; a last copy reads as stopped; projects join by name", async () => {
  const M = await load("machines.js");
  const list = M.normalizeMachines([
    { id: "a", name: "A", status: "connected", chats: [{ id: "t1", name: "One", cwd: "~/src/byx", project: "byx", status: "running", lastAt: 5 }, { id: "t2", project: "elsewhere", status: "idle", started: 3 }] },
    { id: "b", name: "B", status: "offline", chats: [{ id: "t1", status: "running" }] },
  ]);
  const rows = M.remoteRows(list, [{ name: "byx" }]);
  assert.deepEqual(rows.map((r) => [r.id, r.cstatus, r.alive, r.project, r.loc.name, r.loc.reach]),
    [["a~t1", "running", true, "byx", "A", true], ["a~t2", "idle", true, null, "A", true], ["b~t1", "stopped", false, null, "B", false]]);
  assert.equal(rows[1].lastAt, 3, "no lastAt: when it started");
  assert.equal(rows[0].cwd, "a:~/src/byx", "grouped by a folder key no local path can match");
  const G = await load("group.js"), local = [{ name: "mine", path: "~/src/other" }];
  const g = G.groupSessions(M.remoteRows(M.normalizeMachines([{ id: "a", name: "A", status: "connected", chats: [{ id: "t1", cwd: "~/src/other", project: "notlocal" }] }]), local), local);
  assert.deepEqual([g.groups.length, g.others.map((o) => o.name)], [0, ["other"]], "same folder as a local project, other project name: not filed under the local project");
  assert.deepEqual(M.remoteIds(list), ["a~t1", "a~t2", "b~t1"]);
  assert.equal(M.findRemote(list, "a~t2").machine.id, "a"); assert.equal(M.findRemote(list, "a~t9"), null); assert.equal(M.findRemote(list, "t1"), null);
});

test("toasts: only a new needs-you on a connected Server, and none for what already waited at the start", async () => {
  const M = await load("machines.js");
  const at = (status, chat, ms = "connected") => M.normalizeMachines([{ id: "a", name: "A", status: ms, chats: [{ id: "t1", status: chat }] }]);
  assert.deepEqual(M.needsArrivals(null, at("x", "needs_you")), [], "the first list tells nothing");
  assert.deepEqual(M.needsArrivals(at(0, "running"), at(0, "needs_you")).map((x) => x.chat.id), ["a~t1"]);
  assert.deepEqual(M.needsArrivals(at(0, "needs_you"), at(0, "needs_you")), [], "still waiting: no second toast");
  assert.deepEqual(M.needsArrivals(at(0, "running"), at(0, "needs_you", "offline")), [], "an offline Server sends nothing");
  assert.deepEqual(M.needsArrivals(at(0, "needs_you", "reconnecting"), at(0, "needs_you")).map((x) => x.chat.id), ["a~t1"], "back after a drop and waiting: told");
});

test("the where chip: This computer first; only a connected Server can be picked", async () => {
  const M = await load("machines.js");
  const opts = M.whereOptions(M.normalizeMachines([{ id: "a", name: "A", status: "connected", chats: [{ id: "t1" }] }, { id: "b", name: "B", status: "revoked" }, { id: "c", name: "C", status: "offline" }]));
  assert.deepEqual(opts.map((o) => [o.id, o.ok, o.hint]), [["local", true, "Local session"], ["a", true, "1 live"], ["b", false, "No longer paired"], ["c", false, "Offline"]]);
  assert.deepEqual(M.whereOptions([]).map((o) => o.id), ["local"]);
});

test("the store: no provider = no machines; pushes are cleaned; asks reach the provider only while on; stop empties it", async () => {
  const M = await load("machines.js");
  const seen = [];
  const empty = M.createMachines({ provider: null, onChange: (l) => seen.push(l) });
  empty.start(); assert.deepEqual(empty.list(), []); assert.equal(seen.length, 0);
  let push = null; const asks = [];
  const provider = { start: (p) => { push = p; }, stop: () => asks.push("stop"), retry: (id) => asks.push("retry " + id), setSync: (id, on) => asks.push("sync " + id + " " + on) };
  const calls = [];
  const s = M.createMachines({ provider, onChange: (l, a) => calls.push([l.map((m) => m.id), a.map((x) => x.chat.id)]) });
  s.retry("a"); assert.deepEqual(asks, [], "not started: nothing asked");
  s.start(); s.start();
  push([{ id: "a", name: "A", status: "connected", chats: [{ id: "t1", status: "running" }] }, { id: "BAD" }]);
  push([{ id: "a", name: "A", status: "connected", chats: [{ id: "t1", status: "needs_you" }] }]);
  assert.deepEqual(calls, [[["a"], []], [["a"], ["a~t1"]]]);
  s.retry("a"); s.retry("nope"); s.setSync("a", 1);
  assert.deepEqual(asks, ["retry a", "sync a true"], "asks about unknown machines are dropped");
  s.stop(); assert.deepEqual(s.list(), []); assert.deepEqual(calls.at(-1), [[], []]); assert.equal(asks.at(-1), "stop");
  push([{ id: "a", name: "A" }]); assert.deepEqual(s.list(), [], "a push after stop is ignored");
});

test("the mock provider: the prototype's three machines, retry reconnects after a moment, sync and the simulated events", async () => {
  const M = await load("machines.js"), { createMockProvider } = await load("machinesMock.js");
  const timers = []; let now = NOW;
  const p = createMockProvider({ now: () => now, setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); } });
  const arrivals = []; let list = [];
  const s = M.createMachines({ provider: p, onChange: (l, a) => { list = l; arrivals.push(...a.map((x) => x.chat.id)); } });
  s.start();
  assert.deepEqual(list.map((m) => [m.id, m.status, m.sync.on]), [["studio", "connected", true], ["build", "offline", true], ["pi", "connected", false]]);
  assert.equal(timers.length, 0, "no timer runs while nothing happens");
  s.retry("build"); assert.equal(M.machineOf(list, "build").status, "reconnecting"); assert.equal(timers.length, 1);
  now += 2000; timers.shift().fn();
  const b = M.machineOf(list, "build"); assert.equal(b.status, "connected"); assert.equal(b.sync.waiting, 0, "sync caught up"); assert.equal(b.sync.records, 12);
  s.setSync("pi", true); assert.equal(M.machineOf(list, "pi").sync.on, true);
  p.sim.needs(); assert.deepEqual(arrivals, ["studio~t1"]);
  p.sim.drop(); assert.equal(M.machineOf(list, "studio").status, "reconnecting");
  p.sim.revoke(); assert.equal(M.machineOf(list, "pi").status, "revoked");
  s.retry("pi"); assert.equal(M.machineOf(list, "pi").status, "revoked", "a revoked Server is not retried: it needs pairing again");
  s.retry("studio"); assert.equal(timers.length, 1); s.stop(); assert.equal(timers.length, 0, "stop clears its timer");
});

test("the split view holds chats from any machine: a remote id opens, tabs, saves and is pruned like a terminal", async () => {
  const X = await load("mux.js");
  let m = X.open(X.emptyMux(), "studio~t1", "t1");
  assert.deepEqual(X.allIds(m), ["t1", "studio~t1"]);
  m = X.addTab(m, "pi~t2", "t1"); assert.deepEqual(X.groupsOf(m)[0].chats, ["t1", "pi~t2"]);
  assert.deepEqual(X.allIds(X.readMux(X.saveMux(m))), X.allIds(m), "kept across a reload");
  assert.equal(X.open(X.emptyMux(), "nope~x", "t1").ids.length, 0, "not a chat id: refused");
  const p = X.prune(m, ["t1"]); assert.ok(!X.allIds(p.mux).some((id) => id.includes("~")), "switching off (or a Server that went away) closes its chats"); assert.equal(p.last, "t1", "back to the one local chat");
});
