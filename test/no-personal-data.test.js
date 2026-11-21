// Guard: nothing personal ships. Scans every tracked text file (plus untracked ones that are not git-ignored) with GENERIC patterns:
//   - Windows user paths other than the placeholder user "you"
//   - e-mail addresses other than example.* / users.noreply.github.com / localhost
//   - *.ts.net names other than example.ts.net
//   - Tailscale addresses (100.64.0.0/10) other than a few documented range-boundary values used to test the range check
//   - the old private project names (assembled from pieces below so this file does not contain them)
// If the environment variable BYX_DENYLIST points to a file, every non-empty, non-comment line of it is applied as a case-insensitive regular
// expression too. That file lives OUTSIDE the repository and is never named or copied here; a failure only reports file and line numbers.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { execFileSync } = require("child_process");
const root = path.join(__dirname, "..");

const BINARY = /\.(png|ico|woff2?|jpe?g|gif|webp|pdf|zip|raw)$/i;
// release/ is the owner's private release tooling: it names the private upstream on purpose and is never published (publishExclude in release/release.config.json), so it is not scanned here.
const SKIP_DIR = /^(node_modules|\.git|data|public\/vendor|vendor|release|\.release-work)(\/|$)/;
const dash = (a, b) => a + "-" + b, under = (a, b) => a + "_" + b;

// Fixed values that look like tailnet addresses but are range boundaries or the MagicDNS address, used only to test the range check.
const TAILNET_OK = new Set(["100.64.0.0", "100.64.0.1", "100.64.0.2", "100.64.0.5", "100.64.1.1", "100.100.100.100", "100.127.255.255"]);
const MAIL_OK = /(^|\.)example\.(com|org|net|ts\.net)$|^users\.noreply\.github\.com$|^github\.com$|^localhost(\.invalid)?$|\.(invalid|test|example)$/i;

const WIN_USER = /[A-Za-z]:(?:\\{1,4}|\/{1,2})Users(?:\\{1,4}|\/{1,2})([^\\/\s"'`)\]<>:*?|]+)/gi;
const WIN_USER_OK = /^(you|public|default|all users|default user|%.*|\$.*|\{.*|<.*)$/i;
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
const TSNET = /[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.ts\.net\b/gi;
const TAILNET_IP = /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g;
const OLD_NAMES = [new RegExp(dash("pi", "web"), "i"), new RegExp(under("pi", "web"), "i"), new RegExp("diagnos" + "ly", "i")];

/** Findings for one text: [{ line, what }]. 'what' names the rule, never the matched text. */
function scanText(text, extra = []) {
  const found = [];
  text.split(/\r?\n/).forEach((l, i) => {
    const n = i + 1;
    for (const m of l.matchAll(WIN_USER)) if (!WIN_USER_OK.test(m[1])) found.push({ line: n, what: "windows user path" });
    for (const m of l.matchAll(EMAIL)) if (!MAIL_OK.test(m[1])) found.push({ line: n, what: "e-mail address" });
    for (const m of l.matchAll(TSNET)) if (!/(^|\.)example\.ts\.net$/i.test(m[0])) found.push({ line: n, what: "ts.net name" });
    for (const m of l.matchAll(TAILNET_IP)) if (!TAILNET_OK.has(m[0])) found.push({ line: n, what: "tailnet address" });
    for (const re of OLD_NAMES) if (re.test(l)) found.push({ line: n, what: "old project name" });
    extra.forEach((re, k) => { if (re && re.test(l)) found.push({ line: n, what: "denylist entry " + extra.idx[k] }); });
  });
  return found;
}

function shippedFiles() {
  let list;
  try {
    const run = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean);
    list = [...new Set([...run(["ls-files", "-z"]), ...run(["ls-files", "-z", "--others", "--exclude-standard"])])];
  } catch {
    const walk = (d, rel = "") => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => { const r = rel ? rel + "/" + e.name : e.name; return e.isDirectory() ? (SKIP_DIR.test(r + "/") ? [] : walk(path.join(d, e.name), r)) : [r]; });
    list = walk(root);
  }
  return list.filter((f) => f !== "test/no-personal-data.test.js" && !BINARY.test(f) && !SKIP_DIR.test(f) && fs.existsSync(path.join(root, f)) && fs.statSync(path.join(root, f)).size < 2 * 1024 * 1024);
}

function denylist() {
  const file = process.env.BYX_DENYLIST;
  if (!file) return [];
  const res = [], idx = [];
  fs.readFileSync(file, "utf8").split(/\r?\n/).forEach((l, i) => {
    const s = l.trim(); if (!s || s.startsWith("#")) return;
    try { res.push(new RegExp(s, "i")); } catch { res.push(new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")); }
    idx.push(i + 1);
  });
  res.idx = idx; return res;
}

test("the scanner itself: it flags each kind of personal data and lets the placeholders through", () => {
  const bad = [
    "C:\\Users\\jdoe\\Documents", "open C:/Users/someone/x", "mail jdoe@corp.org", "host box" + ".tail1234.ts" + ".net", "addr 100.64.0.7", "see " + dash("pi", "web"), "env " + under("PI", "WEB") + "_TOTP", "the " + "Diagnos" + "ly kit",
  ];
  for (const s of bad) assert.ok(scanText(s).length > 0, "should flag: " + s);
  const good = [
    "C:\\Users\\you\\projects\\example-app", "C:/Users/you/x", "me@example.com", "x@pc.example.ts.net", "host box.example.ts.net", "addr 100.64.0.1", "git@github.com:example/alpha.git", "1234+me@users.noreply.github.com", "%USERPROFILE%", "C:\\Users\\<name>",
  ];
  for (const s of good) assert.deepEqual(scanText(s), [], "should pass: " + s);
  const dl = [/secretword/i]; dl.idx = [7];
  assert.deepEqual(scanText("a SecretWord b", dl), [{ line: 1, what: "denylist entry 7" }], "the private list is applied and only its line number is reported");
});

test("no personal data in the shipped tree (generic patterns, plus the private list when BYX_DENYLIST points to one)", () => {
  const extra = denylist(), bad = [];
  for (const f of shippedFiles()) {
    let text; try { text = fs.readFileSync(path.join(root, f), "utf8"); } catch { continue; }
    if (text.includes("\u0000")) continue;
    for (const hit of scanText(text, extra)) bad.push(f + ":" + hit.line + "  " + hit.what);
  }
  assert.deepEqual(bad, [], "Personal data would ship. Replace each with a neutral value (user \"you\", example.ts.net, example.com):\n" + bad.slice(0, 40).join("\n"));
});
