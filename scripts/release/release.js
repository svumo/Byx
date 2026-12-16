#!/usr/bin/env node
// Byx Desktop's release, step by step (desktop/RELEASING.md is the runbook; lib.js holds the rules). No hosted CI: the person runs each step.
//   node scripts/release/release.js <step> --dry-run | --run [options]
// Every step needs --dry-run (print every command and check, run nothing) or --run. Steps, in order:
//   prep                  this checkout: clean, the tag v<version> exists here and on origin, one version everywhere, the updater key is not the TEST key,
//                         typecheck, tests, web:check
//   build <os|all>        on each build host from release.local.json, over ssh: a fresh clone of the tag, npm ci, assemble, tauri build; Linux repacks
//                         the .deb with xz; the artefacts are copied into <out> and the host's folder is removed
//   sign                  on the key machine: tauri signer sign --app-version <version> for every artefact, then every .sig is checked against the
//                         updater pubkey in tauri.conf.json (and the version it was signed for)
//   manifest              <out>/latest.json (every configured platform) and <out>/SHA256SUMS
//   prerelease            a GitHub PRE-RELEASE "Byx Desktop Preview <version>" in the public releases repo (config "repo"), under the shared tag name, with the artefacts, signatures, latest.json, SHA256SUMS
//   smoke-build <os>      the version to update FROM (--from <tag>, or --from-candidate: this tag built as the version just below, e.g. 1.3.1 -> 1.3.0), reading its updates from
//                         the pre-release's smoke-feed.json; never published
//   smoke-feed <kind>     uploads a smoke-feed.json variant to the pre-release: good | older --installed <v> | mismatch | tampered
//   smoke                 the checklist (answered by the person); writes <out>/smoke.json for this exact latest.json
//   promote               only after smoke: refuses a latest.json that is not newer than the one served (no downgrade, no replay), then replaces
//                         latest.json on the fixed "desktop-updates" release and removes smoke-feed.json
// Options: --version <v> (default: package.json; one shared Byx version), --config <file> (default scripts/release/release.local.json),
//          --out <dir> (default local/release/<version>), --ref <git ref> (build: something other than the tag, for testing this tooling only; prep
//          and prerelease refuse a release built that way), --test-key (allow the committed TEST update key: test releases only)
"use strict";
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { spawnSync } = require("child_process");
const L = require("./lib");

const USAGE = "usage: node scripts/release/release.js <prep|build <os|all>|sign|manifest|prerelease|smoke-build <os>|smoke-feed <kind>|smoke|promote> --dry-run|--run [--version v] [--config f] [--out d] [--ref r] [--from tag|--from-candidate] [--installed v] [--test-key]";
const LONG = 90 * 60 * 1000, SHORT = 10 * 60 * 1000;

function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (["--dry-run", "--run", "--test-key", "--from-candidate"].includes(a)) o[a.slice(2)] = true;
    else if (["--version", "--config", "--out", "--ref", "--from", "--installed"].includes(a)) { const v = argv[++i]; if (v === undefined || v.startsWith("--")) throw new Error(a + " needs a value"); o[a.slice(2)] = v; }
    else if (a.startsWith("--")) throw new Error("unknown option " + a);
    else o._.push(a);
  }
  if (!!o["dry-run"] === !!o.run) throw new Error("say --dry-run (print every step, run nothing) or --run");
  return o;
}

