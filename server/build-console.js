"use strict";
// Builds the console (web/) into public/v2. Neither is committed: `npm ci` runs this (postinstall), `npm start` runs it when the build is
// missing or out of date, and packaging Byx Desktop runs it (desktop/scripts/assemble.js). The server itself never builds.
//   node server/build-console.js           build if the build is missing or out of date
//   node server/build-console.js --force   build even so (npm run web:build)
//   node server/build-console.js --check   build nothing; exit 1 when the build is missing or out of date
// Without web/ (Byx Desktop's engine) there is nothing to build. It lives in server/ because that engine runs `npm ci`, and so the postinstall
// hook, with server/ but no scripts/.
const fs = require("fs"), path = require("path"), crypto = require("crypto"), cp = require("child_process");
const { scrubEnv } = require("./child-env");

const ROOT = path.join(__dirname, "..");
const SCRIPT = /\/v2\/(assets\/[\w.-]+\.js)/;
const webDir = (root) => path.join(root, "web");
const outDir = (root) => path.join(root, "public", "v2");
const stampFile = (root) => path.join(root, "build", "console.json");      // not in public/v2: the front-end's version hashes what is there

/** The regular files under dir, not the symlinks: an editor's lock file (web/src/.#main.js) points at nothing. */
function listFiles(dir, skip = [], rel = "") {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const r = rel ? rel + "/" + e.name : e.name;
    if (!rel && skip.includes(e.name)) return [];
    return e.isDirectory() ? listFiles(dir, skip, r) : e.isFile() ? [r] : [];
  }).sort();
}
const lf = (file) => fs.readFileSync(file).toString("latin1").replace(/\r\n/g, "\n");      // a checkout with autocrlf is the same source
function hashes(root) {
  const h = crypto.createHash("sha256");
  for (const f of listFiles(webDir(root), ["node_modules", "dist"])) {
    const text = lf(path.join(webDir(root), f));
    h.update(f + "\0" + text.length + "\0").update(text, "latin1");
  }
  let lock = ""; try { lock = lf(path.join(webDir(root), "package-lock.json")); } catch { /* none */ }
  return { inputs: h.digest("hex"), lock: crypto.createHash("sha256").update(lock).digest("hex") };
}
const readStamp = (root) => { try { return JSON.parse(fs.readFileSync(stampFile(root), "utf8")) || {}; } catch { return {}; } };
/** A folder holds a page and the script it names. */
function complete(dir) {
  try { const m = SCRIPT.exec(fs.readFileSync(path.join(dir, "index.html"), "utf8")); return !!m && fs.existsSync(path.join(dir, m[1])); } catch { return false; }
}

/** "no-source" (no web/), "missing", "stale" or "ok" */
function state({ root = ROOT } = {}) {
  if (!fs.existsSync(path.join(webDir(root), "package.json"))) return "no-source";
  if (!complete(outDir(root))) return "missing";
  const s = readStamp(root), now = hashes(root);
  return s.inputs === now.inputs && s.lock === now.lock ? "ok" : "stale";
}

