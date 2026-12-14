// Settings › Project folders (project-folders.js, the /api/projects/folders routes in server.js): the folders Byx looks for projects in, BYX_PROJECTS locked
// as the first, and the extra projects (a repo picked for a new chat outside every folder). The scan itself is in test/projects.test.js.
"use strict";
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { createProjectFolders } = require("../server/project-folders");
const { startServer, request, ID } = require("./helpers/server");

const repo = (dir) => { fs.mkdirSync(path.join(dir, ".git"), { recursive: true }); fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n"); };
const tmp = (t, p) => { const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test("starts from the guess; add and remove folders; saved in the file only on a change and read back", (t) => {
  const home = tmp(t, "pf-"), file = path.join(home, "data", "project-folders.json");
  for (const d of ["guess", "work", "Library"]) fs.mkdirSync(path.join(home, d));
  const F = createProjectFolders({ file, guess: path.join(home, "guess"), home });
  assert.deepEqual(F.view(), { roots: [{ path: path.join(home, "guess"), locked: false }], picked: [], extras: [], hidden: [] });
  assert.equal(fs.existsSync(file), false, "nothing written until something changes");
  assert.deepEqual(F.addRoot("~/work"), { ok: true });
  assert.match(F.addRoot(path.join(home, "work")).error, /already in the list/);
  assert.match(F.addRoot(path.join(home, "Library")).error, /Library/);
  assert.match(F.addRoot(path.parse(home).root).error, /root of the disk/);
  assert.match(F.addRoot(path.join(home, "missing")).error, /there is no folder/);
  assert.deepEqual(F.roots(), [path.join(home, "guess"), path.join(home, "work")]);
  assert.deepEqual(F.removeRoot(path.join(home, "guess")), { ok: true });
  assert.match(F.removeRoot(path.join(home, "guess")).error, /not in the list/);
  const again = createProjectFolders({ file, guess: path.join(home, "guess"), home });
  assert.deepEqual(again.roots(), [path.join(home, "work")], "the saved list wins over the guess, even with the guess removed");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { roots: [path.join(home, "work")], picked: [], hidden: [], extras: [] });
});

test("BYX_PROJECTS is the first folder and locked; the person's folders follow it", (t) => {
  const home = tmp(t, "pf-env-"), file = path.join(home, "pf.json");
  for (const d of ["env", "more"]) fs.mkdirSync(path.join(home, d));
  const F = createProjectFolders({ file, envRoot: path.join(home, "env"), guess: path.join(home, "env"), home });
  assert.deepEqual(F.view().roots, [{ path: path.join(home, "env"), locked: true }]);
  assert.match(F.removeRoot(path.join(home, "env")).error, /BYX_PROJECTS/);
  assert.match(F.addRoot(path.join(home, "env")).error, /already in the list/);
  F.addRoot(path.join(home, "more"));
  assert.deepEqual(F.view().roots, [{ path: path.join(home, "env"), locked: true }, { path: path.join(home, "more"), locked: false }]);
});

test("extra projects: only a git repo, not one a folder already lists, removable", (t) => {
  const home = tmp(t, "pf-x-"), file = path.join(home, "pf.json");
  repo(path.join(home, "loose")); fs.mkdirSync(path.join(home, "plain"));
  const F = createProjectFolders({ file, guess: "", home });
  assert.equal(F.addExtra(path.join(home, "plain")).code, "not_git");
  assert.deepEqual(F.addExtra(path.join(home, "loose"), { listed: () => true }), { ok: true, path: path.join(home, "loose"), already: true });
  assert.deepEqual(F.extras(), [], "already a project: nothing remembered");
  assert.deepEqual(F.addExtra(path.join(home, "loose")), { ok: true, path: path.join(home, "loose") });
  assert.deepEqual(F.addExtra(path.join(home, "loose")), { ok: true, path: path.join(home, "loose") }, "twice is fine");
  assert.deepEqual(F.extras(), [path.join(home, "loose")]);
  assert.deepEqual(F.removeExtra(path.join(home, "loose")), { ok: true });
  assert.deepEqual(F.extras(), []);
  assert.match(F.removeExtra(path.join(home, "loose")).error, /not in the list/);
});

test("an old list with only extras is read as picked; hidden repos and picked local folders are saved", (t) => {
  const home = tmp(t, "pf-old-"), file = path.join(home, "pf.json"), root = path.join(home, "code");
  repo(path.join(home, "loose")); repo(path.join(root, "app")); fs.mkdirSync(path.join(root, "plain")); fs.writeFileSync(path.join(root, "plain", "package.json"), "{}");
  fs.writeFileSync(file, JSON.stringify({ roots: [root], extras: [path.join(home, "loose")] }));
  const F = createProjectFolders({ file, home });
  assert.deepEqual(F.picked(), [path.join(home, "loose")]);
  const auto = (p) => p === path.join(root, "app");
  assert.deepEqual(F.addMany({ paths: [path.join(root, "plain"), path.join(root, "app")], hide: [] }, { auto }), { ok: true });
  assert.deepEqual(F.picked(), [path.join(home, "loose"), path.join(root, "plain")], "a repo a folder lists by itself is not remembered");
  assert.deepEqual(F.addMany({ paths: [], hide: [path.join(root, "app")] }, { auto }), { ok: true });
  assert.deepEqual(F.hidden(), [path.join(root, "app")]);
  assert.deepEqual(createProjectFolders({ file, home }).hidden(), [path.join(root, "app")]);
  assert.deepEqual(F.addExtra(path.join(root, "app")), { ok: true, path: path.join(root, "app") });
  assert.deepEqual(F.hidden(), [], "adding it again shows it");
});

test("add-many and addExtra: a local folder with a project file is accepted, one with neither is refused unless discovery offered it", (t) => {
  const home = tmp(t, "pf-many-"), file = path.join(home, "pf.json");
  for (const d of ["notes", "bare"]) fs.mkdirSync(path.join(home, d));
  fs.writeFileSync(path.join(home, "notes", "CLAUDE.md"), ""); fs.mkdirSync(path.join(home, ".claude"));
  const F = createProjectFolders({ file, guess: "", home });
  assert.deepEqual(F.addExtra(path.join(home, "notes")), { ok: true, path: path.join(home, "notes") });
  assert.equal(F.addExtra(home).code, "not_git", "the home folder's own .claude does not make it a project");
  assert.equal(F.addMany({ paths: [path.join(home, "bare")] }).code, "not_git");
  assert.deepEqual(F.addMany({ paths: [path.join(home, "bare")] }, { found: () => true }), { ok: true });
  assert.equal(F.addMany({ paths: [path.join(home, "gone")] }).ok, false);
  assert.deepEqual(F.picked(), [path.join(home, "notes"), path.join(home, "bare")]);
});

test("turn on Git: only a listed local folder; runs git init -b main there and writes an audit line", (t) => {
  const home = tmp(t, "pf-git-"), file = path.join(home, "pf.json"), dir = path.join(home, "notes"), audits = [];
  fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, "CLAUDE.md"), ""); repo(path.join(home, "app"));
  const F = createProjectFolders({ file, guess: "", home, audit: (e) => audits.push(e) });
  const listed = (p) => ({ [dir]: { path: dir, kind: "plain" }, [path.join(home, "app")]: { path: path.join(home, "app"), kind: "git" } })[p] || null;
  assert.match(F.turnOnGit(home, { listed }).error, /not one of your projects/);
  assert.match(F.turnOnGit(path.join(home, "app"), { listed }).error, /already has git/);
  assert.deepEqual(F.turnOnGit(dir, { listed, by: "you@example.com" }), { ok: true, path: dir });
  assert.match(fs.readFileSync(path.join(dir, ".git", "HEAD"), "utf8"), /refs\/heads\/main/);
  assert.deepEqual(audits, [{ kind: "projects", what: "Turned on Git in " + dir, who: "you@example.com", res: "ok" }]);
  assert.match(F.turnOnGit(dir, { listed }).error, /already has git/);
});

