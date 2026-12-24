// The read-only file explorer (v2/files.js). The root of a browse is the SERVER's record of a terminal's folder; the browser only ever sends a relative path.
// These tests are the security argument: every way out of the folder, every secret, every size limit, and what a refusal looks like.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
// The folder explorer refuses anything in or above the HOME folder. Windows keeps the temp folder inside the home (AppData\Local\Temp), so these tests run with a home of their own.
const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "byx-files-home-")); process.env.USERPROFILE = FAKE_HOME; process.env.HOME = FAKE_HOME;
const F = require("../v2/files.js");
const { routesOf } = require("./helpers/routes");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "byx-files-"));
const w = (p, data = "x") => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
const rm = (d) => fs.rmSync(d, { recursive: true, force: true });
const code = (fn) => { try { fn(); } catch (e) { return e.code || e.message; } return null; };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);

test("cleanRel: only a plain relative path of ordinary names gets through", () => {
  // "a\\b" is refused on every OS, Linux too, where a backslash is an ordinary file name character: the page only ever sends "/" paths, and one rule everywhere means a
  // path that is a single name on Linux can never be two folders deep on Windows. (A Linux file whose name has a backslash in it is listed, but opening it is refused.)
  assert.deepEqual(F.cleanRel(""), []); assert.deepEqual(F.cleanRel("."), []); assert.deepEqual(F.cleanRel(undefined), []);
  assert.deepEqual(F.cleanRel("src/app.js"), ["src", "app.js"]); assert.deepEqual(F.cleanRel("a//b/"), ["a", "b"], "empty parts are dropped");
  for (const bad of ["..", "../x", "a/../b", "a/..", "/etc/passwd", "\\windows", "C:/x", "C:\\x", "c:", "a/b:stream", "file.txt:Zone.Identifier", "//server/share", "\\\\server\\share", "\\\\?\\C:\\x", "a\\b",
    "a\u0000b", "con.", "x ", "a/b./c", "a/ b", "~", "~/x", "%2e%2e/x", "..%2fx", "a/%00", "x".repeat(300), Array(60).fill("a").join("/"), 5, {}, ["a"]])
    assert.ok(code(() => F.cleanRel(bad)) === "bad_path", JSON.stringify(bad) + " should be refused, got " + code(() => F.cleanRel(bad)));
  assert.deepEqual(F.cleanRel("a b/c d.txt"), ["a b", "c d.txt"], "spaces inside a name are fine"); assert.deepEqual(F.cleanRel("..foo/.hidden"), ["..foo", ".hidden"], "a name that merely starts with dots is not '..'");
});

test("denied: secrets are refused wherever they sit and however they are cased", () => {
  const no = (p) => assert.equal(F.denied(F.cleanRel(p)), true, p + " should be denied"), yes = (p) => assert.equal(F.denied(F.cleanRel(p)), false, p + " should be allowed");
  for (const p of [".env", ".ENV", ".env.local", "app/.env.production", "x/.Env", "key.pem", "a/B.PEM", "server.key", "id_rsa", "id_rsa.pub", "id_ed25519", ".ssh/config", "deep/.ssh/known_hosts", ".npmrc", ".netrc", "credentials", "credentials.json", "a/Credentials.yml",
    "hosts.yml", ".git/config", ".git/objects/ab/cd", "sub/.git/HEAD", ".byx-token", ".byx-anything", ".claude/settings.json", ".claude-work/x", ".aws/credentials", ".gnupg/pubring.kbx", "cert.pfx", "cert.p12", "x.keystore", ".htpasswd", "secrets.json", "secret.txt", "flow-keys.json", "byx/data/Flow-Keys.json"]) no(p);
  for (const p of ["README.md", "src/app.js", "env.js", "environment.txt", "keyboard.md", "monkey.txt", "gitignore", ".gitignore", ".github/workflows/ci.yml", "docs/credentials-howto-NOT.md".replace("credentials-howto-NOT", "howto-sign-in"), "sshd.md", "my.pem.md"]) yes(p);
});