const showArg = (a) => (/^[\w@%+=:,./\\-]+$/.test(a) ? a : "'" + a.replace(/'/g, "'\\''") + "'");

/** The step runner: in --dry-run every command and check is printed and nothing runs (spawn is never called); in --run each runs in turn and the
 *  first failure stops the release. */
function makeCtx({ dry, log, spawn, ask }) {
  let n = 0;
  return {
    dry, log, ask,
    /** A command. opts.capture: return its output; opts.okToFail: a non-zero exit is an answer, not a failure. A long encoded script is shortened. */
    sh(title, argv, opts = {}) {
      n++;
      const shown = argv.map((a) => (a.length > 300 ? "<" + a.length + " chars>" : showArg(a))).join(" ");
      log((dry ? "[dry-run] " : "") + n + ". " + title + "\n     $ " + shown + (opts.cwd ? "   (in " + opts.cwd + ")" : ""));
      if (opts.script && dry) log("     the script it runs:\n" + opts.script.split("\n").map((l) => "       | " + l).join("\n"));
      if (dry) return { status: 0, stdout: "", stderr: "" };
      const r = spawn(argv[0], argv.slice(1), { cwd: opts.cwd || L.repoRoot, encoding: "utf8", timeout: opts.timeout || SHORT, stdio: opts.capture ? ["ignore", "pipe", "pipe"] : "inherit", env: opts.env ? { ...process.env, ...opts.env } : process.env, maxBuffer: 64 * 1024 * 1024 });
      if (r.error) throw new Error(title + ": " + r.error.message);
      if (r.status !== 0 && !opts.okToFail) throw new Error(title + ": exit " + r.status + (r.stderr ? "\n" + r.stderr : ""));
      return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
    },
    /** A check or a local file step: printed in --dry-run, run in --run (fn throws to stop the release). */
    step(title, fn) {
      n++;
      log((dry ? "[dry-run] " : "") + n + ". " + title);
      if (!dry) return fn();
    },
  };
}

function setup(o, conf) {
  const version = o.version || JSON.parse(fs.readFileSync(path.join(L.repoRoot, "package.json"), "utf8")).version;
  if (!L.parseVersion(version)) throw new Error("not a semver version: " + version);
  const cfg = L.loadConfig(o.config ? path.resolve(o.config) : L.LOCAL_CONFIG);
  const out = path.resolve(o.out || cfg.out || path.join(L.repoRoot, "local", "release", version));
  return { version, cfg, out, tag: "v" + version, conf: conf || L.readTauriConf() };
}

const sha256 = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const hostsFor = (cfg, which) => {
  const list = which === "all" ? Object.keys(cfg.hosts) : [which];
  for (const os of list) if (!cfg.hosts[os]) throw new Error("no build host for " + os + " in the release config (it has: " + Object.keys(cfg.hosts).join(", ") + ")");
  return list;
};
function refuseTestKey(ctx, o, conf, what) {
  ctx.step("the updater pubkey in tauri.conf.json is not the committed TEST key (" + L.TEST_KEY_ID + ")", () => {
    if (L.usesTestKey(conf) && !o["test-key"]) throw new Error(what + " refused: tauri.conf.json still has the TEST update key. Put the owner's real key in first (RELEASING.md, 'Update key'), or pass --test-key for a test release that nobody installs.");
    if (L.usesTestKey(conf)) ctx.log("     WARNING: --test-key: this release is signed for the TEST key; never announce or promote it to real users");
  });
}
function refuseRef(ctx, s, what) {
  ctx.step("the artefacts of every OS in " + s.out + " were built from the tag " + s.tag + " (built-from.json, written by build)", () => {
    const b = path.join(s.out, "built-from.json");
    if (!fs.existsSync(b)) throw new Error(what + " refused: no built-from.json in " + s.out + ": artefacts that the build step did not collect are not released");
    const from = JSON.parse(fs.readFileSync(b, "utf8"));
    for (const os of Object.keys(s.cfg.hosts)) {
      if (from[os] === undefined) throw new Error(what + " refused: built-from.json has no " + os + " build (run build " + os + " into this folder)");
      if (from[os] !== s.tag) throw new Error(what + " refused: the " + os + " artefacts were built from " + from[os] + ", not the tag " + s.tag + " (--ref is for testing the tooling)");
    }
  });
}

// ---- the steps ---------------------------------------------------------------------------------------------------------------------------------

function prep(ctx, o, s) {
  const st = ctx.sh("the checkout is clean", ["git", "status", "--porcelain"], { capture: true });
  ctx.step("nothing uncommitted", () => { if (st.stdout.trim()) throw new Error("uncommitted changes:\n" + st.stdout); });
  ctx.sh("the tag " + s.tag + " exists here", ["git", "rev-parse", "-q", "--verify", "refs/tags/" + s.tag]);
  const rem = ctx.sh("the tag " + s.tag + " is on origin", ["git", "ls-remote", "--tags", "origin", "refs/tags/" + s.tag], { capture: true });
  ctx.step("origin has the tag", () => { if (!rem.stdout.trim()) throw new Error("push the tag " + s.tag + " first (the build hosts clone it)"); });
  const head = ctx.sh("HEAD is the tag", ["git", "rev-parse", "HEAD", s.tag + "^{commit}"], { capture: true });
  ctx.step("HEAD is " + s.tag, () => { const [a, b] = head.stdout.trim().split("\n"); if (a !== b) throw new Error("HEAD is not " + s.tag + ": check the tag out"); });
  ctx.step("one version everywhere: package.json, desktop/src-tauri/Cargo.toml, tauri.conf.json (reads package.json)", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(L.repoRoot, "package.json"), "utf8")).version;
    const cargo = (/^version = "([^"]+)"/m.exec(fs.readFileSync(path.join(L.repoRoot, "desktop", "src-tauri", "Cargo.toml"), "utf8")) || [])[1];
    if (pkg !== s.version || cargo !== s.version) throw new Error("versions differ: release " + s.version + ", package.json " + pkg + ", Cargo.toml " + cargo);
    if (s.conf.version !== "../../package.json") throw new Error("tauri.conf.json must read its version from package.json");
  });
  ctx.step("the updater endpoint is the fixed desktop-updates feed of " + s.cfg.repo, () => {
    const e = s.conf.plugins.updater.endpoints;
    if (e.length !== 1 || e[0] !== L.updatesUrl(s.cfg.repo)) throw new Error("plugins.updater.endpoints must be exactly [" + L.updatesUrl(s.cfg.repo) + "]");
  });
  refuseTestKey(ctx, o, s.conf, "prep");
  ctx.sh("typecheck", ["npm", "run", "typecheck"], { timeout: SHORT });
  ctx.sh("the full test suite", ["npm", "test"], { timeout: LONG });
  ctx.sh("the committed console build matches web/", ["npm", "run", "web:check"], { timeout: SHORT });
}

