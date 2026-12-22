// The hosted release (.github/workflows/release.yml, scripts/release/ci.js, desktop/RELEASING.md): what a draft release holds, the checks before it is
// made and before it is promoted, and the engine smoke start. Signatures are made with a throwaway key per run; gh and the Tauri CLI are recorded fakes.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto"), fs = require("fs"), os = require("os"), path = require("path");
const L = require("../scripts/release/lib");
const CI = require("../scripts/release/ci");
const { keypair } = require("./helpers/minisign");

const V = "2.0.0";
const SETUP = "byx-desktop_2.0.0_x64-setup.exe", DEB = "byx-desktop_2.0.0_amd64.deb", RPM = "byx-desktop-2.0.0-1.x86_64.rpm";
const APP = "byx-desktop_2.0.0_aarch64.app.tar.gz", DMG = "byx-desktop_2.0.0_aarch64.dmg";
const UPDATERS = [SETUP, DEB, RPM, APP];
const BYX_SETUP = "Byx-Setup.exe";      // Byx Setup: a download only, like the .dmg (no .sig, no latest.json key)
// the committed TEST pubkey (public): kept here so this test still holds after the owner's real key replaces it in tauri.conf.json
const TEST_PUB = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDVEQzNBMjA1OUI2RTdFMjEKUldRaGZtNmJCYUxEWGJyWVNkM3pUQWlKTVZvdGxVdmlvMGt5VFJnbzRBWWptL3c4Nkw4alZzV08K";
const confWith = (pubkey) => ({ plugins: { updater: { pubkey } } });
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

