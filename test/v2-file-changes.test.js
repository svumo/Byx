"use strict";
// The Files tab's "Changed in this folder" list and its diff view (v2/file-changes.js, routed by v2/files.js): git's view of the chat's folder against HEAD,
// limited to that folder, secrets left out, a diff only for a listed path, and no repository config that can make git run a program.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const F = require("../v2/files.js"), C = require("../v2/file-changes.js");
const { routesOf } = require("./helpers/routes");

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "byx-changes-home-")); process.env.USERPROFILE = FAKE_HOME; process.env.HOME = FAKE_HOME;
const hasGit = (() => { try { cp.execFileSync("git", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const w = (p, data = "x") => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
const g = (d, ...a) => cp.execFileSync("git", ["-C", d, "-c", "user.email=t@example.test", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...a], { stdio: "pipe" });
function repo() {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "byx-changes-")));
  g(d, "init", "-q", "-b", "main");
  w(path.join(d, "app", "a.js"), "one\ntwo\nthree\n"); w(path.join(d, "app", "gone.txt"), "bye\n"); w(path.join(d, "top.md"), "# top\n"); w(path.join(d, ".gitignore"), "ignored.log\n");
  g(d, "add", "-A"); g(d, "commit", "-q", "-m", "first");
  return d;
}
function call(files, p, query = "") {
  const url = new URL("http://x" + p + (query ? "?" + query : "")), res = { headers: {}, status: 0, body: null, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body = b; } };
  const sendJson = (r, status, obj) => { r.status = status; r.body = JSON.stringify(obj); };
  return Promise.resolve(routesOf(files.routes, { send: sendJson })({ method: "GET" }, res, url)).then(() => ({ status: res.status, json: JSON.parse(res.body) }));
}

test("parsers: numstat and name-status with -z, binary counts as null", () => {
  const ns = C.parseNumstat(Buffer.from("3\t1\tsrc/a.js\0-\t-\tpic.png\0"));
  assert.deepEqual([...ns], [["src/a.js", { add: 3, del: 1 }], ["pic.png", { add: null, del: null }]]);
  assert.deepEqual([...C.parseNameStatus(Buffer.from("M\0src/a.js\0D\0old.txt\0A\0new.txt\0"))], [["src/a.js", "M"], ["old.txt", "D"], ["new.txt", "A"]]);
});

test("listChanges: modified, deleted, staged and untracked files against HEAD, with +/- counts; ignored files and secrets are left out", { skip: !hasGit && "no git here" }, async (t) => {
  const d = repo(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  w(path.join(d, "app", "a.js"), "one\nTWO\nthree\nfour\n"); fs.rmSync(path.join(d, "app", "gone.txt")); w(path.join(d, "new.txt"), "a\nb\n"); w(path.join(d, "staged.txt"), "s\n"); g(d, "add", "staged.txt");
  w(path.join(d, "ignored.log"), "x"); w(path.join(d, ".env"), "SECRET=1");
  const r = await C.listChanges(d, { denied: F.denied });
  assert.equal(r.git, true); assert.equal(r.branch, "main");
  assert.deepEqual(r.files.map((f) => [f.path, f.status, f.add, f.del]), [["app/a.js", "M", 2, 1], ["app/gone.txt", "D", 0, 1], ["new.txt", "A", 2, 0], ["staged.txt", "A", 1, 0]]);
  assert.ok(!r.files.some((f) => /env|ignored/.test(f.path)), "no secret, nothing ignored");
});

test("listChanges: a chat in a subfolder sees only its own part, with paths relative to it; outside a repository it says git: false", { skip: !hasGit && "no git here" }, async (t) => {
  const d = repo(), plain = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "byx-nogit-"))); t.after(() => { fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(plain, { recursive: true, force: true }); });
  w(path.join(d, "app", "a.js"), "changed\n"); w(path.join(d, "top.md"), "# changed\n");
  const r = await C.listChanges(path.join(d, "app"), { denied: F.denied });
  assert.deepEqual(r.files.map((f) => f.path), ["a.js"]);
  assert.deepEqual(await C.listChanges(plain), { git: false, branch: "", files: [], truncated: false });
});