function buildOn(ctx, s, os, { ref, job, version, extraConfig }) {
  const h = s.cfg.hosts[os];
  const script = L.buildScript({ os, host: h, ref, gitUrl: s.cfg.gitUrl, job, version, arch: h.arch, extraConfig });
  ctx.sh("build " + os + " on " + h.ssh + " (" + ref + (extraConfig ? ", smoke build " + version : "") + ")", L.sshArgv(os, h, script), { timeout: LONG, script });
  const d = L.jobDir(os, h, job), sep = os === "windows" ? "\\" : "/";
  ctx.step("make " + s.out, () => fs.mkdirSync(s.out, { recursive: true }));
  // a smoke build makes no download-only file (lib.js buildScript)
  const names = L.artefacts(os, version, h.arch).filter((a) => !(extraConfig && a.downloadOnly)).map((a) => a.name);
  for (const n of names) ctx.sh("collect " + n, ["scp", "-q", "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", L.scpRemote(os, h, d + sep + "release-out" + sep + n), path.join(s.out, n)], { timeout: LONG });
  const clean = L.cleanupScript(os, h, job);
  ctx.sh("remove the build folder on " + h.ssh, L.sshArgv(os, h, clean), { okToFail: true, script: clean });
  return names;
}

function build(ctx, o, s) {
  const which = o._[1];
  if (!which) throw new Error("build needs an OS: " + [...L.OSES, "all"].join(", "));
  const ref = o.ref || s.tag;
  for (const os of hostsFor(s.cfg, which)) {
    const names = buildOn(ctx, s, os, { ref, job: s.tag, version: s.version });
    ctx.step("record that the " + os + " artefacts came from " + ref + ", with their sha256", () => {
      const b = path.join(s.out, "built-from.json");
      const from = fs.existsSync(b) ? JSON.parse(fs.readFileSync(b, "utf8")) : {};
      from[os] = ref;
      fs.writeFileSync(b, JSON.stringify(from, null, 2) + "\n");
      for (const n of names) ctx.log("     " + sha256(path.join(s.out, n)) + "  " + n + "  " + fs.statSync(path.join(s.out, n)).size + " bytes");
    });
  }
}