function tmp(t) { const d = fs.mkdtempSync(path.join(os.tmpdir(), "byx-relci-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; }
/** What the build jobs upload, as the publish job downloads it: one folder per job. */
function built(t) {
  const d = tmp(t), k = keypair(), data = {};
  const jobs = { "build-windows": [SETUP, BYX_SETUP], "build-linux": [DEB, RPM], "build-macos": [APP, DMG] };
  for (const [job, names] of Object.entries(jobs)) {
    fs.mkdirSync(path.join(d, "in", job), { recursive: true });
    for (const n of names) {
      data[n] = crypto.randomBytes(700);
      fs.writeFileSync(path.join(d, "in", job, n), data[n]);
      if (n !== DMG && n !== BYX_SETUP) fs.writeFileSync(path.join(d, "in", job, n + ".sig"), k.sign(data[n], V));
    }
  }
  return { d, k, data, inDir: path.join(d, "in"), out: path.join(d, "out"), conf: confWith(k.pub) };
}
const cli = (argv, opts = {}) => {
  const logs = [], errs = [];
  const done = (code) => ({ code, log: logs.join("\n"), err: errs.join("\n") });
  return Promise.resolve(CI.main(argv, { log: (l) => logs.push(l), err: (l) => errs.push(l), ...opts })).then(done);
};

test("the macOS arm64 updater file is the .app.tar.gz; the .dmg is a download only and never in latest.json", () => {
  const a = L.artefacts("macos", V, "aarch64");
  assert.deepEqual(a.map((x) => [x.name, x.keys]), [[APP, ["darwin-aarch64-app", "darwin-aarch64"]]]);
  assert.deepEqual(L.downloadArtefacts("macos", V, "aarch64").map((x) => x.name), [DMG]);
  assert.deepEqual([...L.downloadArtefacts("windows", V), ...L.downloadArtefacts("linux", V)], []);
  const sigs = Object.fromEntries([...UPDATERS, DMG].map((n) => [n, "c2ln"]));
  const m = L.buildManifest({ cfg: CI.CI_CONFIG, version: V, sigs });
  assert.deepEqual(Object.keys(m.platforms).sort(), ["darwin-aarch64", "darwin-aarch64-app", "linux-x86_64-deb", "linux-x86_64-rpm", "windows-x86_64", "windows-x86_64-nsis"]);
  assert.ok(!JSON.stringify(m).includes(".dmg"));
  assert.equal(m.platforms["darwin-aarch64"].url, "https://github.com/svumo/Byx/releases/download/v2.0.0/" + APP);
});

test("sha256sums: one 'hash  name' line per file, sorted by name", () => {
  const f = { "b.deb": Buffer.from("bee"), "a.exe": Buffer.from("ay") };
  assert.equal(L.sha256sums(f), sha(f["a.exe"]) + "  a.exe\n" + sha(f["b.deb"]) + "  b.deb\n");
});

test("collect: checks every signature, then writes the installers, SHA256SUMS matching their bytes, and latest.json", async (t) => {
  const b = built(t);
  const r = await cli(["collect", "--in", b.inDir, "--out", b.out, "--version", V], { conf: b.conf });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(fs.readdirSync(b.out).sort(), [...UPDATERS, ...UPDATERS.map((n) => n + ".sig"), DMG, BYX_SETUP, "SHA256SUMS", "latest.json"].sort());
  const sums = fs.readFileSync(path.join(b.out, "SHA256SUMS"), "utf8");
  for (const n of [...UPDATERS, DMG, BYX_SETUP]) assert.ok(sums.includes(sha(b.data[n]) + "  " + n + "\n"), n);
  const m = JSON.parse(fs.readFileSync(path.join(b.out, "latest.json"), "utf8"));
  assert.equal(m.version, V);
  assert.equal(m.notes, L.changelogNotes(V), "the What's new line of this version (2.0.0 has one), not the old link text");
  assert.ok(m.notes && !m.notes.includes("https://"));
  assert.deepEqual(L.manifestProblems(m, { cfg: CI.CI_CONFIG, current: "1.5.0" }), []);
});

test("collect refuses the TEST update key (5DC3A2059B6E7E21) and writes nothing", async (t) => {
  const b = built(t);
  assert.equal(L.keyId(TEST_PUB), "5DC3A2059B6E7E21");
  const r = await cli(["collect", "--in", b.inDir, "--out", b.out, "--version", V], { conf: confWith(TEST_PUB) });
  assert.equal(r.code, 1);
  assert.match(r.err, /TEST update key \(5DC3A2059B6E7E21\)/);
  assert.ok(!fs.existsSync(b.out));
});

test("collect rejects a tampered .sig, a signature for another version, a missing file and a stray one", async (t) => {
  const cases = [
    [(b) => { const f = path.join(b.inDir, "build-linux", DEB + ".sig"), l = Buffer.from(fs.readFileSync(f, "utf8"), "base64").toString().split("\n"), s = Buffer.from(l[1], "base64"); s[20] ^= 1; l[1] = s.toString("base64"); fs.writeFileSync(f, Buffer.from(l.join("\n")).toString("base64")); }, /amd64\.deb\.sig: the signature does not match/],
    [(b) => fs.writeFileSync(path.join(b.inDir, "build-windows", SETUP + ".sig"), b.k.sign(b.data[SETUP], "1.9.0")), /signed for version 1\.9\.0/],
    [(b) => fs.writeFileSync(path.join(b.inDir, "build-windows", SETUP + ".sig"), keypair().sign(b.data[SETUP], V)), /another key/],
    [(b) => fs.rmSync(path.join(b.inDir, "build-macos", DMG)), /missing .*aarch64\.dmg/],
    [(b) => fs.writeFileSync(path.join(b.inDir, "build-macos", "extra.bin"), "x"), /unexpected file extra\.bin/],
  ];
  for (const [spoil, why] of cases) {
    const b = built(t); spoil(b);
    const r = await cli(["collect", "--in", b.inDir, "--out", b.out, "--version", V], { conf: b.conf });
    assert.equal(r.code, 1, String(why));
    assert.match(r.err, why);
    assert.ok(!fs.existsSync(path.join(b.out, "latest.json")));
  }
});

/** A fake gh over a draft release made by collect. feed: the version served now, null for no desktop-updates release, "broken" when gh cannot read it. */
async function ghRig(t, { feed = "1.5.0", release = true } = {}) {
  const b = built(t);
  assert.equal((await cli(["collect", "--in", b.inDir, "--out", b.out, "--version", V], { conf: b.conf })).code, 0);
  const calls = []; let uploaded = null;
  const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" }), no = (stderr) => ({ status: 1, stdout: "", stderr });
  const spawn = (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    const [, verb, tag] = args, dir = args[args.indexOf("--dir") + 1];
    if (verb === "view" && tag === "v2.0.0") return release ? ok(JSON.stringify({ isDraft: true, assets: fs.readdirSync(b.out).filter((n) => n !== "latest.json").map((name) => ({ name })) })) : no("release not found");
    if (verb === "view") return feed === "broken" ? no("HTTP 502") : feed === null ? no("release not found") : ok(JSON.stringify({ assets: [{ name: "latest.json" }] }));
    if (verb === "download" && tag === "v2.0.0") { for (const n of fs.readdirSync(b.out)) if (n !== "latest.json") fs.copyFileSync(path.join(b.out, n), path.join(dir, n)); return ok(); }
    if (verb === "download") { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "latest.json"), uploaded || JSON.stringify({ version: feed })); return ok(); }
    if (verb === "upload") uploaded = fs.readFileSync(args[3], "utf8");
    return ok();
  };
  return { b, calls, spawn, uploaded: () => uploaded };
}

test("draft: makes a DRAFT release with every installer, signature and SHA256SUMS (no latest.json), and never over an existing one", async (t) => {
  const r = await ghRig(t, { release: false });
  assert.equal((await cli(["draft", "--out", r.b.out, "--version", V], { conf: r.b.conf, spawn: r.spawn })).code, 0);
  const create = r.calls.find((c) => c.startsWith("gh release create v2.0.0 --repo svumo/Byx --draft --verify-tag"));
  assert.ok(create, r.calls.join("\n"));
  for (const n of [...UPDATERS, DMG, SETUP + ".sig", APP + ".sig", "SHA256SUMS"]) assert.ok(create.includes(path.join(r.b.out, n)), n);
  assert.ok(!create.includes("latest.json"));
  const again = await ghRig(t);
  const x = await cli(["draft", "--out", again.b.out, "--version", V], { conf: again.b.conf, spawn: again.spawn });
  assert.equal(x.code, 1);
  assert.match(x.err, /already has a release/);
  assert.ok(!again.calls.some((c) => c.includes("release create")));
});

for (const feed of ["1.5.0", null]) test("promote publishes the draft, then uploads latest.json to desktop-updates" + (feed ? "" : " (made on the first promote)"), async (t) => {
  const r = await ghRig(t, { feed });
  const x = await cli(["promote", "--version", V], { conf: r.b.conf, spawn: r.spawn });
  assert.equal(x.code, 0, x.err);
  const at = (s) => r.calls.findIndex((c) => c.startsWith(s));
  assert.ok(at("gh release edit v2.0.0 --repo svumo/Byx --draft=false") >= 0);
  assert.ok(at("gh release upload desktop-updates") > at("gh release edit v2.0.0"), "the release is public before the feed points at it");
  assert.equal(at("gh release create desktop-updates") >= 0, feed === null);
  assert.equal(JSON.parse(r.uploaded()).version, V);
});

test("promote refuses a version that is not newer, an unreadable feed, a release missing a platform or changed since SHA256SUMS", async (t) => {
  const cases = [
    [{ feed: "2.0.0" }, null, /not newer than the one served now \(2\.0\.0\)/],
    [{ feed: "2.1.0" }, null, /not newer/],
    [{ feed: "broken" }, null, /could not read the desktop-updates release/],
    [{}, (b) => { fs.rmSync(path.join(b.out, RPM)); fs.rmSync(path.join(b.out, RPM + ".sig")); }, /missing .*rpm/],
    [{}, (b) => fs.appendFileSync(path.join(b.out, DMG), "x"), /SHA256SUMS does not match/],
  ];
  for (const [opts, spoil, why] of cases) {
    const r = await ghRig(t, opts); if (spoil) spoil(r.b);
    const x = await cli(["promote", "--version", V], { conf: r.b.conf, spawn: r.spawn });
    assert.equal(x.code, 1, String(why));
    assert.match(x.err, why);
    assert.ok(!r.calls.some((c) => / release (edit|upload|create) /.test(c)), "nothing was published: " + r.calls.join("; "));
  }
});

// ---- the draft without macOS (GitHub's macOS runners drop jobs): made from Windows and Linux, completed by a re-run, never promoted before that
const MAC_FILES = [APP, APP + ".sig", DMG], REST = [SETUP, SETUP + ".sig", DEB, DEB + ".sig", RPM, RPM + ".sig", BYX_SETUP];
/** A fake GitHub that keeps one release: create, view, upload --clobber, download [--pattern], edit. */
function fakeRelease() {
  const calls = [], state = { exists: false, isDraft: false, notes: null, assets: {} };
  const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" }), no = (stderr) => ({ status: 1, stdout: "", stderr });
  const opt = (args, k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const filesOf = (args) => args.filter((a) => path.isAbsolute(a) && fs.existsSync(a) && fs.statSync(a).isFile());
  const spawn = (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    const [, verb, tag] = args;
    if (tag !== "v2.0.0") return verb === "view" ? ok(JSON.stringify({ assets: [{ name: "latest.json" }] })) : verb === "download" ? (fs.mkdirSync(opt(args, "--dir"), { recursive: true }), fs.writeFileSync(path.join(opt(args, "--dir"), "latest.json"), '{"version":"1.5.0"}'), ok()) : ok();
    if (verb === "view") return state.exists ? ok(JSON.stringify({ isDraft: state.isDraft, assets: Object.keys(state.assets).map((name) => ({ name })) })) : no("release not found");
    if (verb === "create") { Object.assign(state, { exists: true, isDraft: args.includes("--draft"), notes: opt(args, "--notes") }); for (const f of filesOf(args)) state.assets[path.basename(f)] = fs.readFileSync(f); return ok(); }
    if (verb === "upload") { for (const f of filesOf(args)) { if (state.assets[path.basename(f)] && !args.includes("--clobber")) return no("asset exists"); state.assets[path.basename(f)] = fs.readFileSync(f); } return ok(); }
    if (verb === "download") { const p = opt(args, "--pattern"), dir = opt(args, "--dir"); fs.mkdirSync(dir, { recursive: true }); for (const [n, bytes] of Object.entries(state.assets)) if (!p || p === n) fs.writeFileSync(path.join(dir, n), bytes); return ok(); }
    if (verb === "edit") { if (args.includes("--notes")) state.notes = opt(args, "--notes"); if (args.includes("--draft=false")) state.isDraft = false; return ok(); }
    return ok();
  };
  return { calls, state, spawn };
}
const withoutMacJob = (b) => fs.rmSync(path.join(b.inDir, "build-macos"), { recursive: true });

test("collect --mac-optional: with no macOS file at all it writes Windows and Linux with their SHA256SUMS and no latest.json; anything else missing still stops it", async (t) => {
  const b = built(t); const macDir = path.join(b.d, "mac-later"); fs.cpSync(path.join(b.inDir, "build-macos"), macDir, { recursive: true }); withoutMacJob(b);
  const strict = await cli(["collect", "--in", b.inDir, "--out", b.out, "--version", V], { conf: b.conf });
  assert.equal(strict.code, 1, "without the option a missing macOS build stops collect, as before (promote relies on it)");
  assert.match(strict.err, /missing .*aarch64/);
  assert.ok(!fs.existsSync(b.out));
  const r = await cli(["collect", "--in", b.inDir, "--out", b.out, "--version", V, "--mac-optional"], { conf: b.conf });
  assert.equal(r.code, 0, r.err);
  assert.match(r.log, /Mac files are still building/);
  assert.deepEqual(fs.readdirSync(b.out).sort(), [...REST, "SHA256SUMS"].sort());
  assert.equal(fs.readFileSync(path.join(b.out, "SHA256SUMS"), "utf8"), L.sha256sums(Object.fromEntries([SETUP, SETUP + ".sig", DEB, DEB + ".sig", RPM, RPM + ".sig", BYX_SETUP].map((n) => [n, fs.readFileSync(path.join(b.out, n))]))));
  // a part of the macOS files, or a Windows or Linux file missing, is an error with the option too
  for (const [spoil, why] of [
    [(x) => fs.rmSync(path.join(x.inDir, "build-macos", DMG)), /missing .*aarch64\.dmg/],
    [(x) => { withoutMacJob(x); fs.rmSync(path.join(x.inDir, "build-linux", RPM)); }, /missing .*rpm/],
    [(x) => { withoutMacJob(x); fs.rmSync(path.join(x.inDir, "build-windows"), { recursive: true }); }, /missing .*setup\.exe/],
    [(x) => fs.rmSync(x.inDir, { recursive: true }), /missing /],
  ]) {
    const x = built(t); spoil(x);
    const y = await cli(["collect", "--in", x.inDir, "--out", x.out, "--version", V, "--mac-optional"], { conf: x.conf });
    assert.equal(y.code, 1, String(why)); assert.match(y.err, why); assert.ok(!fs.existsSync(x.out));
  }
});

test("collect --mac-optional with all three builds writes what collect writes without it", async (t) => {
  const b = built(t), plain = path.join(b.d, "plain");
  assert.equal((await cli(["collect", "--in", b.inDir, "--out", plain, "--version", V], { conf: b.conf })).code, 0);
  const r = await cli(["collect", "--in", b.inDir, "--out", b.out, "--version", V, "--mac-optional"], { conf: b.conf });
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.log, /still building/);
  assert.deepEqual(fs.readdirSync(b.out).sort(), fs.readdirSync(plain).sort());
  for (const n of fs.readdirSync(plain)) {
    if (n !== "latest.json") { assert.ok(fs.readFileSync(path.join(b.out, n)).equals(fs.readFileSync(path.join(plain, n))), n); continue; }
    const [m1, m2] = [plain, b.out].map((d) => ({ ...JSON.parse(fs.readFileSync(path.join(d, n), "utf8")), pub_date: "" }));
    assert.deepEqual(m2, m1);
  }
});

test("draft without macOS: made from Windows and Linux, says so in its notes, and cannot be promoted", async (t) => {
  const b = built(t), gh = fakeRelease(); withoutMacJob(b);
  assert.equal((await cli(["collect", "--in", b.inDir, "--out", b.out, "--version", V, "--mac-optional"], { conf: b.conf })).code, 0);
  const d = await cli(["draft", "--out", b.out, "--version", V], { conf: b.conf, spawn: gh.spawn });
  assert.equal(d.code, 0, d.err);
  assert.match(d.log, /WITHOUT the macOS files/);
  assert.ok(gh.calls.some((c) => c.startsWith("gh release create v2.0.0 --repo svumo/Byx --draft --verify-tag")));
  assert.deepEqual(Object.keys(gh.state.assets).sort(), [...REST, "SHA256SUMS"].sort());
  assert.equal(gh.state.isDraft, true);
  assert.match(gh.state.notes, /^Byx Desktop 2\.0\.0\.\n\nMac files are still building: /);
  assert.equal(CI.MAC_PENDING, "Mac files are still building");
  // the same step again with macOS still missing: fine, and nothing changes
  const n = gh.calls.length, again = await cli(["draft", "--out", b.out, "--version", V], { conf: b.conf, spawn: gh.spawn });
  assert.equal(again.code, 0, again.err);
  assert.match(again.log, /still has no macOS files/);
  assert.ok(!gh.calls.slice(n).some((c) => / release (create|upload|edit) /.test(c)));
  // promote refuses it by name, before anything is downloaded or published
  const m = gh.calls.length, p = await cli(["promote", "--version", V], { conf: b.conf, spawn: gh.spawn });
  assert.equal(p.code, 1);
  assert.match(p.err, /promote refused: the v2\.0\.0 release has no macOS files \(.*aarch64\.app\.tar\.gz.*aarch64\.dmg\)/);
  assert.ok(!gh.calls.slice(m).some((c) => / release (edit|upload|create|download) /.test(c)), gh.calls.slice(m).join("; "));
  assert.equal(gh.state.isDraft, true);
});

test("draft: a re-run with the macOS build adds its files to the same draft and writes SHA256SUMS again; the result is the first-time draft, and it promotes", async (t) => {
  const b = built(t), gh = fakeRelease(), first = fakeRelease(), later = path.join(b.d, "mac-later"), out1 = path.join(b.d, "out1"), full = path.join(b.d, "full");
  // what a run with all three builds makes the first time
  assert.equal((await cli(["collect", "--in", b.inDir, "--out", full, "--version", V, "--mac-optional"], { conf: b.conf })).code, 0);
  assert.equal((await cli(["draft", "--out", full, "--version", V], { conf: b.conf, spawn: first.spawn })).code, 0);
  assert.doesNotMatch(first.state.notes, /still building/);
  assert.equal(first.state.notes, "Byx Desktop 2.0.0.\n\nWindows is unsigned: SmartScreen will warn (More info, then Run anyway). macOS is Apple Silicon only and ad-hoc signed. SHA256SUMS lists every file; the .sig files are the update signatures.", "the notes of a complete draft are unchanged");
  assert.deepEqual(Object.keys(first.state.assets).sort(), [...REST, ...MAC_FILES, "SHA256SUMS"].sort());
  // attempt 1: no macOS build
  fs.renameSync(path.join(b.inDir, "build-macos"), later);
  assert.equal((await cli(["collect", "--in", b.inDir, "--out", out1, "--version", V, "--mac-optional"], { conf: b.conf })).code, 0);
  assert.equal((await cli(["draft", "--out", out1, "--version", V], { conf: b.conf, spawn: gh.spawn })).code, 0);
  // attempt 2 (re-run failed jobs): the macOS build is there, the Windows and Linux ones are the same files
  fs.renameSync(later, path.join(b.inDir, "build-macos"));
  assert.equal((await cli(["collect", "--in", b.inDir, "--out", b.out, "--version", V, "--mac-optional"], { conf: b.conf })).code, 0);
  const n = gh.calls.length, d = await cli(["draft", "--out", b.out, "--version", V], { conf: b.conf, spawn: gh.spawn });
  assert.equal(d.code, 0, d.err);
  assert.match(d.log, /macOS files were added to the draft release v2\.0\.0/);
  const made = gh.calls.slice(n);
  assert.ok(!made.some((c) => c.includes("release create")), "the same draft, not a new release");
  const up = made.filter((c) => c.startsWith("gh release upload v2.0.0"));
  assert.equal(up.length, 2);
  for (const f of MAC_FILES) assert.ok(up[0].includes(path.join(b.out, f)), f);
  assert.ok(up[1].includes(path.join(b.out, "SHA256SUMS")) && up.every((c) => c.endsWith("--clobber")), "SHA256SUMS replaced, last");
  assert.equal(gh.state.isDraft, true);
  assert.equal(gh.state.notes, first.state.notes);
  assert.deepEqual(Object.keys(gh.state.assets).sort(), Object.keys(first.state.assets).sort());
  for (const k of Object.keys(first.state.assets)) assert.ok(gh.state.assets[k].equals(first.state.assets[k]), k + " is byte for byte the first-time file");
  // complete now: the step run once more refuses, as for any existing release
  const once = await cli(["draft", "--out", b.out, "--version", V], { conf: b.conf, spawn: gh.spawn });
  assert.equal(once.code, 1); assert.match(once.err, /already has a release/);
  // and it promotes
  const p = await cli(["promote", "--version", V], { conf: b.conf, spawn: gh.spawn });
  assert.equal(p.code, 0, p.err);
  assert.equal(gh.state.isDraft, false);
});

test("draft: macOS files are not added over other Windows or Linux files, to a published release, or to a release that is not this draft", async (t) => {
  // another build's Windows installer in the draft
  const b = built(t), gh = fakeRelease(), later = path.join(b.d, "mac-later"), out1 = path.join(b.d, "out1");
  fs.renameSync(path.join(b.inDir, "build-macos"), later);
  assert.equal((await cli(["collect", "--in", b.inDir, "--out", out1, "--version", V, "--mac-optional"], { conf: b.conf })).code, 0);
  assert.equal((await cli(["draft", "--out", out1, "--version", V], { conf: b.conf, spawn: gh.spawn })).code, 0);
  fs.renameSync(later, path.join(b.inDir, "build-macos"));
  const other = crypto.randomBytes(700); fs.writeFileSync(path.join(b.inDir, "build-windows", SETUP), other); fs.writeFileSync(path.join(b.inDir, "build-windows", SETUP + ".sig"), b.k.sign(other, V));
  assert.equal((await cli(["collect", "--in", b.inDir, "--out", b.out, "--version", V, "--mac-optional"], { conf: b.conf })).code, 0);
  const n = gh.calls.length, x = await cli(["draft", "--out", b.out, "--version", V], { conf: b.conf, spawn: gh.spawn });
  assert.equal(x.code, 1);
  assert.match(x.err, /draft's files are not the ones of this build \(.*x64-setup\.exe/);
  assert.ok(!gh.calls.slice(n).some((c) => / release (create|upload|edit) /.test(c)));
  // published, or a draft that lacks a Windows or Linux file: refused as any existing release
  for (const spoil of [(s) => { s.isDraft = false; }, (s) => { delete s.assets[RPM]; }]) {
    const c = built(t), g = fakeRelease(), mac = path.join(c.d, "mac-later"), o1 = path.join(c.d, "out1");
    fs.renameSync(path.join(c.inDir, "build-macos"), mac);
    assert.equal((await cli(["collect", "--in", c.inDir, "--out", o1, "--version", V, "--mac-optional"], { conf: c.conf })).code, 0);
    assert.equal((await cli(["draft", "--out", o1, "--version", V], { conf: c.conf, spawn: g.spawn })).code, 0);
    spoil(g.state);
    fs.renameSync(mac, path.join(c.inDir, "build-macos"));
    assert.equal((await cli(["collect", "--in", c.inDir, "--out", c.out, "--version", V, "--mac-optional"], { conf: c.conf })).code, 0);
    const k = g.calls.length, y = await cli(["draft", "--out", c.out, "--version", V], { conf: c.conf, spawn: g.spawn });
    assert.equal(y.code, 1); assert.match(y.err, /already has a release/);
    assert.ok(!g.calls.slice(k).some((q) => / release (create|upload|edit) /.test(q)));
  }
});

test("stage: a build job's bundles go out under the release names; a repacked .deb is signed again for the version", async (t) => {
  const d = tmp(t), bundle = path.join(d, "bundle"), calls = [];
  const put = (f, text = f) => { fs.mkdirSync(path.dirname(path.join(bundle, f)), { recursive: true }); fs.writeFileSync(path.join(bundle, f), text); };
  put("macos/Byx Desktop.app.tar.gz"); put("macos/Byx Desktop.app.tar.gz.sig", "macsig"); put("dmg/Byx Desktop_2.0.0_aarch64.dmg");
  put("deb/Byx Desktop_2.0.0_amd64.deb", "gzip"); put("deb/Byx Desktop_2.0.0_amd64.deb.sig", "stale"); put("rpm/Byx Desktop-2.0.0-1.x86_64.rpm"); put("rpm/Byx Desktop-2.0.0-1.x86_64.rpm.sig", "rpmsig");
  const spawn = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "dpkg-deb" && args.includes("--build")) fs.writeFileSync(args.at(-1), "xz");
    if (args.includes("sign")) fs.writeFileSync(args.at(-1) + ".sig", "fresh");
    return { status: 0, stdout: "", stderr: "" };
  };
  const mac = path.join(d, "mac"), lin = path.join(d, "lin");
  assert.equal((await cli(["stage", "--os", "macos", "--bundles", bundle, "--out", mac, "--version", V], { spawn })).code, 0);
  assert.deepEqual(fs.readdirSync(mac).sort(), [APP, APP + ".sig", DMG].sort());
  const x = await cli(["stage", "--os", "linux", "--bundles", bundle, "--out", lin, "--version", V], { spawn });
  assert.equal(x.code, 0, x.err);
  assert.equal(fs.readFileSync(path.join(lin, DEB), "utf8"), "xz");
  assert.equal(fs.readFileSync(path.join(lin, DEB + ".sig"), "utf8"), "fresh");
  assert.equal(fs.readFileSync(path.join(lin, RPM + ".sig"), "utf8"), "rpmsig");
  assert.ok(calls.some((c) => c.includes("-Zxz")) && calls.some((c) => c.join(" ").includes("signer sign --app-version 2.0.0")));
  const none = await cli(["stage", "--os", "windows", "--bundles", bundle, "--out", path.join(d, "win"), "--version", V], { spawn });
  assert.equal(none.code, 1);
  assert.match(none.err, /expected one .*setup\.exe/);
});