test("git init (Turn on Git and the sidebar '+') runs with the scrubbed environment: no BYX_ or TAILSCALE_ setting reaches git", (t) => {
  const { gitInit } = require("../server/projects");
  const seen = [];
  process.env.BYX_TEST_SECRET = "x"; process.env.TAILSCALE_TEST_KEY = "y";
  t.after(() => { delete process.env.BYX_TEST_SECRET; delete process.env.TAILSCALE_TEST_KEY; });
  assert.deepEqual(gitInit("/nowhere", (cmd, args, o) => { seen.push({ cmd, args, o }); return { status: 0 }; }), { ok: true });
  assert.equal(seen[0].cmd, "git");
  assert.deepEqual(seen[0].args, ["init", "-b", "main"]);
  assert.equal(seen[0].o.cwd, "/nowhere");
  assert.equal(seen[0].o.env.BYX_TEST_SECRET, undefined);
  assert.equal(seen[0].o.env.TAILSCALE_TEST_KEY, undefined);
  assert.equal(seen[0].o.env.PATH ?? seen[0].o.env.Path, process.env.PATH ?? process.env.Path, "PATH still reaches git");
});

test("a chat can start in a listed local folder; a worktree there is refused as not_git", async (t) => {
  const { allowedFolder, createCreate } = require("../src/terminals/bridge/create.ts");
  const home = tmp(t, "pf-chat-"), dir = path.join(home, "code", "notes"); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "CLAUDE.md"), "");
  const { scanRoots } = require("../server/projects");
  const projects = scanRoots([path.join(home, "code")], { home, extras: [dir] });
  assert.deepEqual(projects.map((p) => [p.name, p.kind]), [["notes", "plain"]]);
  assert.equal(allowedFolder({ cwd: dir, home, projScan: () => projects }), dir);
  const made = [], git = async (args, cwd) => { const r = require("child_process").spawnSync("git", args, { cwd, encoding: "utf8" }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout; };
  const { opCreate } = createCreate({ home, projScan: () => projects, projectOf: () => "notes", git, wtRoot: path.join(home, "wt"), bad: (msg, code) => Object.assign(new Error(msg), { code }),
    log() {}, creatable: () => [], defaultAccount: () => "", images: { checkedImages: () => [], saveImages: () => [] }, files: { resolve: () => [] },
    terms: { create: (o) => { made.push(o); throw new Error("stop here"); } } });
  await assert.rejects(opCreate({ project: "notes", worktree: true }), (e) => e.code === "not_git");
  assert.equal(made.length, 0);
  await assert.rejects(opCreate({ project: "notes" }), /stop here/);
  assert.equal(made[0].cwd, dir, "without a worktree the chat starts in the folder itself");
});