function checkSigs(s, names) {
  const pub = s.conf.plugins.updater.pubkey;
  for (const n of names) {
    const f = path.join(s.out, n);
    if (!fs.existsSync(f) || !fs.existsSync(f + ".sig")) throw new Error("missing " + n + (fs.existsSync(f) ? ".sig (run sign)" : " (run build)"));
    const r = L.verifyUpdateSignature(pub, fs.readFileSync(f), fs.readFileSync(f + ".sig", "utf8"));
    if (!r.ok) throw new Error(n + ".sig: " + r.why + " (the pubkey in tauri.conf.json is " + L.keyId(pub) + ")");
    if (r.version !== s.version) throw new Error(n + ".sig was signed for version " + r.version + ", not " + s.version + " (requireSignedVersion would refuse it)");
  }
}

function sign(ctx, o, s) {
  const names = L.signedArtefacts(s.cfg, s.version).map((a) => a.name);
  const key = (s.cfg.updateKey || {}).path;
  ctx.step("the update key: " + (key || "(updateKey.path in the release config)") + ", outside the repo or gitignored; this step is for the person, never an agent", () => {
    if (!key) throw new Error('set "updateKey": { "path": ... } in the release config (the offline key; RELEASING.md)');
    if (!fs.existsSync(key)) throw new Error("no update key at " + key + " (is the offline drive attached?)");
    const rel = path.relative(L.repoRoot, path.resolve(key));
    if (!rel.startsWith("..") && !path.isAbsolute(rel) && spawnSync("git", ["check-ignore", "-q", rel], { cwd: L.repoRoot }).status !== 0) throw new Error("the update key is inside the repo and not gitignored: move it out");
  });
  refuseTestKey(ctx, o, s.conf, "sign");
  for (const n of names) ctx.sh("sign " + n + " for version " + s.version, ["npx", "tauri", "signer", "sign", "-f", key || "<updateKey.path>", "--app-version", s.version, path.join(s.out, n)],
    { cwd: path.join(L.repoRoot, "desktop"), timeout: SHORT });
  ctx.step("every .sig verifies with the pubkey in tauri.conf.json (" + L.keyId(s.conf.plugins.updater.pubkey) + ") and names version " + s.version, () => checkSigs(s, names));
}

/** Every file a release uploads, without latest.json and SHA256SUMS: each artefact, and its .sig when the updater takes it. */
const artefactFiles = (s) => L.allArtefacts(s.cfg, s.version).flatMap((a) => (a.downloadOnly ? [a.name] : [a.name, a.name + ".sig"]));
function checkDownloads(s) {
  for (const a of L.allArtefacts(s.cfg, s.version)) if (a.downloadOnly && !fs.existsSync(path.join(s.out, a.name))) throw new Error("missing " + a.name + " (run build)");
}

function manifest(ctx, o, s) {
  const arts = L.signedArtefacts(s.cfg, s.version);
  ctx.step("every updater artefact has a good signature, and the download-only files are there", () => { checkSigs(s, arts.map((a) => a.name)); checkDownloads(s); });
  ctx.step("write " + path.join(s.out, "latest.json") + " (platforms: " + arts.flatMap((a) => a.keys).join(", ") + ") and SHA256SUMS", () => {
    const sigs = Object.fromEntries(arts.map((a) => [a.name, fs.readFileSync(path.join(s.out, a.name + ".sig"), "utf8")]));
    const m = L.buildManifest({ cfg: s.cfg, version: s.version, sigs, notes: L.changelogNotes(s.version) });      // the What's new line for this version, when there is one
    const p = L.manifestProblems(m, { cfg: s.cfg });
    if (p.length) throw new Error("latest.json: " + p.join("; "));
    fs.writeFileSync(path.join(s.out, "latest.json"), JSON.stringify(m, null, 2) + "\n");
    const sums = artefactFiles(s).concat("latest.json").map((n) => sha256(path.join(s.out, n)) + "  " + n).join("\n") + "\n";
    fs.writeFileSync(path.join(s.out, "SHA256SUMS"), sums);
    ctx.log(sums.replace(/^/gm, "     ").trimEnd());
  });
}

