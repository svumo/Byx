// Pure logic behind the v2 Fleet, Library and attach picker (web/src/lib/ticks.js and fleet.js).
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const server = require("../v2/attachments");

const projects = [{ name: "byx", path: "C:\\p\\byx" }, { name: "inventory-app", path: "D:\\projects\\inventory-app" }, { name: "idle-proj", path: "D:\\projects\\idle-proj" }];
const sessions = [
  { id: "1", file: "C:\\s\\a.jsonl", name: "Redesign", cwd: "C:\\p\\byx", alive: true, running: true, lastAt: 5 },
  { id: "2", file: "C:\\s\\b.jsonl", name: "Engine tests", cwd: "C:\\p\\byx", alive: true, lastAt: 4 },
  { id: "3", name: "Picker", cwd: "D:\\projects\\inventory-app", alive: true, lastAt: 3 },
  { id: "4", name: "Scratch", cwd: "E:\\tmp\\scratch", alive: true, lastAt: 2 },
];

// ---- parity with the server's resolver (the front end must show exactly what the server enforces)
test("resolveView and summarizeScope agree with the server's resolve and summarize on random data", async () => {
  const { resolveView, summarizeScope } = await lib("ticks.js");
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const scopes = ["everywhere", "project:byx", "project:inventory-app", "chat:A", "chat:B", "chat:C"];
  const items = [["skill", "ui-check"], ["skill", "ship"], ["credential", "key"], ["memory", "project"]];
  for (let round = 0; round < 200; round++) {
    const data = {};
    for (const s of scopes) { const list = items.filter(() => rnd(3) === 0).map(([type, id]) => ({ type, id, mode: rnd(4) === 0 ? "off" : "on" })); if (list.length) data[s] = list; }
    for (const view of [{ project: "byx", chats: ["A", "Z"] }, { project: null, chats: ["B"] }, { project: "inventory-app", chats: [] }, {}]) {
      assert.deepEqual(resolveView(data, view), server.resolve(data, view), JSON.stringify([data, view]));
    }
    for (const [scope, o] of [["everywhere", {}], ["project:byx", { children: ["chat:A", "chat:B"], above: ["everywhere"] }]]) {
      assert.deepEqual(summarizeScope(data, scope, o), server.summarize(data, scope, o), JSON.stringify([data, scope, o]));
    }
  }
});

// ---- tick behaviour
test("nextMode: ticked unticks, inherited is excluded (never at everywhere), excluded goes back to inheriting, others tick on", async () => {
  const { nextMode } = await lib("ticks.js");
  assert.equal(nextMode("ticked", "chat"), null);
  assert.equal(nextMode("inherited", "chat"), "off");
  assert.equal(nextMode("inherited", "project"), "off");
  assert.equal(nextMode("inherited", "everywhere"), null);
  assert.equal(nextMode("excluded", "chat"), null);
  assert.equal(nextMode("partial", "project"), "on");
  assert.equal(nextMode("off", "chat"), "on");
  assert.equal(nextMode("none", "chat"), "on");
});

test("tickOf covers every state with a glyph and class; unknown states read as off", async () => {
  const { tickOf, TICK } = await lib("ticks.js");
  for (const s of ["ticked", "inherited", "partial", "excluded", "off"]) assert.ok(TICK[s].cls.startsWith("tick--"));
  assert.equal(tickOf("ticked").glyph, "✓"); assert.equal(tickOf("partial").glyph, "–"); assert.equal(tickOf("excluded").glyph, "×");
  assert.equal(tickOf("whatever").cls, "tick--off");
});

test("withMode edits a copy: on, off and null (remove), and drops empty scopes", async () => {
  const { withMode } = await lib("ticks.js");
  const a = { everywhere: [{ type: "skill", id: "x", mode: "on" }] };
  const b = withMode(a, "chat:1", "skill", "x", "off");
  assert.deepEqual(b, { everywhere: [{ type: "skill", id: "x", mode: "on" }], "chat:1": [{ type: "skill", id: "x", mode: "off" }] });
  assert.deepEqual(a, { everywhere: [{ type: "skill", id: "x", mode: "on" }] }, "the input is not changed");
  assert.deepEqual(withMode(b, "chat:1", "skill", "x", null), a);
  assert.deepEqual(withMode(a, "everywhere", "skill", "x", null), {});
});

