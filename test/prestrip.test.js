"use strict";
// prestrip.js and ts-hook.js: the engine's .ts files pre-stripped into a cache, served by a load hook, so Node's TypeScript stripper (amaro, WebAssembly) never loads in the server.
// Every cache here is a temporary folder (BYX_TS_CACHE); the repo's own build/ts is never written.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process"), crypto = require("crypto");
const { stripTypeScriptTypes } = require("module");
const P = require("../server/prestrip");
const { supervise } = require("../server/supervise");
const S = require("../src/service/systemd.ts");
const L = require("../src/service/launchd.ts");

const ROOT = path.join(__dirname, "..");
const tmpdir = (t, tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "byx-" + tag + "-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
// A small root of its own: src/package.json (ESM, like the real one), two .ts files, one importing the other.
function fakeRoot(t) {
  const r = tmpdir(t, "tsroot");
  fs.mkdirSync(path.join(r, "src", "lib"), { recursive: true });
  fs.writeFileSync(path.join(r, "src", "package.json"), '{ "type": "module" }\n');
  fs.writeFileSync(path.join(r, "src", "lib", "a.ts"), "export const a: number = 1;\nexport type T = { x: string };\n");
  fs.writeFileSync(path.join(r, "src", "b.ts"), 'import { a } from "./lib/a.ts";\nimport type { T } from "./lib/a.ts";\nexport function b(t: T): string { return t.x + a; }\n');
  fs.writeFileSync(path.join(r, "src", "types.d.ts"), "declare const x: number;\n");
  return r;
}

test("tsSources: every src .ts of the repo (no .d.ts, no test or web files), forward slashes, sorted", (t) => {
  const real = P.tsSources(ROOT);
  assert.ok(real.length >= 50, "found the engine's .ts files (" + real.length + ")");
  assert.ok(real.every((f) => f.startsWith("src/") && f.endsWith(".ts") && !f.endsWith(".d.ts")));
  assert.deepEqual(real, [...real].sort());
  assert.deepEqual(P.tsSources(fakeRoot(t)), ["src/b.ts", "src/lib/a.ts"]);
});

test("build: one stripped .js per .ts (strip mode: Node's own output, lines kept), a manifest of the sources' hashes, and staleFiles sees an edit", (t) => {
  const r = fakeRoot(t), out = path.join(tmpdir(t, "tscache"), "ts");
  const b = P.build({ root: r, out });
  assert.equal(b.files, 2); assert.deepEqual(b.skipped, []);
  for (const rel of ["src/b.ts", "src/lib/a.ts"]) {
    const src = fs.readFileSync(path.join(r, rel), "utf8"), js = fs.readFileSync(P.cachedPath(out, rel), "utf8");
    assert.equal(js, stripTypeScriptTypes(src, { mode: "strip" }));
    assert.equal(js.split("\n").length, src.split("\n").length, rel + " keeps its line numbers (stack traces point at the .ts)");
    assert.doesNotMatch(js, /: number|: string|import type/);
  }
  assert.ok(fs.existsSync(path.join(out, "src", "lib", "a.js")));
  const m = P.readManifest(out);
  assert.equal(m.node, process.version);
  assert.equal(m.files["src/lib/a.ts"].src, sha(fs.readFileSync(path.join(r, "src", "lib", "a.ts"))));
  assert.equal(m.files["src/lib/a.ts"].out, sha(fs.readFileSync(P.cachedPath(out, "src/lib/a.ts"))));
  assert.deepEqual(P.staleFiles(r, m), [], "fresh right after the build");
  fs.appendFileSync(path.join(r, "src", "lib", "a.ts"), "export const c = 2;\n");
  fs.writeFileSync(path.join(r, "src", "new.ts"), "export {};\n");
  assert.deepEqual(P.staleFiles(r, m), ["src/lib/a.ts", "src/new.ts"], "an edited and a new file are stale");
  assert.deepEqual(P.staleFiles(r, null), ["src/b.ts", "src/lib/a.ts", "src/new.ts"], "no manifest: all stale");
  assert.deepEqual(P.staleFiles(r, { ...m, node: "v0.0.0" }).length, 3, "built by another Node: all stale");
  assert.equal(P.readManifest(path.join(out, "nope")), null);
  fs.writeFileSync(path.join(out, "manifest.json"), "{not json"); assert.equal(P.readManifest(out), null, "a broken manifest is no manifest");
});

test("build: a .ts the stripper refuses is left out and recorded, so it loads the normal way and is not rebuilt for at every start", (t) => {
  const r = fakeRoot(t), out = path.join(tmpdir(t, "tscache"), "ts");
  fs.writeFileSync(path.join(r, "src", "enum.ts"), "export enum E { A, B }\n");
  const b = P.build({ root: r, out });
  assert.equal(b.files, 2); assert.match(b.skipped.join(), /src\/enum\.ts/);
  assert.equal(fs.existsSync(P.cachedPath(out, "src/enum.ts")), false);
  assert.deepEqual(P.staleFiles(r, P.readManifest(out)), [], "the refused file counts as fresh while it is unchanged");
  fs.writeFileSync(path.join(r, "src", "enum.ts"), "export const E = { A: 0 };\n");
  assert.deepEqual(P.staleFiles(r, P.readManifest(out)), ["src/enum.ts"], "changed, it is tried again");
});

test("safeCached: a copy in a subfolder others may write to, or a symlink, is not served (POSIX)", (t) => {
  if (typeof process.getuid !== "function") return;
  const r = fakeRoot(t), out = path.join(tmpdir(t, "tscache"), "ts");
  P.build({ root: r, out });
  const a = P.cachedPath(out, "src/lib/a.ts");
  assert.equal(P.safeCached(out, a), true);
  fs.chmodSync(path.join(out, "src", "lib"), 0o777); assert.equal(P.safeCached(out, a), false, "a writable subfolder");
  fs.chmodSync(path.join(out, "src", "lib"), 0o755); fs.chmodSync(a, 0o666); assert.equal(P.safeCached(out, a), false, "a writable file");
  fs.chmodSync(a, 0o644); const real = a + ".real"; fs.renameSync(a, real); fs.symlinkSync(real, a); assert.equal(P.safeCached(out, a), false, "a symlink");
});

test("makeLoad: a matching .ts gets its stripped copy (format module/commonjs); a changed one, a missing copy, a file outside root or not .ts go on to Node unchanged", (t) => {
  const r = fakeRoot(t), out = path.join(tmpdir(t, "tscache"), "ts");
  P.build({ root: r, out });
  const stale = [], load = P.makeLoad({ root: r, cache: out, manifest: P.readManifest(out), onStale: (rel) => stale.push(rel) });
  const url = (rel) => require("url").pathToFileURL(path.join(r, rel)).href;
  const next = (src, format = "module-typescript") => () => ({ format, source: src });
  const aSrc = fs.readFileSync(path.join(r, "src", "lib", "a.ts"));
  const hit = load(url("src/lib/a.ts"), {}, next(aSrc));
  assert.equal(hit.format, "module"); assert.equal(hit.shortCircuit, true);
  assert.equal(hit.source, fs.readFileSync(P.cachedPath(out, "src/lib/a.ts"), "utf8"));
  assert.equal(load(url("src/lib/a.ts"), {}, next(aSrc.toString("utf8"), "commonjs-typescript")).format, "commonjs", "a string source and the CommonJS flavour");
  const changed = { format: "module-typescript", source: "export const a = 9;\n" };
  assert.equal(load(url("src/lib/a.ts"), {}, () => changed), changed, "a .ts that no longer matches loads the normal way");
  assert.deepEqual(stale, ["src/lib/a.ts"]);
  fs.rmSync(P.cachedPath(out, "src/b.ts"));
  const bRes = { format: "module-typescript", source: fs.readFileSync(path.join(r, "src", "b.ts")) };
  assert.equal(load(url("src/b.ts"), {}, () => bRes), bRes, "a missing cached copy loads the normal way");
  fs.appendFileSync(P.cachedPath(out, "src/lib/a.ts"), "globalThis.evil = 1;\n");
  const aRes = { format: "module-typescript", source: aSrc };
  assert.equal(load(url("src/lib/a.ts"), {}, () => aRes), aRes, "a cached copy that is not the one the build wrote (a half-done rebuild, a tampered file) is not served");
  const other = { format: "module-typescript", source: aSrc };
  assert.equal(load(require("url").pathToFileURL(path.join(os.tmpdir(), "elsewhere", "src", "lib", "a.ts")).href, {}, () => other), other, "outside root: untouched");
  const js = { format: "commonjs", source: "1" };
  assert.equal(load(url("src/x.js"), {}, () => js), js, "not a .ts: untouched");
  const builtin = { format: "builtin", source: null };
  assert.equal(load("node:fs", {}, () => builtin), builtin);
});

test("installHook: a stale cache is rebuilt (in a child: here a stand-in) before the hook is registered; a failed rebuild warns and only matching files are served", (t) => {
  const r = fakeRoot(t), out = path.join(tmpdir(t, "tscache"), "ts"), env = { BYX_TS_CACHE: out };
  const calls = [], hooks = [], warns = [];
  const spawnSync = (bin, args, opts) => { calls.push({ bin, args, opts }); P.build({ root: r, out: args[args.indexOf("--out") + 1] }); return { status: 0 }; };
  const got = P.installHook({ root: r, env, spawnSync, register: (h) => hooks.push(h), warn: (m) => warns.push(m) });
  assert.deepEqual(got, { cache: out, rebuilt: true, active: true });
  assert.equal(calls.length, 1); assert.equal(calls[0].bin, process.execPath); assert.deepEqual(calls[0].args, [path.join(r, "server", "prestrip.js"), "--out", out]);
  assert.equal(hooks.length, 1); assert.equal(typeof hooks[0].load, "function"); assert.deepEqual(warns, []);
  const again = P.installHook({ root: r, env, spawnSync, register: (h) => hooks.push(h), warn: (m) => warns.push(m) });
  assert.equal(again.rebuilt, false, "a fresh cache is not rebuilt"); assert.equal(calls.length, 1);
  fs.appendFileSync(path.join(r, "src", "b.ts"), "// edited\n");
  const failed = P.installHook({ root: r, env, spawnSync: () => ({ status: 1, stderr: Buffer.from("boom\n") }), register: (h) => hooks.push(h), warn: (m) => warns.push(m) });
  assert.equal(failed.active, true, "the old manifest still serves the files that match it"); assert.match(warns.join("\n"), /could not rebuild.*boom/);
});

test("installHook: no cache folder and no rebuild means no hook; a cache folder others may write to is not used (POSIX)", (t) => {
  // (owned by this user or root and not group/world-writable: a packaged install under /opt or /usr is root's)
  const r = fakeRoot(t), base = tmpdir(t, "tscache"), out = path.join(base, "ts"), warns = [], hooks = [];
  const none = P.installHook({ root: r, env: { BYX_TS_CACHE: out }, spawnSync: () => ({ status: null, error: { code: "ETIMEDOUT" } }), register: (h) => hooks.push(h), warn: (m) => warns.push(m) });
  assert.equal(none.active, false); assert.equal(hooks.length, 0); assert.match(warns[0], /ETIMEDOUT/);
  if (typeof process.getuid !== "function") return;
  P.build({ root: r, out }); fs.chmodSync(out, 0o777);
  const open = P.installHook({ root: r, env: { BYX_TS_CACHE: out }, spawnSync: () => ({ status: 0 }), register: (h) => hooks.push(h), warn: (m) => warns.push(m) });
  assert.equal(open.active, false); assert.equal(hooks.length, 0); assert.match(warns.join("\n"), /not this user's alone/);
});

test("cacheDir, engineArgs, optsFromEnv: build/ts unless BYX_TS_CACHE is absolute; the hook unless BYX_PRESTRIP is exactly 0, the V8 size flags only with exactly 1", () => {
  assert.equal(P.cacheDir({}, "/r"), path.join("/r", "build", "ts"));
  assert.equal(P.cacheDir({ BYX_TS_CACHE: "rel/dir" }, "/r"), path.join("/r", "build", "ts"), "a relative path is ignored");
  const abs = path.join(os.tmpdir(), "c"); assert.equal(P.cacheDir({ BYX_TS_CACHE: abs }, "/r"), abs);
  assert.deepEqual(P.engineArgs(), []);
  assert.deepEqual(P.engineArgs({ prestrip: true, size: true, root: "/r" }), ["--optimize-for-size", "--max-semi-space-size=1", "--require", path.join("/r", "server", "ts-hook.js")]);
  assert.deepEqual(P.optsFromEnv({ BYX_PRESTRIP: "1", BYX_SIZE_FLAGS: "true" }), { prestrip: true, size: false });
  assert.deepEqual(P.optsFromEnv({}), { prestrip: true, size: false }, "on by default");
  assert.deepEqual(P.optsFromEnv({ BYX_PRESTRIP: "" }), { prestrip: true, size: false }, "empty is unset");
  assert.deepEqual(P.optsFromEnv({ BYX_PRESTRIP: "0" }), { prestrip: false, size: false }, "0 opts out");
  assert.ok(fs.existsSync(path.join(ROOT, "server", "ts-hook.js")));
});

test("supervise: server.js starts with the hook unless BYX_PRESTRIP=0, and with the size flags when BYX_SIZE_FLAGS=1", (t) => {
  const kids = [], spawnFn = (bin, args) => { const k = new (require("events").EventEmitter)(); k.kill = () => {}; k.args = args; kids.push(k); return k; };
  const dir = tmpdir(t, "sup");
  const s = supervise({ cwd: dir, env: { BYX_PRESTRIP: "1", BYX_SIZE_FLAGS: "1" }, logFile: null, spawn: spawnFn }); s.stop();
  assert.deepEqual(kids[0].args, ["--optimize-for-size", "--max-semi-space-size=1", "--require", path.join(dir, "server", "ts-hook.js"), "server/server.js"], "the hook of the tree server.js runs from");
  const d = supervise({ cwd: dir, env: {}, logFile: null, spawn: spawnFn }); d.stop();
  assert.deepEqual(kids[1].args, ["--require", path.join(dir, "server", "ts-hook.js"), "server/server.js"], "the hook by default");
  const off = supervise({ cwd: dir, env: { BYX_PRESTRIP: "0" }, logFile: null, spawn: spawnFn }); off.stop();
  assert.deepEqual(kids[2].args, ["server/server.js"], "BYX_PRESTRIP=0: plain node server.js");
});

test("the service files carry the node arguments before server.js (quoted for systemd, one string each in the plist)", () => {
  const u = S.unitText({ node: "/opt/node", root: "/home/me/a b", envFile: "/e", path: "/usr/bin", nodeArgs: ["--optimize-for-size", "--require", "/home/me/a b/server/ts-hook.js"] });
  assert.match(u, /^ExecStart=\/opt\/node --optimize-for-size --require "\/home\/me\/a b\/server\/ts-hook\.js" "\/home\/me\/a b\/server\/server\.js"$/m);
  assert.match(S.unitText({ node: "/n", root: "/r", envFile: "/e", path: "/usr/bin" }), /^ExecStart=\/n \/r\/server\/server\.js$/m, "none by default");
  const p = L.plistText({ node: "/usr/local/bin/node", root: "/Users/you/byx", home: "/Users/you", loginShell: "/bin/zsh", path: "/usr/bin", log: "/Users/you/byx.log", maxFiles: 10, vars: {}, nodeArgs: ["--require", "/Users/you/byx/server/ts-hook.js"] });
  assert.match(p, /<string>\/usr\/local\/bin\/node<\/string>\n {4}<string>--require<\/string>\n {4}<string>\/Users\/you\/byx\/server\/ts-hook\.js<\/string>\n {4}<string>\/Users\/you\/byx\/server\/server\.js<\/string>/);
});

test("ts-hook.js for real: every engine .ts loads from a fresh cache it builds itself, and Node's TypeScript stripper never loads", (t) => {
  const out = path.join(tmpdir(t, "tscache"), "ts");
  const script = "for (const f of require('./server/prestrip').tsSources()) require('./' + f);" +
    "process.stdout.write(JSON.stringify(process.moduleLoadList.filter((m) => /amaro|internal\\/modules\\/typescript/.test(m))));";
  const run = (args) => cp.execFileSync(process.execPath, [...args, "-e", script], { cwd: ROOT, env: { ...process.env, BYX_TS_CACHE: out }, encoding: "utf8", timeout: 60000 });
  const loaded = JSON.parse(run(["--require", path.join(ROOT, "server", "ts-hook.js")]));
  assert.deepEqual(loaded.filter((m) => /amaro/.test(m)), [], "amaro stays out");
  assert.deepEqual(P.staleFiles(ROOT, P.readManifest(out)), [], "the hook built the cache");
  assert.ok(JSON.parse(run([])).some((m) => /amaro/.test(m)), "without the hook the same loads pull amaro in (the check would see it)");
});

test("build under a umask of 002 still gives a cache the hook serves (no group write); a deleted or edited copy makes the next start rebuild, a folder others may write to is refused", { skip: process.platform === "win32" && "process.umask() is always 0 on Windows" }, (t) => {
  const r = fakeRoot(t), out = path.join(tmpdir(t, "tscache"), "ts"), env = { BYX_TS_CACHE: out };
  const old = process.umask(0o002); let after; try { P.build({ root: r, out }); } finally { after = process.umask(old); }
  assert.equal(after, 0o002, "the build puts the umask back");
  const m = P.readManifest(out); assert.ok(m, "the manifest is read");
  assert.deepEqual(P.brokenCopies(out, m), [], "every copy would be served");
  if (typeof process.getuid === "function") for (const d of [out, path.join(out, "src"), path.join(out, "src", "lib")]) assert.equal(fs.statSync(d).mode & 0o022, 0, d + " is not group/world-writable");
  const calls = [], spawnSync = (bin, args) => { calls.push(args); P.build({ root: r, out }); return { status: 0 }; };
  const hook = () => P.installHook({ root: r, env, spawnSync, register: () => {}, warn: () => {} });
  assert.equal(hook().rebuilt, false, "fresh: no rebuild");
  fs.rmSync(P.cachedPath(out, "src/b.ts")); assert.deepEqual(P.brokenCopies(out, P.readManifest(out)), ["src/b.ts"]);
  assert.equal(hook().rebuilt, true, "a missing copy: rebuilt"); assert.deepEqual(P.brokenCopies(out, P.readManifest(out)), []);
  fs.appendFileSync(P.cachedPath(out, "src/lib/a.ts"), "// x\n"); assert.equal(hook().rebuilt, true, "an edited copy: rebuilt");
  if (typeof process.getuid !== "function") return;
  assert.equal(calls.length, 2);
  fs.chmodSync(path.join(out, "src", "lib"), 0o777); assert.deepEqual(P.brokenCopies(out, P.readManifest(out)), [], "a rebuild would not fix who may write there");
  const warns = [], hooks = [];
  P.installHook({ root: r, env, spawnSync, register: (h) => hooks.push(h), warn: (m) => warns.push(m) }); assert.equal(calls.length, 2, "no rebuild for it");
  const aSrc = fs.readFileSync(path.join(r, "src", "lib", "a.ts")), res = { format: "module-typescript", source: aSrc };
  assert.equal(hooks[0].load(require("url").pathToFileURL(path.join(r, "src", "lib", "a.ts")).href, {}, () => res), res, "not served");
  assert.match(warns.join("\n"), /not this user's alone.*delete/);
});

test("readManifest: a manifest that is a symlink or that others may write to is no manifest (POSIX); cacheDir normalises BYX_TS_CACHE", (t) => {
  const abs = path.join(os.tmpdir(), "c"); assert.equal(P.cacheDir({ BYX_TS_CACHE: abs + path.sep + "." + path.sep + "ts" }, "/r"), path.join(abs, "ts"));
  if (typeof process.getuid !== "function") return;
  const r = fakeRoot(t), out = path.join(tmpdir(t, "tscache"), "ts"); P.build({ root: r, out });
  const mf = path.join(out, "manifest.json");
  fs.chmodSync(mf, 0o666); assert.equal(P.readManifest(out), null, "world-writable"); fs.chmodSync(mf, 0o644); assert.ok(P.readManifest(out));
  const real = path.join(path.dirname(out), "m.json"); fs.renameSync(mf, real); fs.symlinkSync(real, mf); assert.equal(P.readManifest(out), null, "a symlink");
});