test("isProtected: a path reached through a link to a protected folder's parent is protected too (both sides are compared as real paths; macOS's /var is such a link)", (t) => {
  const d = fs.realpathSync.native(tmp()); t.after(() => rm(d));
  const dir = path.join(d, "real", "data"), alias = path.join(d, "alias"); w(path.join(dir, "a.txt"));
  try { fs.symlinkSync(path.join(d, "real"), alias, "junction"); } catch (e) { return t.skip("this machine does not allow folder links: " + e.code); }
  for (const p of [path.join(alias, "data"), path.join(alias, "data", "a.txt"), path.join(alias, "data", "not-there-yet", "b.txt")]) {
    assert.equal(F.isProtected(p, [dir]), true, p);
    assert.equal(F.isProtected(p, [{ dir, except: [] }]), true, p);
  }
  assert.equal(F.isProtected(path.join(alias, "other.txt"), [dir]), false, "beside it is not");
  assert.equal(F.isProtected(path.join(alias, "data", "wt", "chat"), [{ dir, except: [path.join(dir, "wt")] }]), false, "an exception holds through the link as well");
});

test("tooBroad: a home folder, a drive root or a shallow folder is never browsed; a project folder is", () => {
  assert.equal(F.tooBroad(os.homedir()), true); assert.equal(F.tooBroad(path.parse(os.homedir()).root), true); assert.equal(F.tooBroad(path.dirname(os.homedir())), true);
  assert.equal(F.tooBroad(""), true); assert.equal(F.tooBroad(undefined), true); assert.equal(F.tooBroad("relative/dir"), true);
  assert.equal(F.tooBroad(path.join(os.homedir(), "Documents")), true, "a top-level folder of the home is still broad");
  assert.equal(F.tooBroad(path.join(os.homedir(), "Documents", "github", "proj")), false); assert.equal(F.tooBroad(tmp()), false);
});

test("browse: lists a folder (folders first, A-Z), hides denied names, and gives size and time", () => {
  const d = tmp(); try {
    w(path.join(d, "b.txt"), "hello"); w(path.join(d, "a.md"), "# hi"); w(path.join(d, "zdir", "inner.js")); w(path.join(d, "adir", "x")); w(path.join(d, ".env"), "SECRET=1"); w(path.join(d, ".git", "config")); w(path.join(d, "ok.pem"), "k"); w(path.join(d, ".gitignore"), "x");
    const r = F.browse(d, "");
    assert.deepEqual(r.entries.map((e) => e.name), ["adir", "zdir", ".gitignore", "a.md", "b.txt"], JSON.stringify(r.entries.map((e) => e.name)));
    assert.deepEqual(r.entries.map((e) => e.type), ["dir", "dir", "file", "file", "file"]);
    const b = r.entries.find((e) => e.name === "b.txt"); assert.equal(b.size, 5); assert.ok(b.mtime > 1e12 && b.mtime <= Date.now() + 1000);
    assert.deepEqual(F.browse(d, "zdir").entries.map((e) => e.name), ["inner.js"]); assert.equal(F.browse(d, "zdir").path, "zdir");
    assert.equal(code(() => F.browse(d, "nope")), "not_found"); assert.equal(code(() => F.browse(d, "b.txt")), "not_dir");
    assert.equal(code(() => F.browse(d, ".git")), "denied"); assert.equal(code(() => F.browse(d, "../")), "bad_path");
  } finally { rm(d); }
});

test("browse: at most 1000 entries, and it says so", () => {
  const d = tmp(); try {
    for (let i = 0; i < 1005; i++) fs.writeFileSync(path.join(d, "f" + String(i).padStart(4, "0")), "");
    const r = F.browse(d, ""); assert.equal(r.entries.length, 1000); assert.equal(r.truncated, true);
  } finally { rm(d); }
});

test("a folder link that leads outside the root is refused, listed as nothing, and cannot be read through", () => {
  const d = tmp(), out = tmp(); try {
    w(path.join(out, "secret.txt"), "TOP SECRET"); w(path.join(d, "inside", "fine.txt"), "fine");
    let linked = true; try { fs.symlinkSync(out, path.join(d, "escape"), "junction"); } catch { linked = false; }
    fs.symlinkSync(path.join(d, "inside"), path.join(d, "alias"), "junction");
    if (linked) {
      assert.ok(!F.browse(d, "").entries.some((e) => e.name === "escape"), "an escaping link is not even listed");
      assert.equal(code(() => F.browse(d, "escape")), "denied"); assert.equal(code(() => F.readFile(d, "escape/secret.txt")), "denied");
    }
    assert.deepEqual(F.browse(d, "alias").entries.map((e) => e.name), ["fine.txt"], "a link that stays inside is fine");
    assert.equal(F.readFile(d, "alias/fine.txt").text, "fine");
  } finally { rm(d); rm(out); }
});

