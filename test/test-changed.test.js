"use strict";
// npm run test:changed: the picking rules (scripts/tests/pick.js) on a small made-up repo, and the command (scripts/tests/changed.js) on a real git repo.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");
const { pick, GUARDS } = require("../scripts/tests/pick");

const REPO = {
  "server/alpha.js": "", "server/deep.js": "", "server/mid.js": 'require("./deep");', "server/untested.js": "", "server/whole.js": "",
  "server/server.js": 'require("./whole");',
  "v2/files.js": "", "web/src/ui/files.js": "", "web/src/ui/sidebar.js": "", "web/src/ui/sidebarRows.js": "", "web/src/lib/draw.js": "", "web/src/sidebar.css": "",
  "docs/notes.md": "", "docs/SETTINGS.md": "", "public/v2/assets/a.js": "", "package.json": "{}",
  "test/helpers/server.js": 'require("../../server/server");',
  "test/alpha-named.test.js": 'read("server", "alpha.js")',
  "test/mid.test.js": 'require("../server/mid");',
  "test/reader-v2.test.js": 'read(path.join(ROOT, "v2", "files.js"))',
  "test/ui-loader.test.js": 'await imp("ui/files.js"); await imp("lib/draw.js")',
  "test/sidebar-look.test.js": "",
  "test/views.test.js": 'require("./helpers/web-src"); viewSource("sidebar")',
  "test/styles.test.js": 'read("web", "src", name + ".css")',
  "test/boot.test.js": 'require("./helpers/server");',
  "test/built.test.js": 'read("public/v2/assets")',
  "test/start.test.js": "",
  "test/desktop-features.test.js": "",
  ...Object.fromEntries(GUARDS.map((g) => [g, ""])),
};
const TESTS = Object.keys(REPO).filter((f) => /^test\/[^/]+\.test\.js$/.test(f));
const choose = (changed, files = REPO, tests = TESTS) => pick({ changed, files: new Map(Object.entries(files)), tests, views: { sidebar: ["sidebar.js", "sidebarRows.js"] } });
const picked = (r) => r.picked.map((p) => p.file).filter((f) => !GUARDS.includes(f)).sort();
const only = (changed, ...want) => { const r = choose(changed); assert.equal(r.all, null, String(r.all)); assert.deepEqual(picked(r), want.sort()); return r; };

test("a changed test runs, with the four guards, and every other test is listed with a reason", () => {
  const r = only(["test/mid.test.js"], "test/mid.test.js");
  for (const g of GUARDS) assert.ok(r.picked.some((p) => p.file === g), g);
  assert.equal(r.picked.length + r.left.length, TESTS.length);
  for (const x of [...r.picked, ...r.left]) assert.ok((x.reasons || [x.reason]).join(""), x.file);
});

test("a test that names the changed file is picked", () => only(["server/alpha.js"], "test/alpha-named.test.js"));

test("a file name used twice matches only by its path, also in path.join parts and through imp()", () => {
  only(["v2/files.js"], "test/reader-v2.test.js");
  only(["web/src/ui/files.js"], "test/ui-loader.test.js");
});

test("a test that reaches the file through another module is picked", () => only(["server/deep.js"], "test/mid.test.js"));

test("a test named after the feature is picked, with the view and style tables", () => {
  only(["web/src/ui/sidebar.js"], "test/sidebar-look.test.js", "test/views.test.js");
  only(["web/src/ui/sidebarRows.js"], "test/views.test.js");
  only(["web/src/sidebar.css"], "test/sidebar-look.test.js", "test/styles.test.js");
});

test("a source file that finds no test runs everything; so does package.json, a helper, a fixture or a script", () => {
  for (const f of ["server/untested.js", "package.json", "web/package-lock.json", "tsconfig.web.json", "scripts/x.js", "test/helpers/server.js", "test/fixtures/x.json"]) {
    const r = choose(["server/alpha.js", f]);
    assert.ok(r.all, f);
    assert.equal(r.picked.length, TESTS.length);
  }
});

test("a document no test names gets the guards only; the docs table picks readers that name no file", () => {
  only(["docs/img.png"]);
  only(["docs/SETTINGS.md"], "test/desktop-features.test.js");
});

