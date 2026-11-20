// Pure logic behind the v2 Fleet, Library and attach picker (web/src/lib/ticks.js and fleet.js).
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const server = require("../v2/attachments");

const projects = [{ name: "pi-web", path: "C:\\p\\pi-web" }, { name: "game-tools", path: "D:\\work\\game-tools" }, { name: "idle-proj", path: "D:\\work\\idle-proj" }];
const sessions = [
  { id: "1", file: "C:\\s\\a.jsonl", name: "Redesign", cwd: "C:\\p\\pi-web", alive: true, running: true, lastAt: 5 },
  { id: "2", file: "C:\\s\\b.jsonl", name: "Engine tests", cwd: "C:\\p\\pi-web", alive: true, lastAt: 4 },
  { id: "3", name: "Picker", cwd: "D:\\work\\game-tools", alive: true, lastAt: 3 },
  { id: "4", name: "Scratch", cwd: "E:\\tmp\\scratch", alive: true, lastAt: 2 },
];

// ---- parity with the server's resolver (the front end must show exactly what the server enforces)
test("resolveView and summarizeScope agree with the server's resolve and summarize on random data", async () => {
  const { resolveView, summarizeScope } = await lib("ticks.js");
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const scopes = ["everywhere", "project:pi-web", "project:game-tools", "chat:A", "chat:B", "chat:C"];
  const items = [["skill", "ui-check"], ["skill", "ship"], ["workflow", "wf1"], ["memory", "project"]];
  for (let round = 0; round < 200; round++) {
    const data = {};
    for (const s of scopes) { const list = items.filter(() => rnd(3) === 0).map(([type, id]) => ({ type, id, mode: rnd(4) === 0 ? "off" : "on" })); if (list.length) data[s] = list; }
    for (const view of [{ project: "pi-web", chats: ["A", "Z"] }, { project: null, chats: ["B"] }, { project: "game-tools", chats: [] }, {}]) {
      assert.deepEqual(resolveView(data, view), server.resolve(data, view), JSON.stringify([data, view]));
    }
    for (const [scope, o] of [["everywhere", {}], ["project:pi-web", { children: ["chat:A", "chat:B"], above: ["everywhere"] }]]) {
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
    "project:pi-web": [{ type: "skill", id: "ui-check", mode: "on" }],
    "chat:C:\\s\\b.jsonl": [{ type: "skill", id: "ui-check", mode: "off" }],
    "chat:3": [{ type: "skill", id: "ui-check", mode: "on" }],
  };
  const more = [...sessions, { id: "5", name: "Sync", cwd: "D:\\work\\game-tools", alive: true, lastAt: 1 }];   // a second game-tools chat so the project reads partial
  const rows = treeRows({ data, type: "skill", id: "ui-check", sessions: more, projects });
  const by = Object.fromEntries(rows.filter((r) => r.label).map((r) => [r.label, r]));
  assert.equal(rows[0].kind, "g"); assert.equal(rows[0].level, "everywhere"); assert.equal(rows[0].state, "partial", "some places have it, everywhere does not");
  assert.equal(by["pi-web"].state, "ticked"); assert.match(by["pi-web"].meta, /ticked · 2 chats/);
  assert.equal(by["Redesign"].state, "inherited"); assert.equal(by["Redesign"].meta, "via pi-web");
  assert.equal(by["Engine tests"].state, "excluded"); assert.equal(by["Engine tests"].meta, "excluded here");
  assert.equal(by["game-tools"].state, "partial"); assert.equal(by["game-tools"].meta, "1 of 2 chats");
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
  const data = { "project:pi-web": [{ type: "skill", id: "s", mode: "on" }], "chat:C:\\s\\b.jsonl": [{ type: "skill", id: "s", mode: "off" }] };
  const ss = [...sessions, { id: "9", name: "Gone", cwd: "C:\\p\\pi-web", alive: false }];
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
  const terminals = [{ id: "t1", name: "claude pi-web", cwd: "C:\\p\\pi-web", status: "idle", needsInput: { message: "run npm test?" }, account: "work", model: "opus", pid: 9, permissionMode: "default", live: true, lastActiveAt: 9 },
    { id: "t2", name: "old", cwd: "C:\\elsewhere", status: "stopped", live: false, exitCode: 0, account: "personal" },
    { id: "t3", name: "busy", cwd: "C:\\p\\pi-web", status: "busy", live: true, account: "spare", lastActiveAt: 8 },
    { id: "t4", name: "resting", cwd: "C:\\p\\pi-web", status: "idle", live: true, account: "spare", lastActiveAt: 1 },
    { id: "t5", name: "fort", cwd: "D:\\work\\game-tools", status: "idle", live: true, account: "personal", lastActiveAt: 3 },
    { id: "t6", name: "scratch", cwd: "E:\\tmp\\scratch", status: "idle", live: true, account: "personal", lastActiveAt: 2 }];
  const agents = buildAgents({ terminals });
  assert.equal(agents.length, 6); assert.ok(agents.every((x) => x.kind === "claude" && x.source === "terminal"), "no pi agents exist any more");
  assert.deepEqual(buildAgents({}), []); assert.deepEqual(buildAgents({ terminals: null }), []);
  const t = agents.find((x) => x.key === "tt1"); assert.equal(t.status, "needs"); assert.equal(t.account, "work"); assert.equal(t.accountKnown, true);
  const g = groupAgents(agents, projects);
  assert.deepEqual(g.groups.map((x) => x.name), ["pi-web", "game-tools"]);
  assert.deepEqual(g.groups[0].agents.map((x) => x.status), ["needs", "running", "idle"], "needs you first, then running, then idle");
  assert.ok(g.others.some((x) => x.name === "scratch") && g.others.some((x) => x.name === "elsewhere"));
  const c = fleetCounts(agents); assert.equal(c.all, 6); assert.equal(c.needs, 1); assert.equal(c.claude, 6); assert.equal(c.pi, undefined, "no pi bucket");
});

test("filterAgents and filterCounts: live follows the process, filters combine, and each count is what a click would show", async () => {
  const { buildAgents, filterAgents, filterCounts } = await lib("fleet.js");
  const agents = buildAgents({ terminals: [
    { id: "a", status: "idle", live: true, account: "work" }, { id: "b", status: "busy", live: true, account: "personal" },
    { id: "c", status: "idle", live: true, needsInput: { message: "ok?" }, account: "personal" }, { id: "d", status: "stopped", live: false, account: "work" },
    { id: "e", status: "stopped", live: false, exitCode: 1, account: "" }] });
  const ids = (f) => filterAgents(agents, f).map((x) => x.id).join("");
  assert.equal(ids(), "abcde"); assert.equal(ids({ state: "live" }), "abc"); assert.equal(ids({ state: "needs" }), "c"); assert.equal(ids({ state: "stopped" }), "de", "a failed terminal is not running either");
  assert.equal(ids({ account: "personal" }), "bc"); assert.equal(ids({ state: "live", account: "work" }), "a"); assert.equal(ids({ account: "unknown" }), "e");
  assert.equal(ids({ state: "from-an-old-version" }), "abcde", "an unknown saved state filters nothing");
  const n = filterCounts(agents, { state: "live", account: "personal" });
  assert.deepEqual(n.states, { all: 2, live: 2, needs: 1, stopped: 0 });
  assert.deepEqual(n.accounts, { all: 3, work: 1, personal: 2, unknown: 0 }, "an account with nothing in this state stays selectable");
  assert.deepEqual(filterAgents(null), []);
});

test("sessions running outside pi-web: one agent each, counted as live and running, never offered Stop or Resume, and no conversation listed twice", async () => {
  const { buildAgents, terminalStatus, filterAgents, filterCounts, fleetCounts } = await lib("fleet.js");
  const terminals = [
    { id: "t1", name: "mine", status: "idle", live: true, pid: 10, account: "personal" },
    { id: "t2", name: "imported", cwd: "C:\\p", status: "stopped", live: false, account: "work", outside: { pid: 77, account: "work", since: 5 } },
    { id: "t3", name: "plain stopped", status: "stopped", live: false, account: "work" }];
  const outside = [{ sid: "s-1", name: "from a terminal", cwd: "C:\\work\\proj", pid: 88, account: "spare", startedAt: 9 }, null, { name: "no sid" }];
  const agents = buildAgents({ terminals, outside });
  assert.equal(agents.length, 4, "three terminal rows plus one outside session; the malformed entries are dropped");
  const row = agents.find((a) => a.id === "t2"), solo = agents.find((a) => a.source === "outside");
  assert.equal(row.status, "running", "a stopped row whose conversation is open outside shows as running"); assert.equal(row.live, true); assert.equal(row.pid, 77); assert.equal(row.outsideInfo.pid, 77);
  assert.equal(agents.find((a) => a.id === "t3").live, false); assert.equal(agents.find((a) => a.id === "t3").outsideInfo, null);
  assert.deepEqual({ key: solo.key, title: solo.title, account: solo.account, status: solo.status, live: solo.live, pid: solo.pid, terminal: solo.terminal, cwd: solo.cwd }, { key: "os-1", title: "from a terminal", account: "spare", status: "running", live: true, pid: 88, terminal: null, cwd: "C:\\work\\proj" });
  assert.equal(terminalStatus({ status: "stopped", live: false, outside: { pid: 1 } }), "running"); assert.equal(terminalStatus({ status: "idle", live: true, outside: { pid: 1 } }), "idle", "a terminal pi-web runs is judged by its own state");
  assert.equal(terminalStatus({ status: "stopped", live: false, needsInput: { message: "x" }, outside: { pid: 1 } }), "needs");
  assert.deepEqual(filterAgents(agents, { state: "live" }).map((a) => a.key).sort(), ["os-1", "tt1", "tt2"], "Live counts the outside session and the outside row, the same as the This computer chip");
  assert.deepEqual(filterAgents(agents, { state: "stopped" }).map((a) => a.id), ["t3"]);
  assert.deepEqual(filterCounts(agents).states, { all: 4, live: 3, needs: 0, stopped: 1 });
  assert.equal(fleetCounts(agents).running, 2, "the two outside ones are running; the idle terminal is not");
  assert.deepEqual(buildAgents({ terminals: [] }), []); assert.equal(buildAgents({ terminals: null, outside: null }).length, 0);
});

test("the Fleet page offers no Stop or Resume for a session running outside pi-web, and says why", () => {
  const fs = require("fs"), src = fs.readFileSync(path.join(__dirname, "..", "web", "src", "ui", "fleet.js"), "utf8");
  assert.match(src, /outsideNote\(a\)/, "the drawer explains it"); assert.match(src, /a\.outsideInfo \? takeOverButton\(a\) : button\("Resume"/, "an outside row in the drawer offers Take over, not a plain Resume");
  assert.match(src, /a\.outsideInfo \? \[h\("span", \{ class: "empty-note"/, "the Terminals tab offers Take over, not a plain Resume, either");
  assert.match(src, /if \(t\) put\(actions/, "an outside-only session has no actions at all (no Stop, no Open chat)");
  assert.match(src, /agentsOf\(st\)\.filter\(\(a\) => a\.live\)/, "the This computer chip counts the same live agents the Live filter shows");
  assert.match(src, /r\.ok === false\) say\(/, "a refused resume says why");
});

test("the dead pi-session code is gone from the web libs: no chatAccount, no agentAttached, buildAgents ignores a sessions argument", async () => {
  const f = await lib("fleet.js"), g = await lib("group.js");
  assert.equal(f.agentAttached, undefined); assert.equal(g.chatAccount, undefined);
  assert.deepEqual(f.buildAgents({ sessions, terminals: [] }), [], "pi sessions are never agents");
  const fs = require("fs"), root = path.join(__dirname, "..", "web", "src");
  for (const file of ["app.js", "ui/panel.js", "ui/fleet.js", "lib/mentionData.js", "ui/mention.js"]) assert.doesNotMatch(fs.readFileSync(path.join(root, file), "utf8"), /chatAcc\b|chatAccount/, file + " no longer reads the dead chatAcc map");
  assert.doesNotMatch(fs.readFileSync(path.join(root, "app.js"), "utf8"), /sessions: \[\]/, "the store has no always-empty sessions list");
});

test("sharedSummary counts a project's own ticked skills, workflows and memory", async () => {
  const { sharedSummary } = await lib("fleet.js");
  const data = { "project:p": [{ type: "skill", id: "a", mode: "on" }, { type: "skill", id: "b", mode: "on" }, { type: "workflow", id: "w", mode: "on" }, { type: "skill", id: "c", mode: "off" }] };
  assert.equal(sharedSummary(data, "p"), "2 skills · 1 workflow shared"); assert.equal(sharedSummary(data, "q"), "");
});

test("accountStrip and accountRows join usage_all with the terminal login status", async () => {
  const { accountStrip, accountRows } = await lib("fleet.js");
  (await lib("accounts.js")).setAccounts(require("../accounts").publicList());          // the web client loads the server table at boot
  const st = { usageAll: [{ id: "spare", pct5h: 62, resetAt: 5, pct7d: 20 }, { id: "work", pct5h: 91 }], usageSections: [] };
  const strip = accountStrip(st);
  assert.deepEqual(strip.map((a) => a.id), ["spare", "work", "personal", "glm", "copilot"]);
  assert.equal(strip[0].pct, 62); assert.equal(strip[2].pct, null); assert.equal(strip[2].known, false);
  const rows = accountRows({ accountStatus: [{ name: "spare", loggedIn: true, email: "d@x.com" }, { name: "personal", loggedIn: false }] }, st);
  assert.deepEqual(rows.map((r) => r.id), ["spare", "personal", "work"]);
  assert.equal(rows[0].usage.pct, 62); assert.equal(rows[1].loggedIn, false); assert.equal(rows[2].loggedIn, null, "work has usage but no terminal status");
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
