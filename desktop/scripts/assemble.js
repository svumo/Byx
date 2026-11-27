// Assembles what the Tauri build bundles next to the shell (run on the build host, before `tauri build`; README.md):
//   desktop/engine-dist/   the engine: the repo's tracked runtime files, its production dependencies for THIS platform (npm ci --omit=dev),
//                          no .pdb files, every .ts of src/ and v2/ pre-stripped into tscache/ plus the loader hook (spec 13.1), and
//                          desktop-engine.json, which tells the shell how this engine reports that it is ready
//   desktop/node/          the official node binary that runs it: the one running this script, which must be Node 24
// Usage: node scripts/assemble.js            (from desktop/)
"use strict";
const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process"), { stripTypeScriptTypes } = require("module");

const desktop = path.resolve(__dirname, "..");
const repo = path.resolve(desktop, "..");
const out = path.join(desktop, "engine-dist");
const nodeDir = path.join(desktop, "node");
// Until the engine prints "BYX_READY <port>" (B5) the shell starts it on this fixed loopback port instead of PORT=0.
const FALLBACK_PORT = 47123;

// The engine's runtime files: the tracked top-level .js files and these folders/files. Not the Web console's source, tests, docs or tooling.
const KEEP_DIRS = ["src/", "v2/", "public/", "vendor/"];
const KEEP_FILES = new Set(["package.json", "package-lock.json", "LICENSE", "THIRD_PARTY_NOTICES.md", "CHANGELOG.md", "scripts/browser-mcp.js"]);
const keep = (f) => KEEP_FILES.has(f) || KEEP_DIRS.some((d) => f.startsWith(d)) || (!f.includes("/") && f.endsWith(".js"));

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

function main() {
  const major = +process.versions.node.split(".")[0];
  if (major !== 24) throw new Error("run this with Node 24 (the bundled runtime is the node running it); this is " + process.version);

  const listed = spawnSync("git", ["ls-files"], { cwd: repo, encoding: "utf8" });
  if (listed.status !== 0) throw new Error("git ls-files failed: assemble from a git checkout of the repo");
  const files = listed.stdout.split("\n").filter(Boolean).filter(keep);
  fs.rmSync(out, { recursive: true, force: true });
  for (const f of files) {
    const to = path.join(out, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(repo, f), to);
  }
  console.log("engine files: " + files.length);

  npm(["ci", "--omit=dev", "--no-audit", "--no-fund"], out);
  let pdb = 0;
  for (const f of walk(path.join(out, "node_modules"))) if (f.endsWith(".pdb")) { fs.rmSync(f); pdb++; }
  console.log("removed .pdb files: " + pdb);

  // Pre-strip: every .ts of src/ and v2/ into tscache/<same path>.js, served by tshook.js in place of Node's own stripping.
  let n = 0;
  for (const f of [...walk(path.join(out, "src")), ...walk(path.join(out, "v2"))]) {
    if (!f.endsWith(".ts")) continue;
    const src = fs.readFileSync(f, "utf8");
    let js;
    try { js = stripTypeScriptTypes(src, { mode: "transform" }); } catch { js = stripTypeScriptTypes(src); }
    const o = path.join(out, "tscache", path.relative(out, f).replace(/\.ts$/, ".js"));
    fs.mkdirSync(path.dirname(o), { recursive: true });
    fs.writeFileSync(o, js);
    n++;
  }
  fs.copyFileSync(path.join(__dirname, "tshook.js"), path.join(out, "tshook.js"));
  console.log("pre-stripped .ts files: " + n);

  const readyLine = fs.readFileSync(path.join(out, "server.js"), "utf8").includes("BYX_READY");
  fs.writeFileSync(path.join(out, "desktop-engine.json"), JSON.stringify({ readyLine, fallbackPort: FALLBACK_PORT }, null, 2) + "\n");
  console.log("ready line: " + (readyLine ? "yes (PORT=0)" : "no, fixed fallback port " + FALLBACK_PORT));

  fs.rmSync(nodeDir, { recursive: true, force: true });
  fs.mkdirSync(nodeDir, { recursive: true });
  fs.copyFileSync(process.execPath, path.join(nodeDir, process.platform === "win32" ? "node.exe" : "node"));
  console.log("node " + process.version + ": " + mb(nodeDir) + ", engine-dist: " + mb(out));
}

main();
