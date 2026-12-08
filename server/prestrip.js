"use strict";
// Pre-strips the engine's TypeScript (src/**/*.ts) to JavaScript ahead of time, so the server never loads Node's own type stripper (amaro, WebAssembly: about 22-35 MB of idle memory).
//   node server/prestrip.js [--out <dir>]     build the cache (npm run build:ts); Desktop packaging runs it before it bundles the engine
//   node server/prestrip.js --check           exit 1 when the cache is missing or older than a .ts file (prints which)
//   node server/prestrip.js --args [--size]   print the node arguments that start the engine on the cache, as JSON (for a launcher such as the Desktop shell)
// The cache: <dir>/src/x.js for every src/x.ts, and manifest.json { node, files: { "src/x.ts": { src, out } }, skipped: { "src/y.ts": src } } written last
// (sha256 of the .ts and of its stripped copy; skipped: a .ts the stripper refused, so it is not rebuilt for at every start). <dir> is BYX_TS_CACHE, else build/ts in the checkout folder.
// ts-hook.js (node --require ./server/ts-hook.js server/server.js) serves a cached file only while the .ts and the copy both still have their hashes in the manifest; any other .ts loads the normal
// way (Node strips it), so a stale or broken cache costs memory, never correctness. Strip mode, as Node itself runs .ts: types become spaces, so lines and columns stay put.
// Nothing here loads the stripper unless build() runs, and ts-hook.js runs that in a child node.
const fs = require("fs"), path = require("path"), crypto = require("crypto");

const ROOT = path.join(__dirname, "..");      // the checkout folder: src/ and build/ts are in it, this file is in server/
/** The V8 flags for a small idle footprint (Desktop opts in; a Server can with BYX_SIZE_FLAGS=1): about 4 MB less RSS on top of the cache. Not --jitless (slower xterm parsing). */
const SIZE_FLAGS = Object.freeze(["--optimize-for-size", "--max-semi-space-size=1"]);
const MANIFEST = "manifest.json";

/** The cache folder: BYX_TS_CACHE when it is an absolute path (normalised, so the folder checks below see the same path the copies have), else <root>/build/ts. */
function cacheDir(env = process.env, root = ROOT) {
  const v = String(env.BYX_TS_CACHE || "");
  return v && path.isAbsolute(v) ? path.resolve(v) : path.join(root, "build", "ts");
}

/** Every .ts under <root>/src (not .d.ts), as forward-slash paths relative to root, sorted. */
function tsSources(root = ROOT) {
  const out = [];
  (function walk(d) {
    let list; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== "node_modules") walk(f); }
      else if (e.isFile() && e.name.endsWith(".ts") && !e.name.endsWith(".d.ts")) out.push(path.relative(root, f).split(path.sep).join("/"));
    }
  })(path.join(root, "src"));
  return out.sort();
}

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
/** Where the stripped copy of a .ts (relative path) goes in the cache. */
const cachedPath = (cache, rel) => path.join(cache, ...rel.replace(/\.ts$/, ".js").split("/"));

// A file written whole or not at all (a temporary name, then a rename), so a server starting while another one builds never reads half a file.
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
  const tmp = file + "." + process.pid + "." + crypto.randomBytes(4).toString("hex") + ".tmp";
  fs.writeFileSync(tmp, data, { mode: 0o644 });
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
}

/** The manifest of a cache, or null when there is none, it is not one, or it fails safeEntry (a symlink, another user's, writable by others). */
function readManifest(cache) {
  try {
    if (!safeEntry(path.join(cache, MANIFEST), false)) return null;
    const m = JSON.parse(fs.readFileSync(path.join(cache, MANIFEST), "utf8"));
    return m && typeof m === "object" && m.files && typeof m.files === "object" ? m : null;
  } catch { return null; }
}

/** The .ts files the cache does not stand for (missing from the manifest, or changed since; all of them when another Node built it): an empty list means fresh. */
function staleFiles(root = ROOT, manifest) {
  const all = tsSources(root);
  if (!manifest || manifest.node !== process.version) return all;
  const files = manifest.files || {}, skipped = manifest.skipped || {};
  return all.filter((rel) => {
    let h; try { h = sha256(fs.readFileSync(path.join(root, rel))); } catch { return true; }
    return !((files[rel] && files[rel].src === h) || skipped[rel] === h);
  });
}

