// Sidebar ordering and the "Live only" filter (web/src/lib/group.js). Pure functions, no DOM.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

const P = (n) => ({ name: n, path: "C:\\w\\" + n });
const projects = [P("alpha"), P("beta"), P("gamma"), P("idle")];
const S = (id, proj, lastAt, extra) => ({ id, cwd: "C:\\w\\" + proj, lastAt, alive: true, ...extra });

test("isLive is the badge's test: alive unless the process is stopped", async () => {
  const { isLive, statusOf } = await lib("group.js");
  assert.equal(isLive({ alive: true, running: true }), true);
  assert.equal(isLive({ alive: true, running: false }), true, "resting at its prompt is still live");
  assert.equal(isLive({ cstatus: "needs_you", alive: true }), true);
  assert.equal(isLive({}), true, "no alive flag: live, like the badge");
  assert.equal(isLive({ alive: false }), false);
  assert.equal(isLive(null), false);
  assert.equal(statusOf({ alive: false }), "stopped");
});

test("groupSessions: a project with a live chat comes before a newer one with none; recency inside each band", async () => {
  const { groupSessions } = await lib("group.js");
  const s = [
    S("a1", "alpha", 900, { alive: false }),            // newest, but stopped
    S("b1", "beta", 100),                                // oldest, live
    S("c1", "gamma", 500),                               // live, newer than beta
    S("c2", "gamma", 800, { alive: false }),
    S("o1", "scratch", 950),                             // not a project
  ];
  const m = groupSessions(s, projects);
  assert.deepEqual(m.groups.map((g) => g.name), ["gamma", "beta", "alpha"], "live groups first (gamma newer than beta), then the stopped-only group");
  assert.deepEqual(m.groups[0].sessions.map((x) => x.id), ["c1", "c2"], "live chat before a newer stopped one");
  assert.deepEqual(m.others.map((g) => g.name), ["scratch"]);
  assert.deepEqual(m.empty.map((p) => p.name), ["idle"]);
});

test("groupSessions: inside a group live chats lead, each band newest first", async () => {
  const { groupSessions } = await lib("group.js");
  const m = groupSessions([S("s1", "alpha", 10, { alive: false }), S("l1", "alpha", 20), S("s2", "alpha", 30, { alive: false }), S("l2", "alpha", 5)], projects);
  assert.deepEqual(m.groups[0].sessions.map((x) => x.id), ["l1", "l2", "s2", "s1"]);
});

test("groupSessions: other folders are ordered live-first too, and still come after projects", async () => {
  const { groupSessions } = await lib("group.js");
  const m = groupSessions([S("x1", "zzz", 900, { alive: false }), S("y1", "yyy", 100), S("a1", "alpha", 1, { alive: false })], projects);
  assert.deepEqual(m.groups.map((g) => g.name), ["alpha"]);
  assert.deepEqual(m.others.map((g) => g.name), ["yyy", "zzz"]);
});

test("groupSessions: nothing live keeps plain recency order (nothing jumps around)", async () => {
  const { groupSessions } = await lib("group.js");
  const s = [S("a", "alpha", 100, { alive: false }), S("b", "beta", 300, { alive: false }), S("b2", "beta", 200, { alive: false }), S("g", "gamma", 200, { alive: false })];
  const m = groupSessions(s, projects);
  assert.deepEqual(m.groups.map((g) => g.name), ["beta", "gamma", "alpha"]);
  assert.deepEqual(m.groups[0].sessions.map((x) => x.id), ["b", "b2"]);
  assert.deepEqual(groupSessions(s, projects), m, "the same input gives the same order");
  const t = [S("t1", "alpha", 5, { alive: false }), S("t2", "alpha", 5, { alive: false })];
  assert.deepEqual(groupSessions(t, projects).groups[0].sessions.map((x) => x.id), ["t1", "t2"], "equal times keep their given order");
});

test("filterLive: keeps live chats and only the groups that have one; drops projects with no chat", async () => {
  const { groupSessions, filterLive, filterGroups } = await lib("group.js");
  const m = groupSessions([S("a1", "alpha", 9, { alive: false }), S("b1", "beta", 1), S("b2", "beta", 2, { alive: false }), S("o1", "scratch", 3), S("o2", "other", 4, { alive: false })], projects);
  const f = filterLive(m);
  assert.deepEqual(f.groups.map((g) => g.name), ["beta"]);
  assert.deepEqual(f.groups[0].sessions.map((x) => x.id), ["b1"]);
  assert.deepEqual(f.others.map((g) => g.name), ["scratch"]);
  assert.deepEqual(f.empty, []);
  assert.deepEqual(m.groups.find((g) => g.name === "beta").sessions.length, 2, "the input model is not changed");
  // search still works on top of it: a matching project name keeps its live chats only; a chat title narrows further
  assert.deepEqual(filterGroups(f, "bet").groups[0].sessions.map((x) => x.id), ["b1"]);
  assert.equal(filterGroups(f, "alpha").groups.length, 0, "alpha has no live chat, so even a matching name shows nothing");
  assert.equal(filterGroups(f, "zzz").groups.length, 0);
});

test("filterLive with nothing live gives an empty model", async () => {
  const { groupSessions, filterLive } = await lib("group.js");
  const f = filterLive(groupSessions([S("a1", "alpha", 9, { alive: false })], projects));
  assert.deepEqual([f.groups.length, f.others.length, f.empty.length], [0, 0, 0]);
  assert.deepEqual(filterLive(groupSessions([], [])), { groups: [], others: [], empty: [] });
});
