"use strict";
// npm run test:changed: the picking rules (scripts/tests/pick.js) on a small made-up repo, and the command (scripts/tests/changed.js) on a real git repo.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");
const { pick, GUARDS, SCAN_TABLE } = require("../scripts/tests/pick");

const REPO = {
  "desktop/alpha.js": "", "desktop/deep.js": "", "desktop/mid.js": 'require("./deep");', "desktop/untested.js": "", "server/whole.js": "",
  "server/server.js": 'require("./whole"); require("../v2/loaded");', "v2/loaded.js": "",
  "v2/files.js": "", "web/src/ui/files.js": "", "web/src/ui/sidebar.js": "", "web/src/ui/sidebarRows.js": "", "web/src/lib/draw.js": "", "web/src/lib/store.js": "", "web/src/sidebar.css": "",
  "docs/notes.md": "", "docs/SETTINGS.md": "", "public/v2/assets/a.js": "", "package.json": "{}",
  "test/helpers/server.js": 'require("../../server/server");',
  "test/alpha-named.test.js": 'read("desktop", "alpha.js")',
  "test/mid.test.js": 'require("../desktop/mid");',
  "test/reader-v2.test.js": 'read(path.join(ROOT, "v2", "files.js"))',
  "test/ui-loader.test.js": 'await imp("ui/files.js"); await imp("lib/draw.js")',
  "test/sidebar-look.test.js": "",
  "test/views.test.js": 'require("./helpers/web-src"); viewSource("sidebar")',
  "test/styles.test.js": 'read("web", "src", name + ".css")',
  "test/boot.test.js": 'require("./helpers/server");',
  "test/built.test.js": 'read("public/v2/assets")',
  "test/start.test.js": "",
  "test/account-store.test.js": "", "test/store-sync.test.js": "", "test/v2-store.test.js": "",
  "test/whole-unit.test.js": "", "test/loaded.test.js": "", "test/look-browser.test.js": "", "test/v2-byx-rule.test.js": "", "test/version-sync.test.js": "", "test/test-chrome-dir.test.js": "",
  "test/desktop-features.test.js": "",
  ...Object.fromEntries(GUARDS.map((g) => [g, ""])),
};
const TESTS = Object.keys(REPO).filter((f) => /^test\/[^/]+\.test\.js$/.test(f));
const choose = (changed, files = REPO, tests = TESTS) => pick({ changed, files: new Map(Object.entries(files)), tests, views: { sidebar: ["sidebar.js", "sidebarRows.js"] } });
const picked = (r) => r.picked.map((p) => p.file).filter((f) => !GUARDS.includes(f)).sort();
const BUILD = ["test/built.test.js", "test/start.test.js"];      // what any change to the console's build runs
const WEB = [...BUILD, "test/look-browser.test.js", "test/v2-byx-rule.test.js"];      // and to its source: the browser tests and the tests that walk web/src
const only = (changed, ...want) => { const r = choose(changed); assert.equal(r.all, null, String(r.all)); assert.deepEqual(picked(r), want.sort()); return r; };

test("a changed test runs, with the four guards, and every other test is listed with a reason", () => {
  const r = only(["test/mid.test.js"], "test/mid.test.js", "test/test-chrome-dir.test.js");
  for (const g of GUARDS) assert.ok(r.picked.some((p) => p.file === g), g);
  assert.equal(r.picked.length + r.left.length, TESTS.length);
  for (const x of [...r.picked, ...r.left]) assert.ok((x.reasons || [x.reason]).join(""), x.file);
});

test("a test that names the changed file is picked", () => only(["desktop/alpha.js"], "test/alpha-named.test.js"));

test("a file's base name picks a test that says it, also when two files share the name, in path.join parts and through imp(); not inside a longer name", () => {
  // both tests say "files.js": either may read the changed one through a path it works out, so both run
  only(["v2/files.js"], "test/reader-v2.test.js", "test/ui-loader.test.js", "test/boot.test.js");
  only(["web/src/ui/files.js"], "test/ui-loader.test.js", "test/reader-v2.test.js", ...WEB);
  const files = { ...REPO, "desktop/conf.json": "", "test/conf.test.js": 'read(path.join(dir, "conf.json"))', "test/longer.test.js": 'read("my-conf.json"); read("conf.json5"); read("xconf.json")' };
  assert.deepEqual(picked(choose(["desktop/conf.json"], files, [...TESTS, "test/conf.test.js", "test/longer.test.js"])), ["test/conf.test.js"]);
});

