// Project discovery (server/discover.js): the two-level walk that finds git repos and local folders (a project file, no .git), what is listed without a tick,
// the budget, a refused root, and the merge with chat history (server/chat-folders.js, test/chat-folders.test.js).
"use strict";
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { discoverProjects, DEFAULT_BUDGET, NO_LIMIT } = require("../server/discover");

const tmp = (t, p) => { const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const put = (file, text = "") => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const repo = (dir) => put(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
function fixture(t) {
  const root = tmp(t, "disc-");
  repo(path.join(root, "git-repo"));
  put(path.join(root, "plain", "package.json"), "{}");
  put(path.join(root, "notes", "CLAUDE.md"), "# notes");
  fs.mkdirSync(path.join(root, "empty"));
  return root;
}
const brief = (list) => list.map((c) => c.name + ":" + c.kind);

test("a picked local folder says its project file, and a repo candidate its branch (the row's tag)", (t) => {
  const root = fixture(t), r = discoverProjects([root], { home: root, picked: [path.join(root, "plain")] });
  assert.equal(r.projects.find((p) => p.name === "plain").file, "package.json");
  assert.equal(r.candidates.find((c) => c.name === "git-repo").branch, "main");
});

test("git repos and folders with a project file are found; an empty folder is counted as not added", (t) => {
  const root = fixture(t), r = discoverProjects([root], { home: root });
  assert.deepEqual(brief(r.candidates), ["git-repo:git", "notes:plain", "plain:plain"]);
  assert.equal(r.notAdded, 1);
  assert.deepEqual(r.notAddedPaths, [path.join(root, "empty")]);
  assert.equal(r.limitReached, false);
  assert.deepEqual(r.refused, []);
  assert.deepEqual(brief(r.projects), ["git-repo:git"], "only git repos are listed without a tick");
  assert.deepEqual(r.candidates.map((c) => [c.listed, c.auto]), [[true, true], [false, false], [false, false]]);
  assert.ok(r.candidates.every((c) => c.lastActive > 0 && c.chats === 0 && c.signals.length));
});

test("every project file counts; a group folder is walked one level down; a plain folder still shows the repos inside it", (t) => {
  const root = tmp(t, "disc-files-");
  for (const [d, f] of [["a", "Cargo.toml"], ["b", "pyproject.toml"], ["c", "go.mod"], ["d", "x.sln"], ["e", "x.csproj"], ["f", "AGENTS.md"], ["g", ".claude/settings.json"]]) put(path.join(root, d, f));
  put(path.join(root, "group", "inner", "package.json"), "{}"); repo(path.join(root, "group", "tool"));
  put(path.join(root, "mono", "package.json"), "{}"); repo(path.join(root, "mono", "lib")); put(path.join(root, "mono", "sub", "package.json"), "{}");
  const r = discoverProjects([root], { home: root });
  assert.deepEqual(brief(r.candidates), ["a:plain", "b:plain", "c:plain", "d:plain", "e:plain", "f:plain", "g:plain", "inner:plain", "lib:git", "mono:plain", "tool:git"]);
  assert.deepEqual(r.notAddedPaths, [path.join(root, "group")]);
  assert.deepEqual(brief(r.projects), ["lib:git", "tool:git"]);
});

test("node_modules, dot folders, ~/Library and the worktree folder are skipped; same names are told apart", (t) => {
  const home = tmp(t, "disc-skip-"), wt = path.join(home, "byx-worktrees");
  for (const d of ["node_modules/x", ".cache/x", "Library/x", "byx-worktrees/x"]) put(path.join(home, d, "package.json"), "{}");
  put(path.join(home, "one", "app", "package.json"), "{}"); put(path.join(home, "two", "app", "package.json"), "{}");
  const r = discoverProjects([home], { home, skip: [wt] });
  assert.deepEqual(brief(r.candidates), ["app:plain", "app (two):plain"]);
});

test("picked folders are listed, hidden repos are not; an old extras entry is still listed", (t) => {
  const root = fixture(t), away = tmp(t, "disc-away-"); repo(path.join(away, "solo"));
  const r = discoverProjects([root], { home: root, picked: [path.join(root, "plain")], extras: [path.join(away, "solo")], hidden: [path.join(root, "git-repo")] });
  assert.deepEqual(brief(r.projects), ["plain:plain", "solo:git"]);
  assert.ok(r.projects.every((p) => p.extra));
  assert.equal(r.candidates.find((c) => c.name === "git-repo").listed, false);
});

test("the budget stops the walk and says so; what was found so far comes back", (t) => {
  assert.deepEqual(DEFAULT_BUDGET, { folders: 3000, files: 20000, ms: 2000 });
  const root = tmp(t, "disc-budget-");
  for (let i = 0; i < 6; i++) put(path.join(root, "p" + i, "package.json"), "{}");
  const r = discoverProjects([root], { home: root, budget: { folders: 3 } });
  assert.equal(r.limitReached, true);
  assert.equal(r.candidates.length, 3);
  assert.equal(discoverProjects([root], { home: root, budget: { ms: -1 } }).limitReached, true);
});

test("list path ignores the walk budget", (t) => {
  const root = tmp(t, "disc-big-"), home = tmp(t, "disc-big-home-"), away = tmp(t, "disc-big-away-");
  const names = Array.from({ length: 3100 }, (_, i) => "p" + String(i).padStart(4, "0"));
  for (const n of names) repo(path.join(root, n));
  repo(path.join(away, "solo"));
  const list = discoverProjects([root], { home, listOnly: true, budget: NO_LIMIT });
  assert.equal(list.projects.length, 3100);
  assert.equal(list.limitReached, false);
  assert.equal(list.projects.find((p) => p.name === names.at(-1)).path, path.join(root, names.at(-1)), "a new chat finds the last one by name");
  assert.equal(discoverProjects([root], { home, homes: [home], budget: { ms: -1 } }).limitReached, true, "the offer list still says it stopped");
  const { allowedFolder } = require("../src/terminals/bridge/create.ts");
  const extra = path.join(away, "solo"), cut = discoverProjects([root], { home, listOnly: true, budget: { ms: -1 }, picked: [extra] }).projects;
  assert.deepEqual(brief(cut), ["solo:git"], "a picked folder is listed whatever the walk got to");
  assert.equal(allowedFolder({ cwd: extra, projScan: () => cut }), extra);
  assert.equal(allowedFolder({ cwd: root, projScan: () => list.projects }), null, "a project folder itself is still not a place to start a chat");
});

test("server.js: the everyday list and the is-it-a-project check have no budget; only the offer list has one", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server", "server.js"), "utf8");
  assert.match(src, /const \{[^}]*\bNO_LIMIT\b[^}]*\} = require\("\.\/discover"\)/, "and it is imported");
  const calls = [...src.matchAll(/\bdiscover\(\{([^}]*)\}\)/g)].map((m) => m[1].trim());
  assert.equal(calls.length, 3);
  const listing = calls.filter((c) => c.includes("listOnly: true"));
  assert.equal(listing.length, 2);
  assert.ok(listing.every((c) => c.includes("budget: NO_LIMIT")), listing.join(" | "));
  assert.deepEqual(calls.filter((c) => !c.includes("listOnly")), ["homes: [HOME]"]);
});

