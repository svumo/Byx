// Server switching (web/src/lib/machines.js, lib/machinesMock.js): the gate (desktop profile, setting off by default, mock only behind the dev flag),
// the Linked Server data model, remote chat ids, the rows, toasts and "where" choices it feeds, and the split view holding chats from any machine.
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("fs"), path = require("path"), { pathToFileURL } = require("url");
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
  assert.deepEqual(s.sync, { on: true, images: true, backfill: false, ready: true, state: "synced", reason: "", waiting: 2, records: 0, lastAt: 0 });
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

test("sidebar rows: remote chats with their location; a last copy reads as stopped; each keeps its project", async () => {
  const M = await load("machines.js");
  const list = M.normalizeMachines([
    { id: "a", name: "A", status: "connected", chats: [{ id: "t1", name: "One", cwd: "~/src/byx", project: "byx", status: "running", lastAt: 5 }, { id: "t2", project: "elsewhere", status: "idle", started: 3 }] },
    { id: "b", name: "B", status: "offline", chats: [{ id: "t1", status: "running" }] },
  ]);
  const rows = M.remoteRows(list);
  assert.deepEqual(rows.map((r) => [r.id, r.cstatus, r.alive, r.project, r.loc.name, r.loc.reach]),
    [["a~t1", "running", true, "byx", "A", true], ["a~t2", "idle", true, "elsewhere", "A", true], ["b~t1", "stopped", false, null, "B", false]]);
  assert.equal(rows[1].lastAt, 3, "no lastAt: when it started");
  assert.equal(rows[0].cwd, M.REMOTE_DIR + "~/src/byx", "a folder key no local path can match");
  const G = await load("group.js"), local = [{ name: "mine", path: "~/src/other" }];
  const g = G.groupSessions(M.remoteRows(M.normalizeMachines([{ id: "a", name: "A", status: "connected", chats: [{ id: "t1", cwd: "~/src/other", project: "notlocal" }] }]), local), local);
  assert.deepEqual([g.groups.map((x) => x.name), g.others.length], [["notlocal"], 0], "same folder as a local project, other project name: under its own project, not the local one");
  const g2 = G.groupSessions(M.remoteRows(M.normalizeMachines([{ id: "a", name: "A", status: "connected", chats: [{ id: "t1", cwd: "~/src/other" }] }])), local);
  assert.deepEqual([g2.groups.length, g2.others.map((o) => o.name)], [0, ["other"]], "same folder as a local project, no project: not filed under the local project");
  assert.deepEqual(M.remoteIds(list), ["a~t1", "a~t2", "b~t1"]);
  assert.equal(M.findRemote(list, "a~t2").machine.id, "a"); assert.equal(M.findRemote(list, "a~t9"), null); assert.equal(M.findRemote(list, "t1"), null);
});

