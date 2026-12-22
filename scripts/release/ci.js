#!/usr/bin/env node
// The hosted release's steps (.github/workflows/release.yml; desktop/RELEASING.md is the runbook, lib.js holds the rules). release.js stays the
// ssh-to-your-own-hosts flow for local builds.
//   version --tag v<v>                                  the tag is the one version in package.json and desktop/src-tauri/Cargo.toml
//   stage --os <os> --bundles <dir> --out <dir>         a build job: the bundler's files under their release names; Linux repacks the .deb with xz and
//                                                       signs it again (TAURI_SIGNING_PRIVATE_KEY and ..._PASSWORD from the environment, never printed)
//   smoke --resources <dir> [--node <exe>] [--timeout ms]   starts a built app's bundled engine (no window) and waits for its BYX_READY line
//   collect --in <dir> --out <dir> [--mac-optional]     the downloaded build files: every .sig checked against the pubkey in tauri.conf.json, then the
//                                                       files, SHA256SUMS and latest.json written to <out>. Refused while the pubkey is the TEST key.
//                                                       --mac-optional: with no macOS file at all, the Windows and Linux files and their SHA256SUMS
//                                                       are written and latest.json is not (the macOS runner gave the build no machine, or it failed)
//   draft --out <dir>                                   a DRAFT release v<v> with what collect wrote (not latest.json). Never over an existing release,
//                                                       but for one case: a draft it made without the macOS files gets them, and SHA256SUMS again,
//                                                       once collect has them (a re-run of the failed macOS build in the same run)
//   promote                                             by hand, after the smoke test: refuses a release with no macOS files, checks the draft again,
//                                                       refuses a feed that would not be newer, publishes the draft and uploads latest.json to the
//                                                       desktop-updates pre-release
// --version <v> (default: package.json; promote needs it).
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto"), { spawn: spawnAsync, spawnSync } = require("child_process");
const L = require("./lib");

const REPO = L.PUBLIC_REPO;
/** What the hosted runners build (no ssh hosts here): the shape lib.js reads. */
const CI_CONFIG = { repo: REPO, hosts: { windows: {}, linux: {}, macos: { arch: "aarch64" } } };
const USAGE = "usage: node scripts/release/ci.js <version --tag t|stage --os os --bundles d --out d|smoke --resources d|collect --in d --out d [--mac-optional]|draft --out d|promote> [--version v]";

function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (["--version", "--tag", "--os", "--bundles", "--in", "--out", "--resources", "--node", "--timeout"].includes(a)) { const v = argv[++i]; if (v === undefined || v.startsWith("--")) throw new Error(a + " needs a value"); o[a.slice(2)] = v; }
    else if (a === "--mac-optional") o.macOptional = true;
    else if (a.startsWith("--")) throw new Error("unknown option " + a);
    else o._.push(a);
  }
  return o;
}
const need = (o, k) => { if (!o[k]) throw new Error(o._[0] + " needs --" + k); return o[k]; };

