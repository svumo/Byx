// Archive: the pure list helpers (web/src/lib/archive.js) and the settings keys that carry them (v2/settings.js).
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { pathToFileURL } = require("url");
const { validate } = require("../v2/settings");

const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "archive.js")).href);
const NOW = Date.UTC(2026, 10, 19), D = 86400000;

test("setArchived adds, removes, de-duplicates and keeps the newest when full", async () => {
  const a = await lib();
  assert.deepEqual(a.setArchived(["x"], ["y", "x", "y"], true), ["y", "x"], "a key added again moves to the newest end, no duplicate");
  assert.deepEqual(a.setArchived(["x", "y"], ["x"], false), ["y"]);
  assert.deepEqual(a.setArchived(undefined, ["k"], true), ["k"]);
  const big = Array.from({ length: 3000 }, (_, i) => "k" + i);
  const out = a.setArchived(big, ["new"], true);
  assert.equal(out.length, 3000);
  assert.equal(out[out.length - 1], "new");
  assert.equal(out[0], "k1", "the oldest key fell off");
});

test("a chat that is running or waiting for you is never hidden, an archived stopped one is", async () => {
  const a = await lib();
  const rows = [{ id: "1", running: false, alive: false, cstatus: "stopped" }, { id: "2", running: true, alive: true, cstatus: "running" }, { id: "3", alive: true, cstatus: "needs_you" }, { id: "4", alive: true, cstatus: "idle" }];
  const arch = ["t:1", "t:2", "t:3"];
  assert.deepEqual(a.visibleChats(rows, arch).map((r) => r.id), ["2", "3", "4"]);
  assert.deepEqual(a.archivedChats(rows, arch).map((r) => r.id), ["1"]);
});

test("earlier chats split into shown and archived", async () => {
  const a = await lib();
  const list = [{ id: "a" }, { id: "b" }];
  assert.deepEqual(a.visibleEarlier(list, ["p:a"]).map((c) => c.id), ["b"]);
  assert.deepEqual(a.archivedEarlier(list, ["p:a"]).map((c) => c.id), ["a"]);
});

test("the sweep takes only stopped chats untouched for 14 days, and skips what is already archived or has no time", async () => {
  const a = await lib();
  const rows = [
    { id: "old", alive: false, running: false, lastAt: NOW - 20 * D },
    { id: "new", alive: false, running: false, lastAt: NOW - 2 * D },
    { id: "liveold", alive: true, running: false, lastAt: NOW - 30 * D },
    { id: "done", alive: false, running: false, lastAt: NOW - 40 * D },
    { id: "notime", alive: false, running: false },
  ];
  assert.deepEqual(a.staleTermKeys(rows, ["t:done"], { now: NOW }), ["t:old"]);
  const old = [{ id: "p1", at: NOW - 15 * D }, { id: "p2", at: NOW - D }, { id: "p3", at: 0 }];
  assert.deepEqual(a.staleEarlierKeys(old, [], { now: NOW }), ["p:p1"]);
});

test("recently archived: the last n in archive order, newest first, only keys that resolve and are not on screen", async () => {
  const a = await lib();
  const rows = [{ id: "1", alive: false }, { id: "2", alive: false }, { id: "run", running: true }];
  const earlier = [{ id: "e1" }, { id: "e2" }];
  const arch = ["t:1", "p:e1", "t:gone", "t:run", "p:e2", "t:2"];
  assert.deepEqual(a.recentlyArchived(rows, earlier, arch, 10).map((x) => x.key), ["t:2", "p:e2", "p:e1", "t:1"]);
  const top2 = a.recentlyArchived(rows, earlier, arch, 2);
  assert.deepEqual(top2.map((x) => x.key), ["t:2", "p:e2"]);
  assert.equal(top2[0].t, rows[1]);
  assert.equal(top2[1].p, earlier[1]);
  assert.deepEqual(a.recentlyArchived(null, null, null), []);
  const many = Array.from({ length: 15 }, (_, i) => ({ id: "m" + i }));
  assert.deepEqual(a.recentlyArchived(many, [], many.map((r) => "t:" + r.id)).map((x) => x.key), Array.from({ length: 10 }, (_, i) => "t:m" + (14 - i)), "10 by default");
});

test("newestFirst sorts by last activity: lastAt or started for terminal rows, at for earlier chats", async () => {
  const a = await lib();
  const rows = [{ id: "a", lastAt: 5 }, { id: "b", started: 9 }, { id: "c" }, { id: "d", lastAt: 7, started: 1 }];
  assert.deepEqual(a.newestFirst(rows).map((r) => r.id), ["b", "d", "a", "c"]);
  assert.deepEqual(a.newestFirst([{ id: "x", at: 1 }, { id: "y", at: 3 }]).map((c) => c.id), ["y", "x"]);
  assert.deepEqual(a.newestFirst(undefined), []);
  const src = [{ id: "q", at: 1 }, { id: "r", at: 2 }];
  a.newestFirst(src);
  assert.deepEqual(src.map((c) => c.id), ["q", "r"], "the input is not changed");
});

test("skills: archived ones leave the list and come back", async () => {
  const a = await lib();
  const skills = [{ id: "a" }, { id: "b" }];
  assert.deepEqual(a.visibleSkills(skills, ["a"]).map((s) => s.id), ["b"]);
  assert.deepEqual(a.archivedSkillRows(skills, ["a"]).map((s) => s.id), ["a"]);
});

test("settings: the archive lists are accepted up to 3000 keys, other lists still stop at 500", () => {
  const keys = (n) => Array.from({ length: n }, (_, i) => "k" + i);
  assert.equal(validate({ sidebar: { archived: keys(3000) } }).ok, true);
  assert.equal(validate({ sidebar: { archivedSkills: keys(3000) } }).ok, true);
  assert.equal(validate({ sidebar: { archived: keys(3001) } }).ok, false);
  assert.equal(validate({ sidebar: { order: keys(501) } }).ok, false);
  assert.equal(validate({ sidebar: { archived: ["x".repeat(301)] } }).ok, false);
});

test("skills group by where they live: all projects first, then each project A to Z", async () => {
  const a = await lib();
  const user = { kind: "user", root: ".claude-x" };
  const list = [{ id: "1", sources: [{ kind: "project", root: "zeta" }] }, { id: "2", sources: [user] }, { id: "3", sources: [{ kind: "project", root: "Alpha" }, user] }, { id: "4", sources: [] }];
  const g = a.groupSkills(list);
  assert.deepEqual(g.map((x) => x.label), ["All projects", "Alpha", "zeta"]);
  assert.deepEqual(g[0].items.map((i) => i.id), ["2", "4"]);
  assert.match(a.RULES.chats, /never deletes/); assert.match(a.RULES.skills, /never deletes/);
});
