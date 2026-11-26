"use strict";
// Pre-strips the engine's TypeScript (src/**/*.ts) to JavaScript ahead of time, so the server never loads Node's own type stripper (amaro, WebAssembly: about 22-35 MB of idle memory).
//   node prestrip.js [--out <dir>]     build the cache (npm run build:ts); Desktop packaging runs it before it bundles the engine
//   node prestrip.js --check           exit 1 when the cache is missing or older than a .ts file (prints which)
//   node prestrip.js --args [--size]   print the node arguments that start the engine on the cache, as JSON (for a launcher such as the Desktop shell)
// The cache: <dir>/src/x.js for every src/x.ts, and manifest.json { node, files: { "src/x.ts": "<sha256 of the .ts>" } } written last. <dir> is BYX_TS_CACHE, else build/ts here.
// ts-hook.js (node --require ./ts-hook.js server.js) serves a cached file only while the .ts it stands for still has the hash in the manifest; any other .ts loads the normal
// way (Node strips it), so a stale or broken cache costs memory, never correctness. Strip mode, as Node itself runs .ts: types become spaces, so lines and columns stay put.
// Nothing here loads the stripper unless build() runs, and ts-hook.js runs that in a child node.
const fs = require("fs"), path = require("path"), crypto = require("crypto");

const ROOT = __dirname;
/** The V8 flags for a small idle footprint (Desktop opts in; a Server can with BYX_SIZE_FLAGS=1): about 4 MB less RSS on top of the cache. Not --jitless (slower xterm parsing). */
const SIZE_FLAGS = Object.freeze(["--optimize-for-size", "--max-semi-space-size=1"]);
const MANIFEST = "manifest.json";

/** The cache folder: BYX_TS_CACHE when it is an absolute path, else <root>/build/ts. */
function cacheDir(env = process.env, root = ROOT) {
  const v = String(env.BYX_TS_CACHE || "");
  return v && path.isAbsolute(v) ? v : path.join(root, "build", "ts");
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
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + "." + process.pid + "." + crypto.randomBytes(4).toString("hex") + ".tmp";
  fs.writeFileSync(tmp, data, { mode: 0o644 });
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
}

/** The manifest of a cache, or null when there is none or it is not one. */
function readManifest(cache) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(cache, MANIFEST), "utf8"));
    return m && typeof m === "object" && m.files && typeof m.files === "object" ? m : null;
  } catch { return null; }
}

/** The .ts files the cache does not stand for (missing from the manifest, or changed since): an empty list means fresh. */
function staleFiles(root = ROOT, manifest) {
  const files = (manifest && manifest.files) || {};
  return tsSources(root).filter((rel) => { try { return files[rel] !== sha256(fs.readFileSync(path.join(root, rel))); } catch { return true; } });
}

/** Strips every src .ts into the cache, the manifest last. A file the stripper refuses is left out (it loads the normal way, and fails there the same as before). */
function build({ root = ROOT, out = cacheDir(process.env, root) } = {}) {
  const t0 = Date.now(), { stripTypeScriptTypes } = require("module");
  const files = {}, skipped = [];
  fs.mkdirSync(out, { recursive: true, mode: 0o755 });
  for (const rel of tsSources(root)) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    let js; try { js = stripTypeScriptTypes(src, { mode: "strip" }); } catch (e) { skipped.push(rel + ": " + String((e && e.message) || e).split("\n")[0]); continue; }
    writeAtomic(cachedPath(out, rel), js);
    files[rel] = sha256(src);
  }
  writeAtomic(path.join(out, MANIFEST), JSON.stringify({ node: process.version, files }, null, 1) + "\n");
  return { out, files: Object.keys(files).length, skipped, ms: Date.now() - t0 };
}