/** Runs a command (argv, never a shell line); a failure stops the step unless okToFail. */
function run(ctx, argv, { okToFail = false, cwd = L.repoRoot } = {}) {
  const r = ctx.spawn(argv[0], argv.slice(1), { cwd, encoding: "utf8", timeout: 20 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(argv.slice(0, 3).join(" ") + ": " + r.error.message);
  if (r.status !== 0 && !okToFail) throw new Error(argv.slice(0, 3).join(" ") + " ...: exit " + r.status + " " + String(r.stderr || "").trim());
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

function refuseTestKey(conf) {
  if (L.usesTestKey(conf)) throw new Error("refused: tauri.conf.json still has the TEST update key (" + L.TEST_KEY_ID + "). Put the owner's real public key in first (desktop/RELEASING.md, 'Update key').");
}
const allUpdaters = (version) => L.signedArtefacts(CI_CONFIG, version);
// download only: the .dmg (downloadArtefacts) and Byx Setup (artefacts() marks it downloadOnly; the Windows job builds it, release.yml "build Byx Setup")
const allDownloads = (version) => [...L.allArtefacts(CI_CONFIG, version).filter((a) => a.downloadOnly),
  ...Object.entries(CI_CONFIG.hosts).flatMap(([name, h]) => L.downloadArtefacts(name, version, h.arch))];
/** Every file a release holds besides SHA256SUMS: the updater files, their .sig, and the download-only installers. */
const releaseNames = (version) => [...allUpdaters(version).flatMap((a) => [a.name, a.name + ".sig"]), ...allDownloads(version).map((a) => a.name)];

/** The macOS files among them: the one build a release may wait for (GitHub's macOS runners run short; Windows and Linux ones do not). */
const macNames = (version) => { const h = CI_CONFIG.hosts.macos; return [...L.artefacts("macos", version, h.arch).flatMap((a) => (a.downloadOnly ? [a.name] : [a.name, a.name + ".sig"])), ...L.downloadArtefacts("macos", version, h.arch).map((a) => a.name)]; };
const MAC_PENDING = "Mac files are still building";

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

/** Gathers the release files under inDir (any folders), checks them, and writes them with SHA256SUMS and latest.json into outDir. Nothing is written
 *  unless everything checks out. A SHA256SUMS already in inDir (a downloaded draft) must match the bytes.
 *  macOptional (the publish job only, never promote): when not one macOS file is there, the rest is checked and written with a SHA256SUMS of its own
 *  and no latest.json, which must carry every platform. Some macOS files but not all is still an error. */
function collect({ inDir, outDir, version, conf, macOptional = false }) {
  refuseTestKey(conf);
  if (!L.parseVersion(version)) throw new Error("not a semver version: " + version);
  const want = releaseNames(version), found = {};
  let published = null;
  for (const f of walk(inDir)) {
    const n = path.basename(f);
    if (n === "SHA256SUMS") { published = fs.readFileSync(f, "utf8"); continue; }
    if (!want.includes(n)) throw new Error("unexpected file " + n + " among the build files");
    if (found[n]) throw new Error(n + " is there twice");
    found[n] = f;
  }
  const missing = want.filter((n) => !found[n]), mac = macNames(version);
  const withoutMac = macOptional && missing.length > 0 && missing.length === mac.length && missing.every((n) => mac.includes(n));
  if (missing.length && !withoutMac) throw new Error("missing " + missing.join(", "));
  const have = want.filter((n) => found[n]);
  const bytes = Object.fromEntries(have.map((n) => [n, fs.readFileSync(found[n])]));
  const pub = conf.plugins.updater.pubkey, sigs = {};
  for (const a of allUpdaters(version).filter((x) => found[x.name])) {
    sigs[a.name] = bytes[a.name + ".sig"].toString("utf8");
    const r = L.verifyUpdateSignature(pub, bytes[a.name], sigs[a.name]);
    if (!r.ok) throw new Error(a.name + ".sig: " + r.why + " (the pubkey in tauri.conf.json is " + L.keyId(pub) + ")");
    if (r.version !== version) throw new Error(a.name + ".sig was signed for version " + r.version + ", not " + version + " (requireSignedVersion would refuse it)");
  }
  const sums = L.sha256sums(bytes);
  if (published !== null && published.replace(/\r/g, "") !== sums) throw new Error("SHA256SUMS does not match the release files: one of them changed after the build");
  let manifest = null;
  if (!withoutMac) {
    manifest = L.buildManifest({ cfg: CI_CONFIG, version, sigs, notes: L.changelogNotes(version) });      // the What's new line for this version, when there is one
    const problems = L.manifestProblems(manifest, { cfg: CI_CONFIG });
    if (problems.length) throw new Error("latest.json: " + problems.join("; "));
  }
  fs.mkdirSync(outDir, { recursive: true });
  for (const n of have) fs.writeFileSync(path.join(outDir, n), bytes[n]);
  fs.writeFileSync(path.join(outDir, "SHA256SUMS"), sums);
  if (manifest) fs.writeFileSync(path.join(outDir, "latest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return { manifest, sums, withoutMac };
}

/** gh release view: the answer, or null when there is no such release. Any other failure stops the step (never read as "none"). */
function viewRelease(ctx, tag, fields) {
  const r = run(ctx, ["gh", "release", "view", tag, "--repo", REPO, "--json", fields], { okToFail: true });
  if (r.status === 0) return JSON.parse(r.stdout || "{}");
  if (/release not found/i.test(r.stderr)) return null;
  throw new Error("could not read the " + tag + " release (exit " + r.status + "): " + r.stderr.trim());
}

const sumsNames = (sums) => String(sums).replace(/\r/g, "").split("\n").filter(Boolean).map((l) => l.slice(l.indexOf("  ") + 2));

function draft(ctx, { outDir, version, conf }) {
  refuseTestKey(conf);
  const tag = "v" + version, mac = macNames(version), at = (n) => path.join(outDir, n);
  // what collect wrote: everything, or everything but the macOS files (never a part of them)
  const withoutMac = !mac.some((n) => fs.existsSync(at(n)));
  const names = releaseNames(version).filter((n) => !withoutMac || !mac.includes(n)).concat("SHA256SUMS");
  for (const n of names) if (!fs.existsSync(at(n))) throw new Error("missing " + at(n) + " (run collect)");
  const sums = fs.readFileSync(at("SHA256SUMS"), "utf8");
  if (sumsNames(sums).sort().join("\n") !== names.slice(0, -1).sort().join("\n")) throw new Error("SHA256SUMS in " + outDir + " does not list the files beside it (run collect again)");
  const notes = "Byx Desktop " + version + ".\n\n" + (withoutMac ? MAC_PENDING + ": this draft has the Windows and Linux installers only. The macOS build got no machine from GitHub or failed. The Mac files are added here, and SHA256SUMS is written again, when that build succeeds (re-run the failed jobs of the release run). It cannot be promoted before then.\n\n" : "")
    + "Windows is unsigned: SmartScreen will warn (More info, then Run anyway). macOS is Apple Silicon only and ad-hoc signed. SHA256SUMS lists every file; the .sig files are the update signatures.";
  const existing = viewRelease(ctx, tag, "isDraft,assets");
  if (!existing) {
    run(ctx, ["gh", "release", "create", tag, "--repo", REPO, "--draft", "--verify-tag", "--title", "Byx Desktop " + version, "--notes", notes, ...names.map(at)]);
    if (withoutMac) ctx.log("draft release " + tag + " made WITHOUT the macOS files. " + MAC_PENDING + ": re-run the failed jobs of this run to add them. It cannot be promoted before then.");
    else ctx.log("draft release " + tag + " made. Nobody's app sees it: smoke-test it, then run the promote workflow with version " + version);
    return;
  }
  // A release is there. The one case that goes on: our own draft that still waits for its macOS files (its SHA256SUMS lists none).
  const refuse = () => new Error(tag + " already has a release on " + REPO + ": delete it by hand first if it is a failed draft");
  const assets = (existing.assets || []).map((a) => a.name), rest = releaseNames(version).filter((n) => !mac.includes(n));
  if (!existing.isDraft || rest.some((n) => !assets.includes(n))) throw refuse();
  if (!assets.includes("SHA256SUMS")) {
    // An earlier try replaced SHA256SUMS and broke between deleting the old one and uploading the new one. With every file of this build at hand the
    // draft is made whole from them; with no macOS files there is nothing to check the draft's files against.
    if (withoutMac) throw refuse();
    run(ctx, ["gh", "release", "upload", tag, ...releaseNames(version).map(at), "--repo", REPO, "--clobber"]);
    run(ctx, ["gh", "release", "edit", tag, "--repo", REPO, "--notes", notes]);
    run(ctx, ["gh", "release", "upload", tag, at("SHA256SUMS"), "--repo", REPO, "--clobber"]);
    ctx.log("the draft release " + tag + " had lost its SHA256SUMS: every file was uploaded again from this build and SHA256SUMS lists them all. Nobody's app sees it: smoke-test it, then run the promote workflow with version " + version);
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "byx-draft-"));
  try {
    run(ctx, ["gh", "release", "download", tag, "--repo", REPO, "--pattern", "SHA256SUMS", "--dir", tmp]);
    const theirs = fs.readFileSync(path.join(tmp, "SHA256SUMS"), "utf8").replace(/\r/g, "").split("\n").filter(Boolean);
    if (sumsNames(theirs.join("\n")).some((n) => mac.includes(n))) throw refuse();      // complete already
    if (withoutMac) { ctx.log("draft release " + tag + " is there and still has no macOS files. " + MAC_PENDING + ": re-run the failed jobs of this run once more."); return; }
    const ours = sums.split("\n");
    const changed = theirs.filter((l) => !ours.includes(l));
    if (changed.length) throw new Error("the " + tag + " draft's files are not the ones of this build (" + sumsNames(changed.join("\n")).join(", ") + "): delete the draft by hand and run the build again");
    // the Mac files, then the notes, and SHA256SUMS last: until it lists the Mac files the draft counts as waiting, so a step that broke half way is done again
    run(ctx, ["gh", "release", "upload", tag, ...mac.map(at), "--repo", REPO, "--clobber"]);
    run(ctx, ["gh", "release", "edit", tag, "--repo", REPO, "--notes", notes]);
    run(ctx, ["gh", "release", "upload", tag, at("SHA256SUMS"), "--repo", REPO, "--clobber"]);
    ctx.log("the macOS files were added to the draft release " + tag + " and SHA256SUMS lists every file now. Nobody's app sees it: smoke-test it, then run the promote workflow with version " + version);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function promote(ctx, { version, conf }) {
  refuseTestKey(conf);
  if (!L.parseVersion(version)) throw new Error("not a semver version: " + version);
  const tag = "v" + version;
  const release = viewRelease(ctx, tag, "isDraft,assets");
  if (!release) throw new Error("no release " + tag + " on " + REPO + ": push the tag and let the build make the draft first");
  const assets = (release.assets || []).map((a) => a.name), noMac = macNames(version).filter((n) => !assets.includes(n));
  if (noMac.length) throw new Error("promote refused: the " + tag + " release has no macOS files (" + noMac.join(", ") + "). " + MAC_PENDING + " or their build failed: re-run the failed jobs of the tag's release run, and promote once the draft has them");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "byx-promote-"));
  try {
    const inDir = path.join(tmp, "in"), outDir = path.join(tmp, "out"), served = path.join(tmp, "served");
    fs.mkdirSync(inDir);
    run(ctx, ["gh", "release", "download", tag, "--repo", REPO, "--dir", inDir]);
    if (!fs.existsSync(path.join(inDir, "SHA256SUMS"))) throw new Error("the " + tag + " release has no SHA256SUMS");
    const { manifest } = collect({ inDir, outDir, version, conf });
    const feed = viewRelease(ctx, L.UPDATES_TAG, "assets");
    let current;
    if (feed && (feed.assets || []).some((a) => a.name === "latest.json")) {
      run(ctx, ["gh", "release", "download", L.UPDATES_TAG, "--repo", REPO, "--pattern", "latest.json", "--dir", served]);
      current = JSON.parse(fs.readFileSync(path.join(served, "latest.json"), "utf8")).version;
      if (!L.parseVersion(current)) throw new Error("the latest.json served now has no version: fix the feed by hand first");
    }
    const problems = L.manifestProblems(manifest, { cfg: CI_CONFIG, current });
    if (problems.length) throw new Error("promote refused: " + problems.join("; "));
    // the release first, so the URLs in latest.json work the moment the feed names them
    run(ctx, ["gh", "release", "edit", tag, "--repo", REPO, "--draft=false"]);
    if (!feed) run(ctx, ["gh", "release", "create", L.UPDATES_TAG, "--repo", REPO, "--prerelease", "--title", "Byx Desktop update feed", "--notes", "Byx Desktop's updater reads latest.json here. It is replaced only by the promote step, after a smoke test."]);
    run(ctx, ["gh", "release", "upload", L.UPDATES_TAG, path.join(outDir, "latest.json"), "--repo", REPO, "--clobber"]);
    ctx.log("promoted " + version + (current ? " (was " + current + ")" : " (the first feed)"));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

const glob = (pattern) => new RegExp("^" + pattern.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
function one(bundles, dir, pattern) {
  const d = path.join(bundles, dir), hits = fs.existsSync(d) ? fs.readdirSync(d).filter((f) => glob(pattern).test(f)) : [];
  if (hits.length !== 1) throw new Error("expected one " + pattern + " in " + d + ", found " + hits.length);
  return path.join(d, hits[0]);
}

function stage(ctx, { osName, bundles, outDir, version }) {
  const h = CI_CONFIG.hosts[osName];
  if (!h) throw new Error("--os must be one of " + Object.keys(CI_CONFIG.hosts).join(", "));
  fs.mkdirSync(outDir, { recursive: true });
  for (const a of L.artefacts(osName, version, h.arch)) {
    // Byx Setup is no bundle: Cargo writes it to target/release (desktop/setup shares the app's target folder), beside bundle/
    if (a.downloadOnly) {
      const src = path.join(bundles, "..", "byx-setup.exe");
      if (!fs.existsSync(src)) throw new Error("no byx-setup.exe beside " + bundles + ": did the build Byx Setup step run?");
      fs.copyFileSync(src, path.join(outDir, a.name));
      continue;
    }
    // macOS: the bundler's own .app.tar.gz (createUpdaterArtifacts), already signed
    const src = one(bundles, a.dir, a.tarApp ? a.match + ".tar.gz" : a.match), out = path.join(outDir, a.name);
    if (a.repackXz) {
      // as release.js does (RELEASING.md, "Linux .deb with xz"): the repack changes the file, so the build's .sig is dropped and it is signed again
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "byx-repack-")), dir = path.join(tmp, "repack");
      try {
        run(ctx, ["dpkg-deb", "-R", src, dir]);
        run(ctx, ["dpkg-deb", "--root-owner-group", "-Zxz", "-z9", "--build", dir, path.resolve(out)]);
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
      run(ctx, [process.execPath, path.join(L.repoRoot, "desktop", "node_modules", "@tauri-apps", "cli", "tauri.js"), "signer", "sign", "--app-version", version, path.resolve(out)]);
    } else {
      fs.copyFileSync(src, out);
      if (!fs.existsSync(src + ".sig")) throw new Error("no " + path.basename(src) + ".sig: was createUpdaterArtifacts on and the signing key set?");
      fs.copyFileSync(src + ".sig", out + ".sig");
    }
  }
  for (const a of L.downloadArtefacts(osName, version, h.arch)) fs.copyFileSync(one(bundles, a.dir, a.match), path.join(outDir, a.name));
  for (const f of fs.readdirSync(outDir)) ctx.log("staged " + f + " " + fs.statSync(path.join(outDir, f)).size + " bytes");
}

/** Starts the engine inside a built app the way the shell does (desktop/src-tauri/src/engine.rs), with a throwaway home and data folder, and resolves
 *  once it prints BYX_READY; rejects when it exits first or says nothing in time. */
function smoke(ctx, { resources, node, timeout = 60000 }) {
  const engine = path.resolve(resources, "engine"), exe = node || path.resolve(resources, "node", process.platform === "win32" ? "node.exe" : "node");
  const cfgFile = path.join(engine, "desktop-engine.json");
  const cfg = fs.existsSync(cfgFile) ? JSON.parse(fs.readFileSync(cfgFile, "utf8")) : {};
  const args = [...(cfg.nodeArgs || []), ...(cfg.hook ? ["--require", path.join(engine, cfg.hook)] : []), "server.js"];
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "byx-smoke-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BYX_|NODE_|TAURI_)|^PORT$/i.test(k)));
  Object.assign(env, { HOME: home, USERPROFILE: home, BYX_PROFILE: "desktop", BYX_DATA: path.join(home, "data"), BYX_LAUNCH_SECRET: crypto.randomBytes(32).toString("hex"), PORT: "0" });
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawnAsync(exe, args, { cwd: engine, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", errText = "", verdict = null;
    const end = (error) => { if (verdict) return; verdict = { error }; clearTimeout(timer); child.stdin.end(); killer = setTimeout(() => child.kill("SIGKILL"), 5000); if (error) child.kill(); };
    let killer = null;
    const timer = setTimeout(() => end(new Error("no BYX_READY line within " + timeout / 1000 + " s\n" + errText)), timeout);
    child.stdin.on("error", () => {});
    child.stdout.on("data", (d) => { out = (out + d).slice(-4000); if (/^BYX_READY \d+\r?$/m.test(out)) end(null); });
    child.stderr.on("data", (d) => { errText = (errText + d).slice(-4000); });
    child.on("error", (e) => { end(e); done(); });
    child.on("close", (code) => { end(new Error("the engine exited (code " + code + ") before it was ready\n" + errText)); done(); });
    function done() {
      clearTimeout(killer);
      try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* temp folder */ }
      if (verdict.error) reject(verdict.error); else { ctx.log("the bundled engine was ready in " + (Date.now() - t0) + " ms"); resolve(); }
    }
  });
}

function checkVersion(tag) {
  const pkg = JSON.parse(fs.readFileSync(path.join(L.repoRoot, "package.json"), "utf8")).version;
  const cargo = (/^version = "([^"]+)"/m.exec(fs.readFileSync(path.join(L.repoRoot, "desktop", "src-tauri", "Cargo.toml"), "utf8")) || [])[1];
  if (tag !== "v" + pkg || cargo !== pkg) throw new Error("the tag " + tag + " must be v + the one version: package.json " + pkg + ", Cargo.toml " + cargo);
}

/** The command line, with what it touches passed in for tests. Returns the exit code (a promise for smoke). */
function main(argv, { spawn = spawnSync, log = console.log, err = console.error, conf = undefined } = {}) {
  const fail = (e) => { err("release ci: " + /** @type {Error} */ (e).message); return 1; };
  try {
    const o = parseArgs(argv), step = o._[0], ctx = { spawn, log };
    const version = o.version || JSON.parse(fs.readFileSync(path.join(L.repoRoot, "package.json"), "utf8")).version;
    const c = () => conf || L.readTauriConf();
    if (step === "version") checkVersion(need(o, "tag"));
    else if (step === "stage") stage(ctx, { osName: need(o, "os"), bundles: need(o, "bundles"), outDir: need(o, "out"), version });
    else if (step === "smoke") return smoke(ctx, { resources: need(o, "resources"), node: o.node, timeout: +o.timeout || 60000 }).then(() => 0, fail);
    else if (step === "collect") { const r = collect({ inDir: need(o, "in"), outDir: need(o, "out"), version, conf: c(), macOptional: !!o.macOptional }); log(r.sums.trimEnd()); if (r.withoutMac) log("no macOS files among the build files: " + MAC_PENDING + ", so the draft is made from Windows and Linux alone"); }
    else if (step === "draft") draft(ctx, { outDir: need(o, "out"), version, conf: c() });
    else if (step === "promote") promote(ctx, { version: need(o, "version"), conf: c() });      // never guessed: the person names it
    else { err(USAGE); return 2; }
    return 0;
  } catch (e) { return fail(e); }
}

module.exports = { main, collect, CI_CONFIG, MAC_PENDING };
if (require.main === module) Promise.resolve(main(process.argv.slice(2))).then((code) => { process.exitCode = code; });