test("HTTP changes and diff: the folder is the server's record, a diff only for a listed path, refusals carry a code", { skip: !hasGit && "no git here" }, async (t) => {
  const d = repo(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  w(path.join(d, "app", "a.js"), "one\nTWO\nthree\n"); w(path.join(d, "new.txt"), "hello\n"); w(path.join(d, ".env"), "SECRET=1");
  const files = F.createFiles({ rootOf: (id) => (id === "t1" ? d : id === "t2" ? os.homedir() : null) });
  assert.equal(routesOf(files.routes).has("/api/v2/term/t1/changes"), true); assert.equal(routesOf(files.routes).has("/api/v2/term/t1/diff"), true);
  const c = await call(files, "/api/v2/term/t1/changes"); assert.equal(c.status, 200);
  assert.deepEqual(c.json.files, [{ path: "app/a.js", status: "M", add: 1, del: 1 }, { path: "new.txt", status: "A", add: 1, del: 0 }]);
  assert.ok(!JSON.stringify(c.json).includes(d.replace(/\\/g, "\\\\")), "no absolute path");
  const m = await call(files, "/api/v2/term/t1/diff", "path=app%2Fa.js"); assert.equal(m.status, 200);
  assert.match(m.json.text, /^-two$/m); assert.match(m.json.text, /^\+TWO$/m); assert.match(m.json.text, /^@@ /m); assert.equal(m.json.truncated, false);
  const n = await call(files, "/api/v2/term/t1/diff", "path=new.txt"); assert.equal(n.status, 200); assert.match(n.json.text, /^\+hello$/m, "an untracked file diffs against nothing");
  for (const [q, status, code] of [["path=top.md", 404, "not_found"], ["path=.env", 403, "denied"], ["path=..%2Fx", 400, "bad_path"], ["", 400, "bad_path"]]) {
    const r = await call(files, "/api/v2/term/t1/diff", q); assert.deepEqual([r.status, r.json.code], [status, code], q); assert.ok(!JSON.stringify(r.json).includes("SECRET"));
  }
  const home = await call(files, "/api/v2/term/t2/changes"); assert.deepEqual([home.status, home.json.code], [403, "too_broad"], "never in a home folder");
});

test("git runs with no pager, external diff, textconv or fsmonitor, and no optional locks (a repository's config cannot run a program)", async () => {
  const seen = [];
  await C.git("/x", ["status"], { run: (bin, args, opts, cb) => { seen.push({ bin, args, env: opts.env }); cb(null, Buffer.from("")); } });
  const a = seen[0].args.join(" ");
  assert.equal(seen[0].bin, "git"); assert.match(a, /-c core\.fsmonitor=false/); assert.match(a, /-c diff\.external= /); assert.match(a, /--no-pager/);
  assert.equal(seen[0].env.GIT_OPTIONAL_LOCKS, "0"); assert.equal(seen[0].env.GIT_TERMINAL_PROMPT, "0");
  const src = fs.readFileSync(path.join(__dirname, "..", "v2", "file-changes.js"), "utf8");
  assert.match(src, /"--no-ext-diff", "--no-textconv"/);
});

test("paths are literal to git: a diff of p/[id].js is that file only, and a file named * never brings in other files (a tracked .env stays out)", { skip: !hasGit && "no git here" }, async (t) => {
  const d = repo(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const star = process.platform !== "win32";      // Windows has no file named *
  w(path.join(d, "p", "i.js"), "i\n"); w(path.join(d, "p", "[id].js"), "id\n"); w(path.join(d, ".env"), "SECRET=1\n"); if (star) w(path.join(d, "*"), "star\n");
  g(d, "add", "-A", "-f"); g(d, "commit", "-q", "-m", "more");
  w(path.join(d, "p", "i.js"), "I CHANGED\n"); w(path.join(d, "p", "[id].js"), "id changed\n"); w(path.join(d, ".env"), "SECRET=2\n"); if (star) w(path.join(d, "*"), "star changed\n");
  const files = F.createFiles({ rootOf: () => d });
  const r = await call(files, "/api/v2/term/t1/diff", "path=" + encodeURIComponent("p/[id].js"));
  assert.equal(r.status, 200); assert.match(r.json.text, /^\+id changed$/m); assert.doesNotMatch(r.json.text, /I CHANGED/, "p/i.js is not part of it");
  if (star) {
    const s = await call(files, "/api/v2/term/t1/diff", "path=" + encodeURIComponent("*"));
    assert.equal(s.status, 200); assert.match(s.json.text, /^\+star changed$/m); assert.doesNotMatch(s.json.text, /SECRET|I CHANGED|id changed/, "only the file named *");
  }
});

test("listChanges reads the disk only for the files it keeps: the list is cut to MAX_FILES before new files have their lines counted", { skip: !hasGit && "no git here" }, async (t) => {
  const d = repo(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  for (let i = 0; i < C.MAX_FILES + 60; i++) w(path.join(d, "many", "f" + String(i).padStart(4, "0") + ".txt"), "a\nb\n");
  const sync = fs.openSync, prom = fs.promises.open; let opened = 0;
  fs.openSync = (...a) => { opened++; return sync(...a); }; fs.promises.open = (...a) => { opened++; return prom(...a); };
  try {
    const r = await C.listChanges(d, { denied: F.denied });
    assert.equal(r.files.length, C.MAX_FILES); assert.equal(r.truncated, true); assert.equal(r.files[0].add, 2);
  } finally { fs.openSync = sync; fs.promises.open = prom; }
  assert.ok(opened <= C.MAX_FILES, "opened " + opened + " files for a list of " + C.MAX_FILES);
});

test("a diff asks git about that one path: it does not list the whole folder again", { skip: !hasGit && "no git here" }, async (t) => {
  const d = repo(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  w(path.join(d, "app", "a.js"), "one\nTWO\nthree\n"); w(path.join(d, "new.txt"), "hello\n");
  const calls = [], gitRun = (bin, args, opts, cb) => { calls.push(args.join(" ")); return cp.execFile(bin, args, opts, cb); };
  const files = F.createFiles({ rootOf: () => d, gitRun });
  for (const p of ["app/a.js", "new.txt"]) {
    calls.length = 0;
    const r = await call(files, "/api/v2/term/t1/diff", "path=" + encodeURIComponent(p)); assert.equal(r.status, 200, p);
    assert.ok(!calls.some((c) => / -- \.$/.test(c)), "no whole-folder listing for " + p + ": " + calls.join(" | "));
  }
});

test("a filter driver from the repository's config or .gitattributes does not run while listing or diffing (no program runs)", { skip: !hasGit && "no git here" }, async (t) => {
  const d = repo(), marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "byx-changes-marker-")), "ran"); t.after(() => { fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(path.dirname(marker), { recursive: true, force: true }); });
  const cmd = JSON.stringify(process.execPath).replace(/\\\\/g, "/") + " -e \"require('fs').writeFileSync('" + marker.replace(/\\/g, "/") + "','x');process.stdin.pipe(process.stdout)\"";
  g(d, "config", "filter.mark.clean", cmd); g(d, "config", "filter.mark.smudge", cmd); g(d, "config", "filter.mark.required", "true");
  g(d, "config", "filter.other.process", cmd);
  w(path.join(d, ".gitattributes"), "*.js filter=mark\n"); w(path.join(d, ".git", "info", "attributes"), "*.md filter=other\n*.txt filter=mark\n");
  w(path.join(d, "app", "a.js"), "one\nTWO\nthree\n"); w(path.join(d, "top.md"), "# changed\n"); w(path.join(d, "new.txt"), "n\n");
  fs.utimesSync(path.join(d, "app", "a.js"), new Date(0), new Date(0));      // a stale stat makes git re-read (and so clean) the file
  const r = await C.listChanges(d, { denied: F.denied });
  assert.deepEqual(r.files.map((f) => f.path), [".gitattributes", "app/a.js", "new.txt", "top.md"]);
  for (const f of r.files) await C.fileDiff(d, f, { head: true });
  const files = F.createFiles({ rootOf: () => d }); await call(files, "/api/v2/term/t1/diff", "path=app%2Fa.js");
  assert.equal(fs.existsSync(marker), false, "the filter program ran");
});

test("countLines: a link or anything that is not a plain file is not read (a pipe would block)", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-changes-lnk-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  w(path.join(dir, "real.txt"), "a\nb\nc\n");
  assert.equal(await C.countLines(path.join(dir, "real.txt")), 3);
  try { fs.symlinkSync(path.join(dir, "real.txt"), path.join(dir, "link.txt")); assert.equal(await C.countLines(path.join(dir, "link.txt")), null); } catch (e) { if (e.code !== "EPERM") throw e; }
  if (process.platform !== "win32") { cp.execFileSync("mkfifo", [path.join(dir, "pipe")]); assert.equal(await C.countLines(path.join(dir, "pipe")), null); }
});