// A cache folder another user could write to would let them run code as this one: it must be this user's or root's (a packaged install) and not group- or world-writable,
// else it is not used (Windows: not checked; it has no such mode bits).
function safeDir(dir) {
  try {
    const st = fs.statSync(dir);
    if (!st.isDirectory()) return false;
    if (typeof process.getuid !== "function") return true;
    return (st.uid === process.getuid() || st.uid === 0) && (st.mode & 0o022) === 0;
  } catch { return false; }
}

/** The load hook: a .ts under root whose hash matches the manifest gets its stripped copy (format module / commonjs); everything else goes on to Node unchanged.
 *  onStale(rel) is called for a .ts that is in the cache's folder but does not match it. */
function makeLoad({ root = ROOT, cache, manifest, onStale = () => {} }) {
  const files = (manifest && manifest.files) || {}, rootUrl = require("url").pathToFileURL(root + path.sep).href;
  return function load(url, context, next) {
    const r = next(url, context);
    if (!url.startsWith(rootUrl) || !/\.ts$/.test(url.split(/[?#]/)[0]) || r.source == null) return r;
    const rel = decodeURIComponent(url.slice(rootUrl.length).split(/[?#]/)[0]);
    const want = files[rel];
    if (!want) return r;
    if (sha256(typeof r.source === "string" ? r.source : Buffer.from(r.source)) !== want) { onStale(rel); return r; }
    let source; try { source = fs.readFileSync(cachedPath(cache, rel), "utf8"); } catch { onStale(rel); return r; }
    const format = r.format === "module-typescript" ? "module" : r.format === "commonjs-typescript" ? "commonjs" : r.format;
    return { ...r, format, source, shortCircuit: true };
  };
}

/** What ts-hook.js runs: rebuild a stale cache in a child node (the stripper loads there, not here), then register the load hook. Returns what it did, for a test. */
function installHook({ root = ROOT, env = process.env, spawnSync = require("child_process").spawnSync, register = require("module").registerHooks, warn = (m) => process.stderr.write(m + "\n") } = {}) {
  const cache = cacheDir(env, root);
  let manifest = readManifest(cache), rebuilt = false;
  if (!manifest || staleFiles(root, manifest).length) {
    const r = spawnSync(process.execPath, [path.join(root, "prestrip.js"), "--out", cache], { cwd: root, env, stdio: ["ignore", "ignore", "pipe"], timeout: 60000, windowsHide: true });
    rebuilt = true; manifest = readManifest(cache);
    if (r.status !== 0) warn("byx: could not rebuild the pre-stripped TypeScript in " + cache + " (" + String((r.error && r.error.code) || (r.stderr && r.stderr.toString().trim().split("\n").pop()) || "exit " + r.status).slice(0, 160) + "); the files it does not match load the normal way");
  }
  if (manifest && !safeDir(cache)) { warn("byx: not using the pre-stripped TypeScript in " + cache + ": the folder is not this user's alone"); manifest = null; }
  let told = false;
  const onStale = (rel) => { if (!told) { told = true; warn("byx: the pre-stripped TypeScript does not match " + rel + ", so Node strips it (node prestrip.js rebuilds the cache)"); } };
  if (manifest) register({ load: makeLoad({ root, cache, manifest, onStale }) });
  return { cache, rebuilt, active: !!manifest };
}

/** The node arguments before server.js: the size flags and/or the hook. */
function engineArgs({ prestrip = false, size = false, root = ROOT } = {}) {
  return [...(size ? SIZE_FLAGS : []), ...(prestrip ? ["--require", path.join(root, "ts-hook.js")] : [])];
}
/** A Server's opt-ins: BYX_PRESTRIP=1 (the cache and the hook), BYX_SIZE_FLAGS=1 (the V8 flags). Exactly "1", like the other switches. */
const optsFromEnv = (env = process.env) => ({ prestrip: env.BYX_PRESTRIP === "1", size: env.BYX_SIZE_FLAGS === "1" });

module.exports = { SIZE_FLAGS, cacheDir, tsSources, cachedPath, readManifest, staleFiles, build, makeLoad, installHook, engineArgs, optsFromEnv, safeDir };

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
