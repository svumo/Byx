// Byx Desktop's release tooling: the pure parts (desktop/RELEASING.md is the runbook; scripts/release/release.js is the command line).
//   - the build hosts per OS, read from scripts/release/release.local.json (gitignored; release.example.json is the committed shape). No host is ever named here.
//   - the plan: every step of a release as data (argv lists, never a shell line built here, except the one script each build host runs)
//   - latest.json for the fixed "desktop-updates" release (spec 11: replaced only after the smoke test), with every platform the hosts build
//   - the no-downgrade rule: a release or a promote whose version is not newer than the one already served is refused (no downgrade, no replay)
//   - checking a Tauri updater signature (minisign, Ed25519) against the public key in desktop/src-tauri/tauri.conf.json, and the version it was signed for
"use strict";
const crypto = require("crypto"), fs = require("fs"), path = require("path");

const repoRoot = path.resolve(__dirname, "..", "..");
const LOCAL_CONFIG = path.join(__dirname, "release.local.json");
const UPDATES_TAG = "desktop-updates";
/** The public source repo: its Releases hold the installers and the desktop-updates feed (docs/adr/0001-public-ci-and-release.md). */
const PUBLIC_REPO = "svumo/Byx";
const OSES = ["windows", "linux", "macos"];
const ARCHES = ["x86_64", "aarch64"];

// ---- versions ----------------------------------------------------------------------------------------------------------------------------------

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

/** A semver string's parts, or null when it is not one (a leading "v" is not part of it). */
function parseVersion(v) {
  const m = SEMVER.exec(String(v));
  if (!m) return null;
  return { core: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split(".") : [] };
}

/** Semver order: -1, 0 or 1 (build metadata ignored, a pre-release sorts before its release). Throws on a string that is not semver. */
function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) throw new Error("not a semver version: " + (!x ? a : b));
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] < y.core[i] ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) return +p < +q ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** A plain version just below v (1.3.1 -> 1.3.0, 1.4.0 -> 1.3.9999, 2.0.0 -> 1.9999.9999): what a smoke build of the candidate calls itself, so it
 *  updates to v. Numbers only: an .rpm version cannot hold the "-" of a semver pre-release. */
function versionBelow(v) {
  const p = parseVersion(v);
  if (!p) throw new Error("not a semver version: " + v);
  const [a, b, c] = p.core;
  if (c > 0) return a + "." + b + "." + (c - 1);
  if (b > 0) return a + "." + (b - 1) + ".9999";
  if (a > 0) return (a - 1) + ".9999.9999";
  throw new Error("no version below " + v);
}

/** The no-downgrade rule (spec 6, "refuse any version older than the installed one"): an offer is taken only when it is strictly newer. The same
 *  version again is refused too, so an old, validly signed latest.json served again (a replay) changes nothing. Anything that is not semver: refused. */
function isNewer(offered, current) {
  try { return compareVersions(offered, current) > 0; } catch { return false; }
}

// ---- config ------------------------------------------------------------------------------------------------------------------------------------

/** Reads and checks release.local.json (or the file given). The hosts are the person's own ssh aliases; nothing in the repo names one. */
function loadConfig(file = LOCAL_CONFIG) {
  if (!fs.existsSync(file)) throw new Error("no " + path.basename(file) + ": copy scripts/release/release.example.json to scripts/release/release.local.json (gitignored) and name your build hosts there");
  return checkConfig(JSON.parse(fs.readFileSync(file, "utf8")));
}

