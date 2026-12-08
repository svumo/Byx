"use strict";
// npm run web:check: rebuild the console from web/ into a temporary folder and compare it with the committed public/v2.
// Exit 0 = identical, 1 = they differ (run `npm run web:build` and commit the result), 2 = cannot check (no web/node_modules: run `npm run web:install`).
// The built console is committed so a user needs no Vite (git clone, npm install, npm start). This keeps it honest: what is committed is what web/ builds.
// Line endings are ignored for text files (a checkout with autocrlf must not make the check fail); .gitattributes also keeps public/v2 byte-for-byte.
const fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto"), { execFileSync } = require("child_process");
const root = path.join(__dirname, "..");
const WEB = path.join(root, "web"), COMMITTED = path.join(root, "public", "v2");
const TEXT = /\.(js|mjs|css|html|json|svg|map|txt|webmanifest)$/i;

function listFiles(dir, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? rel + "/" + e.name : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, r)); else out.push(r);
  }
  return out.sort();
}
function digest(file) {
  let b = fs.readFileSync(file);
  if (TEXT.test(file)) b = Buffer.from(b.toString("utf8").replace(/\r+\n/g, "\n").replace(/\r/g, ""), "utf8");
  return crypto.createHash("sha256").update(b).digest("hex");
}
/** Differences between two built folders: [{ file, why }] (empty = identical). */
function compareDirs(a, b) {
  const A = fs.existsSync(a) ? listFiles(a) : [], B = fs.existsSync(b) ? listFiles(b) : [], diffs = [];
  for (const f of A) if (!B.includes(f)) diffs.push({ file: f, why: "only in the committed build" });
  for (const f of B) if (!A.includes(f)) diffs.push({ file: f, why: "missing from the committed build" });
  for (const f of A) if (B.includes(f) && digest(path.join(a, f)) !== digest(path.join(b, f))) diffs.push({ file: f, why: "content differs" });
  return diffs;
}
function build(outDir) {
  const vite = path.join(WEB, "node_modules", "vite", "bin", "vite.js");
  execFileSync(process.execPath, [vite, "build", "--outDir", outDir, "--emptyOutDir"], { cwd: WEB, stdio: "ignore", windowsHide: true });
}
function main() {
  if (!fs.existsSync(path.join(WEB, "node_modules", "vite"))) { console.error("web:check needs the console's build tools: run  npm run web:install  first."); return 2; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "byx-webcheck-"));
  try {
    build(tmp);
    const diffs = compareDirs(COMMITTED, tmp);
    if (!diffs.length) { console.log("web:check ok: public/v2 matches a fresh build of web/ (" + listFiles(tmp).length + " files)."); return 0; }
    console.error("web:check FAILED: public/v2 is not what web/ builds. Run  npm run web:build  and commit public/v2.");
    for (const d of diffs.slice(0, 20)) console.error("  " + d.file + ": " + d.why);
    return 1;
  } catch (e) { console.error("web:check could not build: " + String((e && e.message) || e).split("\n")[0].slice(0, 200)); return 2; }
  finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* temp folder */ } }
}
module.exports = { compareDirs, listFiles, main };
if (require.main === module) process.exitCode = main();