test("the server: discover offers local folders and chat folders; add-many lists them; turn-on-git", async (t) => {
  const s = await startServer(t, { prefix: "byx-pf-disc-", env: (home) => ({ BYX_PROJECTS: path.join(home, "projects") }), setup(home) {
    repo(path.join(home, "projects", "app"));
    fs.mkdirSync(path.join(home, "projects", "notes"), { recursive: true }); fs.writeFileSync(path.join(home, "projects", "notes", "CLAUDE.md"), "");
    fs.mkdirSync(path.join(home, "elsewhere")); fs.mkdirSync(path.join(home, ".claude", "projects", "p"), { recursive: true });
    fs.writeFileSync(path.join(home, ".claude", "projects", "p", "s.jsonl"), JSON.stringify({ cwd: path.join(home, "elsewhere") }) + "\n");
  } });
  const W = { ...ID, "x-byx": "1", "content-type": "application/json" };
  const post = (body) => request(s.port, "POST", "/api/projects/folders", W, JSON.stringify(body));
  const names = async () => (await s.req("GET", "/api/projects")).json.projects.map((p) => p.name + ":" + p.kind).sort();
  const d = (await s.req("GET", "/api/projects/discover")).json;
  assert.deepEqual(d.candidates.map((c) => c.name + ":" + c.kind).sort(), ["app:git", "elsewhere:plain", "notes:plain"]);
  assert.ok(d.lookedIn.includes("Claude Code history"));
  assert.deepEqual(await names(), ["app:git"]);
  const r = await post({ op: "add-many", paths: [path.join(s.home, "projects", "notes"), path.join(s.home, "elsewhere")], hide: [path.join(s.home, "projects", "app")] });
  assert.equal(r.status, 200, r.body);
  assert.deepEqual(await names(), ["elsewhere:plain", "notes:plain"]);
  assert.equal((await post({ op: "turn-on-git", path: path.join(s.home, "projects", "app") })).status, 400, "not listed");
  const g = await post({ op: "turn-on-git", path: path.join(s.home, "projects", "notes") });
  assert.equal(g.status, 200, g.body);
  assert.deepEqual(await names(), ["elsewhere:plain", "notes:git"]);
});