test("treeRows: Everywhere, projects with their chats, empty projects, other folders last; states follow the closest scope", async () => {
  const { treeRows } = await lib("ticks.js");
  const data = {
    "project:byx": [{ type: "skill", id: "ui-check", mode: "on" }],
    "chat:C:\\s\\b.jsonl": [{ type: "skill", id: "ui-check", mode: "off" }],
    "chat:3": [{ type: "skill", id: "ui-check", mode: "on" }],
  };
  const more = [...sessions, { id: "5", name: "Sync", cwd: "D:\\projects\\inventory-app", alive: true, lastAt: 1 }];   // a second inventory-app chat so the project reads partial
  const rows = treeRows({ data, type: "skill", id: "ui-check", sessions: more, projects });
  const by = Object.fromEntries(rows.filter((r) => r.label).map((r) => [r.label, r]));
  assert.equal(rows[0].kind, "g"); assert.equal(rows[0].level, "everywhere"); assert.equal(rows[0].state, "partial", "some places have it, everywhere does not");
  assert.equal(by["byx"].state, "ticked"); assert.match(by["byx"].meta, /ticked · 2 chats/);
  assert.equal(by["Redesign"].state, "inherited"); assert.equal(by["Redesign"].meta, "via byx");
  assert.equal(by["Engine tests"].state, "excluded"); assert.equal(by["Engine tests"].meta, "excluded here");
  assert.equal(by["inventory-app"].state, "partial"); assert.equal(by["inventory-app"].meta, "1 of 2 chats");
  assert.equal(by["Picker"].state, "ticked");
  assert.equal(by["idle-proj"].state, "off"); assert.equal(by["idle-proj"].meta, "not attached");
  assert.equal(by["Other folders"].kind, "h"); assert.equal(by["Scratch"].state, "off");
  assert.ok(rows.findIndex((r) => r.label === "Other folders") > rows.findIndex((r) => r.label === "idle-proj"), "other folders come last");
  assert.equal(by["Picker"].scope, "chat:3", "a chat with no session file yet uses its live id"); assert.equal(by["Redesign"].scope, "chat:C:\\s\\a.jsonl");
});

test("scopeSummary: Everywhere, counts of projects and chats, or Not attached", async () => {
  const { scopeSummary } = await lib("ticks.js");
  assert.deepEqual(scopeSummary({ everywhere: [{ type: "skill", id: "a", mode: "on" }] }, "skill", "a"), { text: "Everywhere", active: true });
  assert.deepEqual(scopeSummary({ "project:x": [{ type: "skill", id: "a", mode: "on" }], "project:y": [{ type: "skill", id: "a", mode: "on" }], "chat:1": [{ type: "skill", id: "a", mode: "on" }] }, "skill", "a"), { text: "2 projects · 1 chat", active: true });
  assert.deepEqual(scopeSummary({ "chat:1": [{ type: "skill", id: "a", mode: "off" }] }, "skill", "a"), { text: "Not attached", active: false });
  assert.deepEqual(scopeSummary({}, "skill", "z"), { text: "Not attached", active: false });
});

test("liveHolders: running or idle chats that have the item on right now; excluded and stopped ones are left out", async () => {
  const { liveHolders } = await lib("ticks.js"); const { projectOf } = await lib("group.js");
  const data = { "project:byx": [{ type: "skill", id: "s", mode: "on" }], "chat:C:\\s\\b.jsonl": [{ type: "skill", id: "s", mode: "off" }] };
  const ss = [...sessions, { id: "9", name: "Gone", cwd: "C:\\p\\byx", alive: false }];
  const got = liveHolders(data, "skill", "s", ss, projects, projectOf).map((h) => h.session.id);
  assert.deepEqual(got, ["1"]);
});

