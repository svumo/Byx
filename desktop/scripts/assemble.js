// Assembles what the Tauri build bundles next to the shell (run on the build host, before `tauri build`; README.md):
//   desktop/engine-dist/   the engine: the repo's tracked runtime files, the console build (public/v2, built here when needed), its production dependencies for THIS platform (npm ci --omit=dev),
//                          no .pdb files, on macOS the native files ad-hoc signed, the pre-stripped TypeScript cache in build/ts (prestrip.js, served by ts-hook.js; spec 13.1), and
//                          desktop-engine.json, the node flags the shell starts it with (the V8 size flags and the hook)
//   desktop/node/          the official node binary that runs it: the one running this script, which must be Node 24
//   desktop/THIRD_PARTY_NOTICES.md   every bundled npm package and Rust crate with its licence (scripts/release/notices.js; needs cargo, as the build
//                          does). Node.js's LICENSE is read next to this node, or from BYX_NODE_LICENSE (the Windows MSI does not install one)
// Usage: node scripts/assemble.js            (from desktop/)
"use strict";
const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process");

const desktop = path.resolve(__dirname, "..");
const repo = path.resolve(desktop, "..");
const out = path.join(desktop, "engine-dist");
const nodeDir = path.join(desktop, "node");

// The engine's runtime files: the two top-level shims the shell starts (server.js, ts-hook.js) and these folders/files. Not the Web console's source, tests, docs or tooling.
const KEEP_DIRS = ["server/", "src/", "v2/", "public/", "vendor/"];
const KEEP_FILES = new Set(["package.json", "package-lock.json", "LICENSE", "THIRD_PARTY_NOTICES.md", "CHANGELOG.md", "scripts/browser-mcp.js", "scripts/browser-mcp-chrome.js"]);
const keep = (f) => KEEP_FILES.has(f) || KEEP_DIRS.some((d) => f.startsWith(d)) || (!f.includes("/") && f.endsWith(".js"));

/** The bundled runtime is the node running this script, so it must be Node 24: any other major is refused, by name. */
function checkNode(version) {
  const v = String(version).replace(/^v/, "");
  if (v.split(".")[0] !== "24") throw new Error("this is Node " + v + ": use Node 24 (the bundled runtime is the node running this script)");
}

// npm without a shell (npm is npm.cmd on Windows): its own npm-cli.js, run by this node. `npm run` names it in npm_execpath;
// otherwise it sits next to node (Windows) or under <prefix>/lib (Linux, macOS).
function npm(args, cwd) {
  const nd = path.dirname(process.execPath);
  const cli = [process.env.npm_execpath, path.join(nd, "node_modules", "npm", "bin", "npm-cli.js"), path.join(nd, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")]
    .find((f) => f && f.endsWith(".js") && fs.existsSync(f));
  if (!cli) throw new Error("npm-cli.js not found next to " + process.execPath);
  const r = spawnSync(process.execPath, [cli, ...args], { cwd, stdio: "inherit" });
  if (r.status !== 0) throw new Error("npm " + args.join(" ") + " failed (" + (r.error ? r.error.message : "exit " + r.status) + ")");
}
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}
const mb = (dir) => (walk(dir).reduce((n, f) => n + fs.statSync(f).size, 0) / 1048576).toFixed(1) + " MB";

/** The native parts of the engine's dependencies that macOS runs as code (node-pty's pty.node and spawn-helper): each is ad-hoc signed before the
 *  bundle seals them (spec 11: sign node, pty.node and spawn-helper). The bundled node keeps the official build's own signature. */
const isMacNative = (f) => f.endsWith(".node") || path.basename(f) === "spawn-helper";
function signMacNative(dir) {
  const files = walk(dir).filter(isMacNative);
  for (const f of files) {
    const r = spawnSync("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", f], { stdio: "inherit" });
    if (r.status !== 0) throw new Error("codesign failed for " + f + " (" + (r.error ? r.error.message : "exit " + r.status) + ")");
  }
  return files.length;
}