test("a test that only says a base name other files have too is run, but is not the file's own test: an untested file with such a name runs everything", () => {
  const files = { ...REPO, "desktop/one/index.js": "", "desktop/two/index.js": "", "desktop/three/thing.js": "", "desktop/four/thing.js": "",
    "test/one.test.js": 'read(path.join(root, "desktop/one/index.js"))', "test/reads-it.test.js": 'read(path.join(dir, "thing.js"))' };
  const tests = [...TESTS, "test/one.test.js", "test/reads-it.test.js"];
  // its path is in a test: that test is its own
  const own = choose(["desktop/one/index.js"], files, tests);
  assert.equal(own.all, null);
  assert.deepEqual(picked(own), ["test/one.test.js"]);
  // only its base name is, and that is the other file's test
  assert.match(String(choose(["desktop/two/index.js"], files, tests).all), /no test found for desktop\/two\/index\.js/);
  // a name two files share, said by a test that may mean either: everything
  assert.match(String(choose(["desktop/four/thing.js"], files, tests).all), /no test found for desktop\/four\/thing\.js/);
  // a new file with a common name, even when it is the only one so far
  for (const f of ["desktop/new/main.js", "desktop/new/index.js"]) assert.match(String(choose([f], { ...files, "test/main.test.js": 'load("main.js"); load("index.js")' }, [...tests, "test/main.test.js"]).all), /no test found/, f);
  // the test is still run when something else gives the file a test of its own
  const withOwn = { ...files, "test/four.test.js": 'require("../desktop/four/thing.js");' };
  const r = choose(["desktop/four/thing.js"], withOwn, [...tests, "test/four.test.js"]);
  assert.equal(r.all, null);
  assert.deepEqual(picked(r), ["test/four.test.js", "test/reads-it.test.js"].sort());
  assert.match(r.picked.find((p) => p.file === "test/reads-it.test.js").reasons.join(), /says thing\.js, a name other files have too/);
});

test("a test that reaches the file through another module is picked", () => only(["desktop/deep.js"], "test/mid.test.js"));

test("a test named after the feature is picked, with the view and style tables", () => {
  only(["web/src/ui/sidebar.js"], "test/sidebar-look.test.js", "test/views.test.js", ...WEB);
  only(["web/src/ui/sidebarRows.js"], "test/views.test.js", ...WEB);
  only(["web/src/sidebar.css"], "test/sidebar-look.test.js", "test/styles.test.js", ...WEB);
});

test("one word is a test's name only at its start: store.js is not account-store", () => {
  only(["web/src/lib/store.js"], "test/store-sync.test.js", "test/v2-store.test.js", ...WEB);
});

test("a source file that finds no test runs everything; so does package.json, a helper, a fixture or a script", () => {
  for (const f of ["desktop/untested.js", "package.json", "web/package-lock.json", "tsconfig.web.json", "scripts/x.js", "test/helpers/server.js", "test/fixtures/x.json"]) {
    const r = choose(["desktop/alpha.js", f]);
    assert.ok(r.all, f);
    assert.equal(r.picked.length, TESTS.length);
  }
});

test("a picture no test names gets the guards only; a document also gets the tests that read every document", () => {
  only(["docs/img.png"]);
  only(["docs/SETTINGS.md"], "test/desktop-features.test.js", "test/version-sync.test.js");
});

test("tests that walk a whole folder run for any change in it: the console's source, the documents, the tests", () => {
  only(["web/src/lib/draw.js"], "test/ui-loader.test.js", ...WEB);
  only(["test/mid.test.js"], "test/mid.test.js", "test/test-chrome-dir.test.js");
  const r = only(["test/mid.test.js"], "test/mid.test.js", "test/test-chrome-dir.test.js");
  assert.match(r.left.find((l) => l.file === "test/sidebar-look.test.js").reason, /not known to read it some other way/);
});