test("a file link to a secret name or outside the root is refused (skipped when the machine does not allow file links)", (t) => {
  const d = tmp(), out = tmp(); try {
    w(path.join(out, "o.txt"), "outside"); w(path.join(d, ".env"), "SECRET=1");
    try { fs.symlinkSync(path.join(out, "o.txt"), path.join(d, "o-link.txt")); fs.symlinkSync(path.join(d, ".env"), path.join(d, "innocent.txt")); } catch { t.skip("no permission to make file links here"); return; }
    assert.equal(code(() => F.readFile(d, "o-link.txt")), "denied"); assert.equal(code(() => F.readFile(d, "innocent.txt")), "denied", "a harmless name that resolves to .env is still .env");
    assert.deepEqual(F.browse(d, "").entries.map((e) => e.name), [], "neither link is listed");
  } finally { rm(d); rm(out); }
});

test("readFile: text comes back as text; big text is cut at 512 KB and says so; binary is reported, not sent", () => {
  const d = tmp(); try {
    w(path.join(d, "a.txt"), "héllo\nworld"); w(path.join(d, "big.txt"), "a".repeat(600 * 1024)); w(path.join(d, "bin.dat"), Buffer.from([1, 2, 0, 3, 4])); w(path.join(d, "empty.txt"), "");
    const a = F.readFile(d, "a.txt"); assert.deepEqual([a.kind, a.text, a.truncated, a.name], ["text", "héllo\nworld", false, "a.txt"]); assert.equal(a.size, Buffer.byteLength("héllo\nworld"));
    const big = F.readFile(d, "big.txt"); assert.equal(big.kind, "text"); assert.equal(big.text.length, 512 * 1024); assert.equal(big.truncated, true); assert.equal(big.size, 600 * 1024);
    assert.deepEqual([F.readFile(d, "bin.dat").kind, F.readFile(d, "bin.dat").text], ["binary", undefined]); assert.equal(F.readFile(d, "empty.txt").text, "");
    assert.equal(code(() => F.readFile(d, "missing.txt")), "not_found"); assert.equal(code(() => F.readFile(d, "")), "not_file"); assert.equal(code(() => F.readFile(d, "../x")), "bad_path");
    w(path.join(d, ".env"), "SECRET=1"); assert.equal(code(() => F.readFile(d, ".env")), "denied");
  } finally { rm(d); }
});

test("readImage: only a real picture under 5 MB, by its bytes and not its name; an SVG is never served", () => {
  const d = tmp(); try {
    w(path.join(d, "p.png"), PNG); w(path.join(d, "fake.png"), "<svg onload=alert(1)>"); w(path.join(d, "v.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>"); w(path.join(d, "huge.png"), Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]));
    w(path.join(d, "renamed.txt"), PNG);
    const p = F.readImage(d, "p.png"); assert.equal(p.type, "image/png"); assert.deepEqual([...p.buf.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    assert.equal(F.readImage(d, "renamed.txt").type, "image/png", "judged by the bytes");
    assert.equal(code(() => F.readImage(d, "fake.png")), "not_image"); assert.equal(code(() => F.readImage(d, "v.svg")), "not_image"); assert.equal(code(() => F.readImage(d, "huge.png")), "too_large");
    assert.equal(F.readFile(d, "p.png").kind, "image", "the JSON read of a picture says so instead of sending bytes"); assert.equal(F.readFile(d, "p.png").text, undefined);
    assert.equal(F.readFile(d, "v.svg").kind, "text", "an SVG is shown as text (its markup), never as a picture");
  } finally { rm(d); }
});

// ---- the HTTP layer: root comes from the server, headers, status codes, no body for a refusal
function call(files, p, query = "") {
  const url = new URL("http://x" + p + (query ? "?" + query : "")), res = { headers: {}, status: 0, body: null, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body = b; }, get statusCode() { return this.status; }, set statusCode(v) { this.status = v; } };
  const sendJson = (r, status, obj) => { r.status = status; r.headers["content-type"] = "application/json"; r.body = JSON.stringify(obj); };
  return Promise.resolve(routesOf(files.routes, { send: sendJson })({ method: "GET" }, res, url)).then(() => ({ status: res.status, headers: res.headers, json: res.headers["content-type"] === "application/json" ? JSON.parse(res.body) : null, body: res.body }));
}