// npm without a shell (npm is npm.cmd on Windows): its own npm-cli.js, run by this node
function npmCli(env) {
  const nd = path.dirname(process.execPath);
  const own = env.npm_execpath && path.basename(env.npm_execpath) === "npm-cli.js" ? env.npm_execpath : "";
  const cli = [own, path.join(nd, "node_modules", "npm", "bin", "npm-cli.js"), path.join(nd, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")].find((f) => f && fs.existsSync(f));
  if (!cli) throw new Error("npm-cli.js not found next to " + process.execPath);
  return cli;
}
/** { tool: "npm" | "vite", args, cwd, env } -> { status, error? } */
const runTool = ({ tool, args, cwd, env }) => cp.spawnSync(process.execPath, tool === "npm" ? [npmCli(env), ...args] : args, { cwd, env, stdio: "inherit", windowsHide: true });

function replace(from, to) {
  const files = listFiles(from);
  const order = (f) => (f === "index.html" ? 2 : f.startsWith("assets/") ? 0 : 1);      // the page last: it never names a file that is not there
  for (const f of [...files].sort((a, b) => order(a) - order(b))) {
    const dest = path.join(to, f);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (f !== "index.html") fs.copyFileSync(path.join(from, f), dest);
    else { fs.copyFileSync(path.join(from, f), dest + ".new"); fs.renameSync(dest + ".new", dest); }
  }
  const keep = new Set(files);
  for (const f of listFiles(to)) if (!keep.has(f)) fs.rmSync(path.join(to, f), { force: true });
}

/**
 * npm ci in web/ once more, for tools that are there but do not work (damaged, or made for another platform). npm ci removes web/node_modules before it
 * downloads, so the folder is set aside and put back when the install fails: without a network, a source error must not cost the tools.
 */
function reinstall(root, install) {
  const mods = path.join(webDir(root), "node_modules");
  let aside = "", old = "", ok = false;
  try {
    aside = fs.mkdtempSync(path.join(root, "build", "tools-"));
    fs.renameSync(mods, path.join(aside, "node_modules")); old = path.join(aside, "node_modules");
    ok = install().status === 0;
  } catch { /* in use, or npm not found: as a failed install */ }
  if (old && !ok) try { fs.rmSync(mods, { recursive: true, force: true }); fs.renameSync(old, mods); } catch { /* the next run installs them */ }
  if (aside) try { fs.rmSync(aside, { recursive: true, force: true }); } catch { /* left under build/, which git ignores */ }
  return ok;
}

/** Builds when needed. Returns the exit code: 0, or 1 with the earlier build and its stamp left as they were. */
function build({ root = ROOT, force = false, env = process.env, run = runTool, log = (s) => console.log(s) } = {}) {
  const web = webDir(root), childEnv = scrubEnv(env), vite = path.join(web, "node_modules", "vite", "bin", "vite.js");
  const must = (what, r) => { if (r.status !== 0) throw new Error(what + " failed (" + (r.error ? r.error.message : "exit " + r.status) + ")"); };
  let tmp = "", hint = "Fix that, then run  npm ci  again.";
  try {
    const was = state({ root });
    if (was === "no-source" || (was === "ok" && !force)) return 0;
    const install = () => run({ tool: "npm", args: ["ci", "--prefix", web, "--include=dev", "--include=optional", "--no-audit", "--no-fund"], cwd: web, env: childEnv });
    let installed = false;
    const now = hashes(root);      // read before the build: an edit made while it runs leaves it out of date
    if (!fs.existsSync(vite) || readStamp(root).lock !== now.lock) {
      log("Byx: installing the console's build tools...");
      hint = "Connect to the network and run  npm ci  again.";
      must("installing the build tools", install());
      installed = true;
    }
    hint = "Fix the error above, then run  npm ci  again.";      // the tools are there: no download is at fault
    fs.mkdirSync(path.join(root, "build"), { recursive: true });
    tmp = fs.mkdtempSync(path.join(root, "build", "console-"));
    log("Byx: building the console...");
    const bundle = () => run({ tool: "vite", args: [vite, "build", "--outDir", tmp, "--emptyOutDir"], cwd: web, env: childEnv });
    let built = bundle();
    if (built.status !== 0 && !installed) {
      log("Byx: the console build failed. Installing its build tools once more, in case they are damaged...");
      if (reinstall(root, install)) built = bundle();
      else hint = "Fix the first error above. If it is about the build tools, connect to the network. Then run  npm ci  again.";
    }
    must("the console build", built);
    if (!complete(tmp)) throw new Error("the console build wrote no index.html with its script");
    replace(tmp, outDir(root));
    fs.writeFileSync(stampFile(root), JSON.stringify(now) + "\n");
    return 0;
  } catch (e) {
    log("Byx: the console was not built: " + String((e && e.message) || e).split("\n")[0].slice(0, 200) + ". " + hint);
    return 1;
  } finally {
    if (tmp) try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* left under build/, which git ignores */ }
  }
}

function main(argv, over = {}) {
  const log = over.log || ((s) => console.log(s));
  if (argv.includes("--check")) {
    const s = state(over);
    if (s !== "missing" && s !== "stale") return 0;
    log("Byx: the console build is " + (s === "missing" ? "missing" : "out of date") + ": run  npm ci.");
    return 1;
  }
  return build({ ...over, force: argv.includes("--force") });
}

module.exports = { state, build, main, complete };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