test("a change to any code of the server (server/, v2/, src/) runs every test that starts the whole server", () => {
  only(["server/whole.js"], "test/whole-unit.test.js", "test/boot.test.js");
  only(["v2/loaded.js"], "test/loaded.test.js", "test/boot.test.js");
  // nothing requires it (it is started by a path worked out at run time): also the tests that use the code next to it
  const files = { ...REPO, "src/terminals/started-by-path.js": "", "src/terminals/tmux.ts": "", "test/started-by-path.test.js": "", "test/tmux.test.js": 'require("../src/terminals/tmux.ts");' };
  assert.deepEqual(picked(choose(["src/terminals/started-by-path.js"], files, [...TESTS, "test/started-by-path.test.js", "test/tmux.test.js"])), ["test/boot.test.js", "test/started-by-path.test.js", "test/tmux.test.js"]);
  const r = only(["desktop/alpha.js"], "test/alpha-named.test.js");
  assert.match(r.left.find((l) => l.file === "test/boot.test.js").reason, /whole server/);
});

test("a path inside a test of the picker is not a test of that file: everything still runs", () => {
  const files = { ...REPO, "test/picker.test.js": 'require("../scripts/tests/pick"); const repo = { "desktop/untested.js": "", "public/v2/x.js": "" };' };
  const tests = [...TESTS, "test/picker.test.js"];
  assert.ok(choose(["desktop/untested.js"], files, tests).all);
  assert.ok(!picked(choose(["public/v2/assets/a.js"], files, tests)).includes("test/picker.test.js"));
});

// the picker on this repo itself; null outside a git checkout
function realTree() {
  const { repoFiles } = require("../scripts/tests/changed"), { suite } = require("../scripts/tests/suite"), root = path.join(__dirname, "..");
  let files;
  try { files = repoFiles(root); } catch { return null; }
  const tests = suite(root).files, views = require("./helpers/web-src").VIEWS;
  return { root, files, run: (changed) => pick({ changed, files, tests, views }) };
}

test("the real tree: a file whose base name other files have runs everything without a test of its own, and no file runs fewer tests than under the strict name rule", (t) => {
  const tree = realTree();
  if (!tree) return t.skip("not a git checkout");
  const { run } = tree;
  // the same names in a folder no test names by path: a test that says "index.js" or "build.rs" is not theirs, so everything runs
  for (const f of ["desktop/isolation/index.js", "desktop/setup/src-tauri/build.rs", "desktop/src-tauri/capabilities/default.json", "web/public/theme-init.js", "desktop/setup/src-tauri/tauri.conf.json",
    "desktop/newthing/main.js", "v2/newthing/index.js", "src/newthing/main.js", "web/src/newthing/index.js"]) assert.match(String(run([f]).all), /no test found for /, f);
  // the wide name rule only adds: none of these runs fewer tests than it did before the rule (the counts of the strict rule it replaced)
  for (const [f, least] of [["server/server.js", 86], ["v2/index.js", 84], ["v2/files.js", 94], ["src/terminals/claude.ts", 123], ["web/src/main.js", 42], ["web/src/ui/sidebar.js", 57], ["web/index.html", 31]]) {
    const r = run([f]);
    assert.ok(r.all || r.picked.length >= least, f + " runs " + r.picked.length + " tests, fewer than " + least);
  }
});