/** The cached copies the manifest names that are missing or not what the build wrote: a reason to rebuild even when every .ts is unchanged. (A copy in a folder that fails
 *  safeCached is not one: a rebuild would not change who may write there. makeLoad leaves it out and says so.) */
function brokenCopies(cache, manifest) {
  const files = (manifest && manifest.files) || {};
  return Object.keys(files).filter((rel) => { try { return sha256(fs.readFileSync(cachedPath(cache, rel))) !== files[rel].out; } catch { return true; } });
}

/** Strips every src .ts into the cache, the manifest last. A file the stripper refuses is left out (it loads the normal way, and fails there the same as before). */
function build({ root = ROOT, out = cacheDir(process.env, root) } = {}) {
  const t0 = Date.now(), { stripTypeScriptTypes } = require("module");
  const files = {}, skipped = {}, why = [];
  const umask = process.umask(0o022); process.umask(umask | 0o022);      // never group- or world-writable (a umask of 002 would make the folders 775, and safeCached would refuse every copy)
  try {
    fs.mkdirSync(out, { recursive: true, mode: 0o755 });
    for (const rel of tsSources(root)) {
      const src = fs.readFileSync(path.join(root, rel), "utf8");
      let js; try { js = stripTypeScriptTypes(src, { mode: "strip" }); } catch (e) { skipped[rel] = sha256(src); why.push(rel + ": " + String((e && e.message) || e).split("\n")[0]); continue; }
      writeAtomic(cachedPath(out, rel), js);
      files[rel] = { src: sha256(src), out: sha256(js) };
    }
    writeAtomic(path.join(out, MANIFEST), JSON.stringify({ node: process.version, files, skipped }, null, 1) + "\n");
  } finally { process.umask(umask); }
  return { out, files: Object.keys(files).length, skipped: why, ms: Date.now() - t0 };
}

// A cache folder another user could write to would let them run code as this one: it must be this user's or root's (a packaged install) and not group- or world-writable,
// else it is not used (Windows: not checked; it has no such mode bits).
// The same holds for every folder below it and every file served (lstat: a symlink is refused).
function safeEntry(p, dir) {
  try {
    const st = fs.lstatSync(p);
    if (dir ? !st.isDirectory() : !st.isFile()) return false;
    if (typeof process.getuid !== "function") return true;
    return (st.uid === process.getuid() || st.uid === 0) && (st.mode & 0o022) === 0;
  } catch { return false; }
}
const safeDir = (dir) => safeEntry(dir, true);
/** A cached file and the folders between it and the cache folder all pass safeEntry. */
function safeCached(cache, file) {
  if (!safeEntry(file, false)) return false;
  for (let d = path.dirname(file); d.length > cache.length && d.startsWith(cache); d = path.dirname(d)) if (!safeEntry(d, true)) return false;
  return true;
}

/** The load hook: a .ts under root whose hash and whose copy's hash match the manifest gets its stripped copy (format module / commonjs); everything else goes on to Node
 *  unchanged. onStale(rel) is called for a .ts in the manifest that does not match it (or whose copy is missing, changed, or not this user's alone). */