test("a Server's project colours: the cleaner keeps valid ones, and each remote row carries its project's colour (pcolor)", async () => {
  const M = await load("machines.js");
  const many = Object.fromEntries(Array.from({ length: M.MAX_PROJECTS + 5 }, (_, i) => ["p" + i, "#aabbcc"]));
  const [m] = M.normalizeMachines([{ id: "a", name: "A", status: "connected", colors: { app: "#EF5B5B", bad: "red", short: "#fff", num: 5, ["x".repeat(81)]: "#112233", web: "#3b82f6" },
    chats: [{ id: "t1", project: "app" }, { id: "t2" }, { id: "t3", project: "nocolour" }] }]);
  assert.deepEqual(m.colors, { app: "#ef5b5b", web: "#3b82f6" });
  assert.deepEqual(M.normalizeMachines([{ id: "a", name: "A", colors: many }])[0].colors && Object.keys(M.normalizeMachines([{ id: "a", name: "A", colors: many }])[0].colors).length, M.MAX_PROJECTS);
  for (const bad of [undefined, null, "x", ["#fff"], 5]) assert.deepEqual(M.normalizeMachines([{ id: "a", name: "A", colors: bad }])[0].colors, {});
  assert.deepEqual(M.remoteRows([m]).map((r) => r.pcolor).sort(), [null, null, "#ef5b5b"].sort(), "no project, or a project with no colour: null");
  assert.equal(M.remoteRows([m]).find((r) => r.project === "app").pcolor, "#ef5b5b");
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

test("chats are grouped by project, not by machine: one project's chats sit together with each one's location tag", async () => {
  const M = await load("machines.js"), G = await load("group.js");
  const list = M.normalizeMachines([
    { id: "studio", name: "Studio", status: "connected", chats: [{ id: "t1", cwd: "~/src/app", project: "app", status: "running", lastAt: 9 }, { id: "t2", cwd: "~/src/homelab", project: "homelab", lastAt: 5 }, { id: "t3", cwd: "~/scratch", lastAt: 4 }] },
    { id: "build", name: "Build box", status: "offline", chats: [{ id: "t1", cwd: "/srv/app", project: "app", lastAt: 8 }] },
    { id: "pi", name: "Pi lab", status: "connected", chats: [{ id: "t1", cwd: "~/src/homelab", project: "homelab", lastAt: 3 }, { id: "t2", cwd: "~/scratch", lastAt: 2 }] },
  ]);
  const local = [{ name: "app", path: "/home/me/src/app" }, { name: "byx", path: "/home/me/src/byx" }];
  const mine = [{ id: "t5", name: "Mine", cwd: "/home/me/src/app", alive: true, lastAt: 7 }, { id: "t6", cwd: "/home/me/scratch", alive: true, lastAt: 1 }];
  const g = G.groupSessions([...mine, ...M.remoteRows(list)], local);
  const byName = (gs) => Object.fromEntries(gs.map((x) => [x.name, x.sessions.map((s) => s.id)]));
  assert.deepEqual(byName(g.groups), { app: ["studio~t1", "t5", "build~t1"], homelab: ["studio~t2", "pi~t1"] },
    "app: this computer's chat and the chats on Studio and Build box together; homelab (no folder here) from Studio and Pi lab together");
  const app = g.groups.find((x) => x.name === "app"), home = g.groups.find((x) => x.name === "homelab");
  assert.deepEqual(app.sessions.map((s) => (s.loc ? s.loc.name : "here")), ["Studio", "here", "Build box"], "each row still says where it runs (the offline one last: not live)");
  assert.equal(app.key, G.norm("/home/me/src/app"), "a Server's chat of a project here files under that project");
  assert.notEqual(home.key, "", "a project only Servers have gets a key of its own");
  assert.deepEqual(g.empty.map((p) => p.name), ["byx"]);
  const others = g.others.map((x) => [x.name, x.sessions.map((s) => s.id)]);
  assert.deepEqual(others.find(([, ids]) => ids.includes("studio~t3")), ["scratch", ["studio~t3", "pi~t2"]], "a folder with no project: the same folder on any Server together");
  assert.ok(!others.some(([, ids]) => ids.includes("t6") && ids.length > 1), "but never with a folder of this computer");
  assert.equal(G.startsHere(app), true, "+ New chat on a project that is here");
  assert.equal(G.startsHere(home), false, "no + New chat on a project only Servers have: it would start a local chat in some other folder");
  assert.equal(G.startsHere({ project: true, path: "", sessions: [{ id: "t1" }] }), false, "no folder here at all: no + (it would start in the default folder)");
  const two = G.groupSessions([...M.remoteRows(M.normalizeMachines([{ id: "a", name: "A", status: "connected", chats: [{ id: "t1", project: "one" }, { id: "t2", project: "two" }] }]))], []);
  assert.deepEqual(two.groups.map((x) => x.name).sort(), ["one", "two"], "two projects only Servers have stay two groups");
});

test("Sync: switching it on asks first and says what is copied, one way, and whether images go; switching it off never asks", async () => {
  const M = await load("machines.js");
  const [off, on, noImg] = M.normalizeMachines([
    { id: "a", name: "Studio", status: "connected", sync: { on: false } },
    { id: "b", name: "Build box", status: "connected", sync: { on: true } },
    { id: "c", name: "Pi lab", status: "connected", sync: { on: false, images: false } },
  ]);
  assert.equal(off.sync.images, true, "Include images is on unless the Server's state says off (spec section 8)");
  assert.equal(noImg.sync.images, false);
  assert.equal(M.syncNeedsConfirm(off, true), true, "on: asks");
  assert.equal(M.syncNeedsConfirm(on, false), false, "off: no question");
  assert.equal(M.syncNeedsConfirm(on, true), false, "already on: nothing to ask");
  const c = M.syncConfirm(off), all = c.lines.join(" "), more = c.more.join(" ");
  assert.equal(c.title, "Sync to Studio?"); assert.equal(c.ok, "Start syncing");
  assert.equal(c.lines.length, 3, "three short lines; the details are behind More");
  assert.match(all, /copied to Studio/); assert.match(all, /One way and read-only: Studio can't run or change them/); assert.match(all, /scrubbed/);
  assert.match(more, /session records/); assert.match(more, /Images go too only with Include images on/); assert.match(more, /can't be checked for secrets/);
  assert.match(more, /can slip through/, "the known misses of the secret filter are said before it goes on (behind More)");
  assert.equal(noImg.sync.images, false, "the dialog's Include images switch starts as the Server has it (ui/sidebarMachines.js confirmSync)");
});

test("Sync on asks in the UI: the switch stays off until the dialog's button, and off goes straight through", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "web", "src", "ui", "sidebarMachines.js"), "utf8");
  assert.ok(src.includes("if (!syncNeedsConfirm(x, v)) { actions.setSync(m.id, v);"), "off (or already on): set at once");
  assert.ok(src.includes("setSw(syncSw, false);      // stays off until the dialog is answered"), "on: the switch flips back while the dialog asks");
  assert.ok(/confirmSync\(x, \(o\) => \{ if \(o\.images !== !!x\.sync\.images\) actions\.setImages\(m\.id, o\.images\); actions\.setSync\(m\.id, true, o\)/.test(src), "only the dialog's yes switches it on (with its 30-day and images choices)");
  assert.ok(src.includes('button("Cancel", { onClick: () => dlg.close() }), button(c.ok, { variant: "primary", onClick: () => { dlg.close(); yes({ backfill, images }); } })'), "Cancel (or Esc, or a click outside) leaves it off");
  assert.ok(src.includes('switchEl({ checked: false, label: "Also send the last 30 days"'), "the 30-day backfill is offered, off unless ticked");
  assert.ok(src.includes('"Include images"') && src.includes("actions.setImages(m.id, v)"), "the Include images option is in the Server's details");
});

test("a Server's ssh hosts are clickable: refused with what works instead (a Server can't run a chat over ssh), nothing sent; New chat reaches only a provider that can start", async () => {
  const M = await load("machines.js"), { createMockProvider } = await load("machinesMock.js");
  const [studio, build, old] = M.normalizeMachines([
    { id: "studio", name: "Studio", status: "connected", sshHosts: ["gpu-box"] }, { id: "build", name: "Build box", status: "offline", sshHosts: ["ci-runner"] },
    { id: "old", name: "Old", status: "offline", problem: "Old runs a version too old to serve a linked device (protocol level 0). Update it; its own Web console still works." }]);
  assert.equal(M.startRefusal(studio, "gpu-box"), "Studio can't start a chat on its SSH host gpu-box: its engine has no way to run a chat over ssh yet. Start one on Studio itself with New session (where: Studio).");
  assert.equal(M.startRefusal(studio), "", "a connected Server can start a chat");
  assert.equal(M.startRefusal(studio, "", false), "Starting a chat on Studio is not available with the made-up Servers.");
  assert.equal(M.startRefusal(build, "ci-runner"), "Build box is not connected, so a chat can't start there.");
  assert.equal(M.startRefusal({ ...studio, status: "revoked" }), "Studio is no longer paired with this computer, so a chat can't start there.");
  assert.match(M.startRefusal(old), /too old to serve a linked device/, "a protocol mismatch says which side to update");
  assert.equal(M.statusText(old), "Version mismatch");
  assert.equal(M.startRefusal(studio, "other"), "other is no longer an SSH host of Studio.");
  assert.equal(M.startRefusal(null, "gpu-box"), "That Server is no longer linked. Pick where the chat runs.");
  // the store with the made-up provider: every start is refused and none reaches the provider (it has no startChat)
  const p = createMockProvider({ setTimer: () => { throw new Error("no timer"); }, clearTimer: () => {} }), asked = [];
  const spy = new Proxy(p, { get: (t, k) => { if (typeof t[k] === "function" && !["start", "stop"].includes(String(k))) asked.push(String(k)); return t[k]; } });
  const s = M.createMachines({ provider: spy, onChange: () => {} });
  assert.deepEqual(await s.startChat("studio", { ssh: "gpu-box" }), { ok: false, error: "That Server is no longer linked. Pick where the chat runs." }, "not started: no Server");
  s.start();
  assert.match((await s.startChat("studio", { ssh: "gpu-box" })).error, /no way to run a chat over ssh/);
  assert.equal((await s.startChat("studio")).error, "Starting a chat on Studio is not available with the made-up Servers.");
  assert.deepEqual((await s.startChat("build", { ssh: "ci-runner" })).error, "Build box is not connected, so a chat can't start there.");
  assert.deepEqual(asked, [], "the provider is never asked to start anything");
  assert.deepEqual(M.machineOf(s.list(), "studio").sshHosts, ["gpu-box"]);
  // a provider that starts: only what startRefusal lets through reaches it, without the ssh host, and the answer is the chat's remote id
  const calls = [], real = { start(push) { push([{ id: "studio", name: "Studio", status: "connected", sshHosts: ["gpu-box"] }]); }, stop() {}, async startChat(id, o) { calls.push([id, o]); return { ok: true, term: "t7" }; } };
  const s2 = M.createMachines({ provider: real, onChange: () => {} }); s2.start();
  assert.match((await s2.startChat("studio", { ssh: "gpu-box" })).error, /over ssh/);
  assert.deepEqual(await s2.startChat("studio", { text: "hi", project: "app" }), { ok: true, id: "studio~t7" });
  assert.deepEqual(calls, [["studio", { text: "hi", project: "app" }]]);
  const ui = fs.readFileSync(path.join(__dirname, "..", "web", "src", "ui", "sidebarMachines.js"), "utf8"), app = fs.readFileSync(path.join(__dirname, "..", "web", "src", "app.js"), "utf8");
  assert.ok(ui.includes('h("button", { class: "srv srv-ssh", type: "button", title: "New chat on " + a + ", through " + m.name') && ui.includes("onClick: () => actions.startChat(m.id, a)"), "each ssh host row is a button");
  assert.ok(app.includes("machines.startChat(id, { ssh })") && app.includes("toasts.notice("), "a refusal shows in the toast corner");
  const nc = fs.readFileSync(path.join(__dirname, "..", "web", "src", "ui", "newChat.js"), "utf8");
  assert.ok(nc.includes("startRefusal(m, \"\", !!remoteStart)"), "New session's where chip uses the same refusal");
});

test("the mock provider: Include images is kept per Server", async () => {
  const M = await load("machines.js"), { createMockProvider } = await load("machinesMock.js");
  let list = []; const s = M.createMachines({ provider: createMockProvider(), onChange: (l) => { list = l; } });
  s.start();
  assert.deepEqual(list.map((m) => [m.id, m.sync.images, m.sshHosts]), [["studio", true, ["gpu-box"]], ["build", false, ["ci-runner"]], ["pi", true, []]]);
  s.setImages("studio", false); assert.equal(M.machineOf(list, "studio").sync.images, false);
  s.stop();
});

test("review fixes: a Server's chat is never swept by Archive old chats; a chat with no folder files under Home; project keys keep their case", async () => {
  const M = await load("machines.js"), A = await load("archive.js"), G = await load("group.js");
  const rows = M.remoteRows(M.normalizeMachines([{ id: "b", name: "B", status: "offline", chats: [{ id: "t4", lastAt: 1000 }] }]));
  assert.equal(rows[0].alive, false);
  assert.deepEqual(A.staleTermKeys([...rows, { id: "t9", alive: false, lastAt: 1000 }], [], { now: NOW }), ["t:t9"], "only this computer's own old chat");
  assert.equal(G.groupSessions(rows, []).others[0].name, "Home");
  const g = G.groupSessions(M.remoteRows(M.normalizeMachines([{ id: "a", name: "A", status: "connected", chats: [{ id: "t1", project: "App" }, { id: "t2", project: "app" }] }])), []);
  assert.equal(g.groups.length, 2, "matched like a local project name: exactly");
});

test("toasts: notices are capped apart, so a refused start never pushes a waiting chat's card away", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "web", "src", "ui", "machineToasts.js"), "utf8");
  assert.ok(src.includes("const MAX = 3, MAX_NOTES = 2;") && src.includes("shown.filter((t) => !!t.note === note)"), "each kind has its own cap");
  assert.ok(src.includes("if (!t.note && !keep(t.id))"), "prune leaves notices to the person");
});