function checkConfig(c) {
  const bad = (m) => { throw new Error("release config: " + m); };
  if (!c || typeof c !== "object") bad("not an object");
  if (!/^[\w.-]+\/[\w.-]+$/.test(c.repo || "")) bad('"repo" must be owner/name');
  // "repo" is where releases are published and the app reads updates from. It must be public (the updater reads Releases without a token): the
  // public source repo itself, or a releases-only repo. Any other source repo (a private fork) can never be the feed.
  const src = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(typeof c.gitUrl === "string" ? c.gitUrl : "");
  if (src && src[1].toLowerCase() === c.repo.toLowerCase() && c.repo.toLowerCase() !== PUBLIC_REPO.toLowerCase()) bad('"repo" must be ' + PUBLIC_REPO + ' or a public releases-only repo, not another source repo named in "gitUrl"');
  // where the build hosts clone from: the repo itself, or a mirror or git bundle on the hosts (an absolute path), never something a shell would read twice
  if (typeof c.gitUrl !== "string" || !/^(https:\/\/|git@|ssh:\/\/|\/|[A-Za-z]:[\\/])/.test(c.gitUrl) || /["'$`;&|<>\s]/.test(c.gitUrl)) bad('"gitUrl" must be an https or ssh git URL or an absolute path, without spaces or quotes');
  if (!c.hosts || typeof c.hosts !== "object" || !Object.keys(c.hosts).length) bad('"hosts" must name at least one build host');
  for (const [os, h] of Object.entries(c.hosts)) {
    if (!OSES.includes(os)) bad('unknown OS "' + os + '" in hosts (one of ' + OSES.join(", ") + ")");
    if (!h || typeof h.ssh !== "string" || !/^[A-Za-z0-9][\w.@-]*$/.test(h.ssh)) bad("hosts." + os + '.ssh must be an ssh alias or user@host (no options, no spaces)');
    if (typeof h.dir !== "string" || !h.dir) bad("hosts." + os + ".dir must be the build folder on that host");
    if (/["'$`;&|<>]/.test(h.dir) || /\s/.test(h.dir)) bad("hosts." + os + ".dir must be a plain path (no spaces, quotes or shell characters)");
    if (os === "windows" ? !/^[A-Za-z]:\\/.test(h.dir) : !h.dir.startsWith("/")) bad("hosts." + os + ".dir must be an absolute path on that host");
    if (h.path !== undefined && !Array.isArray(h.path)) bad("hosts." + os + ".path must be a list of folders put first on PATH");
    const plain = (v) => typeof v === "string" && v !== "" && !/["'$`;&|<>\s]/.test(v);
    if (h.cargoTargetDir !== undefined && !plain(h.cargoTargetDir)) bad("hosts." + os + ".cargoTargetDir must be a plain path");
    for (const p of h.path || []) if (!plain(p)) bad("hosts." + os + ".path entries must be plain paths");
    if (h.arch !== undefined && !ARCHES.includes(h.arch)) bad("hosts." + os + ".arch must be one of " + ARCHES.join(", "));
    if (os !== "macos" && (h.arch || "x86_64") !== "x86_64") bad("hosts." + os + ": only x86_64 is built for now");
  }
  if (c.updateKey !== undefined && (typeof c.updateKey !== "object" || typeof c.updateKey.path !== "string")) bad('"updateKey.path" must be the path of the offline update key');
  return { repo: c.repo, gitUrl: c.gitUrl, hosts: c.hosts, updateKey: c.updateKey, out: c.out };
}

// ---- artefacts and latest.json -----------------------------------------------------------------------------------------------------------------

/** Byx Setup (desktop/setup, Windows): the download for new people. Its name never changes, so releases/latest/download/Byx-Setup.exe keeps working.
 *  Download only: no latest.json key and no .sig, since updates stay on the signed NSIS installer. */
const SETUP_NAME = "Byx-Setup.exe";

/** What one OS's build host makes: the file the bundler writes (matched in its bundle folder), the name it gets in the release (GitHub turns spaces
 *  into dots, so the names are fixed here), and the latest.json keys it serves (the updater looks up {os}-{arch}-{bundle}, then {os}-{arch}).
 *  downloadOnly: not an updater artefact (no bundle folder either; buildScript builds it itself). */
function artefacts(os, version, arch = "x86_64") {
  if (os === "windows") return [{ os, dir: "nsis", match: "*_" + version + "_x64-setup.exe", name: "byx-desktop_" + version + "_x64-setup.exe", keys: ["windows-x86_64-nsis", "windows-x86_64"] },
    { os, name: SETUP_NAME, keys: [], downloadOnly: true }];
  if (os === "linux") return [
    { os, dir: "deb", match: "*_" + version + "_amd64.deb", name: "byx-desktop_" + version + "_amd64.deb", keys: ["linux-x86_64-deb"], repackXz: true },
    { os, dir: "rpm", match: "*-" + version + "-1.x86_64.rpm", name: "byx-desktop-" + version + "-1.x86_64.rpm", keys: ["linux-x86_64-rpm"] },
  ];
  if (os === "macos") return [{ os, dir: "macos", match: "*.app", name: "byx-desktop_" + version + "_" + arch + ".app.tar.gz", keys: ["darwin-" + arch + "-app", "darwin-" + arch], tarApp: true }];
  throw new Error("unknown OS " + os);
}
/** Installers that are only downloaded by hand: no .sig, no latest.json key (the updater never reads them). macOS: the .dmg for a first install. */
function downloadArtefacts(os, version, arch = "x86_64") {
  if (!OSES.includes(os)) throw new Error("unknown OS " + os);
  if (os !== "macos") return [];
  return [{ os, dir: "dmg", match: "*_" + version + "_" + (arch === "x86_64" ? "x64" : arch) + ".dmg", name: "byx-desktop_" + version + "_" + arch + ".dmg" }];
}
/** SHA256SUMS: one "<sha256>  <name>" line per file, sorted by name. files: name -> its bytes. */
const sha256sums = (files) => Object.keys(files).sort().map((n) => crypto.createHash("sha256").update(files[n]).digest("hex") + "  " + n + "\n").join("");
const allArtefacts = (cfg, version) => Object.entries(cfg.hosts).flatMap(([os, h]) => artefacts(os, version, h.arch));
/** The ones the updater takes, and so the ones that are signed. */
const signedArtefacts = (cfg, version) => allArtefacts(cfg, version).filter((a) => !a.downloadOnly);
const assetUrl = (repo, version, name) => "https://github.com/" + repo + "/releases/download/v" + version + "/" + name;
const updatesUrl = (repo) => "https://github.com/" + repo + "/releases/download/" + UPDATES_TAG + "/latest.json";

/** The What's new line the app's own changelog (web/src/lib/changelog.js) has for this version, without its leading "Version X.Y.Z: " (the banner says the version itself): the notes
 *  Byx Desktop shows when it finds this release. "" when no entry names the version (buildManifest then keeps its default text). Node 24 reads that ES module with require(). */
function changelogNotes(version, root = path.join(__dirname, "..", "..")) {
  let C;
  try { C = require(path.join(root, "web", "src", "lib", "changelog.js")); } catch { return ""; }
  const entry = (C.CHANGELOG || []).find((e) => C.versionOf(e) === version);
  if (!entry) return "";
  return String(entry.text).replace(/^\s*(?:version|release|v|byx(?: desktop| server)?)\s?\d+\.\d+\.\d+[^\s:]*\s*[:\u2013-]?\s*/i, "").trim().replace(/^./, (c) => c.toUpperCase());
}

/** latest.json (Tauri updater v2 format). sigs: artefact name -> the .sig file's text. Every configured platform must be there: the updater reads the
 *  whole file, so a half-filled one breaks updates on every OS (spec 11). */
function buildManifest({ cfg, version, sigs, notes, date = new Date() }) {
  if (!parseVersion(version)) throw new Error("not a semver version: " + version);
  const platforms = {};
  for (const a of signedArtefacts(cfg, version)) {
    const signature = (sigs[a.name] || "").trim();
    if (!signature) throw new Error("no signature for " + a.name + ": latest.json must carry every platform before it is published");
    for (const k of a.keys) platforms[k] = { signature, url: assetUrl(cfg.repo, version, a.name) };
  }
  return { version, notes: notes || "Byx Desktop " + version + ": https://github.com/" + cfg.repo + "/releases/tag/v" + version, pub_date: date.toISOString().replace(/\.\d{3}Z$/, "Z"), platforms };
}

/** Checks a latest.json before it is promoted: semver version, newer than the one served now (when there is one), every platform the hosts build,
 *  https URLs inside this repo's own v<version> release, non-empty signatures. Returns the list of problems (empty: fine). */
function manifestProblems(m, { cfg, current }) {
  const p = [];
  if (!m || typeof m !== "object") return ["not a JSON object"];
  if (!parseVersion(m.version)) p.push("version " + JSON.stringify(m.version) + " is not semver");
  else if (current && !isNewer(m.version, current)) p.push("version " + m.version + " is not newer than the one served now (" + current + "): no downgrade, no replay");
  const want = parseVersion(m.version) ? allArtefacts(cfg, m.version).flatMap((a) => a.keys) : [];
  for (const k of want) if (!m.platforms || !m.platforms[k]) p.push("platform " + k + " is missing");
  for (const [k, v] of Object.entries(m.platforms || {})) {
    if (!v || typeof v.signature !== "string" || !v.signature.trim()) p.push(k + ": no signature");
    const prefix = "https://github.com/" + cfg.repo + "/releases/download/v" + m.version + "/";
    if (!v || typeof v.url !== "string" || !v.url.startsWith(prefix)) p.push(k + ": url is not in this repo's v" + m.version + " release");
  }
  return p;
}

// ---- update signatures (minisign, as the Tauri CLI writes them) ------------------------------------------------------------------------------------

const ED25519_SPKI = Buffer.from("302a300506032b6570032100", "hex");
const lines = (b64) => Buffer.from(String(b64).trim(), "base64").toString("utf8").split(/\r?\n/).filter((l) => l !== "");

/** Checks a Tauri updater signature (the .sig file's text, base64 of a minisign signature) over data with the pubkey from tauri.conf.json (base64 of
 *  a minisign public key file). Returns { ok, version, why }: version is the one the signature was signed for (Tauri CLI --app-version, trusted comment). */
function verifyUpdateSignature(pubkeyB64, data, sigB64) {
  try {
    const pk = Buffer.from(lines(pubkeyB64)[1] || "", "base64");
    if (pk.length !== 42 || pk.subarray(0, 2).toString() !== "Ed") return { ok: false, why: "not a minisign Ed25519 public key" };
    const sl = lines(sigB64);
    const sig = Buffer.from(sl[1] || "", "base64"), tc = (sl[2] || "").replace(/^trusted comment: /, ""), global = Buffer.from(sl[3] || "", "base64");
    if (sig.length !== 74 || global.length !== 64 || !(sl[2] || "").startsWith("trusted comment: ")) return { ok: false, why: "not a minisign signature" };
    const alg = sig.subarray(0, 2).toString();
    if (alg !== "ED" && alg !== "Ed") return { ok: false, why: "unknown signature algorithm" };
    if (!sig.subarray(2, 10).equals(pk.subarray(2, 10))) return { ok: false, why: "signed with another key (key id differs)" };
    const key = crypto.createPublicKey({ key: Buffer.concat([ED25519_SPKI, pk.subarray(10)]), format: "der", type: "spki" });
    const msg = alg === "ED" ? crypto.createHash("blake2b512").update(data).digest() : data;
    if (!crypto.verify(null, msg, key, sig.subarray(10))) return { ok: false, why: "the signature does not match the file" };
    if (!crypto.verify(null, Buffer.concat([sig.subarray(10), Buffer.from(tc, "utf8")]), key, global)) return { ok: false, why: "the trusted comment is not signed" };
    const v = tc.split("\t").find((f) => f.startsWith("version:"));
    return { ok: true, version: v ? v.slice("version:".length) : undefined };
  } catch (e) {
    return { ok: false, why: "unreadable: " + (/** @type {Error} */ (e)).message };
  }
}

/** The minisign key id (16 hex digits, as minisign prints it) of a base64 pubkey: what RELEASING.md compares when a key is rotated. */
function keyId(pubkeyB64) {
  const pk = Buffer.from(lines(pubkeyB64)[1] || "", "base64");
  return Buffer.from(pk.subarray(2, 10)).reverse().toString("hex").toUpperCase();
}

// ---- the script each build host runs ----------------------------------------------------------------------------------------------------------

const psq = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const winJoin = (...p) => p.join("\\");

/** The build folder of one job on its host: <dir>/<job> (job: v<version>, or smoke-<version> for a smoke build). */
const jobDir = (os, h, job) => (os === "windows" ? winJoin(h.dir, job) : h.dir + "/" + job);

/** What Byx Desktop's NSIS installer writes into the install folder, counted from its inputs on the Windows build host after the NSIS build: the shell,
 *  engine/, node/ and the notices (tauri.conf.json bundle.resources; the uninstaller NSIS adds is not counted). Byx Setup's progress bar measures
 *  against it. desktop: the desktop folder; target: the cargo target folder. */
function payloadManifest({ desktop, target, version }) {
  let files = 0, bytes = 0;
  const add = (p) => {
    const s = fs.statSync(p);
    if (s.isDirectory()) { for (const n of fs.readdirSync(p)) add(path.join(p, n)); return; }
    files++; bytes += s.size;
  };
  for (const p of [path.join(target, "release", "byx-desktop.exe"), path.join(desktop, "engine-dist"), path.join(desktop, "node"), path.join(desktop, "THIRD_PARTY_NOTICES.md")]) add(p);
  return { version, files, bytes };
}

/** The script one build host runs for a job: a fresh clone of ref, npm ci, scripts/assemble.js, tauri build with this OS's bundles (and the extra
 *  --config, a smoke build's endpoint), then the artefacts copied to <job>/release-out under their release names. Linux: the .deb is repacked with
 *  xz (Tauri 2.12 writes gzip, about 10 MB more; spec 11) BEFORE anything is signed, so the signature is made over the repacked file. */
function buildScript({ os, host, ref, gitUrl, job, version, arch, extraConfig }) {
  const d = jobDir(os, host, job), arts = artefacts(os, version, arch);
  const bundles = os === "windows" ? "nsis" : os === "linux" ? "deb,rpm" : "app";
  const conf = extraConfig ? JSON.stringify(extraConfig) : null;
  if (os === "windows") {
    const target = host.cargoTargetDir || winJoin(d, "desktop", "src-tauri", "target");
    const L = [
      "$ErrorActionPreference = 'Continue'",
      "$ProgressPreference = 'SilentlyContinue'",
      "function Ok($what) { if ($LASTEXITCODE -ne 0) { Write-Output ('FAILED: ' + $what + ' (exit ' + $LASTEXITCODE + ')'); exit 1 } }",
      ...(host.path || []).map((p) => "$env:Path = " + psq(p + ";") + " + $env:Path"),
      "$env:CARGO_TARGET_DIR = " + psq(target),
      "if (Test-Path -LiteralPath " + psq(d) + ") { Remove-Item -LiteralPath " + psq(d) + " -Recurse -Force -ErrorAction Stop }",
      "git clone --quiet --depth 1 --branch " + psq(ref) + " " + psq(gitUrl) + " " + psq(d) + "; Ok 'git clone'",
      "Set-Location -LiteralPath " + psq(winJoin(d, "desktop")),
      "npm ci --no-audit --no-fund; Ok 'npm ci'",
      "node scripts/assemble.js; Ok 'assemble'",
      ...(conf ? ["[IO.File]::WriteAllText(" + psq(winJoin(d, "release-config.json")) + ", " + psq(conf) + ")"] : []),
      "npx tauri build --bundles " + bundles + (conf ? " --config " + psq(winJoin(d, "release-config.json")) : "") + "; Ok 'tauri build'",
      "New-Item -ItemType Directory -Force -Path " + psq(winJoin(d, "release-out")) + " | Out-Null",
    ];
    for (const a of arts.filter((x) => !x.downloadOnly)) {
      L.push("$f = @(Get-ChildItem -Path " + psq(winJoin(target, "release", "bundle", a.dir)) + " -Filter " + psq(a.match) + ")");
      L.push("if ($f.Count -ne 1) { Write-Output ('FAILED: expected one ' + " + psq(a.match) + " + ', found ' + $f.Count); exit 1 }");
      L.push("Copy-Item -LiteralPath $f[0].FullName -Destination " + psq(winJoin(d, "release-out", a.name)) + " -ErrorAction Stop");
    }
    // Byx Setup around the NSIS installer just built ($f): its manifest beside it, then Setup with both embedded (desktop/setup/src-tauri/build.rs)
    // A smoke build (extraConfig) is the NSIS installer alone: it may be an older tag without desktop/setup.
    if (!extraConfig) L.push(
      "node " + psq(winJoin(d, "scripts", "release", "lib.js")) + " payload-manifest " + psq(winJoin(d, "desktop")) + " " + psq(target) + " " + psq(version) + " ($f[0].FullName + '.manifest.json'); Ok 'payload manifest'",
      "$env:BYX_SETUP_PAYLOAD = $f[0].FullName",
      "Set-Location -LiteralPath " + psq(winJoin(d, "desktop", "setup")),
      "npm run build; Ok 'setup build'",
      "Copy-Item -LiteralPath " + psq(winJoin(target, "release", "byx-setup.exe")) + " -Destination " + psq(winJoin(d, "release-out", SETUP_NAME)) + " -ErrorAction Stop",
    );
    L.push("Get-ChildItem " + psq(winJoin(d, "release-out")) + " | ForEach-Object { Write-Output ('built ' + $_.Name + ' ' + $_.Length + ' bytes') }");
    return L.join("\n");
  }
  const target = host.cargoTargetDir || d + "/desktop/src-tauri/target";
  const L = [
    "set -eu",
    ...(host.path && host.path.length ? ["PATH=" + host.path.map(shq).join(":") + ":$PATH; export PATH"] : []),
    "CARGO_TARGET_DIR=" + shq(target) + "; export CARGO_TARGET_DIR",
    "rm -rf " + shq(d),
    "git clone --quiet --depth 1 --branch " + shq(ref) + " " + shq(gitUrl) + " " + shq(d),
    "cd " + shq(d + "/desktop"),
    "npm ci --no-audit --no-fund",
    "node scripts/assemble.js",
    ...(conf ? ["printf '%s' " + shq(conf) + " > " + shq(d + "/release-config.json")] : []),
    "npx tauri build --bundles " + bundles + (conf ? " --config " + shq(d + "/release-config.json") : ""),
    "mkdir -p " + shq(d + "/release-out"),
    'one() { [ "$#" -eq 1 ] && [ -e "$1" ] || { echo "FAILED: expected one $PICK, found $#" >&2; exit 1; }; }',
  ];
  for (const a of arts) {
    const out = shq(d + "/release-out/" + a.name);
    L.push("PICK=" + shq(a.match) + "; set -- " + shq(target + "/release/bundle/" + a.dir + "/") + a.match + "; one \"$@\"");
    if (a.repackXz) L.push(
      // dpkg-deb -R keeps DEBIAN/ (control, md5sums); --root-owner-group so files are root's, as Tauri's own .deb has them
      "rm -rf " + shq(d + "/repack") + "; dpkg-deb -R \"$1\" " + shq(d + "/repack"),
      "dpkg-deb --root-owner-group -Zxz -z9 --build " + shq(d + "/repack") + " " + out,
      "rm -rf " + shq(d + "/repack"),
      "if command -v ar >/dev/null; then ar t " + out + " | grep -qx 'data.tar.xz' || { echo 'FAILED: the repacked .deb is not xz' >&2; exit 1; }; fi",
    );
    else if (a.tarApp) L.push("tar -czf " + out + " -C \"$(dirname \"$1\")\" \"$(basename \"$1\")\"");
    else L.push("cp \"$1\" " + out);
  }
  L.push("for f in " + shq(d + "/release-out") + "/*; do echo \"built $(basename \"$f\") $(wc -c < \"$f\") bytes\"; done");
  return L.join("\n");
}

/** The ssh command line that runs a script on a host: PowerShell gets it as -EncodedCommand (no quoting through the login shell at all), sh as one
 *  quoted argument. -n: no stdin (a process started there must not wait on ours); BatchMode: never a password prompt. */
function sshArgv(os, host, script) {
  const base = ["ssh", "-n", "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "-o", "ServerAliveInterval=30", host.ssh];
  if (os === "windows") return [...base, "powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
  return [...base, "sh -c " + shq(script)];
}
/** scp's remote path: forward slashes on Windows too (OpenSSH for Windows takes C:/...). */
const scpRemote = (os, host, p) => host.ssh + ":" + (os === "windows" ? p.replace(/\\/g, "/") : p);
const cleanupScript = (os, host, job) => (os === "windows"
  ? "$ProgressPreference = 'SilentlyContinue'; Remove-Item -LiteralPath " + psq(jobDir(os, host, job)) + " -Recurse -Force -ErrorAction SilentlyContinue"
  : "rm -rf " + shq(jobDir(os, host, job)));

// ---- smoke-test feeds --------------------------------------------------------------------------------------------------------------------------

/** The latest.json variants a smoke build reads (RELEASING.md, "Smoke test"), each uploaded in turn as smoke-feed.json to the pre-release:
 *    good      the real latest.json: the update installs
 *    older     announces the version that is installed: nothing is offered (no downgrade, no replay)
 *    mismatch  announces a higher version with the real artefacts: the download is refused (signed for another version)
 *    tampered  one byte of every signature changed: the download is refused (bad signature) */
function smokeFeed(m, kind, installed) {
  const copy = JSON.parse(JSON.stringify(m));
  if (kind === "good") return copy;
  if (kind === "older") { if (!parseVersion(installed)) throw new Error("smoke feed older: --installed <version> must name the installed smoke build"); copy.version = installed; return copy; }
  if (kind === "mismatch") { const v = /** @type {{core: number[]}} */ (parseVersion(m.version)); copy.version = v.core[0] + "." + v.core[1] + "." + (v.core[2] + 1); return copy; }
  if (kind === "tampered") {
    for (const p of Object.values(copy.platforms)) {
      const l = Buffer.from(p.signature, "base64").toString("utf8").split("\n");
      const s = Buffer.from(l[1], "base64"); s[20] ^= 0x01; l[1] = s.toString("base64");
      p.signature = Buffer.from(l.join("\n"), "utf8").toString("base64");
    }
    return copy;
  }
  throw new Error("smoke feed: one of good, older, mismatch, tampered");
}

// ---- desktop config ----------------------------------------------------------------------------------------------------------------------------

const tauriConfPath = path.join(repoRoot, "desktop", "src-tauri", "tauri.conf.json");
const readTauriConf = (file = tauriConfPath) => JSON.parse(fs.readFileSync(file, "utf8"));
/** The committed TEST key's id: a build whose updater pubkey is still this one must never be published (RELEASING.md, "Before the first public release"). */
const TEST_KEY_ID = "5DC3A2059B6E7E21";
const usesTestKey = (conf) => keyId(conf.plugins.updater.pubkey) === TEST_KEY_ID;

module.exports = {
  repoRoot, LOCAL_CONFIG, UPDATES_TAG, PUBLIC_REPO, downloadArtefacts, sha256sums, OSES, TEST_KEY_ID, tauriConfPath,
  SETUP_NAME, parseVersion, compareVersions, isNewer, versionBelow, loadConfig, checkConfig, artefacts, allArtefacts, signedArtefacts, payloadManifest, assetUrl, updatesUrl,
  buildManifest, changelogNotes, manifestProblems, verifyUpdateSignature, keyId, readTauriConf, usesTestKey,
  jobDir, buildScript, sshArgv, scpRemote, cleanupScript, smokeFeed,
};

// the one step lib.js runs itself, on the Windows build host (buildScript): node lib.js payload-manifest <desktop> <cargo target> <version> <out file>
if (require.main === module) {
  const [step, desktop, target, version, out] = process.argv.slice(2);
  if (step !== "payload-manifest" || !out) { console.error("usage: node scripts/release/lib.js payload-manifest <desktop> <target> <version> <out>"); process.exit(2); }
  fs.writeFileSync(out, JSON.stringify(payloadManifest({ desktop, target, version })) + "\n");
}