test("a protected folder inside the chat's folder is left out of the list and its files get no diff", { skip: !hasGit && "no git here" }, async (t) => {
  const d = repo(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  w(path.join(d, "keep", "k.txt"), "k\n"); g(d, "add", "-A"); g(d, "commit", "-q", "-m", "k");
  w(path.join(d, "keep", "k.txt"), "k2\n"); w(path.join(d, "app", "a.js"), "changed\n"); fs.rmSync(path.join(d, "app", "gone.txt"));
  const files = F.createFiles({ rootOf: () => d, protect: [path.join(d, "keep")] });
  const c = await call(files, "/api/v2/term/t1/changes"); assert.equal(c.status, 200);
  assert.deepEqual(c.json.files.map((f) => f.path), ["app/a.js", "app/gone.txt"]);
  const r = await call(files, "/api/v2/term/t1/diff", "path=keep%2Fk.txt"); assert.deepEqual([r.status, r.json.code], [403, "denied"]);
});

test("a git that times out or answers too much is reported (error), not shown as a short or empty list", { skip: !hasGit && "no git here" }, async (t) => {
  const d = repo(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  w(path.join(d, "app", "a.js"), "changed\n");
  const slow = (bin, args, opts, cb) => (args.includes("ls-files") ? cb(Object.assign(new Error("killed"), { killed: true, signal: "SIGTERM" }), Buffer.from("")) : cp.execFile(bin, args, opts, cb));
  assert.equal((await C.listChanges(d, { run: slow })).error, "timeout");
  const big = (bin, args, opts, cb) => (args.includes("--numstat") ? cb(Object.assign(new Error("stdout maxBuffer length exceeded"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }), Buffer.from("")) : cp.execFile(bin, args, opts, cb));
  assert.equal((await C.listChanges(d, { run: big })).error, "too_big");
  const fine = await C.listChanges(d); assert.equal(fine.error, undefined);
  const r1 = await C.listChanges(d, { run: (bin, args, opts, cb) => (args.includes("--is-inside-work-tree") ? cb(Object.assign(new Error("killed"), { killed: true }), Buffer.from("")) : cp.execFile(bin, args, opts, cb)) });
  assert.deepEqual([r1.git, r1.error], [false, "timeout"]);
});

test("a submodule's own filter driver does not run: git does not look inside a submodule for edits, a moved submodule commit is still listed", { skip: !hasGit && "no git here" }, async (t) => {
  const d = repo(), sub = repo(), marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "byx-changes-marker-")), "ran");
  t.after(() => { for (const x of [d, sub, path.dirname(marker)]) fs.rmSync(x, { recursive: true, force: true }); });
  g(d, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "sm"); g(d, "commit", "-q", "-m", "sm");
  const smGit = path.join(d, ".git", "modules", "sm"), cmd = JSON.stringify(process.execPath).replace(/\\\\/g, "/") + " -e \"require('fs').writeFileSync('" + marker.replace(/\\/g, "/") + "','x');process.stdin.pipe(process.stdout)\"";
  cp.execFileSync("git", ["--git-dir", smGit, "config", "filter.mark.clean", cmd]);
  w(path.join(smGit, "info", "attributes"), "* filter=mark\n");
  w(path.join(d, "sm", "app", "a.js"), "edited in the submodule\n"); fs.utimesSync(path.join(d, "sm", "app", "a.js"), new Date(0), new Date(0));
  let r = await C.listChanges(d, { denied: F.denied });
  assert.equal(fs.existsSync(marker), false, "the submodule's filter ran");
  assert.ok(!r.files.some((f) => f.path === "sm"), "an edit inside the submodule is not looked for");
  g(path.join(d, "sm"), "add", "-A"); fs.rmSync(marker, { force: true });
  g(path.join(d, "sm"), "-c", "filter.mark.clean=", "commit", "-q", "-m", "moved");
  r = await C.listChanges(d, { denied: F.denied });
  assert.ok(r.files.some((f) => f.path === "sm" && f.status === "M"), "a moved submodule commit is listed: " + JSON.stringify(r.files));
  assert.equal(fs.existsSync(marker), false, "the submodule's filter ran");
});