// ---- fleet
test("terminalStatus maps terminals.js states onto the status language", async () => {
  const { terminalStatus } = await lib("fleet.js");
  assert.equal(terminalStatus({ status: "busy" }), "running"); assert.equal(terminalStatus({ status: "starting" }), "running");
  assert.equal(terminalStatus({ status: "idle", live: true }), "idle");
  assert.equal(terminalStatus({ status: "idle", needsInput: { message: "x" } }), "needs");
  assert.equal(terminalStatus({ status: "stopped", live: false, exitCode: 0 }), "stopped");
  assert.equal(terminalStatus({ status: "stopped", live: false, exitCode: 1 }), "failed");
  assert.equal(terminalStatus(null), "stopped");
});

test("buildAgents, groupAgents and fleetCounts: the agents are the terminals only, needs-you first inside a project, other folders apart", async () => {
  const { buildAgents, groupAgents, fleetCounts } = await lib("fleet.js");
  const terminals = [{ id: "t1", name: "claude Byx", cwd: "C:\\p\\byx", status: "idle", needsInput: { message: "run npm test?" }, account: "work", model: "opus", pid: 9, permissionMode: "default", live: true, lastActiveAt: 9 },
    { id: "t2", name: "old", cwd: "C:\\elsewhere", status: "stopped", live: false, exitCode: 0, account: "spare" },
    { id: "t3", name: "busy", cwd: "C:\\p\\byx", status: "busy", live: true, account: "default", lastActiveAt: 8 },
    { id: "t4", name: "resting", cwd: "C:\\p\\byx", status: "idle", live: true, account: "default", lastActiveAt: 1 },
    { id: "t5", name: "inv", cwd: "D:\\projects\\inventory-app", status: "idle", live: true, account: "spare", lastActiveAt: 3 },
    { id: "t6", name: "scratch", cwd: "E:\\tmp\\scratch", status: "idle", live: true, account: "spare", lastActiveAt: 2 }];
  const agents = buildAgents({ terminals });
  assert.equal(agents.length, 6); assert.ok(agents.every((x) => x.kind === "claude" && x.source === "terminal"), "no old-agent agents exist any more");
  assert.deepEqual(buildAgents({}), []); assert.deepEqual(buildAgents({ terminals: null }), []);
  const t = agents.find((x) => x.key === "tt1"); assert.equal(t.status, "needs"); assert.equal(t.account, "work"); assert.equal(t.accountKnown, true);
  const g = groupAgents(agents, projects);
  assert.deepEqual(g.groups.map((x) => x.name), ["byx", "inventory-app"]);
  assert.deepEqual(g.groups[0].agents.map((x) => x.status), ["needs", "running", "idle"], "needs you first, then running, then idle");
  assert.ok(g.others.some((x) => x.name === "scratch") && g.others.some((x) => x.name === "elsewhere"));
  const c = fleetCounts(agents); assert.equal(c.all, 6); assert.equal(c.needs, 1); assert.equal(c.claude, 6); assert.equal(c.earlier, undefined, "no old-agent bucket");
});

test("filterAgents and filterCounts: live follows the process, filters combine, and each count is what a click would show", async () => {
  const { buildAgents, filterAgents, filterCounts } = await lib("fleet.js");
  const agents = buildAgents({ terminals: [
    { id: "a", status: "idle", live: true, account: "work" }, { id: "b", status: "busy", live: true, account: "spare" },
    { id: "c", status: "idle", live: true, needsInput: { message: "ok?" }, account: "spare" }, { id: "d", status: "stopped", live: false, account: "work" },
    { id: "e", status: "stopped", live: false, exitCode: 1, account: "" }] });
  const ids = (f) => filterAgents(agents, f).map((x) => x.id).join("");
  assert.equal(ids(), "abcde"); assert.equal(ids({ state: "live" }), "abc"); assert.equal(ids({ state: "needs" }), "c"); assert.equal(ids({ state: "stopped" }), "de", "a failed terminal is not running either");
  assert.equal(ids({ account: "spare" }), "bc"); assert.equal(ids({ state: "live", account: "work" }), "a"); assert.equal(ids({ account: "unknown" }), "e");
  assert.equal(ids({ state: "from-an-old-version" }), "abcde", "an unknown saved state filters nothing");
  const n = filterCounts(agents, { state: "live", account: "spare" });
  assert.deepEqual(n.states, { all: 2, live: 2, needs: 1, stopped: 0 });
  assert.deepEqual(n.accounts, { all: 3, work: 1, spare: 2, unknown: 0 }, "an account with nothing in this state stays selectable");
  assert.deepEqual(filterAgents(null), []);
});