test("the server: /api/projects lists every folder (two levels deep) and the extra projects; POST /api/projects/folders changes them and needs the write guards", async (t) => {
  const s = await startServer(t, { prefix: "byx-pf-", env: (home) => ({ BYX_PROJECTS: path.join(home, "projects") }), setup(home) {
    repo(path.join(home, "projects", "app")); repo(path.join(home, "other", "acme", "app")); repo(path.join(home, "loose", "solo")); fs.mkdirSync(path.join(home, "plain"));
  } });
  const W = { ...ID, "x-byx": "1", "content-type": "application/json" };
  const post = (body, headers = W) => request(s.port, "POST", "/api/projects/folders", headers, JSON.stringify(body));
  const names = async () => (await s.req("GET", "/api/projects")).json.projects.map((p) => p.name).sort();
  assert.deepEqual(await names(), ["app"]);
  const v = await s.req("GET", "/api/projects/folders");
  assert.deepEqual(v.json.roots, [{ path: path.join(s.home, "projects"), locked: true }]); assert.deepEqual(v.json.extras, []); assert.deepEqual(v.json.projects.map((p) => p.name), ["app"]);
  assert.equal((await post({ op: "add-root", path: path.join(s.home, "other") }, ID)).status, 403, "a write without the write header is refused");
  const added = await post({ op: "add-root", path: path.join(s.home, "other") });
  assert.equal(added.status, 200, added.body); assert.deepEqual(added.json.projects.map((p) => p.name).sort(), ["app", "app (acme)"]);
  assert.equal((await post({ op: "add-root", path: "/" })).status, 400);
  assert.equal((await post({ op: "remove-root", path: path.join(s.home, "projects") })).status, 400, "BYX_PROJECTS is locked");
  assert.equal((await post({ op: "add-extra", path: path.join(s.home, "plain") })).json.code, "not_git");
  const x = await post({ op: "add-extra", path: path.join(s.home, "loose", "solo") });
  assert.equal(x.status, 200, x.body); assert.equal(x.json.project.name, "solo"); assert.equal(x.json.project.extra, true);
  assert.deepEqual(await names(), ["app", "app (acme)", "solo"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.home, "data", "project-folders.json"), "utf8")), { roots: [path.join(s.home, "other")], picked: [path.join(s.home, "loose", "solo")], hidden: [], extras: [path.join(s.home, "loose", "solo")] });
  assert.equal((await post({ op: "remove-extra", path: path.join(s.home, "loose", "solo") })).status, 200);
  assert.equal((await post({ op: "bogus" })).status, 400);
  assert.deepEqual(await names(), ["app", "app (acme)"]);
});