/** The console's build into the engine: git ls-files does not list it (it is not committed). Throws when the engine would ship without one. */
function copyConsole(from, to) {
  const src = path.join(from, "public", "v2"), dest = path.join(to, "public", "v2");
  if (fs.existsSync(src)) fs.cpSync(src, dest, { recursive: true });
  let m = null; try { m = /\/v2\/(assets\/[\w.-]+\.js)/.exec(fs.readFileSync(path.join(dest, "index.html"), "utf8")); } catch { /* no page */ }
  if (!m || !fs.existsSync(path.join(dest, m[1]))) throw new Error("engine-dist has no console: public/v2/index.html or the script it names is missing (run  node server/build-console.js --force)");
}

/** What the shell reads from engine/desktop-engine.json (desktop/src-tauri/src/engine/rules.rs node_args): the V8 size flags and the pre-strip hook's file name. */
const engineConfig = (P) => ({ nodeArgs: [...P.SIZE_FLAGS], hook: "ts-hook.js" });

function main() {
  checkNode(process.versions.node);      // first: nothing is listed, removed or installed on the wrong node
  if (require(path.join(repo, "server", "build-console.js")).build({ root: repo }) !== 0) throw new Error("the console could not be built");

  const listed = spawnSync("git", ["ls-files"], { cwd: repo, encoding: "utf8" });
  if (listed.status !== 0) throw new Error("git ls-files failed: assemble from a git checkout of the repo");
  const files = listed.stdout.split("\n").filter(Boolean).filter(keep);
  fs.rmSync(out, { recursive: true, force: true });
  for (const f of files) {
    const to = path.join(out, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(repo, f), to);
  }
  copyConsole(repo, out);
  console.log("engine files: " + files.length + ", and the console build");

  npm(["ci", "--omit=dev", "--no-audit", "--no-fund"], out);
  let pdb = 0;
  for (const f of walk(path.join(out, "node_modules"))) if (f.endsWith(".pdb")) { fs.rmSync(f); pdb++; }
  console.log("removed .pdb files: " + pdb);
  if (process.platform === "darwin") console.log("ad-hoc signed native files: " + signMacNative(path.join(out, "node_modules")));

  // Pre-strip: the engine's own build step, run on the copy (its prestrip.js, so the manifest names the copy's files) by this node, which is the node
  // that is bundled (the cache is tied to its version). The engine starts with ts-hook.js, which serves the stripped copies (build/ts).
  const P = require(path.join(out, "server", "prestrip.js"));
  process.removeAllListeners("warning");      // stripTypeScriptTypes says it is experimental on every run (prestrip.js's own command line does the same)
  const built = P.build({ root: out, out: P.cacheDir({}, out) });
  if (built.skipped.length) console.log("left out of the pre-strip (they load the normal way): " + built.skipped.join("; "));
  if (P.staleFiles(out, P.readManifest(built.out)).length) throw new Error("the pre-stripped cache does not cover every .ts file");
  console.log("pre-stripped .ts files: " + built.files);

  fs.writeFileSync(path.join(out, "desktop-engine.json"), JSON.stringify(engineConfig(P), null, 2) + "\n");

  fs.rmSync(nodeDir, { recursive: true, force: true });
  fs.mkdirSync(nodeDir, { recursive: true });
  fs.copyFileSync(process.execPath, path.join(nodeDir, process.platform === "win32" ? "node.exe" : "node"));
  console.log("node " + process.version + ": " + mb(nodeDir) + ", engine-dist: " + mb(out));

  // The notices the installer bundles (tauri.conf.json bundle.resources), from the crates cargo has downloaded for this Cargo.lock
  const meta = spawnSync("cargo", ["metadata", "--format-version", "1", "--locked"], { cwd: path.join(desktop, "src-tauri"), encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (meta.status !== 0) throw new Error("cargo metadata failed (the notices need it): " + (meta.error ? meta.error.message : String(meta.stderr).split("\n").slice(-3).join(" ")));
  const N = require(path.join(repo, "scripts", "release", "notices.js"));
  console.log(N.generate({ meta: JSON.parse(meta.stdout), npmRoot: out, nodeLicenseFile: process.env.BYX_NODE_LICENSE || undefined, out: path.join(desktop, "THIRD_PARTY_NOTICES.md") }));
}

module.exports = { keep, engineConfig, isMacNative, checkNode, copyConsole };
if (require.main === module) main();