test("version: the tag is the one version in package.json and Cargo.toml", async () => {
  const v = require("../package.json").version;
  assert.equal((await cli(["version", "--tag", "v" + v])).code, 0);
  const x = await cli(["version", "--tag", "v0.0.1"]);
  assert.equal(x.code, 1);
  assert.match(x.err, /v0\.0\.1/);
});

test("smoke: passes on the bundled engine's BYX_READY line, fails when it exits or stays silent", async (t) => {
  for (const [server, code, why] of [
    ["if (process.env.BYX_PROFILE !== 'desktop' || !/^[0-9a-f]{64}$/.test(process.env.BYX_LAUNCH_SECRET) || process.env.PORT !== '0') process.exit(3); console.log('BYX_READY 4242'); process.stdin.on('end', () => process.exit(0)).resume();", 0, /ready/],
    ["console.error('boom'); process.exit(2);", 1, /exited .*boom/s],
    ["setInterval(() => {}, 1000);", 1, /no BYX_READY line within/],
  ]) {
    const d = tmp(t); fs.mkdirSync(path.join(d, "engine")); fs.writeFileSync(path.join(d, "engine", "server.js"), server);
    const x = await cli(["smoke", "--resources", d, "--node", process.execPath, "--timeout", "3000"]);
    assert.equal(x.code, code, x.err);
    assert.match(code ? x.err : x.log, why);
  }
});