test("split view: a Server's saved chats wait only until the provider's first push; after it, or with no provider, a missing Server's windows close", async () => {
  const M = await load("machines.js");
  const list = M.normalizeMachines([{ id: "studio", name: "Studio", baseUrl: "https://studio.example", status: "connected", level: 1, minLevel: 1, chats: [{ term: "t1", name: "a", status: "idle" }] }]);
  const ids = ["t3", "studio~t1", "studio~t9", "gone~t2"];
  assert.deepEqual(M.pendingRemoteIds(ids, [], false), ["studio~t1", "studio~t9", "gone~t2"], "before the first push every remote id waits");
  assert.deepEqual(M.pendingRemoteIds(ids, list, false), ["gone~t2"], "a listed Server's ids are judged by its own list");
  assert.deepEqual(M.pendingRemoteIds(ids, list, true), [], "after the first push nothing waits: gone~t2 is pruned");
  assert.deepEqual(M.pendingRemoteIds(ids, [], true), [], "no provider (loaded at once) or a dropped Server: nothing waits");
  const app = fs.readFileSync(path.join(__dirname, "..", "web", "src", "app.js"), "utf8");
  // the draw's decision (lib/showing.js) closes a split window by these rules
  const S = await load("showing.js"), X = await load("mux.js");
  const st = (o) => ({ route: { dest: "sessions", id: "t3" }, mux: { ...X.open(X.emptyMux(), "gone~t2", "t3"), focus: "t3" }, v2terms: [{ id: "t3" }], termsLoaded: true, switching: true, panelTabs: { def: [], chats: {} }, ...o });
  assert.equal(S.whatShows(st({ machines: [], machinesLoaded: false }), { prevRouteId: "t3" }).key, "mux", "before the first push the window of a Server that is not listed waits");
  const after = S.whatShows(st({ machines: list, machinesLoaded: true }), { prevRouteId: "t3" });
  assert.equal(X.isMulti(after.mux), false, "after it the window closes"); assert.equal(after.to, "t3");
  assert.match(app, /store\.set\(\{ machines: list, machinesLoaded: true \}\)/, "set by the provider's push");
  assert.match(app, /store\.set\(\{ switching: true, machinesLoaded: !provider \}\)/, "no provider: loaded at once");
});