test("after a server change, a whole-server test runs only when it names the file; otherwise it is left to CI", () => {
  const files = { ...REPO, "test/whole-unit.test.js": "" };
  const r = choose(["server/whole.js"], files, [...TESTS, "test/whole-unit.test.js"]);
  assert.deepEqual(picked(r), ["test/whole-unit.test.js"]);
  assert.match(r.left.find((l) => l.file === "test/boot.test.js").reason, /whole server/);
  const named = choose(["server/whole.js"], { ...files, "test/boot.test.js": 'require("./helpers/server"); // whole.js' }, TESTS);
  assert.ok(picked(named).includes("test/boot.test.js"));
});

test("a deleted file and both paths of a renamed one still find their tests", () => {
  const files = { ...REPO };
  delete files["server/deep.js"];
  assert.deepEqual(picked(choose(["server/deep.js"], files)), ["test/mid.test.js"]);
  files["server/deeper.js"] = "";
  files["test/deeper.test.js"] = "";
  assert.deepEqual(picked(choose(["server/deep.js", "server/deeper.js"], files, [...TESTS, "test/deeper.test.js"])), ["test/deeper.test.js", "test/mid.test.js"]);
});

test("public/v2 with its source adds only the checks of the build; alone, every test that names public/v2", () => {
  const withSource = picked(choose(["public/v2/assets/a.js", "web/src/lib/draw.js"]));
  assert.ok(withSource.includes("test/start.test.js") && !withSource.includes("test/built.test.js"), withSource.join());
  only(["public/v2/assets/a.js"], "test/built.test.js");
});

/** a small git repo with the scripts and two tests, on a branch off main */
function gitRepo(t, main = "main") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-changed-t-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
  const git = (...a) => cp.execFileSync("git", ["-c", "user.name=t", "-c", "user.email=you@example.com", "-c", "commit.gpgsign=false", ...a], { cwd: dir, stdio: "pipe" });
  fs.cpSync(path.join(__dirname, "..", "scripts"), path.join(dir, "scripts"), { recursive: true });
  put("package.json", JSON.stringify({ scripts: { test: 'node scripts/run-tests.js --test-timeout=180000 "test/*.test.js"' } }));
  put("server/old.js", "module.exports = 1;"); put("server/gone.js", "");
  put("test/uses.test.js", 'require("../server/old"); require("../server/gone"); require("../server/new one");');
  put("test/other.test.js", "");
  git("init", "-q", "-b", main); git("add", "."); git("commit", "-qm", "init"); git("checkout", "-qb", "feat");
  const run = () => cp.spawnSync(process.execPath, [path.join(dir, "scripts", "tests", "changed.js"), "--list"], { cwd: dir, encoding: "utf8" });
  return { dir, put, git, run };
}

test("changed files: committed, staged, unstaged, untracked, deleted and renamed, with odd names kept whole", (t) => {
  const r = gitRepo(t);
  assert.match(r.run().stdout, /nothing changed/);
  r.git("mv", "server/old.js", "server/renamed.js"); r.git("commit", "-qm", "rename");
  fs.rmSync(path.join(r.dir, "server", "gone.js"));
  r.put("server/new one.js", "");
  const { changedFiles } = require("../scripts/tests/changed");
  assert.deepEqual(changedFiles(r.dir), ["server/gone.js", "server/new one.js", "server/old.js", "server/renamed.js"]);
});

test("--list prints the choice with reasons and runs nothing", (t) => {
  const r = gitRepo(t);
  r.put("test/other.test.js", 'require("node:test")("ran", () => require("fs").writeFileSync("ran.txt", ""));');
  const out = r.run();
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /run   test\/other\.test\.js  \(changed\)/);
  assert.match(out.stdout, /left  test\/uses\.test\.js  \(does not reach/);
  assert.equal(fs.existsSync(path.join(r.dir, "ran.txt")), false);
});

test("with no main branch to be found, everything runs and it says so", (t) => {
  const r = gitRepo(t, "trunk");
  assert.match(r.run().stdout, /running everything: no main branch/);
});
