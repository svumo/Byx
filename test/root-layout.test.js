"use strict";
// The top level of the checkout: the server code is in server/, and server.js and ts-hook.js stay at the top only as one-line shims, because installed
// systemd units, launchd agents and Byx Desktop run those two paths. data/, build/ts and public/ stay beside them, so an existing install keeps its things.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { startServer } = require("./helpers/server");
const ROOT = path.join(__dirname, "..");
const SHIMS = ["server.js", "ts-hook.js"];

// A copy of what a server needs to run, so "no BYX_DATA" can be tried without touching this checkout's own data/.
function copyCheckout(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "byx-layout-")));
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* Windows can hold it a moment */ } });
  for (const n of ["server", "src", "v2", "vendor", "public", "scripts", "package.json", ...SHIMS]) fs.cpSync(path.join(ROOT, n), path.join(root, n), { recursive: true });
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"), "junction");
  fs.mkdirSync(path.join(root, "data"));      // every install so far has it
  return root;
}

test("the only top-level .js files are the two shims, and each only requires its namesake in server/", () => {
  assert.deepEqual(fs.readdirSync(ROOT).filter((n) => n.endsWith(".js")).sort(), SHIMS);
  for (const n of SHIMS) assert.equal(fs.readFileSync(path.join(ROOT, n), "utf8").replace(/\/\/[^\n]*/g, "").trim(), 'require("./server/' + n + '");', n);
});

test("the code in server/ still means the checkout folder: build/ts, the hook it names, and the folder and log the supervisor uses", (t) => {
  const P = require("../server/prestrip.js");
  assert.equal(P.cacheDir({}), path.join(ROOT, "build", "ts"));
  assert.deepEqual(P.engineArgs({ prestrip: true }), ["--require", path.join(ROOT, "server", "ts-hook.js")]);
  const root = copyCheckout(t), env = { HOME: root, USERPROFILE: root };
  assert.equal(require(path.join(root, "server", "accounts.js")).defaultFile(env), path.join(root, "data", "accounts.json"));
  const kids = [], spawn = (bin, args, opts) => { kids.push({ args, opts }); return { on() {}, kill() {} }; };
  require(path.join(root, "server", "supervise.js")).supervise({ env, spawn }).stop();
  assert.equal(kids[0].opts.cwd, root);
  assert.deepEqual(kids[0].args, ["--require", path.join(root, "server", "ts-hook.js"), "server/server.js"]);
  assert.ok(fs.existsSync(path.join(root, "data", "server.log")), "the log is in <checkout>/data");
});

test("an installed unit's command line (node --require ts-hook.js server.js) still boots, on the same data/, build/ts and public/", async (t) => {
  const root = copyCheckout(t);
  const s = await startServer(t, { prefix: "byx-oldunit-", entry: path.join(root, "server.js"), nodeArgs: ["--require", path.join(root, "ts-hook.js")],
    env: { BYX_DATA: undefined, BYX_TERMINALS_DIR: undefined, BYX_TS_CACHE: undefined, BYX_PRESTRIP: undefined, BYX_TMUX: "0" } });
  assert.match(s.output(), new RegExp("byx on 127\\.0\\.0\\.1:" + s.port));
  const page = await s.req("GET", "/", { accept: "text/html" });
  assert.equal(page.status, 200); assert.match(page.body, /\/v2\/assets\//, "public/ is served from <checkout>/public");
  assert.ok(fs.readdirSync(path.join(root, "data")).length, "the server keeps its things in <checkout>/data");
  assert.ok(fs.existsSync(path.join(root, "build", "ts", "manifest.json")), "the pre-stripped cache is <checkout>/build/ts");
  for (const n of ["data", "build", "public"]) assert.equal(fs.existsSync(path.join(root, "server", n)), false, "nothing under server/" + n);
});

test("the security policy and code of conduct are in .github/, the glossary in docs/", () => {
  for (const [from, to] of [["SECURITY.md", ".github/SECURITY.md"], ["CODE_OF_CONDUCT.md", ".github/CODE_OF_CONDUCT.md"], ["GLOSSARY.md", "docs/GLOSSARY.md"]]) {
    assert.ok(fs.existsSync(path.join(ROOT, to)), to);
    assert.equal(fs.existsSync(path.join(ROOT, from)), false, from + " is no longer at the top");
  }
});