const releaseFiles = (s) => artefactFiles(s).concat("latest.json", "SHA256SUMS").map((n) => path.join(s.out, n));

function prerelease(ctx, o, s) {
  refuseTestKey(ctx, o, s.conf, "prerelease");
  refuseRef(ctx, s, "prerelease");
  ctx.step("latest.json and every signature check out", () => {
    checkSigs(s, L.signedArtefacts(s.cfg, s.version).map((a) => a.name));
    checkDownloads(s);
    const p = L.manifestProblems(JSON.parse(fs.readFileSync(path.join(s.out, "latest.json"), "utf8")), { cfg: s.cfg });
    if (p.length) throw new Error("latest.json: " + p.join("; "));
  });
  const seen = ctx.sh("no release exists yet on " + s.tag, ["gh", "release", "view", s.tag, "--repo", s.cfg.repo, "--json", "isPrerelease"], { capture: true, okToFail: true });
  ctx.step("refuse if " + s.tag + " already has a release", () => { if (seen.status === 0) throw new Error(s.tag + " already has a release on " + s.cfg.repo + ": this script never changes one it did not make"); });
  ctx.step("write the release notes", () => fs.writeFileSync(path.join(s.out, "notes.md"), "Byx Desktop Preview " + s.version + ": an unsigned preview build (Windows SmartScreen will warn). Install it only if you test Byx Desktop.\n\nThe update signatures (.sig) are Ed25519, checked by Byx Desktop's updater. SHA256SUMS lists every file.\n"));
  // The releases repo holds no source (the tag v<version> lives in the source repo, made by the normal Byx release): gh makes the same tag name in
  // the releases repo, on its default branch, for this pre-release. So no --verify-tag.
  ctx.sh("create the PRE-RELEASE (never /releases/latest) under the shared tag name " + s.tag + " in the public releases repo " + s.cfg.repo, ["gh", "release", "create", s.tag, "--repo", s.cfg.repo, "--prerelease", "--title", "Byx Desktop Preview " + s.version, "--notes-file", path.join(s.out, "notes.md"), ...releaseFiles(s)], { timeout: LONG });
}

function smokeBuild(ctx, o, s) {
  const os = o._[1];
  if (!os) throw new Error("smoke-build needs an OS");
  hostsFor(s.cfg, os);
  if (!!o.from === !!o["from-candidate"]) throw new Error("smoke-build: say --from <tag of the previous version> or --from-candidate");
  const from = o.from ? String(o.from).replace(/^v/, "") : L.versionBelow(s.version);
  if (!L.parseVersion(from) || !L.isNewer(s.version, from)) throw new Error("smoke-build: the version to update from (" + from + ") must be older than " + s.version);
  const feed = "https://github.com/" + s.cfg.repo + "/releases/download/" + s.tag + "/smoke-feed.json";
  const extraConfig = { plugins: { updater: { endpoints: [feed] } }, ...(o.from ? {} : { version: from }) };
  const names = buildOn(ctx, { ...s, out: path.join(s.out, "smoke") }, os, { ref: o.from ? "v" + from : (o.ref || s.tag), job: "smoke-" + from, version: from, extraConfig });
  ctx.log("     install " + names.join(", ") + " from " + path.join(s.out, "smoke") + " on the test machine (never publish it), then: smoke-feed older --installed " + from);
}

function smokeFeedStep(ctx, o, s) {
  const kind = o._[1];
  if (!["good", "older", "mismatch", "tampered"].includes(kind || "")) throw new Error("smoke-feed needs a kind: good, older, mismatch, tampered");
  const f = path.join(s.out, "smoke-feed.json");
  ctx.step("write " + f + " (" + kind + ")", () => {
    const m = JSON.parse(fs.readFileSync(path.join(s.out, "latest.json"), "utf8"));
    fs.writeFileSync(f, JSON.stringify(L.smokeFeed(m, kind, o.installed), null, 2) + "\n");
  });
  ctx.sh("upload it to the pre-release " + s.tag + " (replacing the last one)", ["gh", "release", "upload", s.tag, f, "--repo", s.cfg.repo, "--clobber"]);
}

