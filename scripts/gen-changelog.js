"use strict";
// Builds the changelog the "What's new" page shows from the merge history of a clone: one entry per first-parent commit on the checked-out
// branch (a squash-merged PR is one commit whose subject ends "(#52)").
//   node scripts/gen-changelog.js <repoDir> <outFile>      writes { generatedAt, entries: [{ date, pr, kind, text }] }, newest first
// scripts/deploy.ps1 runs this against the clone and writes <running copy>\changelog.json next to deployed.json; the server serves it at
// GET /api/v2/changelog. The clone has the full history, the running copy has none, which is why it is generated at deploy time.
const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process");

const MAX = 300;
const FIELD = "\x1f";

/** "fix(chrome): one profile (#35)" -> { text: "fix(chrome): one profile", pr: 35 } */
function splitSubject(subject) {
  const s = String(subject || "").trim();
  const m = /\s*\(#(\d{1,7})\)\s*$/.exec(s);
  return { text: (m ? s.slice(0, m.index) : s).trim(), pr: m ? Number(m[1]) : undefined };
}

/** What kind of change a commit subject reads as. Only the subject is known, so "internal" is limited to the obvious prefixes. */
function kindOf(text) {
  if (/^(fix|bug|hotfix|revert)\b/i.test(text)) return "fix";
  if (/^(test|tests|refactor|chore|ci|docs|build|style)\b/i.test(text)) return "internal";
  return "new";
}

/** Parses `git log --format=%cs<US>%s` text (one commit per line, newest first) into changelog entries. */
function parseLog(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const [date, ...rest] = line.split(FIELD);
    const subject = rest.join(FIELD);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "") || !subject.trim()) continue;
    const { text: t, pr } = splitSubject(subject);
    if (!t) continue;
    const e = { date, kind: kindOf(t), text: t.length > 200 ? t.slice(0, 197) + "..." : t };
    if (pr !== undefined) e.pr = pr;
    out.push(e);
    if (out.length >= MAX) break;
  }
  return out;
}

function buildFromRepo(repoDir) {
  const r = spawnSync("git", ["-C", repoDir, "log", "--first-parent", "--format=%cs" + FIELD + "%s", "-n", String(MAX)], { encoding: "utf8", windowsHide: true, timeout: 20000 });
  if (r.status !== 0) throw new Error("git log failed: " + String(r.stderr || r.error || "").trim().slice(0, 200));
  return parseLog(r.stdout);
}

function writeChangelog(repoDir, outFile, now = Date.now) {
  const entries = buildFromRepo(repoDir);
  const tmp = outFile + "." + process.pid + ".tmp";
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify({ generatedAt: now(), entries }, null, 1));
  fs.renameSync(tmp, outFile);
  return entries.length;
}

module.exports = { splitSubject, kindOf, parseLog, buildFromRepo, writeChangelog };

if (require.main === module) {
  const [repoDir, outFile] = process.argv.slice(2);
  if (!repoDir || !outFile) { console.error("usage: node scripts/gen-changelog.js <repoDir> <outFile>"); process.exit(1); }
  try { console.log("changelog: " + writeChangelog(repoDir, outFile) + " entries -> " + outFile); }
  catch (e) { console.error("changelog: " + e.message); process.exit(1); }
}