test("the real tree: a change to server/server.js runs the tests of its routes, gate and redirects", (t) => {
  const tree = realTree();
  if (!tree) return t.skip("not a git checkout");
  const { root, files, run } = tree;
  const has = (r, ...want) => { assert.equal(r.all, null); for (const f of want) assert.ok(r.picked.some((p) => p.file === f), f); };
  has(run(["server/server.js"]), "test/v2-route.test.js", "test/gate.test.js", "test/https-redirect.test.js");
  // started by a computed path, required by nothing
  has(run(["src/terminals/tmux-exec.js"]), "test/terminal-tmux.test.js", "test/terminals-http.test.js");
  // the tests that walk a folder, and a browser test that loads the source in the page
  has(run(["web/src/ui/sidebarMachineGroups.js"]), "test/v2-byx-rule.test.js", "test/v2-redesign-overlays.test.js", "test/web-transport.test.js", "test/v2-view-split.test.js", "test/v2-sidebar-layout-browser.test.js");
  has(run(["desktop/src-tauri/src/main.rs"]), "test/desktop-config.test.js");
  // names that several files share, read by tests through a path they work out
  has(run(["desktop/src-tauri/tauri.conf.json"]), "test/desktop-config.test.js", "test/release.test.js");
  has(run(["desktop/src-tauri/Cargo.toml"]), "test/desktop-config.test.js");
  has(run(["desktop/src-tauri/build.rs"]), "test/desktop-config.test.js");
  has(run(["web/src/main.js"]), "test/desktop-guard.test.js", "test/desktop-titlebar.test.js", "test/v2-first-run-web.test.js", "test/v2-memory-web.test.js", "test/v2-security-web.test.js");
  has(run(["web/index.html"]), "test/v2-theme.test.js", "test/v2-phone-tabs.test.js");
  has(run(["src/enrol.ts"]), "test/prestrip.test.js");      // it loads every .ts file of the engine
  // a test left out never says the base name of a changed file, whatever reason it is given
  for (const changed of ["desktop/src-tauri/tauri.conf.json", "web/src/main.js", "web/index.html", "server/server.js"]) {
    const base = new RegExp("(^|[^\\w.-])" + path.basename(changed).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\w-])");
    for (const l of run([changed]).left) if (!/made up/.test(l.reason)) assert.doesNotMatch(fs.readFileSync(path.join(root, l.file), "utf8"), base, l.file + " says " + path.basename(changed) + " and was left out");
  }
  // the page and the static files of the console are inputs of its build, like its source
  has(run(["web/index.html"]), "test/v2-route.test.js", "test/start.test.js");
  has(run(["docs/SETTINGS.md"]), "test/version-sync.test.js");
  has(run(["test/gate.test.js"]), "test/gate.test.js", "test/test-chrome-dir.test.js", "test/run-tests.test.js");
  // the console's source with its build runs at least what the build alone runs, the browser tests among them
  const build = [...files.keys()].filter((f) => f.startsWith("public/v2/")).slice(0, 2);
  const alone = run(build).picked.map((p) => p.file), both = run(["web/src/main.js", ...build]);
  assert.ok(alone.some((f) => f.endsWith("-browser.test.js")));
  if (!both.all) assert.deepEqual(alone.filter((f) => !both.picked.some((p) => p.file === f)), []);
});

test("a deleted file and both paths of a renamed one still find their tests", () => {
  const files = { ...REPO };
  delete files["desktop/deep.js"];
  assert.deepEqual(picked(choose(["desktop/deep.js"], files)), ["test/mid.test.js"]);
  files["desktop/deeper.js"] = "";
  files["test/deeper.test.js"] = "";
  assert.deepEqual(picked(choose(["desktop/deep.js", "desktop/deeper.js"], files, [...TESTS, "test/deeper.test.js"])), ["test/deeper.test.js", "test/mid.test.js"]);
});

test("public/v2, its source, or both: the tests that read the built console and the checks of the build", () => {
  only(["public/v2/assets/a.js"], ...BUILD);
  only(["public/v2/assets/a.js", "web/src/lib/draw.js"], "test/ui-loader.test.js", ...WEB);
  only(["web/src/lib/draw.js"], "test/ui-loader.test.js", ...WEB);
});