test("a git config read that fails (not just 'no such key') leaves the filters unknown: git is not run for the changes, and the list says so", { skip: !hasGit && "no git here" }, async (t) => {
  const d = repo(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  w(path.join(d, "app", "a.js"), "changed\n");
  const seen = [], run = (bin, args, opts, cb) => { seen.push(args.join(" ")); return args.includes("--get-regexp") ? cb(Object.assign(new Error("killed"), { killed: true }), Buffer.from("")) : cp.execFile(bin, args, opts, cb); };
  const r = await C.listChanges(d, { run });
  assert.equal(r.error, "failed"); assert.deepEqual(r.files, []);
  assert.ok(!seen.some((a) => / diff /.test(" " + a + " ")), "no diff ran: " + seen.join(" | "));
  const run2 = (bin, args, opts, cb) => (args.includes("--get-regexp") ? cb(Object.assign(new Error("bad config"), { code: 3 }), Buffer.from("")) : cp.execFile(bin, args, opts, cb));
  assert.equal((await C.listChanges(d, { run: run2 })).error, "failed");
});

test("a protected folder full of changed files is checked without a realpath per file", { skip: !hasGit && "no git here" }, async (t) => {
  const d = repo(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  for (let i = 0; i < 200; i++) w(path.join(d, "keep", "k" + i + ".txt"), "k\n");
  w(path.join(d, "app", "a.js"), "changed\n");
  const files = F.createFiles({ rootOf: () => d, protect: [path.join(d, "keep"), { dir: path.join(d, "other"), except: [path.join(d, "other", "x")] }] });
  const orig = fs.realpathSync.native; let calls = 0; fs.realpathSync.native = (...a) => { calls++; return orig(...a); };
  let c; try { c = await call(files, "/api/v2/term/t1/changes"); } finally { fs.realpathSync.native = orig; }
  assert.deepEqual(c.json.files.map((f) => f.path), ["app/a.js"]);
  assert.ok(calls < 20, calls + " realpath calls for 201 files");
});