const SMOKE_CHECKS = [
  "The smoke build of the previous version is installed on a clean test machine, starts, and its engine answers (the tray tooltip says Byx)",
  "smoke-feed older: 'Check for updates' says it is up to date (the same version is not offered again)",
  "smoke-feed mismatch: the offered update is refused on download (signed for another version) and the app keeps running as it was",
  "smoke-feed tampered: the offered update is refused on download (bad signature) and the app keeps running as it was",
  "smoke-feed good: 'Check for updates' offers " + "<version>" + ", installs it, and Byx starts again; the tray shows the new version",
  "After the update: the engine starts, a Local session opens in a folder and runs one prompt in its CLI",
  "Windows: with the smoke build installed into a folder of your own choosing, as Byx-Setup.exe installs it (<installer> /S /D=<folder>), the passive update stayed in that folder (the Start menu opens it, and no second copy appeared)",
  "Installer size under 40 MB; idle memory and CPU still meet the M2 targets on the installed build",
];

function smoke(ctx, o, s) {
  const latest = path.join(s.out, "latest.json");
  const answers = [];
  for (const c of SMOKE_CHECKS.map((c) => c.replace("<version>", s.version))) {
    ctx.step("check: " + c, () => {
      const a = String(ctx.ask("     passed? (yes/no) ")).trim().toLowerCase();
      if (a !== "yes") throw new Error("smoke test failed at: " + c + ". Nothing is promoted; fix it, make a new version.");
      answers.push(c);
    });
  }
  ctx.step("record the passed smoke test for this exact latest.json in " + path.join(s.out, "smoke.json"), () => {
    fs.writeFileSync(path.join(s.out, "smoke.json"), JSON.stringify({ version: s.version, latestSha256: sha256(latest), passed: answers, at: new Date().toISOString() }, null, 2) + "\n");
  });
}

