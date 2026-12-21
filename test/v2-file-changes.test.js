"use strict";
// The Files tab's "Changed in this chat" list and its diff view (v2/file-changes.js, routed by v2/files.js): git's view of the chat's folder against HEAD,
// limited to that folder, secrets left out, a diff only for a listed path, and no repository config that can make git run a program.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const F = require("../v2/files.js"), C = require("../v2/file-changes.js");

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
  return Promise.resolve(files.handleApi({ method: "GET" }, res, url, { sendJson })).then(() => ({ status: res.status, json: JSON.parse(res.body) }));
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
  assert.equal(files.matches("/api/v2/term/t1/changes"), true); assert.equal(files.matches("/api/v2/term/t1/diff"), true);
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