test("the Fleet nav badge counts this computer's chats only, never a Linked Server's rows", async () => {
  const G = await load("group.js");
  const nav = fs.readFileSync(path.join(__dirname, "..", "web", "src", "ui", "sidebarNav.js"), "utf8");
  assert.match(nav, /const own = st\.sessions\.filter\(\(s\) => !s\.loc\);/);
  assert.match(nav, /const running = own\.filter\(\(s\) => s\.running\)\.length, alive = own\.filter\(isLive\)\.length;/);
  assert.ok(!/st\.sessions\.filter\(isLive\)|st\.sessions\.filter\(\(s\) => s\.running\)/.test(nav), "nothing counts every row");
  // the same rule, run on rows like the sidebar's (remote rows carry loc)
  const rows = [{ id: "t1", alive: true, running: true }, { id: "t2", alive: true }, { id: "t3", alive: false },
    { id: "studio~t1", alive: true, running: true, loc: "Studio" }, { id: "studio~t2", alive: true, loc: "Studio" }];
  const own = rows.filter((s) => !s.loc);
  assert.deepEqual([own.filter(G.isLive).length, own.filter((s) => s.running).length], [2, 1]);
});


test("remoteSeenTerms: one entry per chat of a connected Server, with the id remoteRows gives its sidebar row; remoteKeep holds a known offline Server's ids", async () => {
  const M = await load("machines.js");
  const list = M.normalizeMachines([
    { id: "a", name: "A", status: "connected", chats: [{ id: "t1", status: "running", lastAt: 5000 }, { id: "t2", status: "idle", lastAt: 4000, started: 1000 }] },
    { id: "b", name: "B", status: "offline", chats: [{ id: "t3", status: "running", lastAt: 3000 }] },
  ]);
  const terms = M.remoteSeenTerms(list);
  assert.deepEqual(terms, [{ id: "a~t1", status: "running", lastActiveAt: 5000, machine: "a" }, { id: "a~t2", status: "idle", lastActiveAt: 4000, machine: "a" }]);
  const rowIds = M.remoteRows(list).map((r) => r.id);
  for (const t of terms) assert.ok(rowIds.includes(t.id), "the same id as the sidebar row");
  const keep = M.remoteKeep(list, true);
  assert.equal(keep("b~t3"), true, "a known Server that is not connected: kept"); assert.equal(keep("a~t1"), false, "a connected Server's chats are in the list, not kept"); assert.equal(keep("t1"), false); assert.equal(keep("c~t1"), false, "a Server that is gone");
  assert.equal(M.remoteKeep(list, false)("c~t1"), true, "before the provider's first push nothing is wiped");
  assert.deepEqual(M.remoteSeenTerms([]), []);
});