function makeLoad({ root = ROOT, cache, manifest, onStale = () => {} }) {
  const files = (manifest && manifest.files) || {}, rootUrl = require("url").pathToFileURL(root + path.sep).href;
  return function load(url, context, next) {
    const r = next(url, context);
    if (!url.startsWith(rootUrl) || !/\.ts$/.test(url.split(/[?#]/)[0]) || r.source == null) return r;
    const rel = decodeURIComponent(url.slice(rootUrl.length).split(/[?#]/)[0]);
    const want = files[rel];
    if (!want || typeof want !== "object") return r;
    if (sha256(typeof r.source === "string" ? r.source : Buffer.from(r.source)) !== want.src) { onStale(rel); return r; }
    const copy = cachedPath(cache, rel);
    if (!safeCached(cache, copy)) { onStale(rel, "unsafe"); return r; }
    let source; try { source = fs.readFileSync(copy, "utf8"); } catch { onStale(rel); return r; }
    if (sha256(source) !== want.out) { onStale(rel); return r; }
    const format = r.format === "module-typescript" ? "module" : r.format === "commonjs-typescript" ? "commonjs" : r.format;
    return { ...r, format, source, shortCircuit: true };
  };
}

/** What ts-hook.js runs: rebuild a stale cache in a child node (the stripper loads there, not here), then register the load hook. Returns what it did, for a test. */
function installHook({ root = ROOT, env = process.env, spawnSync = require("child_process").spawnSync, register = require("module").registerHooks, warn = (m) => process.stderr.write(m + "\n") } = {}) {
  const cache = cacheDir(env, root);
  let manifest = readManifest(cache), rebuilt = false;
  if (!manifest || staleFiles(root, manifest).length || brokenCopies(cache, manifest).length) {
    const r = spawnSync(process.execPath, [path.join(root, "server", "prestrip.js"), "--out", cache], { cwd: root, env, stdio: ["ignore", "ignore", "pipe"], timeout: 60000, windowsHide: true });
    rebuilt = true; manifest = readManifest(cache);
    if (r.status !== 0) warn("byx: could not rebuild the pre-stripped TypeScript in " + cache + " (" + String((r.error && r.error.code) || (r.stderr && r.stderr.toString().trim().split("\n").pop()) || "exit " + r.status).slice(0, 160) + "); the files it does not match load the normal way");
  }
  if (manifest && !safeDir(cache)) { warn("byx: not using the pre-stripped TypeScript in " + cache + ": the folder is not this user's alone"); manifest = null; }
  let told = false;
  const onStale = (rel, why) => { if (told) return; told = true;
    warn(why === "unsafe" ? "byx: not using the pre-stripped copy of " + rel + ": it, or a folder above it in " + cache + ", is not this user's alone, so Node strips it (delete " + cache + " and it is rebuilt)"
      : "byx: the pre-stripped TypeScript does not match " + rel + ", so Node strips it (npm run build:ts rebuilds the cache)"); };
  if (manifest) register({ load: makeLoad({ root, cache, manifest, onStale }) });
  return { cache, rebuilt, active: !!manifest };
}

/** The node arguments before server.js: the size flags and/or the hook. */
function engineArgs({ prestrip = false, size = false, root = ROOT } = {}) {
  return [...(size ? SIZE_FLAGS : []), ...(prestrip ? ["--require", path.join(root, "server", "ts-hook.js")] : [])];
}
/** A Server's switches: the cache and the hook are on unless BYX_PRESTRIP=0 (a stale or unusable cache falls back to normal loading, file by file); the V8 flags only with
 *  BYX_SIZE_FLAGS=1. Exactly "0" / "1", like the other switches (BYX_TMUX). */
const optsFromEnv = (env = process.env) => ({ prestrip: String(env.BYX_PRESTRIP || "") !== "0", size: env.BYX_SIZE_FLAGS === "1" });

module.exports = { SIZE_FLAGS, cacheDir, tsSources, cachedPath, readManifest, staleFiles, brokenCopies, build, makeLoad, installHook, engineArgs, optsFromEnv, safeDir, safeCached };

if (require.main === module) {
  const argv = process.argv.slice(2), at = argv.indexOf("--out");
  const out = at >= 0 && argv[at + 1] ? path.resolve(argv[at + 1]) : cacheDir();
  if (argv.includes("--args")) { console.log(JSON.stringify(engineArgs({ prestrip: true, size: argv.includes("--size") }))); }
  else if (argv.includes("--check")) {
    const stale = staleFiles(ROOT, readManifest(out));
    if (stale.length) { console.log("stale (" + stale.length + "): " + stale.join(", ")); process.exitCode = 1; } else console.log("fresh: " + out);
  } else {
    process.removeAllListeners("warning");      // stripTypeScriptTypes says it is experimental on every run; the build is the one place it runs
    const r = build({ out });
    console.log("pre-stripped " + r.files + " .ts files into " + r.out + " in " + r.ms + " ms" + (r.skipped.length ? "; left out (they load the normal way): " + r.skipped.join("; ") : ""));
  }
}
