// server/build-console.js: when the console is built, and what a failed build leaves behind. npm and Vite are a fake runner: no network.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");

const mod = () => require("../server/build-console");
const put = (root, f, text) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); };
const read = (root, f) => fs.readFileSync(path.join(root, f), "utf8");

function tree(t, { web = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "byx-build-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  if (web) { put(root, "web/package.json", "{}"); put(root, "web/package-lock.json", "lock-1\n"); put(root, "web/src/main.js", "one\ntwo\n"); put(root, "web/index.html", "<p></p>\n"); }
  return root;
}
// npm "installs" Vite; Vite writes a page whose script is named after the source, unless told to fail
function runner(root, o = {}) {
  const calls = [];
  const run = (c) => {
    calls.push(c);
    if (c.tool === "npm") { put(root, "web/node_modules/vite/bin/vite.js", ""); return { status: o.npmFails ? 1 : 0 }; }
    const out = c.args[c.args.indexOf("--outDir") + 1], name = "index-" + read(root, "web/src/main.js").replace(/\W/g, "") + ".js";
    put(out, "assets/" + name, "js"); put(out, "sw.js", "sw");
    if (!o.noIndex) put(out, "index.html", '<script src="/v2/assets/' + name + '"></script>');
    return { status: o.viteFails ? 1 : 0 };
  };
  return { run, calls };
}
const build = (root, r, more = {}) => { const lines = []; const code = mod().build({ root, run: r.run, env: {}, log: (s) => lines.push(s), ...more }); return { code, lines }; };
const tools = (r) => r.calls.map((c) => c.tool);
const snapshot = (root) => ["public/v2", "build"].flatMap((d) => (fs.existsSync(path.join(root, d)) ? fs.readdirSync(path.join(root, d), { recursive: true }) : []).map((f) => path.join(d, f)))
  .filter((f) => fs.statSync(path.join(root, f)).isFile()).sort().map((f) => [f, read(root, f)]);

test("no web/ folder: nothing runs, exit 0", (t) => {
  const root = tree(t, { web: false }), r = runner(root);
  assert.equal(mod().state({ root }), "no-source");
  assert.equal(build(root, r, { force: true }).code, 0);
  assert.equal(r.calls.length, 0); assert.deepEqual(fs.readdirSync(root), []);
});

test("first build installs and builds; a current build runs nothing; --force builds again without installing", (t) => {
  const root = tree(t), r = runner(root);
  assert.equal(mod().state({ root }), "missing");
  assert.equal(build(root, r).code, 0); assert.deepEqual(tools(r), ["npm", "vite"]);
  assert.equal(mod().state({ root }), "ok");
  assert.equal(build(root, r).code, 0); assert.equal(r.calls.length, 2, "nothing ran");
  assert.equal(build(root, r, { force: true }).code, 0); assert.deepEqual(tools(r), ["npm", "vite", "vite"]);
  assert.deepEqual(fs.readdirSync(path.join(root, "build")), ["console.json"], "the temporary folder is gone");
});

test("a changed source file is stale: rebuilt, the page replaced, old assets removed, a new stamp", (t) => {
  const root = tree(t), r = runner(root);
  build(root, r);
  const stamp = read(root, "build/console.json");
  put(root, "web/src/main.js", "three\n");
  assert.equal(mod().state({ root }), "stale");
  assert.equal(build(root, r).code, 0);
  assert.deepEqual(fs.readdirSync(path.join(root, "public/v2/assets")), ["index-three.js"]);
  assert.match(read(root, "public/v2/index.html"), /index-three\.js/);
  assert.notEqual(read(root, "build/console.json"), stamp); assert.equal(mod().state({ root }), "ok");
});

test("CRLF line endings are the same source", (t) => {
  const root = tree(t), r = runner(root);
  build(root, r);
  put(root, "web/src/main.js", "one\r\ntwo\r\n");
  assert.equal(mod().state({ root }), "ok");
});

test("a failed Vite, or one that writes no page, leaves the old build and stamp byte for byte and exits 1", (t) => {
  for (const o of [{ viteFails: true }, { noIndex: true }]) {
    const root = tree(t);
    build(root, runner(root));
    const before = snapshot(root);
    put(root, "web/src/main.js", "three\n");
    const res = build(root, runner(root, o));
    assert.equal(res.code, 1); assert.match(res.lines.at(-1), /not built.*error above.*npm ci/);
    assert.doesNotMatch(res.lines.at(-1), /network/, "a broken source is not a network fault");
    assert.deepEqual(snapshot(root), before);
  }
});

test("a failed Vite runs once; the last line also names the build tools, unless they were installed in this run", (t) => {
  const root = tree(t), first = runner(root, { viteFails: true }), a = build(root, first);
  assert.equal(a.code, 1); assert.deepEqual(tools(first), ["npm", "vite"]);
  assert.match(a.lines.at(-1), /the console build failed \(exit 1\)\. Fix the error above, then run {2}npm ci {2}again\.$/);
  build(root, runner(root)); put(root, "web/src/main.js", "three\n");
  const later = runner(root, { viteFails: true }), b = build(root, later);
  assert.equal(b.code, 1); assert.deepEqual(tools(later), ["vite"], "no install for a typo in the source");
  assert.match(b.lines.at(-1), /the console build failed \(exit 1\)\. Fix the error above, then run {2}npm ci {2}again\. If it is about the build tools, run {2}npm run web:install {2}first\.$/);
});

test("a dangling symlink in web/ (an editor's lock file) is not part of the source", (t) => {
  const root = tree(t), r = runner(root);
  build(root, r);
  try { fs.symlinkSync("someone@host.1234", path.join(root, "web/src/.#main.js")); }
  catch (e) { if (process.platform === "win32" && e.code === "EPERM") return t.skip("this Windows account may not create symlinks"); throw e; }
  assert.equal(mod().state({ root }), "ok");
  put(root, "web/src/main.js", "three\n");
  assert.equal(build(root, r).code, 0); assert.equal(mod().state({ root }), "ok");
});

test("a source file that cannot be read: one clear line and exit 1, nothing runs", (t) => {
  const root = tree(t), r = runner(root), real = fs.readFileSync;
  build(root, r);
  t.mock.method(fs, "readFileSync", (f, ...a) => { if (String(f).endsWith("main.js")) throw Object.assign(new Error("EACCES: permission denied, open 'main.js'"), { code: "EACCES" }); return real(f, ...a); });
  const res = build(root, r);
  assert.equal(res.code, 1); assert.equal(r.calls.length, 2, "nothing more ran");
  assert.equal(res.lines.length, 1); assert.match(res.lines[0], /not built: EACCES.*main\.js.*npm ci/); assert.doesNotMatch(res.lines[0], /network/);
});

test("npm is asked for the build tools even when the outer install omits them", (t) => {
  const root = tree(t), r = runner(root);
  build(root, r, { env: { npm_config_omit: "dev", NODE_ENV: "production", BYX_TOTP: "x" } });
  const npm = r.calls[0];
  for (const a of ["ci", "--include=dev", "--include=optional", "--prefix"]) assert.ok(npm.args.includes(a), a);
  assert.equal(npm.args[npm.args.indexOf("--prefix") + 1], path.join(root, "web"));
  assert.equal(npm.env.BYX_TOTP, undefined, "Byx's own settings are scrubbed");
});

test("a changed lockfile installs before it builds; a failed install builds nothing", (t) => {
  const root = tree(t), r = runner(root);
  build(root, r);
  put(root, "web/package-lock.json", "lock-2\n");
  assert.equal(mod().state({ root }), "stale");
  build(root, r);
  assert.deepEqual(tools(r), ["npm", "vite", "npm", "vite"]);
  put(root, "web/package-lock.json", "lock-3\n");
  const bad = runner(root, { npmFails: true });
  const res = build(root, bad);
  assert.equal(res.code, 1); assert.deepEqual(tools(bad), ["npm"]);
  assert.match(res.lines.at(-1), /not built.*network.*npm ci/);
});

test("--check exits 1 for a missing or stale build and builds nothing", (t) => {
  const root = tree(t), r = runner(root), check = () => mod().main(["--check"], { root, run: r.run, log() {} });
  assert.equal(check(), 1); assert.equal(r.calls.length, 0);
  build(root, r); assert.equal(check(), 0);
  put(root, "web/src/main.js", "three\n"); assert.equal(check(), 1);
  assert.equal(r.calls.length, 2);
});
