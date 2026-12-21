// The Fleet page redesign (the list-and-detail page family): the pure shaping in web/src/lib/fleet.js. A machine in words (machineView: state, dot, the row's two lines,
// the detail's pill, last check and red note, all from real data only), the Machines groups (machineGroups: This machine first, then the folders, a Linked Server
// with its hosts, the rest), "x of y up", the header pill, the account pills, the Agents fold defaults, and #/fleet/<machine key> as a route. Neutral data only.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const NOW = 1795600000000, MIN = 60000;
const ssh = (alias, status) => ({ key: "ssh:" + alias, kind: "ssh", name: alias, s: { alias, status } });

test("machineView: an SSH host says Reachable, Not reached, Check failed or Not checked, with the system only once a check found it", async () => {
  const F = await lib("fleet.js");
  const up = F.machineView(ssh("lab-a", { state: "online", os: "linux", claude: { installed: true, version: "2.1.4" }, at: NOW - 3 * MIN }), { now: NOW });
  assert.deepEqual([up.state, up.dot, up.pill, up.note, up.tone, up.sub, up.checked, up.error], ["up", "dot--live", "Up", "Reachable", "dim", "ssh · Linux · 3m ago", "Checked 3m ago", ""]);
  assert.equal(up.kindLine, "SSH host · Linux · Claude Code 2.1.4");
  const mac = F.machineView(ssh("m", { state: "online", os: "macos", claude: { installed: false }, at: NOW - MIN }), { now: NOW });
  assert.equal(mac.sub, "ssh · macOS · 1m ago"); assert.equal(mac.kindLine, "SSH host · macOS · Claude Code not installed");
  const down = F.machineView(ssh("lab-b", { state: "offline", error: "Unreachable (timed out)", at: NOW - 3 * MIN, lastOk: NOW - 180 * MIN }), { now: NOW });
  assert.deepEqual([down.state, down.dot, down.pill, down.note, down.tone, down.sub], ["down", "dot--failed", "Not reached", "Not reached", "err", "ssh · 3m ago"]);
  assert.equal(down.error, "Could not reach it on the last check: Unreachable (timed out). Last worked 3h ago.");
  const plain = F.machineView(ssh("c", { state: "offline", at: NOW - MIN }), { now: NOW });
  assert.equal(plain.error, "Could not reach it on the last check. It may be off, or the network may be down.");
  const bad = F.machineView(ssh("d", { state: "error", error: "could not tell what this host runs", at: NOW - MIN }), { now: NOW });
  assert.deepEqual([bad.pill, bad.note], ["Check failed", "Check failed"]); assert.match(bad.error, /^ssh got in, but the check failed: could not tell what this host runs\.$/);
  const never = F.machineView(ssh("e", null), { now: NOW });
  assert.deepEqual([never.state, never.dot, never.note, never.sub, never.checked], ["unknown", "dot--stopped", "Not checked", "ssh · never checked", "Never checked"]);
  for (const v of [up, down, bad, never]) { assert.equal(v.live, 0, "Byx sees no chats on an SSH host"); assert.doesNotMatch(JSON.stringify(v), /CPU|RAM|%/); }
});

test("machineView: this machine counts its live chats (needs-you first), a Linked Server its own, a host through a Server and a paired device say what is known", async () => {
  const F = await lib("fleet.js");
  const agents = [{ live: true, status: "running", source: "terminal" }, { live: true, status: "needs", source: "terminal" }, { live: false, status: "stopped", source: "terminal" },
    { live: true, status: "running", source: "linked", machine: { id: "s1", name: "Studio" } }];
  const home = F.machineView({ key: "home", kind: "home", name: "This machine", conn: "open", mode: "server" }, { agents, now: NOW });
  assert.deepEqual([home.state, home.note, home.tone, home.live, home.checked], ["up", "1 needs you", "warn", 2, "Live"]);
  assert.equal(F.machineView({ key: "home", kind: "home", name: "x", conn: "open" }, { agents: agents.slice(0, 1) }).note, "1 running");
  assert.equal(F.machineView({ key: "home", kind: "home", name: "x", conn: "open" }, { agents: [] }).note, "Idle");
  const lost = F.machineView({ key: "home", kind: "home", name: "x", conn: "closed" }, {});
  assert.deepEqual([lost.state, lost.pill], ["down", "Not connected"]); assert.ok(lost.error);
  assert.equal(F.machineView({ key: "home", kind: "home", name: "x", conn: "connecting" }, {}).state, "up", "still connecting is not down");
  assert.equal(F.machineView({ key: "home", kind: "home", name: "x", mode: "desktop", conn: "open" }, {}).sub, "Desktop app · where this page comes from");
  const srv = { id: "s1", name: "Studio", status: "connected", version: "2.2.0" };
  const s1 = F.machineView({ key: "srv:s1", kind: "server", name: "Studio", m: srv }, { agents, now: NOW });
  assert.deepEqual([s1.state, s1.note, s1.tone, s1.sub], ["up", "1 running", "run", "Linked Server · version 2.2.0"]);
  const retry = F.machineView({ key: "srv:s1", kind: "server", name: "Studio", m: { ...srv, status: "reconnecting" } }, { now: NOW });
  assert.deepEqual([retry.state, retry.dot, retry.pill], ["retry", "dot--needs", "Retrying"]);
  const r = F.machineView({ key: "srv:s1/ssh:nas", kind: "rssh", name: "nas", m: srv }, { now: NOW });
  assert.deepEqual([r.state, r.note, r.sub], ["unknown", "Through Studio", "ssh · through Studio"]);
  assert.equal(F.machineView({ key: "srv:s1/ssh:nas", kind: "rssh", name: "nas", m: { ...srv, status: "offline" } }, {}).state, "down");
  const dev = F.machineView({ key: "dev:d1", kind: "device", name: "Desk PC", d: { id: "d1", paired: true, records: 2, lastSync: NOW - 5 * MIN } }, { now: NOW });
  assert.deepEqual([dev.state, dev.pill, dev.note, dev.sub], ["up", "Paired", "2 records", "Desktop app · synced 5m ago"]);
  assert.equal(F.agentMachineKey(agents[3]), "srv:s1"); assert.equal(F.agentMachineKey(agents[0]), "home");
});