test("sessions running outside Byx: one agent each, counted as live and running, never offered a plain Resume, and no conversation listed twice", async () => {
  const { buildAgents, terminalStatus, filterAgents, filterCounts, fleetCounts } = await lib("fleet.js");
  const terminals = [
    { id: "t1", name: "mine", status: "idle", live: true, pid: 10, account: "spare" },
    { id: "t2", name: "imported", cwd: "C:\\p", status: "stopped", live: false, account: "work", outside: { pid: 77, account: "work", since: 5 } },
    { id: "t3", name: "plain stopped", status: "stopped", live: false, account: "work" }];
  const outside = [{ sid: "s-1", name: "from a terminal", cwd: "C:\\Users\\you\\projects\\proj", pid: 88, account: "default", startedAt: 9 }, null, { name: "no sid" }];
  const agents = buildAgents({ terminals, outside });
  assert.equal(agents.length, 4, "three terminal rows plus one outside session; the malformed entries are dropped");
  const row = agents.find((a) => a.id === "t2"), solo = agents.find((a) => a.source === "outside");
  assert.equal(row.status, "running", "a stopped row whose conversation is open outside shows as running"); assert.equal(row.live, true); assert.equal(row.pid, 77); assert.equal(row.outsideInfo.pid, 77);
  assert.equal(agents.find((a) => a.id === "t3").live, false); assert.equal(agents.find((a) => a.id === "t3").outsideInfo, null);
  assert.deepEqual({ key: solo.key, title: solo.title, account: solo.account, status: solo.status, live: solo.live, pid: solo.pid, terminal: solo.terminal, cwd: solo.cwd }, { key: "os-1", title: "from a terminal", account: "default", status: "running", live: true, pid: 88, terminal: null, cwd: "C:\\Users\\you\\projects\\proj" });
  assert.equal(terminalStatus({ status: "stopped", live: false, outside: { pid: 1 } }), "running"); assert.equal(terminalStatus({ status: "idle", live: true, outside: { pid: 1 } }), "idle", "a terminal Byx runs is judged by its own state");
  assert.equal(terminalStatus({ status: "stopped", live: false, needsInput: { message: "x" }, outside: { pid: 1 } }), "needs");
  assert.deepEqual(filterAgents(agents, { state: "live" }).map((a) => a.key).sort(), ["os-1", "tt1", "tt2"], "Live counts the outside session and the outside row, the same as the This computer chip");
  assert.deepEqual(filterAgents(agents, { state: "stopped" }).map((a) => a.id), ["t3"]);
  assert.deepEqual(filterCounts(agents).states, { all: 4, live: 3, needs: 0, stopped: 1 });
  assert.equal(fleetCounts(agents).running, 2, "the two outside ones are running; the idle terminal is not");
  assert.deepEqual(buildAgents({ terminals: [] }), []); assert.equal(buildAgents({ terminals: null, outside: null }).length, 0);
});