test("a root the system refuses to open is reported with its code, not as no projects", (t) => {
  const root = fixture(t), denied = tmp(t, "disc-denied-"), real = fs.readdirSync;
  t.after(() => { fs.readdirSync = real; });
  for (const code of ["EPERM", "EACCES"]) {
    fs.readdirSync = (p, ...a) => { if (p === denied) throw Object.assign(new Error(code), { code }); return real(p, ...a); };
    const r = discoverProjects([denied, root], { home: root });
    assert.deepEqual(r.refused, [{ path: denied, code }]);
    assert.equal(r.candidates.length, 3);
  }
});

test("chat history: a folder found only in chats is offered, chats count toward the folder, a repo's subfolder counts toward the repo", (t) => {
  const home = tmp(t, "disc-hist-"), root = path.join(home, "code"), away = path.join(home, "away", "thing");
  repo(path.join(root, "app")); fs.mkdirSync(path.join(root, "app", "web")); fs.mkdirSync(away, { recursive: true }); fs.mkdirSync(path.join(home, ".hidden"));
  const chat = (n, cwd) => put(path.join(home, ".claude", "projects", "p", n + ".jsonl"), JSON.stringify({ cwd, timestamp: "2026-01-02T03:04:05Z" }) + "\n");
  chat("1", path.join(root, "app")); chat("2", path.join(root, "app", "web")); chat("3", away); chat("4", home); chat("5", root);
  chat("6", path.join(home, ".hidden")); chat("7", path.join(home, "gone"));
  const r = discoverProjects([root], { home, homes: [home] });
  assert.deepEqual(brief(r.candidates), ["app:git", "thing:plain"]);
  assert.deepEqual(r.candidates.map((c) => c.chats), [2, 1]);
  assert.ok(r.candidates[1].signals.includes("history"));
  assert.equal(r.candidates[1].listed, false, "history alone lists nothing");
  assert.deepEqual(r.historySources, ["Claude Code history"]);
});

test("discovery adds no timer: it runs only when a page asks", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  for (const f of ["server/discover.js", "server/chat-folders.js", "web/src/ui/discoverList.js"]) assert.doesNotMatch(read(f), /setInterval|setTimeout|fs\.watch/, f);
});
