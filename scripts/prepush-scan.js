// Pre-push safety scan: fails if a file that would be committed contains a secret or one of YOUR identifiers.
//   node scripts/prepush-scan.js            scan what git would track (git ls-files + untracked, minus .gitignore); outside a repo: walk the folder
//   node scripts/prepush-scan.js --history  also scan every commit in the history (git log -p), for a repo that already has commits
//   node scripts/prepush-scan.js --pushed   the pre-push hook's mode: the files plus only the commits being pushed (read from stdin, see below)
// Two layers:
//   1. built-in secret patterns (GitHub / Anthropic / Google / Slack tokens, private keys, JWTs, quoted long values on key-ish names)
//   2. a denylist of YOUR identifiers: one case-insensitive regex per line, # comments. Put real emails, device names, the tailnet name,
//      server hostnames, your Windows user name, real tailnet IPs there. The file is whatever BYX_DENYLIST points to (keep it outside the repository), or else the git-ignored
//      scripts/.pii-denylist.txt. Matches are printed redacted, and the entry by number (never the pattern), so the log itself does not leak them.
// Exit code 1 when anything is found, 3 when clean but there is no denylist (so "clean" never means "not checked for PII").
"use strict";
const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process");
const root = path.resolve(__dirname, "..");
const SECRETS = [
  ["github token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/],
  ["anthropic key", /\bsk-ant-[A-Za-z0-9_-]{20,}/], ["openai-style key", /\bsk-[A-Za-z0-9]{32,}\b/],
  ["google key", /\bAIza[0-9A-Za-z_-]{30,}\b/], ["slack token", /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/], ["jwt", /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/],
  ["secret assignment", /\b(?:secret|token|password|passwd|api[_-]?key|authorization)\b["']?\s*[:=]\s*["'][A-Za-z0-9+/_\-=]{24,}["']/i],
  ["basic-auth url", /\bhttps?:\/\/[^\s:@/]+:[^\s@/]{3,}@[^\s/]+/],
];
const SKIP_DIR = new Set([".git", "node_modules", "data", "local", ".vscode", ".idea"]);
const SKIP_EXT = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|zip|gz|pdf|mp4|wasm)$/i;
const denyFile = process.env.BYX_DENYLIST ? path.resolve(process.env.BYX_DENYLIST) : path.join(__dirname, ".pii-denylist.txt");
const deny = fs.existsSync(denyFile)
  ? fs.readFileSync(denyFile, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l, i) => { try { return ["entry #" + (i + 1), new RegExp(l, "i")]; } catch { console.error("bad denylist regex (entry #" + (i + 1) + ")"); process.exit(2); } })   // findings name the entry by number, never print the pattern itself
  : [];