test("the Fleet page offers Take over and Stop, never a plain Resume, for a session running outside Byx, and says why", () => {
  const fs = require("fs"), src = fs.readFileSync(path.join(__dirname, "..", "web", "src", "ui", "fleet.js"), "utf8");
  // R14: the drawer is now the agent detail sheet (openAgent), and its actions sit in the sheet's foot
  assert.match(src, /a\.outsideInfo \? h\("div", \{ class: "fd-note fd-note--needs" \}, h\("b", null, \.\.\.byxText\("Running outside Byx"\)\)/, "the sheet explains it");
  assert.match(src, /else if \(a\.outsideInfo\) foot\.push\(stopButton\(a, \{ at: "drawer", after: done \}\), takeOverButton\(a, "ghost", "drawer", done\)\);\s*else if \(t\) foot\.push\(button\("Resume"/, "an outside row in the sheet offers Take over and Stop, not a plain Resume");
  assert.match(src, /a\.outsideInfo && !t\.live \? takeOverButton\(a, "ghost", "row"\)/, "the Terminals tab offers Take over, not a plain Resume, either");
  assert.match(src, /if \(t\) foot\.push\(h\("a"/, "Open chat is only for a session with a terminal row (an outside-only session has Stop and Take over, no Open chat)");
  assert.match(src, /killOutsideTerminal\(tg\.sid\)/, "an outside Stop goes to kill-outside by conversation id"); assert.match(src, /openStopAll/, "the header has Stop all live");
  assert.match(src, /liveCount: agents\.filter\(\(a\) => a\.live && a\.source !== "linked"\)\.length/, "the This computer card counts this computer's live agents (a Linked Server's chats are on its own card)");
  assert.match(src, /r\.ok === false\) say\(/, "a refused resume says why");
});

test("syncFleetFilters: the saved Fleet state and account are re-read when the page is shown; unknown means all, nothing saved keeps the current choice", async () => {
  const { syncFleetFilters } = await lib("fleet.js");
  const store = (o) => (k) => (k in o ? o[k] : null);
  assert.deepEqual(syncFleetFilters(store({ "byx.v2.fleet.state": "live" }), { state: "all", account: "all" }), { state: "live", account: "all" }, "the sidebar badge sets live, the page picks it up");
  assert.deepEqual(syncFleetFilters(store({ "byx.v2.fleet.state": "needs", "byx.v2.fleet.account": "alpha" }), { state: "live", account: "all" }), { state: "needs", account: "alpha" });
  assert.equal(syncFleetFilters(store({ "byx.v2.fleet.state": "bogus" }), { state: "live" }).state, "all", "an unknown value is all, as at start-up");
  assert.deepEqual(syncFleetFilters(store({}), { state: "stopped", account: "beta" }), { state: "stopped", account: "beta" }, "nothing saved (or no storage): the current choice stays");
  assert.deepEqual(syncFleetFilters(store({}), undefined), { state: "all", account: "all" });
  const src = require("fs").readFileSync(path.join(__dirname, "..", "web", "src", "ui", "fleet.js"), "utf8");
  assert.match(src, /update\(st\) \{ last = st; \(\{ state: stateFilter \} = syncFleetFilters\(/, "every show of the page re-reads the saved state filter (R14: the account filter row is gone; By account is a grouping now)");
});

test("the dead byx-session code is gone from the web libs: no chatAccount, no agentAttached, buildAgents ignores a sessions argument", async () => {
  const f = await lib("fleet.js"), g = await lib("group.js");
  assert.equal(f.agentAttached, undefined); assert.equal(g.chatAccount, undefined);
  assert.deepEqual(f.buildAgents({ sessions, terminals: [] }), [], "earlier sessions are never agents");
  const fs = require("fs"), root = path.join(__dirname, "..", "web", "src");
  for (const file of ["app.js", "ui/panel.js", "ui/fleet.js", "lib/mentionData.js", "ui/mention.js"]) assert.doesNotMatch(fs.readFileSync(path.join(root, file), "utf8"), /chatAcc\b|chatAccount/, file + " no longer reads the dead chatAcc map");
  assert.doesNotMatch(fs.readFileSync(path.join(root, "app.js"), "utf8"), /sessions: \[\]/, "the store has no always-empty sessions list");
});

test("sharedSummary counts a project's own ticked skills and memory, and a kind a build adds", async () => {
  const { sharedSummary } = await lib("fleet.js"), { addKind } = await lib("ticks.js");
  const data = { "project:p": [{ type: "skill", id: "a", mode: "on" }, { type: "skill", id: "b", mode: "on" }, { type: "widget", id: "w", mode: "on" }, { type: "memory", id: "m", mode: "on" }, { type: "skill", id: "c", mode: "off" }] };
  assert.equal(sharedSummary(data, "p"), "2 skills · 1 memory shared", "a kind nobody added is not counted"); assert.equal(sharedSummary(data, "q"), "");
  addKind({ type: "widget", gate: "workflows", one: "widget" });
  assert.equal(sharedSummary(data, "p"), "2 skills · 1 widget · 1 memory shared");
});

test("filterSkills: search, Active (attached anywhere) and Not attached", async () => {
  const { filterSkills } = await lib("fleet.js");
  const skills = [{ id: "ui-check", name: "ui-check", description: "Verify UI" }, { id: "ship", name: "ship", description: "PR and merge" }, { id: "idle", name: "idle", description: "" }];
  const data = { everywhere: [{ type: "skill", id: "ship", mode: "on" }], "chat:1": [{ type: "skill", id: "ui-check", mode: "on" }] };
  assert.deepEqual(filterSkills(skills, data, { chip: "active" }).map((s) => s.id), ["ui-check", "ship"]);
  assert.deepEqual(filterSkills(skills, data, { chip: "off" }).map((s) => s.id), ["idle"]);
  assert.deepEqual(filterSkills(skills, data, { q: "MERGE" }).map((s) => s.id), ["ship"]);
});

test("serverState reads the status the API really sends (state, not ok)", async () => {
  const { serverState } = await lib("servers.js");
  assert.deepEqual(serverState({ alias: "a", status: null }), { ok: false, tried: false, label: "not checked yet", at: 0 });
  assert.deepEqual(serverState({ status: { state: "online", at: 5 } }), { ok: true, tried: true, label: "reachable", at: 5 });
  const off = serverState({ status: { state: "offline", error: "Unreachable (timed out)", at: 9 } });
  assert.equal(off.ok, false); assert.equal(off.tried, true); assert.equal(off.label, "not reachable (Unreachable (timed out))");
  assert.equal(serverState({ status: { state: "error", error: "Key rejected, or it needs a passphrase" } }).ok, false);
});

// ---- Stop and Stop all live
test("stopTarget, liveSet and stopAllMessage: Stop is offered only for live agents, by the right route, and Stop all counts what it will close", async () => {
  const { buildAgents, stopTarget, liveSet, stopAllMessage } = await lib("fleet.js");
  const SID = "aaaaaaaa-0000-4000-8000-000000000001", SID2 = "aaaaaaaa-0000-4000-8000-000000000002";
  const agents = buildAgents({
    terminals: [
      { id: "t1", name: "mine", cwd: "C:\\p", live: true, status: "idle", sid: "s1" },                                          // a terminal Byx runs
      { id: "t2", name: "resting", cwd: "C:\\p", live: false, status: "stopped", sid: "s2" },                                  // stopped, nothing outside: not live
      { id: "t3", name: "reopened", cwd: "C:\\p", live: false, status: "stopped", sid: SID2, outside: { pid: 55 } },           // stopped here, but its conversation is open outside Byx
    ],
    outside: [{ sid: SID, pid: 44, cwd: "C:\\p", name: "elsewhere", account: "alpha" }, { name: "no id" }],
  });
  const by = (id) => agents.find((a) => a.id === id);
  assert.deepEqual(stopTarget(by("t1")), { kind: "terminal", id: "t1" });
  assert.equal(stopTarget(by("t2")), null, "a stopped agent has no Stop");
  assert.deepEqual(stopTarget(by("t3")), { kind: "outside", sid: SID2 }, "a stopped row whose conversation runs outside is closed by conversation id");
  assert.deepEqual(stopTarget(by(SID)), { kind: "outside", sid: SID });
  assert.equal(stopTarget(null), null); assert.equal(stopTarget({}), null);
  assert.equal(stopTarget({ live: true, source: "terminal", terminal: { live: false }, outsideInfo: null }), null, "live but with nothing to close: no button");

  const set = liveSet(agents);
  assert.deepEqual(set.terminals.map((a) => a.id), ["t1"]); assert.deepEqual(set.outside.map((a) => a.id).sort(), [SID, "t3"].sort()); assert.equal(set.total, 3);
  assert.deepEqual(liveSet(null), { terminals: [], outside: [], total: 0 }); assert.equal(liveSet([by("t2")]).total, 0);

  assert.equal(stopAllMessage({ ok: true, stopped: 2, closed: 1, failed: [] }), "Stopped 2 terminals and closed 1 outside session.");
  assert.equal(stopAllMessage({ ok: true, stopped: 1, closed: 0, failed: [] }), "Stopped 1 terminal.");
  assert.equal(stopAllMessage({ ok: true, stopped: 0, closed: 0, failed: [] }), "Nothing was live.");
  assert.match(stopAllMessage({ ok: true, stopped: 1, closed: 0, failed: [{ kind: "outside", sid: SID, name: "elsewhere", error: "could not close it" }] }), /1 could not be stopped: elsewhere \(could not close it\)/);
  assert.equal(stopAllMessage({ ok: false, error: "not allowed" }), "not allowed"); assert.equal(stopAllMessage(null), "Could not stop the live agents.");
});


// ---- Linked Server chats in Fleet (lib/fleet.js remoteAgents), the "ago" wording, and the card's working count
const REMOTE_NOW = 1_800_000_000_000;
const remoteMachines = async () => {
  const M = await lib("machines.js");
  return M.normalizeMachines([
    { id: "studio", name: "Studio", status: "connected", lastSeen: REMOTE_NOW, chats: [
      { id: "t1", name: "Build site", cwd: "/w/site", project: "site", status: "running", lastAt: REMOTE_NOW - 1000, started: REMOTE_NOW - 60000, account: "work" },
      { id: "t2", name: "Ask me", cwd: "/w/site", status: "needs_you", lastAt: REMOTE_NOW - 2000, started: REMOTE_NOW - 60000 },
      { id: "t3", name: "Done chat", cwd: "/w/api", status: "idle", lastAt: REMOTE_NOW - 3000, started: REMOTE_NOW - 60000 }] },
    { id: "attic", name: "Attic", status: "offline", lastSeen: REMOTE_NOW - 3600000, chats: [{ id: "t4", name: "Old run", cwd: "/w/old", status: "running", lastAt: REMOTE_NOW - 7200000, started: REMOTE_NOW - 9000000 }] },
  ]);
};

test("remoteAgents: every Linked Server chat is a linked agent with a machine tag; an offline Server's chats are stopped, \"not connected\", and never counted", async () => {
  const F = await lib("fleet.js"), machines = await remoteMachines();
  const remote = F.remoteAgents(machines);
  assert.equal(remote.length, 4);
  assert.ok(remote.every((a) => a.source === "linked" && a.machine && a.machine.id && a.machine.name && a.href === "#/sessions/" + encodeURIComponent(a.id)));
  const by = (id) => remote.find((a) => a.id === id);
  assert.deepEqual([by("studio~t1").status, by("studio~t2").status, by("studio~t3").status], ["running", "needs", "idle"]);
  assert.equal(by("studio~t1").key, "rstudio~t1"); assert.deepEqual(by("studio~t1").machine, { id: "studio", name: "Studio" }); assert.equal(by("studio~t1").account, "work");
  assert.equal(by("attic~t4").status, "stopped"); assert.equal(by("attic~t4").note, "not connected"); assert.equal(F.nowText(by("attic~t4")), "not connected");
  const local = F.buildAgents({ terminals: [], outside: [] });
  const all = F.markReady(local.concat(remote), (id) => id === "studio~t3");
  const sum = F.fleetSummary(all);
  assert.deepEqual(sum.slice(0, 3).map((c) => [c.label, c.n]), [["Needs you", "1"], ["Working", "1"], ["Ready to look at", "1"]], "the offline running chat is not counted");
  const ls = F.liveSet(all); assert.equal(ls.total, 0, "Stop all never reaches a Server");
  for (const a of all) assert.equal(F.stopTarget(a), null);
  assert.deepEqual(F.remoteAgents([]), []);
});

test("machineCards: a Linked Server says N live, adds N working only when that differs, and a card seen just now says \"just now\"", async () => {
  const F = await lib("fleet.js"), G = await lib("group.js"), machines = await remoteMachines();
  const c = F.machineCards({ mode: "desktop", linked: machines, now: REMOTE_NOW });
  assert.deepEqual(c.cards[1].facts, ["3 live · 1 working", "just now"]);
  assert.equal(c.cards[2].facts[0], "not connected");
  assert.match(c.cards[2].facts[1], /^1h ago$/);
  const same = F.machineCards({ mode: "desktop", linked: [{ id: "m1", name: "Box", status: "connected", chats: [{ status: "running" }, { status: "stopped" }] }], now: REMOTE_NOW });
  assert.equal(same.cards[1].facts[0], "1 live");
  assert.equal(G.ago(REMOTE_NOW - 5000, REMOTE_NOW), "just now"); assert.equal(G.ago(REMOTE_NOW - 5 * 60000, REMOTE_NOW), "5m ago"); assert.equal(G.ago(0, REMOTE_NOW), "");
  const t = F.machineCards({ mode: "server", devices: [{ id: "d", name: "PC", paired: true, lastSync: REMOTE_NOW - 1000 }], servers: [{ alias: "a", status: { state: "online", at: REMOTE_NOW } }], now: REMOTE_NOW });
  for (const card of t.cards) for (const f of card.facts) assert.doesNotMatch(f, /now ago/);
});
test("the chat column grows from 760 px to 1100 px with its pane, by percent (no container query, so rows do not lay out again with the window)", () => {
  const css = require("fs").readFileSync(require("path").join(__dirname, "..", "web", "src", "chat.css"), "utf8");
  assert.match(css, /\.log > \* \{[^}]*--chat-col: clamp\(760px, 64%, 1100px\)/);
  assert.match(css, /\.dock-in \{[^}]*--chat-col: clamp\(760px, 64%, 1100px\)/);
  assert.doesNotMatch(css, /container-type/, "no container query on the chat body or the dock");
});


test("background work: an idle chat with open sub-agents, jobs or monitors is running, and its label lists every kind", async () => {
  const { terminalStatus, backgroundText, buildAgents, nowText, fleetCounts } = await lib("fleet.js");
  const idle = (b) => ({ status: "idle", live: true, background: b });
  assert.equal(terminalStatus(idle({ agents: 0, jobs: 2, monitors: 0 })), "running");
  assert.equal(terminalStatus(idle({ agents: 0, jobs: 0, monitors: 0 })), "idle", "back to idle when the work ends");
  assert.equal(terminalStatus({ status: "idle", live: true }), "idle", "a server that sends no background field changes nothing");
  assert.equal(terminalStatus({ status: "needs_you", background: { agents: 1, jobs: 0, monitors: 0 } }), "needs", "a question still wins");
  assert.equal(terminalStatus({ status: "stopped", live: false, background: { agents: 1, jobs: 0, monitors: 0 } }), "stopped", "background work does not outlive its process");
  assert.equal(backgroundText({ background: { agents: 0, jobs: 2, monitors: 0 } }), "2 background jobs");
  assert.equal(backgroundText({ background: { agents: 1, jobs: 0, monitors: 0 } }), "1 sub-agent");
  assert.equal(backgroundText({ background: { agents: 0, jobs: 0, monitors: 1 } }), "1 monitor");
  assert.equal(backgroundText({ background: { agents: 1, jobs: 2, monitors: 0 } }), "1 sub-agent, 2 background jobs");
  assert.equal(backgroundText({ background: { agents: 2, jobs: 1, monitors: 3 } }), "2 sub-agents, 1 background job, 3 monitors");
  assert.equal(backgroundText({ background: { agents: 0, jobs: 0, monitors: 0 } }), "");
  assert.equal(backgroundText({}), ""); assert.equal(backgroundText(null), "");
  const a = buildAgents({ terminals: [{ id: "t1", name: "x", cwd: "C:\\p", status: "idle", live: true, background: { agents: 1, jobs: 2, monitors: 0 } }, { id: "t2", name: "y", cwd: "C:\\p", status: "idle", live: true }] });
  assert.deepEqual(a.map((x) => x.status), ["running", "idle"]);
  assert.equal(nowText(a[0]), "Running · 1 sub-agent, 2 background jobs");
  assert.equal(nowText({ ...a[0], status: "running", terminal: { status: "running", background: { agents: 0, jobs: 0, monitors: 1 } } }), "Running · 1 monitor", "also while the main turn runs");
  assert.equal(fleetCounts(a).running, 1, "the Working count includes it");
});