test("release.yml: only the publish and promote jobs may write; promote runs only by hand", () => {
  const yml = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "release.yml"), "utf8").replace(/\r/g, "");
  assert.match(yml, /^permissions:\n  contents: read$/m);
  const jobs = Object.fromEntries(yml.slice(yml.indexOf("\njobs:\n") + 7).split(/^(?=  [a-z][\w-]*:$)/m).filter(Boolean).map((j) => [j.trim().split(":")[0], j]));
  assert.deepEqual(Object.keys(jobs), ["build", "publish", "promote"]);
  assert.deepEqual(Object.keys(jobs).filter((k) => /contents: write/.test(jobs[k])), ["publish", "promote"]);
  // the draft does not wait for macOS: publish also runs after a failed or dropped build (never after a cancelled run), and only it may leave macOS out
  assert.match(jobs.publish, /\n    if: \$\{\{ !cancelled\(\) && github\.event_name == 'push' \}\}\n    needs: build\n/);
  assert.match(jobs.publish, /ci\.js collect [^\n]*--mac-optional/);
  assert.doesNotMatch(jobs.promote, /mac-optional/);
  assert.match(jobs.build, /fail-fast: false/);
  assert.match(jobs.promote, /if: github\.event_name == 'workflow_dispatch'/);
  for (const k of ["build", "publish"]) assert.match(jobs[k], /if: github\.event_name == 'push'|needs: build/);
  assert.doesNotMatch(yml, /echo[^\n]*(secrets\.|TAURI_SIGNING)/, "no secret is echoed");
});