test("HTTP: the folder comes from the server's record of the terminal; the page sends only a relative path; refusals carry a code and no contents", async () => {
  const d = tmp(), logs = []; try {
    w(path.join(d, "a.txt"), "hello"); w(path.join(d, ".env"), "SECRET=1"); w(path.join(d, "p.png"), PNG);
    const files = F.createFiles({ rootOf: (id) => (id === "t1" ? d : id === "t2" ? os.homedir() : null), log: (m) => logs.push(m) });
    assert.equal(routesOf(files.routes).has("/api/v2/term/t1/files"), true); assert.equal(routesOf(files.routes).has("/api/v2/term/t1/file"), true); assert.equal(routesOf(files.routes).has("/api/v2/term/t1/transcript"), false); assert.equal(routesOf(files.routes).has("/api/v2/term/x1/files"), false);
    const l = await call(files, "/api/v2/term/t1/files"); assert.equal(l.status, 200); assert.deepEqual(l.json.entries.map((e) => e.name), ["a.txt", "p.png"]); assert.equal(l.json.ok, true); assert.equal(l.json.root, path.basename(d), "only the folder's name, never its full path");
    assert.ok(!JSON.stringify(l.json).includes(os.tmpdir().replace(/\\/g, "\\\\")), "no absolute path leaks");
    const f = await call(files, "/api/v2/term/t1/file", "path=a.txt"); assert.equal(f.status, 200); assert.equal(f.json.text, "hello");
    const img = await call(files, "/api/v2/term/t1/file", "path=p.png&raw=1"); assert.equal(img.status, 200); assert.equal(img.headers["content-type"], "image/png"); assert.equal(img.headers["x-content-type-options"], "nosniff"); assert.match(img.headers["content-security-policy"], /sandbox/); assert.equal(img.headers["cache-control"], "no-store"); assert.ok(Buffer.isBuffer(img.body));
    const t = await call(files, "/api/v2/term/t1/file", "path=a.txt&raw=1"); assert.equal(t.status, 415, "raw is for pictures only");
    for (const [q, status, cd] of [["path=.env", 403, "denied"], ["path=..%2Fx", 400, "bad_path"], ["path=%2Fetc%2Fpasswd", 400, "bad_path"], ["path=nope.txt", 404, "not_found"]]) { const r = await call(files, "/api/v2/term/t1/file", q); assert.deepEqual([r.status, r.json.code, r.json.ok], [status, cd, false], q); assert.ok(!JSON.stringify(r.json).includes("SECRET")); }
    const home = await call(files, "/api/v2/term/t2/files"); assert.equal(home.status, 200, "a wide folder lists its structure"); assert.equal(home.json.broad, true); assert.ok(home.json.entries.every((e) => e.name[0] !== "." && e.name.toLowerCase() !== "appdata"), "no dot-folders or AppData in a wide folder");
    const hf = await call(files, "/api/v2/term/t2/file", "path=x.txt"); assert.deepEqual([hf.status, hf.json.code], [403, "too_broad"], "but no file is ever read from a wide folder");
    assert.equal(l.json.broad, false);
    const none = await call(files, "/api/v2/term/t9/files"); assert.deepEqual([none.status, none.json.code], [404, "no_such_terminal"]);
    assert.ok(logs.some((m) => /denied/.test(m)) && !logs.join("\n").includes("SECRET=1"), "refusals are logged, contents never");
    assert.equal((await call(files, "/api/v2/term/t1/file", "path=a.txt")).headers["cache-control"], "no-store");
  } finally { rm(d); }
});

test("HTTP: an error while the chat's folder is looked up is the usual fixed refusal; its text reaches neither the page nor, with a path in it, the log", async () => {
  const logs = [], files = F.createFiles({ rootOf: () => { throw new Error("cannot open /srv/private/list.json"); }, log: (m) => logs.push(m) });
  for (const what of ["files", "file", "changes", "diff"]) { const r = await call(files, "/api/v2/term/t1/" + what); assert.deepEqual([r.status, r.json, r.headers["cache-control"]], [500, { ok: false, error: "failed", code: "failed" }, "no-store"], what); }
  assert.equal(logs.length, 4); assert.ok(logs.every((m) => /files: error cannot open <path>/.test(m)), logs[0]);
});

test("HTTP: only GET; anything else is 405", async () => {
  const files = F.createFiles({ rootOf: () => null }); const res = { headers: {}, setHeader() {}, end() {} };
  let got = null; await routesOf(files.routes, { send: (r, s, o) => { got = [s, o.code]; } })({ method: "POST" }, res, new URL("http://x/api/v2/term/t1/files"));
  assert.deepEqual(got, [405, "method_not_allowed"]);
});