function promote(ctx, o, s) {
  const latest = path.join(s.out, "latest.json"), served = path.join(s.out, "served");
  refuseTestKey(ctx, o, s.conf, "promote");
  refuseRef(ctx, s, "promote");
  ctx.step("the smoke test passed for this exact latest.json (" + path.join(s.out, "smoke.json") + ")", () => {
    const f = path.join(s.out, "smoke.json");
    if (!fs.existsSync(f)) throw new Error("no smoke.json: run the smoke step first. Nothing is promoted before the smoke test passes.");
    const r = JSON.parse(fs.readFileSync(f, "utf8"));
    if (r.version !== s.version || r.latestSha256 !== sha256(latest) || r.passed.length !== SMOKE_CHECKS.length) throw new Error("smoke.json is for another latest.json (or incomplete): run the smoke step again");
  });
  ctx.step("latest.json and every signature check out", () => {
    checkSigs(s, L.signedArtefacts(s.cfg, s.version).map((a) => a.name));
    const p = L.manifestProblems(JSON.parse(fs.readFileSync(latest, "utf8")), { cfg: s.cfg });
    if (p.length) throw new Error("latest.json: " + p.join("; "));
  });
  // gh exits 1 both for "no such release" and for a failed request: only an answer that says "release not found" counts as no feed yet
  const feed = ctx.sh("does the " + L.UPDATES_TAG + " release exist yet, and what does it hold", ["gh", "release", "view", L.UPDATES_TAG, "--repo", s.cfg.repo, "--json", "assets"], { capture: true, okToFail: true });
  const missing = !ctx.dry && feed.status !== 0;
  if (missing && !/release not found/i.test(feed.stderr || "")) throw new Error("could not read the " + L.UPDATES_TAG + " release (exit " + feed.status + "): " + (feed.stderr || "").trim() + ". Nothing was promoted.");
  const hasLatest = !ctx.dry && !missing && (/** @type {{assets?: {name: string}[]}} */ (JSON.parse(feed.stdout || "{}")).assets || []).some((a) => a.name === "latest.json");
  if (ctx.dry || hasLatest) {
    if (ctx.dry) ctx.log("     (if it holds a latest.json:)");
    ctx.step("clear " + served, () => fs.rmSync(served, { recursive: true, force: true }));
    ctx.sh("fetch the latest.json served now (a failure stops the promote)", ["gh", "release", "download", L.UPDATES_TAG, "--repo", s.cfg.repo, "--pattern", "latest.json", "--dir", served]);
    ctx.step("refuse unless " + s.version + " is newer than the version served now (no downgrade, no replay)", () => {
      const cur = JSON.parse(fs.readFileSync(path.join(served, "latest.json"), "utf8")).version;
      if (!L.isNewer(s.version, cur)) throw new Error("promote refused: " + s.version + " is not newer than the version served now (" + cur + "). No downgrade, no replay.");
      ctx.log("     served now: " + cur + "; promoting " + s.version);
    });
  }
  if (ctx.dry || missing) {
    if (ctx.dry) ctx.log("     (if it does not exist yet, the first promote makes it:)");
    // on the releases repo's default branch: that repo holds no source, so a commit of the source tag would not exist there
    ctx.sh("create the " + L.UPDATES_TAG + " release: a pre-release, so it is never /releases/latest, holding only latest.json", ["gh", "release", "create", L.UPDATES_TAG, "--repo", s.cfg.repo, "--prerelease", "--title", "Byx Desktop update feed", "--notes", "Byx Desktop's updater reads latest.json here. It is replaced by scripts/release/release.js promote only after a smoke test."]);
  } else if (!hasLatest) ctx.log("     " + L.UPDATES_TAG + " exists but holds no latest.json yet: this is the first one");
  ctx.sh("replace latest.json on " + L.UPDATES_TAG, ["gh", "release", "upload", L.UPDATES_TAG, latest, "--repo", s.cfg.repo, "--clobber"]);
  ctx.step("clear " + served, () => fs.rmSync(served, { recursive: true, force: true }));
  ctx.sh("read it back", ["gh", "release", "download", L.UPDATES_TAG, "--repo", s.cfg.repo, "--pattern", "latest.json", "--dir", served]);
  ctx.step("the served latest.json is the smoke-tested one", () => { if (sha256(path.join(served, "latest.json")) !== sha256(latest)) throw new Error("the served latest.json differs from " + latest); });
  ctx.sh("remove smoke-feed.json from the pre-release " + s.tag, ["gh", "release", "delete-asset", s.tag, "smoke-feed.json", "--repo", s.cfg.repo, "--yes"], { okToFail: true });
}

const STEPS = { prep, build, sign, manifest, prerelease, "smoke-build": smokeBuild, "smoke-feed": smokeFeedStep, smoke, promote };

function askLine(q) {
  process.stdout.write(q);
  const buf = Buffer.alloc(1), out = [];
  while (fs.readSync(0, buf, 0, 1, null) === 1 && buf[0] !== 10) out.push(buf[0]);
  return Buffer.from(out).toString("utf8").replace(/\r$/, "");
}

/** The command line, with what it touches passed in (tests give a spawn that records, an ask that answers, a tauri.conf.json of their own). Returns the exit code. */
function main(argv, { spawn = spawnSync, log = console.log, err = console.error, ask = askLine, conf = undefined } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { err(String(/** @type {Error} */ (e).message) + "\n" + USAGE); return 2; }
  const fn = STEPS[o._[0]];
  if (!fn) { err(USAGE); return 2; }
  try {
    const s = setup(o, conf);
    const ctx = makeCtx({ dry: !!o["dry-run"], log, spawn, ask });
    log((ctx.dry ? "DRY RUN (nothing runs): " : "") + "Byx Desktop " + s.version + ", " + o._.join(" ") + ", out " + s.out);
    fn(ctx, o, s);
    log(ctx.dry ? "dry run done: nothing was run, built, uploaded or changed" : "done: " + o._.join(" "));
    return 0;
  } catch (e) {
    err("release: " + /** @type {Error} */ (e).message);
    return 1;
  }
}

module.exports = { main, parseArgs, SMOKE_CHECKS };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