test("stage windows: the NSIS installer and its .sig, and Byx Setup from target/release with no .sig; no Setup built is an error", async (t) => {
  const d = tmp(t), bundle = path.join(d, "target", "release", "bundle");
  fs.mkdirSync(path.join(bundle, "nsis"), { recursive: true });
  fs.writeFileSync(path.join(bundle, "nsis", "Byx Desktop_2.0.0_x64-setup.exe"), "nsis"); fs.writeFileSync(path.join(bundle, "nsis", "Byx Desktop_2.0.0_x64-setup.exe.sig"), "sig");
  const noSetup = await cli(["stage", "--os", "windows", "--bundles", bundle, "--out", path.join(d, "w0"), "--version", V]);
  assert.notEqual(noSetup.code, 0); assert.match(noSetup.err, /byx-setup.exe/);
  fs.writeFileSync(path.join(d, "target", "release", "byx-setup.exe"), "setup");
  const w = path.join(d, "w1"), r = await cli(["stage", "--os", "windows", "--bundles", bundle, "--out", w, "--version", V]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(fs.readdirSync(w).sort(), [BYX_SETUP, SETUP, SETUP + ".sig"].sort());
  assert.equal(fs.readFileSync(path.join(w, BYX_SETUP), "utf8"), "setup");
});

test("draft: a draft that lost its SHA256SUMS half way through a re-run is made whole from a full build, and still refused without the macOS files", async (t) => {
  const c = built(t), g = fakeRelease(), mac = path.join(c.d, "mac-later"), o1 = path.join(c.d, "out1");
  fs.renameSync(path.join(c.inDir, "build-macos"), mac);
  assert.equal((await cli(["collect", "--in", c.inDir, "--out", o1, "--version", V, "--mac-optional"], { conf: c.conf })).code, 0);
  assert.equal((await cli(["draft", "--out", o1, "--version", V], { conf: c.conf, spawn: g.spawn })).code, 0);
  delete g.state.assets.SHA256SUMS;
  const k = g.calls.length, no = await cli(["draft", "--out", o1, "--version", V], { conf: c.conf, spawn: g.spawn });
  assert.equal(no.code, 1); assert.match(no.err, /already has a release/);
  assert.ok(!g.calls.slice(k).some((q) => / release (create|upload|edit) /.test(q)));
  fs.renameSync(mac, path.join(c.inDir, "build-macos"));
  assert.equal((await cli(["collect", "--in", c.inDir, "--out", c.out, "--version", V, "--mac-optional"], { conf: c.conf })).code, 0);
  const y = await cli(["draft", "--out", c.out, "--version", V], { conf: c.conf, spawn: g.spawn });
  assert.equal(y.code, 0, y.err);
  assert.ok(Object.keys(g.state.assets).includes("SHA256SUMS") && Object.keys(g.state.assets).includes(DMG));
  assert.equal(g.state.isDraft, true);
  assert.equal((await cli(["promote", "--version", V], { conf: c.conf, spawn: g.spawn })).code, 0, "and it promotes");
});