test("remoteKeep, remoteKeepBase and remoteCounts: revoked, offline, unlisted and local ids", async () => {
  const M = await load("machines.js");
  const list = M.normalizeMachines([{ id: "a", name: "A", status: "connected" }, { id: "b", name: "B", status: "offline" }, { id: "r", name: "R", status: "revoked" }, { id: "w", name: "W", status: "reconnecting" }]);
  const keep = M.remoteKeep(list, true);
  assert.deepEqual(["b~t1", "w~t1", "r~t1", "a~t1", "gone~t1", "t1"].map(keep), [true, true, false, false, false, false]);
  assert.equal(M.remoteKeep(list, true, false)("t1"), true, "local ids are kept until the local list is loaded");
  assert.equal(M.remoteKeep(list, true, true)("t1"), false);
  assert.equal(M.remoteKeep(list, true, false)("r~t1"), false, "a revoked Server's ids go all the same");
  const base = M.remoteKeepBase(list, true);
  assert.deepEqual(["a", "b", "w", "r", "gone"].map(base), [true, true, true, false, false]);
  assert.equal(M.remoteKeepBase([], false)("a"), true, "before the provider's first push");
  const counts = M.remoteCounts(list);
  assert.deepEqual(["t1", "a~t1", "b~t1", "w~t1", "r~t1", "gone~t1"].map(counts), [true, true, false, false, false, false]);
});