const redact = (s) => (s.length <= 6 ? "***" : s.slice(0, 3) + "..." + "*".repeat(Math.min(6, s.length - 3)));
const esc = (x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

// Not a git repo yet: honour the simple patterns of .gitignore (names, dir/, *.ext) so the scan sees what a first commit would contain.
function gitignorePatterns() {
  const f = path.join(root, ".gitignore"); if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && !l.startsWith("!"))
    .map((l) => [l.endsWith("/"), new RegExp("^" + l.replace(/\/$/, "").replace(/^\//, "").split("*").map(esc).join("[^/]*") + "$", "i")]);
}
function files() {
  const g = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" });
  if (g.status === 0 && g.stdout.trim()) return g.stdout.split("\n").filter(Boolean);
  const ig = gitignorePatterns(), out = [];
  const ignored = (rel, isDir) => ig.some(([dirOnly, re]) => (!dirOnly || isDir) && (re.test(path.basename(rel)) || re.test(rel.replace(/\\/g, "/"))));
  (function walk(d) {
    for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) {
      const rel = path.join(d, e.name); if (ignored(rel, e.isDirectory())) continue;
      if (e.isDirectory()) { if (!SKIP_DIR.has(e.name)) walk(rel); } else out.push(rel);
    }
  })("");
  return out;
}
const findings = [];
function scanText(label, text) {
  text.split("\n").forEach((line, i) => {
    if (line.length > 4000) return;
    for (const [name, re] of SECRETS) { const m = re.exec(line); if (m) findings.push(label + ":" + (i + 1) + "  " + name + "  " + redact(m[0])); }
    for (const [src, re] of deny) { const m = re.exec(line); if (m) findings.push(label + ":" + (i + 1) + "  your identifier (denylist " + src + ")  " + redact(m[0])); }
  });
}
let n = 0;
// --pushed: the hook's stdin ("<local ref> <local sha> <remote ref> <remote sha>" per ref). A push that only deletes branches adds nothing, so there is nothing to scan.
let pushedInput = ""; if (process.argv.includes("--pushed")) { try { if (!process.stdin.isTTY) pushedInput = fs.readFileSync(0, "utf8"); } catch { /* no stdin: only the files are scanned */ } }
const pushedRefs = pushedInput.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => l.split(/\s+/));
if (process.argv.includes("--pushed") && pushedRefs.length && pushedRefs.every((r) => /^0+$/.test(r[1] || "0"))) { console.log("nothing to scan: this push only deletes"); console.log("clean"); process.exit(deny.length ? 0 : 3); }
for (const f of files()) {
  if (SKIP_EXT.test(f) || f.split(/[\\/]/).some((p) => SKIP_DIR.has(p)) || path.resolve(root, f) === denyFile) continue;
  let t; try { t = fs.readFileSync(path.join(root, f), "utf8"); } catch { continue; } if (t.includes("\0")) continue;
  n++; scanText(f.replace(/\\/g, "/"), t);
}
if (process.argv.includes("--history")) {
  const h = spawnSync("git", ["log", "-p", "--all", "--no-color", "--no-ext-diff"], { cwd: root, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  if (h.status === 0) { n++; scanText("history", h.stdout.split("\n").filter((l) => l.startsWith("+") || l.startsWith("commit ") || l.startsWith("Author:")).join("\n")); }
}
// --pushed (what the pre-push hook runs): the current files (above) plus ONLY the commits this push adds. git hands the hook "<local ref> <local sha> <remote ref> <remote sha>" lines on stdin.
// A new branch (remote sha all zeros) is scanned as "commits not on any remote". Commits already on the remote are not re-scanned: they are already published, so blocking on them
// can never prevent a leak, it only makes every later push fail forever. `--history` stays for a deliberate full audit. If the commit list cannot be read the scan fails closed.
if (process.argv.includes("--pushed")) {
  const logOf = (args) => spawnSync("git", ["log", "-p", "--no-color", "--no-ext-diff", ...args], { cwd: root, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  const added = (t) => t.split("\n").filter((l) => l.startsWith("+") || l.startsWith("commit ") || l.startsWith("Author:")).join("\n");
  for (const ref of pushedRefs) {
    const [, localSha, , remoteSha] = ref;
    if (!localSha || /^0+$/.test(localSha)) continue;                                  // a branch being deleted adds no commits
    let h = /^0+$/.test(remoteSha || "0") ? null : logOf([remoteSha + ".." + localSha]);
    if (!h || h.status !== 0) h = logOf([localSha, "--not", "--remotes"]);             // new branch, or a remote sha this clone does not have
    if (h.status !== 0) { console.error("pre-push scan: could not list the commits being pushed: " + String(h.stderr).split("\n")[0]); process.exit(2); }
    n++; scanText("pushed", added(h.stdout));
  }
}
const uniq = [...new Set(findings)];
console.log("scanned " + n + " file(s) with " + SECRETS.length + " secret patterns and " + deny.length + " denylist entr" + (deny.length === 1 ? "y" : "ies") + (deny.length ? "" : "  (NO DENYLIST: point BYX_DENYLIST at a file of your identifiers, or create scripts/.pii-denylist.txt)"));
if (uniq.length) { console.log("\nFOUND " + uniq.length + ":\n" + uniq.slice(0, 200).join("\n")); process.exit(1); }
console.log("clean"); process.exit(deny.length ? 0 : 3);