// Tests that list a folder but do not check every file of web/src, docs or test, with what they list instead. A test that does check
// every file belongs in SCAN_TABLE (scripts/tests/pick.js), so that test:changed runs it for any change in that folder.
const NOT_A_SCANNER = {
  "web/src": {
    "test/crosstalk.test.js": "lists temp folders, and imports the one file of web/src it names",
    "test/design-tokens.test.js": "walks public/, and names the two files of web/src it reads",
    "test/desktop-config.test.js": "lists the desktop app's Rust files",
    "test/desktop-features.test.js": "lists docs/ (it is in the table for that) and a temp folder",
    "test/desktop-remote-chat.test.js": "lists a chat's session folder in its temp home, and imports the two files of web/src it names",
    "test/discover.test.js": "stands in for readdirSync on temp folders",
    "test/v2-library-editor-web.test.js": "names the files it reads",
    "test/v2-model-lists.test.js": "lists a temp folder",
    "test/v2-prompts.test.js": "names the files it reads",
    "test/v2-route.test.js": "copies the repo's top folders to a temp checkout",
    "test/v2-setup-followup.test.js": "lists temp folders",
    "test/v2-setup-followup2.test.js": "lists temp folders",
    "test/v2-termbridge.test.js": "lists temp folders",
    "test/version-sync.test.js": "lists docs/ (it is in the table for that)",
  },
  docs: {
    "test/desktop-setup.test.js": "walks desktop/setup (it is in the table for that) and names one document",
    "test/parity/table.test.js": "names docs/platform-differences.md, which picks it",
    "test/release.test.js": "lists a temp folder",
    "test/shared-setup.test.js": "lists temp folders",
    "test/test-tiers.test.js": "names docs/SECURITY-FIXES.md, which picks it",
    "test/v2-setup-map-web.test.js": "lists the style sheets of web/src (it is in the table for that)",
    "test/v2-setup-mcp.test.js": "walks temp folders",
  },
  test: {
    "test/parity/table.test.js": "lists test/parity (it is in the table for that)",
    "test/v2-setup-mcp.test.js": "walks temp folders",
  },
};

test("the real tree: a test that lists web/src, docs or test is in SCAN_TABLE or on the not-a-scanner list, so the table cannot fall behind", () => {
  const { suite } = require("../scripts/tests/suite"), root = path.join(__dirname, "..");
  const lists = /readdirSync|globSync|opendirSync|\breaddir\(/;
  // how a test says the folder: "web", "src" joined, the helper that knows web/src, "docs", or the test folder itself
  const says = {
    "web/src": [/web\/src\b|helpers\/web-src\b/, "web/src/x.js"],
    docs: [/(^|[^\w.\/-])docs(\/|["'`])/, "docs/x.md"],
    test: [/(readdirSync|walk|globSync)\(\s*(__dirname|path\.join\(\s*(ROOT|root|__dirname)\s*\/\s*test["'`])/, "test/x.test.js"],
  };
  const problems = [], used = new Set();
  for (const file of suite(root).files) {
    if (GUARDS.includes(file) || file === "test/test-changed.test.js") continue;      // the guards run after any change; this file holds the patterns themselves
    const text = fs.readFileSync(path.join(root, file), "utf8").replace(/(["'`])\s*,\s*["'`]/g, "/");
    if (!lists.test(text)) continue;
    for (const [folder, [re, probe]] of Object.entries(says)) {
      if (!re.test(text)) continue;
      const inTable = SCAN_TABLE.some(([changed, tests]) => changed.test(probe) && tests.includes(file));
      if (Object.hasOwn(NOT_A_SCANNER[folder], file)) used.add(folder + " " + file);
      else if (!inTable) problems.push(file + " lists a folder and says " + folder + ": add it to SCAN_TABLE in scripts/tests/pick.js, or to NOT_A_SCANNER here with what it lists instead");
    }
  }
  assert.deepEqual(problems, []);
  const stale = Object.entries(NOT_A_SCANNER).flatMap(([folder, files]) => Object.keys(files).map((f) => folder + " " + f)).filter((k) => !used.has(k));
  assert.deepEqual(stale, [], "on the not-a-scanner list for no reason any more");
  for (const [, tests] of SCAN_TABLE) for (const f of tests) assert.ok(fs.existsSync(path.join(root, f)), f + " exists");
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
  assert.match(out.stdout, /left  test\/uses\.test\.js  \(names nothing that changed/);
  assert.equal(fs.existsSync(path.join(r.dir, "ran.txt")), false);
});

test("with no main branch to be found, everything runs and it says so", (t) => {
  const r = gitRepo(t, "trunk");
  assert.match(r.run().stdout, /running everything: no main branch/);
});