test("machineGroups: Here first, then each folder (a nested one named by its path), a Linked Server with its hosts, and the rest as Machines; removed hosts left out", async () => {
  const F = await lib("fleet.js"), T = await lib("fleetTree.js");
  const machines = [{ key: "home", name: "This machine" }, { key: "ssh:a", name: "a" }, { key: "ssh:b", name: "b" }, { key: "ssh:c", name: "c" }, { key: "ssh:d", name: "d" },
    { key: "srv:s1", name: "Studio" }, { key: "srv:s1/ssh:nas", name: "nas" }];
  const entries = T.readTree(["f\tf1\t\tLab", "f\tf2\tf1\tWindows", "i\tssh:a\tf1", "i\tssh:b\tf2", "i\thome\tf1", "h\tssh:d"]);
  const groups = F.machineGroups(T.buildTree(machines, entries), { hidden: T.hiddenOf(entries) });
  assert.deepEqual(groups.map((g) => [g.key, g.name, g.rows.map((n) => n.key)]), [
    ["here", "Here", ["home"]], ["f:f1", "Lab", ["ssh:a"]], ["f:f2", "Lab › Windows", ["ssh:b"]], ["top", "Machines", ["ssh:c"]], ["srv:s1", "Studio", ["srv:s1", "srv:s1/ssh:nas"]]]);
  assert.ok(groups[1].folder && groups[1].folder.id === "f1", "a folder's group carries the folder (its menu, its drag target)");
  const shown = F.machineGroups(T.buildTree(machines, entries), { hidden: T.hiddenOf(entries), showHidden: true });
  assert.ok(shown.find((g) => g.key === "top").rows.some((n) => n.key === "ssh:d"), "Show removed hosts brings it back");
  const empty = F.machineGroups(T.buildTree(machines, T.readTree(["f\tf9\t\tSpare"])), {});
  assert.ok(empty.some((g) => g.key === "f:f9" && !g.rows.length), "an empty folder still shows (to drag machines into)");
  assert.deepEqual(F.machineGroups([], {}), [], "nothing at all: no groups");
  const views = new Map([["ssh:a", { state: "up" }], ["ssh:b", { state: "down" }]]);
  assert.equal(F.upText([{ key: "ssh:a" }, { key: "ssh:b" }], views), "1 of 2 up");
});

test("the Stopped group of the Agents tab starts folded", async () => {
  const F = await lib("fleet.js");
  assert.equal(F.isFolded({}, "s:stopped"), true); assert.equal(F.isFolded({ "s:stopped": false }, "s:stopped"), false);
  assert.equal(F.isFolded({}, "s:running"), false); assert.equal(F.isFolded({ "s:running": true }, "s:running"), true);
});

test("#/fleet/<machine key> is a route with the key (encoded, so a Server's host with its slash survives); #/fleet alone has none", async () => {
  const G = await lib("group.js");
  assert.deepEqual([G.parseRoute("#/fleet").dest, G.parseRoute("#/fleet").id], ["fleet", null]);
  const key = "srv:s1/ssh:nas", r = G.parseRoute("#/fleet/" + encodeURIComponent(key));
  assert.equal(r.dest, "fleet"); assert.equal(decodeURIComponent(r.id), key);
  assert.equal(G.parseRoute("#/fleet/home").id, "home");
});
