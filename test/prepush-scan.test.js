// The pre-push hook end to end, with real git in temp repos: scripts/prepush-scan.js --pushed (installed by scripts/install-hooks.js).
// The scan covers the current files plus ONLY the commits being pushed, so an identifier that is already in published history cannot block every later push,
// while a new leak (in a new commit, or still present in the files) is blocked. No network: the "remote" is a local bare repo.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { spawnSync } = require("child_process");
const { install } = require("../scripts/install-hooks");

delete process.env.BYX_DENYLIST;   // the rigs below use their own scripts/.pii-denylist.txt; an outer BYX_DENYLIST must not leak in
const NAME = "zz-private-name";   // stands in for one of the owner's identifiers
const git = (cwd, ...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...a], { cwd, encoding: "utf8" });
const must = (r, what) => { assert.equal(r.status, 0, what + ": " + r.stderr + r.stdout); return r; };

function rig(t, { denylist = true } = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "byx-push-")); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const origin = path.join(d, "origin.git"), work = path.join(d, "work");
  must(git(d, "init", "--bare", "-q", "-b", "main", origin), "init bare"); must(git(d, "clone", "-q", origin, work), "clone");
  fs.mkdirSync(path.join(work, "scripts"));
  for (const f of ["prepush-scan.js", "install-hooks.js"]) fs.copyFileSync(path.join(__dirname, "..", "scripts", f), path.join(work, "scripts", f));
  fs.writeFileSync(path.join(work, ".gitignore"), "scripts/.pii-denylist.txt\n");
  if (denylist) fs.writeFileSync(path.join(work, "scripts", ".pii-denylist.txt"), "# local\n" + NAME + "\n");
  const commit = (file, text, msg) => { fs.writeFileSync(path.join(work, file), text); must(git(work, "add", "-A"), "add"); must(git(work, "commit", "-q", "-m", msg), "commit " + msg); };
  const push = (...a) => git(work, "push", "-q", ...a);
  return { d, work, commit, push, hook: () => install(work) };
}

test("a new clean commit pushes even though published history already contains an identifier; the full-history audit still reports it", (t) => {
  const r = rig(t);
  r.commit("old.txt", "written long ago for " + NAME + "\n", "old commit"); must(r.push("origin", "main"), "first push (no hook yet)");
  fs.unlinkSync(path.join(r.work, "old.txt")); r.commit("gone.txt", "clean\n", "remove the old file, add a clean one");
  r.hook(); const p = r.push("origin", "main");
  assert.equal(p.status, 0, "the hook let a clean push through: " + p.stderr);
  const audit = spawnSync(process.execPath, [path.join(r.work, "scripts", "prepush-scan.js"), "--history"], { cwd: r.work, encoding: "utf8" });
  assert.equal(audit.status, 1, "--history is still there for a deliberate full audit and sees the old commit");
});

test("a new commit that adds an identifier is blocked, and the output is redacted", (t) => {
  const r = rig(t); r.commit("a.txt", "fine\n", "first"); must(r.push("origin", "main"), "first push"); r.hook();
  r.commit("b.txt", "my box is " + NAME + "\n", "leaks it");
  const p = r.push("origin", "main");
  assert.notEqual(p.status, 0, "blocked"); assert.match(p.stderr + p.stdout, /Push blocked/);
  assert.ok(!(p.stderr + p.stdout).includes(NAME), "the identifier itself is not printed");
  assert.equal(git(r.work, "ls-remote", "origin", "main").stdout.includes(git(r.work, "rev-parse", "HEAD").stdout.trim()), false, "nothing reached the remote");
});

test("an identifier left in the current files blocks even when the new commit is clean, until it is removed", (t) => {
  const r = rig(t);
  r.commit("c.txt", NAME + "\n", "old leak"); must(r.push("origin", "main"), "first push"); r.hook();
  r.commit("d.txt", "clean\n", "clean commit");
  assert.notEqual(r.push("origin", "main").status, 0, "the file still holds it");
  fs.writeFileSync(path.join(r.work, "c.txt"), "scrubbed\n"); r.commit("c.txt", "scrubbed\n", "scrub it");
  assert.equal(r.push("origin", "main").status, 0, "pushes once the files are clean");
});

test("a new branch is checked as 'commits not on any remote', and a deleted branch passes", (t) => {
  const r = rig(t);
  r.commit("e.txt", "base\n", "base"); must(r.push("origin", "main"), "first push"); r.hook();
  must(git(r.work, "switch", "-q", "-c", "feature"), "branch"); r.commit("f.txt", "ok\n", "clean feature commit");
  assert.equal(r.push("-u", "origin", "feature").status, 0, "a clean new branch goes");
  must(git(r.work, "switch", "-q", "-c", "leaky"), "branch2"); r.commit("g.txt", NAME + "\n", "leak on a new branch");
  assert.notEqual(r.push("-u", "origin", "leaky").status, 0, "a leak on a new branch is blocked");
  assert.equal(r.push("origin", "--delete", "feature").status, 0, "deleting a branch adds no commits");
});

test("no denylist: the scan still refuses (exit 3 means 'clean but unchecked for identifiers')", (t) => {
  const r = rig(t, { denylist: false }); r.commit("h.txt", "ok\n", "first"); r.hook();
  const p = r.push("origin", "main");
  assert.notEqual(p.status, 0); assert.match(p.stderr + p.stdout, /denylist/i);
});

test("BYX_DENYLIST: a denylist kept outside the repository is used, and is reported by entry number only", (t) => {
  const r = rig(t, { denylist: false }); r.commit("h.txt", "mentions " + NAME + "\n", "first");
  const out = path.join(r.d, "elsewhere-list.txt"); fs.writeFileSync(out, "# mine\n" + NAME + "\n");
  const scan = (env) => spawnSync(process.execPath, [path.join(r.work, "scripts", "prepush-scan.js")], { cwd: r.work, encoding: "utf8", env: { ...process.env, ...env } });
  const a = scan({ BYX_DENYLIST: out });
  assert.equal(a.status, 1, "the identifier in the file is found through the outside list: " + a.stdout);
  assert.match(a.stdout, /denylist entry #1/); assert.ok(!a.stdout.includes(NAME), "the identifier itself is not printed");
  assert.equal(scan({ BYX_DENYLIST: "" }).status, 3, "without any list the scan is clean but unchecked (exit 3)");
});
