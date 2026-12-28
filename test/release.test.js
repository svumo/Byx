// Byx Desktop's release tooling (scripts/release/, desktop/RELEASING.md): the no-downgrade rule, latest.json for the desktop-updates feed, the update
// signature check, the build-host config (never a hostname in the repo), the build scripts, and the command line in --dry-run (nothing runs) and in --run
// with a recording spawn (nothing leaves this machine). The shell's own check is a Rust unit test (policy.rs offer_is_newer, cargo test).
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto"), fs = require("fs"), os = require("os"), path = require("path");
const L = require("../scripts/release/lib");
const { main, SMOKE_CHECKS } = require("../scripts/release/release");
const { keypair } = require("./helpers/minisign");

const root = path.join(__dirname, "..");
const HOSTS = { windows: { ssh: "build-win", dir: "C:\\wt\\rel" }, linux: { ssh: "build-linux", dir: "/srv/rel" } };
const CFG = L.checkConfig({ repo: "svumo/byx-releases", gitUrl: "https://github.com/svumo/Byx.git", hosts: HOSTS });

test("only a strictly newer version is an update: older, the same again (a replay) and junk are refused", () => {
  for (const [offered, current] of [["1.3.1", "1.3.0"], ["1.4.0", "1.3.9"], ["2.0.0", "1.99.99"], ["1.3.1", "1.3.1-smoke.1"], ["1.3.1-rc.2", "1.3.1-rc.1"], ["1.3.1-rc.10", "1.3.1-rc.9"], ["1.3.1-beta", "1.3.1-alpha"]])
    assert.ok(L.isNewer(offered, current), offered + " > " + current);
  for (const [offered, current] of [["1.3.0", "1.3.1"], ["1.3.1", "1.3.1"], ["1.3.1+b", "1.3.1"], ["1.3.1-rc.1", "1.3.1"], ["0.9.9", "1.0.0"], ["v1.4.0", "1.3.0"], ["1.4", "1.3.0"], ["", "1.3.0"], ["latest", "1.3.0"], ["1.4.0", "junk"]])
    assert.ok(!L.isNewer(offered, current), offered + " is not newer than " + current);
  assert.equal(L.compareVersions("1.3.1-1", "1.3.1-a"), -1, "numeric identifiers sort before alphanumeric ones");
  assert.throws(() => L.compareVersions("1.x", "1.0.0"));
});

test("a smoke build of the candidate calls itself the plain version just below it", () => {
  for (const [v, below] of [["1.3.1", "1.3.0"], ["1.4.0", "1.3.9999"], ["2.0.0", "1.9999.9999"], ["1.3.1-rc.1", "1.3.0"]]) {
    assert.equal(L.versionBelow(v), below, v);
    assert.ok(L.isNewer(v, below), v + " updates " + below);
  }
  assert.throws(() => L.versionBelow("0.0.0"));
});

test("the release config names hosts by ssh alias only, from the gitignored release.local.json; the committed example is valid", () => {
  assert.match(fs.readFileSync(path.join(root, ".gitignore"), "utf8"), /^scripts\/release\/release\.local\.json$/m);
  const ex = L.checkConfig(JSON.parse(fs.readFileSync(path.join(root, "scripts", "release", "release.example.json"), "utf8")));
  assert.deepEqual(Object.keys(ex.hosts).sort(), ["linux", "macos", "windows"]);
  assert.equal(L.LOCAL_CONFIG, path.join(root, "scripts", "release", "release.local.json"));
  assert.throws(() => L.loadConfig(path.join(os.tmpdir(), "no-such-byx-release.json")), /release\.example\.json/);
  const base = { repo: "svumo/byx-releases", gitUrl: "https://github.com/svumo/Byx.git" };
  for (const [hosts, why] of [
    [{}, /at least one/], [{ beos: { ssh: "b", dir: "/x" } }, /unknown OS/], [{ linux: { ssh: "-oProxyCommand=x", dir: "/x" } }, /ssh alias/],
    [{ linux: { ssh: "a b", dir: "/x" } }, /ssh alias/], [{ linux: { ssh: "b", dir: "relative" } }, /absolute/], [{ windows: { ssh: "b", dir: "/x" } }, /absolute/],
    [{ linux: { ssh: "b", dir: "/x; rm -rf ~" } }, /plain path/], [{ linux: { ssh: "b", dir: "/x/$(id)" } }, /plain path/], [{ linux: { ssh: "b", dir: "/x", path: ["/a b"] } }, /plain/],
    [{ linux: { ssh: "b", dir: "/x", arch: "aarch64" } }, /x86_64/], [{ macos: { ssh: "b", dir: "/x", arch: "ppc" } }, /arch/],
  ]) assert.throws(() => L.checkConfig({ ...base, hosts }), why, JSON.stringify(hosts));
  assert.throws(() => L.checkConfig({ ...base, gitUrl: "x'; id", hosts: HOSTS }), /gitUrl/);
  assert.throws(() => L.checkConfig({ ...base, repo: "nope", hosts: HOSTS }), /repo/);
  // the public source repo is the release repo and feed now (docs/adr/0001); any other source repo (a private fork) still never is
  assert.equal(L.checkConfig({ ...base, repo: "svumo/Byx", hosts: HOSTS }).repo, "svumo/Byx");
  assert.equal(L.updatesUrl("svumo/Byx"), "https://github.com/svumo/Byx/releases/download/desktop-updates/latest.json");
  assert.throws(() => L.checkConfig({ ...base, repo: "you/byx-src", gitUrl: "git@github.com:you/Byx-src.git", hosts: HOSTS }), /releases-only/);
  assert.ok(L.checkConfig({ ...base, gitUrl: "C:/wt/mirror.bundle", hosts: HOSTS }), "a git bundle or mirror on the hosts is fine");
});

test("no build host is hard-coded: the release scripts name no host, every ssh and scp goes to the config's", (t) => {
  const ex = JSON.parse(fs.readFileSync(path.join(root, "scripts", "release", "release.example.json"), "utf8"));
  for (const f of ["lib.js", "release.js"]) {
    const src = fs.readFileSync(path.join(root, "scripts", "release", f), "utf8");
    for (const h of Object.values(ex.hosts)) assert.ok(!src.includes(/** @type {{ssh: string}} */ (h).ssh), f + " names " + /** @type {{ssh: string}} */ (h).ssh);
  }
  const r = rig(t);
  assert.equal(r.run(["build", "all", "--dry-run"]), 0, r.errs.join("\n"));
  const remote = r.text().split("\n").filter((l) => /^\s+\$ (ssh|scp) /.test(l));
  assert.ok(remote.length >= 6);
  for (const l of remote) assert.match(l, /\s(build-win|build-linux)(:|\s)/, l);
});

test("latest.json's notes are the What's new line for that version, without the leading version; with no entry they are today's text, and nothing else changes", () => {
  assert.match(L.changelogNotes("2.1.1"), /^Every project in your project folders is listed/);
  assert.ok(!/^version/i.test(L.changelogNotes("2.1.1")), "the banner names the version itself");
  assert.equal(L.changelogNotes("9.9.9"), "", "no entry for that version");
  for (const v of ["2.0.1", "2.0.2", "2.1.0", "2.1.1", "2.2.0", "2.2.1", "2.3.0", "2.3.1", "2.3.2", "2.4.0", "2.5.0", "2.6.0", "2.7.0", "2.7.1", "2.8.0", "2.8.1", "2.9.0", "2.9.1", "2.10.0", "2.11.0", "2.12.0"]) assert.ok(L.changelogNotes(v).length > 20 && L.changelogNotes(v).length <= 300, v + " has a line the app can show");
  const sigsFor = (v) => Object.fromEntries(L.allArtefacts(CFG, v).map((a) => [a.name, "c2ln" + a.name.length]));
  const date = new Date("2026-11-27T10:00:00.123Z");
  const plain = L.buildManifest({ cfg: CFG, version: "2.1.1", sigs: sigsFor("2.1.1"), date });
  const withNotes = L.buildManifest({ cfg: CFG, version: "2.1.1", sigs: sigsFor("2.1.1"), notes: L.changelogNotes("2.1.1"), date });
  assert.equal(withNotes.notes, L.changelogNotes("2.1.1"));
  assert.deepEqual({ ...withNotes, notes: "" }, { ...plain, notes: "" }, "no other field changes");
  const none = L.buildManifest({ cfg: CFG, version: "9.9.9", sigs: sigsFor("9.9.9"), notes: L.changelogNotes("9.9.9"), date });
  assert.equal(none.notes, "Byx Desktop 9.9.9: https://github.com/svumo/byx-releases/releases/tag/v9.9.9");
});

test("latest.json carries every configured platform, with URLs in the version's own release", () => {
  const sigs = Object.fromEntries(L.allArtefacts(CFG, "1.4.0").map((a) => [a.name, "c2ln" + a.name.length]));
  const m = L.buildManifest({ cfg: CFG, version: "1.4.0", sigs, date: new Date("2026-11-27T10:00:00.123Z") });
  assert.deepEqual(Object.keys(m.platforms).sort(), ["linux-x86_64-deb", "linux-x86_64-rpm", "windows-x86_64", "windows-x86_64-nsis"]);
  assert.equal(m.platforms["windows-x86_64-nsis"].url, "https://github.com/svumo/byx-releases/releases/download/v1.4.0/byx-desktop_1.4.0_x64-setup.exe");
  assert.equal(m.platforms["linux-x86_64-deb"].url, "https://github.com/svumo/byx-releases/releases/download/v1.4.0/byx-desktop_1.4.0_amd64.deb");
  assert.equal(m.pub_date, "2026-11-27T10:00:00Z");
  assert.ok(!Object.values(m.platforms).some((p) => / /.test(p.url)), "no spaces in asset names (GitHub would turn them into dots)");
  assert.deepEqual(L.manifestProblems(m, { cfg: CFG }), []);
  assert.deepEqual(L.manifestProblems(m, { cfg: CFG, current: "1.3.0" }), []);
  assert.throws(() => L.buildManifest({ cfg: CFG, version: "1.4.0", sigs: { ...sigs, "byx-desktop-1.4.0-1.x86_64.rpm": "" } }), /every platform/);
  assert.match(L.manifestProblems(m, { cfg: CFG, current: "1.4.0" }).join(), /not newer.*no replay/);
  assert.match(L.manifestProblems(m, { cfg: CFG, current: "1.5.0" }).join(), /not newer/);
  const half = JSON.parse(JSON.stringify(m)); delete half.platforms["linux-x86_64-rpm"];
  assert.match(L.manifestProblems(half, { cfg: CFG }).join(), /linux-x86_64-rpm is missing/);
  const foreign = JSON.parse(JSON.stringify(m)); foreign.platforms["windows-x86_64-nsis"].url = "https://example.com/x.exe";
  assert.match(L.manifestProblems(foreign, { cfg: CFG }).join(), /not in this repo's v1.4.0 release/);
  assert.equal(L.updatesUrl("svumo/byx-releases"), "https://github.com/svumo/byx-releases/releases/download/desktop-updates/latest.json");
});

test("update signatures: the Tauri CLI's minisign format verifies, and anything changed, or signed by another key, does not", () => {
  const k = keypair(), other = keypair(), data = crypto.randomBytes(5000);
  assert.deepEqual(L.verifyUpdateSignature(k.pub, data, k.sign(data, "1.4.0")), { ok: true, version: "1.4.0" });
  assert.deepEqual(L.verifyUpdateSignature(k.pub, data, k.sign(data, undefined, { prehash: false })), { ok: true, version: undefined });
  const bad = Buffer.from(data); bad[100] ^= 1;
  assert.match(L.verifyUpdateSignature(k.pub, bad, k.sign(data, "1.4.0")).why, /does not match/);
  assert.match(L.verifyUpdateSignature(other.pub, data, k.sign(data, "1.4.0")).why, /another key/);
  // a trusted comment rewritten to claim another version breaks the global signature
  const lines = Buffer.from(k.sign(data, "1.4.0"), "base64").toString().split("\n");
  lines[2] = lines[2].replace("version:1.4.0", "version:9.9.9");
  assert.match(L.verifyUpdateSignature(k.pub, data, Buffer.from(lines.join("\n")).toString("base64")).why, /trusted comment/);
  assert.equal(L.verifyUpdateSignature(k.pub, data, "bm9wZQ==").ok, false);
  assert.equal(L.verifyUpdateSignature("bm9wZQ==", data, k.sign(data, "1.4.0")).ok, false);
});

test("the smoke feeds: tampered signatures fail, mismatch announces a version the artefacts were not signed for, older repeats the installed one", () => {
  const k = keypair(), data = crypto.randomBytes(256);
  const sigs = Object.fromEntries(L.allArtefacts(CFG, "1.4.0").map((a) => [a.name, k.sign(data, "1.4.0")]));
  const m = L.buildManifest({ cfg: CFG, version: "1.4.0", sigs });
  assert.deepEqual(L.smokeFeed(m, "good"), m);
  for (const p of Object.values(L.smokeFeed(m, "tampered").platforms)) assert.equal(L.verifyUpdateSignature(k.pub, data, p.signature).ok, false);
  const mm = L.smokeFeed(m, "mismatch");
  assert.equal(mm.version, "1.4.1");
  assert.equal(L.verifyUpdateSignature(k.pub, data, mm.platforms["windows-x86_64-nsis"].signature).version, "1.4.0", "requireSignedVersion refuses 1.4.1 with this");
  assert.equal(L.smokeFeed(m, "older", "1.4.0-smoke.1").version, "1.4.0-smoke.1");
  assert.throws(() => L.smokeFeed(m, "older"), /--installed/);
  assert.throws(() => L.smokeFeed(m, "other"), /one of/);
  assert.equal(m.version, "1.4.0", "the real latest.json is untouched");
});

test("the build scripts: PowerShell over -EncodedCommand on Windows, xz repack of the .deb before signing on Linux, artefacts under fixed names", () => {
  const win = L.buildScript({ os: "windows", host: HOSTS.windows, ref: "v1.4.0", gitUrl: CFG.gitUrl, job: "v1.4.0", version: "1.4.0" });
  assert.match(win, /git clone --quiet --depth 1 --branch 'v1\.4\.0' 'https:\/\/github\.com\/svumo\/Byx\.git' 'C:\\wt\\rel\\v1\.4\.0'; Ok 'git clone'/);
  assert.match(win, /npx tauri build --bundles nsis; Ok/);
  assert.match(win, /-Filter '\*_1\.4\.0_x64-setup\.exe'/);
  assert.doesNotMatch(win, /&&/, "PowerShell 5.1 has no &&");
  const argv = L.sshArgv("windows", HOSTS.windows, win);
  assert.deepEqual(argv.slice(0, 2), ["ssh", "-n"]);
  assert.ok(argv.includes("BatchMode=yes"));
  assert.equal(Buffer.from(/** @type {string} */ (argv.at(-1)), "base64").toString("utf16le"), win);
  const lin = L.buildScript({ os: "linux", host: HOSTS.linux, ref: "v1.4.0", gitUrl: CFG.gitUrl, job: "v1.4.0", version: "1.4.0" });
  assert.match(lin, /^set -eu$/m);
  assert.match(lin, /npx tauri build --bundles deb,rpm$/m);
  assert.match(lin, /dpkg-deb -R "\$1" '\/srv\/rel\/v1\.4\.0\/repack'/);
  assert.match(lin, /dpkg-deb --root-owner-group -Zxz -z9 --build '\/srv\/rel\/v1\.4\.0\/repack' '\/srv\/rel\/v1\.4\.0\/release-out\/byx-desktop_1\.4\.0_amd64\.deb'/);
  assert.match(lin, /cp "\$1" '\/srv\/rel\/v1\.4\.0\/release-out\/byx-desktop-1\.4\.0-1\.x86_64\.rpm'/);
  const smoke = L.buildScript({ os: "linux", host: HOSTS.linux, ref: "v1.3.0", gitUrl: CFG.gitUrl, job: "smoke-1.3.0", version: "1.3.0", extraConfig: { plugins: { updater: { endpoints: ["https://x/y"] } } } });
  assert.match(smoke, /--bundles deb,rpm --config '\/srv\/rel\/smoke-1\.3\.0\/release-config\.json'/);
  assert.equal(L.sshArgv("linux", HOSTS.linux, "echo 'a'").at(-1), "sh -c 'echo '\\''a'\\'''");
  assert.equal(L.scpRemote("windows", HOSTS.windows, "C:\\wt\\rel\\x.exe"), "build-win:C:/wt/rel/x.exe");
});

test("artefacts(windows) has a download-only Byx-Setup.exe and latest.json has no Setup key", () => {
  const arts = L.artefacts("windows", "1.4.0"), setup = arts.find((a) => a.name === "Byx-Setup.exe");
  assert.ok(setup, "a fixed name, so releases/latest/download/Byx-Setup.exe always works");
  assert.deepEqual(setup.keys, [], "download only: the updater never takes it");
  assert.equal(setup.downloadOnly, true);
  assert.deepEqual(L.signedArtefacts(CFG, "1.4.0").map((a) => a.name), ["byx-desktop_1.4.0_x64-setup.exe", "byx-desktop_1.4.0_amd64.deb", "byx-desktop-1.4.0-1.x86_64.rpm"]);
  const sigs = Object.fromEntries(L.signedArtefacts(CFG, "1.4.0").map((a) => [a.name, "c2ln"]));
  const m = L.buildManifest({ cfg: CFG, version: "1.4.0", sigs });
  assert.deepEqual(L.manifestProblems(m, { cfg: CFG }), []);
  assert.doesNotMatch(JSON.stringify(m), /Byx-Setup/i);
});

test("the Windows build makes the NSIS installer first, then the payload manifest, then Byx Setup around that fresh installer", () => {
  const win = L.buildScript({ os: "windows", host: HOSTS.windows, ref: "v1.4.0", gitUrl: CFG.gitUrl, job: "v1.4.0", version: "1.4.0" });
  const at = (re) => { const m = re.exec(win); assert.ok(m, String(re)); return m.index; };
  const order = [/npx tauri build --bundles nsis; Ok 'tauri build'/, /lib\.js' payload-manifest .*; Ok 'payload manifest'/, /\$env:BYX_SETUP_PAYLOAD = \$f\[0\]\.FullName/, /npm run build; Ok 'setup build'/, /release-out\\Byx-Setup\.exe'/].map(at);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(win, /payload-manifest .* \(\$f\[0\]\.FullName \+ '\.manifest\.json'\)/);
  for (const os of ["linux", "macos"]) assert.doesNotMatch(L.buildScript({ os, host: { ssh: "b", dir: "/srv/rel" }, ref: "v1.4.0", gitUrl: CFG.gitUrl, job: "v1.4.0", version: "1.4.0" }), /setup-payload|Byx-Setup|BYX_SETUP/);
});

test("a smoke build is the NSIS installer alone: an older tag may have no Byx Setup", () => {
  const smoke = L.buildScript({ os: "windows", host: HOSTS.windows, ref: "v1.3.0", gitUrl: CFG.gitUrl, job: "smoke-1.3.0", version: "1.3.0", extraConfig: { plugins: { updater: { endpoints: ["https://x/y"] } } } });
  assert.doesNotMatch(smoke, /setup-payload|payload-manifest|Byx-Setup|BYX_SETUP|desktop\\setup/);
});

test("the payload manifest counts what the NSIS installer puts in the install folder", (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "byx-payload-")); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const put = (rel, n) => { const f = path.join(d, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(n)); };
  put("desktop/engine-dist/server.js", 10); put("desktop/engine-dist/src/a/b.ts", 20); put("desktop/node/node.exe", 300); put("desktop/THIRD_PARTY_NOTICES.md", 4);
  put("target/release/byx-desktop.exe", 1000); put("target/release/byx-setup.exe", 7);
  assert.deepEqual(L.payloadManifest({ desktop: path.join(d, "desktop"), target: path.join(d, "target"), version: "1.4.0" }), { version: "1.4.0", files: 5, bytes: 1334 });
  fs.rmSync(path.join(d, "desktop", "node"), { recursive: true });
  assert.throws(() => L.payloadManifest({ desktop: path.join(d, "desktop"), target: path.join(d, "target"), version: "1.4.0" }), /node/);
});

test("Byx Setup is listed in SHA256SUMS and the release, with no .sig", (t) => {
  const k = keypair();
  const conf = { version: "../../package.json", plugins: { updater: { pubkey: k.pub, endpoints: [L.updatesUrl("svumo/byx-releases")] } } };
  const r = rig(t, { conf });
  signedRelease(r, k);
  assert.ok(!fs.existsSync(path.join(r.out, "Byx-Setup.exe.sig")));
  assert.equal(r.run(["manifest", "--run"]), 0, r.errs.join("\n"));
  const sums = fs.readFileSync(path.join(r.out, "SHA256SUMS"), "utf8");
  assert.match(sums, /^[0-9a-f]{64} {2}Byx-Setup\.exe$/m);
  assert.doesNotMatch(sums, /Byx-Setup\.exe\.sig/);
  const spawn = (cmd, args) => { r.calls.push([cmd, ...args]); return { status: args[1] === "view" ? 1 : 0, stdout: "" }; };
  assert.equal(r.run(["prerelease", "--run"], { spawn }), 0, r.errs.join("\n"));
  const create = r.calls.find((c) => c[2] === "create");
  assert.ok(create.includes(path.join(r.out, "Byx-Setup.exe")));
  assert.ok(!create.includes(path.join(r.out, "Byx-Setup.exe.sig")));
});

// ---- the command line ----

function rig(t, { conf } = {}) {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "byx-release-"))); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const config = path.join(d, "release.local.json"), out = path.join(d, "out"), key = path.join(d, "update.key");
  fs.writeFileSync(config, JSON.stringify({ repo: "svumo/byx-releases", gitUrl: "https://github.com/svumo/Byx.git", hosts: HOSTS, updateKey: { path: key } }));
  fs.writeFileSync(key, "not a real key");
  fs.mkdirSync(out);
  const logs = [], errs = [], calls = [];
  const spawn = (cmd, args) => { calls.push([cmd, ...args]); throw new Error("spawn in a dry run: " + cmd); };
  const run = (argv, opts = {}) => main([...argv, "--config", config, "--out", out, "--version", "1.4.0"], { spawn, log: (l) => logs.push(l), err: (l) => errs.push(l), conf, ...opts });
  return { d, out, run, logs, errs, calls, text: () => logs.join("\n") };
}

test("--dry-run prints every step of every command and runs nothing", (t) => {
  const r = rig(t);
  const steps = [["prep"], ["build", "all"], ["sign"], ["manifest"], ["prerelease"], ["smoke-build", "windows", "--from", "v1.3.0"], ["smoke-feed", "tampered"], ["smoke"], ["promote"]];
  for (const s of steps) assert.equal(r.run([...s, "--dry-run"]), 0, s.join(" ") + ": " + r.errs.join("\n"));
  assert.deepEqual(r.calls, [], "nothing was spawned");
  assert.deepEqual(fs.readdirSync(r.out), [], "nothing was written");
  const out = r.text();
  for (const want of [
    "git status --porcelain", "npm test", "refs/tags/v1.4.0",
    "build windows on build-win (v1.4.0)", "build linux on build-linux (v1.4.0)", "-Zxz -z9", "scp -q -o BatchMode=yes",
    "npx tauri signer sign -f " + path.join(r.d, "update.key") + " --app-version 1.4.0",
    "write " + path.join(r.out, "latest.json") + " (platforms: windows-x86_64-nsis, windows-x86_64, linux-x86_64-deb, linux-x86_64-rpm)",
    "gh release create v1.4.0 --repo svumo/byx-releases --prerelease --title 'Byx Desktop Preview 1.4.0'",
    "smoke build 1.3.0", "releases/download/v1.4.0/smoke-feed.json", "gh release upload v1.4.0",
    "check: " + SMOKE_CHECKS[0], "the smoke test passed for this exact latest.json",
    "refuse unless 1.4.0 is newer than the version served now (no downgrade, no replay)",
    "gh release upload desktop-updates " + path.join(r.out, "latest.json") + " --repo svumo/byx-releases --clobber",
    "gh release create desktop-updates --repo svumo/byx-releases --prerelease",
    "dry run done: nothing was run",
  ]) assert.ok(out.includes(want), "missing from the dry run: " + want);
  assert.ok(!/gh release (create|edit) v1\.4\.0[^\n]*--latest/.test(out), "a preview is never marked latest");
  assert.ok(out.indexOf("npm run web:build") >= 0 && out.indexOf("npm run web:build") < out.indexOf("npm test"), "prep builds the console before it tests");
  assert.ok(!out.includes("web:check"));
});

test("a step without --dry-run or --run, or an unknown one, does nothing", (t) => {
  const r = rig(t);
  assert.equal(r.run(["build", "all"]), 2);
  assert.equal(r.run(["build", "all", "--dry-run", "--run"]), 2);
  assert.equal(r.run(["publish", "--dry-run"]), 2);
  assert.equal(r.run(["build", "beos", "--dry-run"]), 1);
  assert.equal(r.run(["smoke-build", "windows", "--from", "v1.5.0", "--dry-run"]), 1, "a smoke build must be older than the release");
  assert.deepEqual(r.calls, []);
});

test("--run refuses to sign, pre-release or promote with the TEST key unless --test-key", (t) => {
  // the old TEST key (5DC3A2059B6E7E21): the committed tauri.conf.json now holds the owner's real key, so the TEST one is given here
  const TEST_PUB = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDVEQzNBMjA1OUI2RTdFMjEKUldRaGZtNmJCYUxEWGJyWVNkM3pUQWlKTVZvdGxVdmlvMGt5VFJnbzRBWWptL3c4Nkw4alZzV08K";
  const conf = { version: "../../package.json", plugins: { updater: { pubkey: TEST_PUB, endpoints: [L.updatesUrl("svumo/byx-releases")] } } };
  const r = rig(t, { conf });
  assert.ok(L.usesTestKey(conf));
  assert.ok(!L.usesTestKey(L.readTauriConf()), "the committed config is not the TEST key");
  for (const s of [["sign"], ["prerelease"], ["promote"]]) {
    r.errs.length = 0;
    assert.equal(r.run([...s, "--run"]), 1, s[0]);
    assert.match(r.errs.join("\n"), /TEST update key/, s[0]);
  }
  assert.deepEqual(r.calls, []);
});

/** A signed release in r.out for 1.4.0 (artefacts, .sig files, latest.json), and a tauri.conf.json with that key. */
function signedRelease(r, k) {
  for (const a of L.allArtefacts(CFG, "1.4.0")) {
    const data = crypto.randomBytes(512);
    fs.writeFileSync(path.join(r.out, a.name), data);
    if (!a.downloadOnly) fs.writeFileSync(path.join(r.out, a.name + ".sig"), k.sign(data, "1.4.0"));
  }
  fs.writeFileSync(path.join(r.out, "built-from.json"), JSON.stringify({ windows: "v1.4.0", linux: "v1.4.0" }));
}
/** served: the version the feed serves now; null: no desktop-updates release; "empty": the release exists without a latest.json.
 *  fail: "view" (gh cannot read the release) or "download" (the fetch of the served latest.json fails). */
function promoteRig(t, served, { fail } = {}) {
  const k = keypair();
  const conf = { version: "../../package.json", plugins: { updater: { pubkey: k.pub, endpoints: [L.updatesUrl("svumo/byx-releases")] } } };
  const r = rig(t, { conf });
  signedRelease(r, k);
  assert.equal(r.run(["manifest", "--run"]), 0, r.errs.join("\n"));
  const spawn = (cmd, args, opts) => {
    r.calls.push([cmd, ...args]);
    const a = args.join(" ");
    if (a.startsWith("release view desktop-updates")) {
      if (fail === "view") return { status: 1, stdout: "", stderr: "HTTP 502: Bad Gateway" };
      if (served === null) return { status: 1, stdout: "", stderr: "release not found" };
      return { status: 0, stdout: JSON.stringify({ assets: served === "empty" ? [] : [{ name: "latest.json" }] }), stderr: "" };
    }
    if (a.startsWith("release download desktop-updates")) {
      if (fail === "download" && !r.calls.some((c) => c.slice(1, 4).join(" ") === "release upload desktop-updates")) return { status: 1, stdout: "", stderr: "timeout" };
      const dir = args[args.indexOf("--dir") + 1];
      fs.mkdirSync(dir, { recursive: true });
      // after the upload, the read-back gets what was uploaded
      const up = r.calls.find((c) => c.slice(1, 4).join(" ") === "release upload desktop-updates");
      if (up) fs.copyFileSync(up[4], path.join(dir, "latest.json"));
      else if (served && served !== "empty") fs.writeFileSync(path.join(dir, "latest.json"), JSON.stringify({ version: served, platforms: {} }));
      return { status: 0, stdout: "" };
    }
    return { status: 0, stdout: "" };
  };
  return { r, k, spawn, uploaded: () => r.calls.some((c) => c.slice(1, 4).join(" ") === "release upload desktop-updates") };
}

test("promote needs a passed smoke test for this exact latest.json", (t) => {
  const { r, spawn, uploaded } = promoteRig(t, "1.3.0");
  assert.equal(r.run(["promote", "--run"], { spawn }), 1);
  assert.match(r.errs.join("\n"), /no smoke\.json/);
  assert.equal(r.run(["smoke", "--run"], { ask: (() => { let n = 0; return () => (++n === 3 ? "no" : "yes"); })() }), 1, "one failed check stops the smoke test");
  assert.ok(!fs.existsSync(path.join(r.out, "smoke.json")));
  assert.equal(r.run(["smoke", "--run"], { ask: () => "yes" }), 0, r.errs.join("\n"));
  fs.appendFileSync(path.join(r.out, "latest.json"), " ");
  r.errs.length = 0;
  assert.equal(r.run(["promote", "--run"], { spawn }), 1, "latest.json changed after the smoke test");
  assert.match(r.errs.join("\n"), /another latest\.json/);
  assert.ok(!uploaded());
});

for (const served of ["1.4.0", "1.5.0"]) test("promote refuses " + (served === "1.4.0" ? "the version already served (a replay)" : "a downgrade") + " and uploads nothing", (t) => {
  const { r, spawn, uploaded } = promoteRig(t, served);
  assert.equal(r.run(["smoke", "--run"], { ask: () => "yes" }), 0);
  assert.equal(r.run(["promote", "--run"], { spawn }), 1);
  assert.match(r.errs.join("\n"), new RegExp("1\\.4\\.0 is not newer than the version served now \\(" + served.replace(/\./g, "\\.") + "\\)"));
  assert.ok(!uploaded(), "latest.json was not replaced");
});

test("promote replaces latest.json on desktop-updates when the version is newer, and reads it back", (t) => {
  const { r, spawn, uploaded } = promoteRig(t, "1.3.0");
  assert.equal(r.run(["smoke", "--run"], { ask: () => "yes" }), 0);
  assert.equal(r.run(["promote", "--run"], { spawn }), 0, r.errs.join("\n"));
  assert.ok(uploaded());
  assert.ok(!r.calls.some((c) => c.join(" ").includes("release create desktop-updates")), "the feed exists: not created again");
  assert.ok(r.calls.some((c) => c.join(" ") === "gh release delete-asset v1.4.0 smoke-feed.json --repo svumo/byx-releases --yes"));
});

test("the first promote makes the desktop-updates feed as a pre-release on the releases repo's default branch", (t) => {
  const { r, spawn, uploaded } = promoteRig(t, null);
  assert.equal(r.run(["smoke", "--run"], { ask: () => "yes" }), 0);
  assert.equal(r.run(["promote", "--run"], { spawn }), 0, r.errs.join("\n"));
  const create = r.calls.find((c) => c.join(" ").startsWith("gh release create desktop-updates"));
  assert.ok(create && create.includes("--prerelease"));
  assert.ok(!create.includes("--target"), "the releases repo holds no source: a source commit would not exist there");
  assert.ok(uploaded());
});

test("a feed release without a latest.json yet takes the first one", (t) => {
  const { r, spawn, uploaded } = promoteRig(t, "empty");
  assert.equal(r.run(["smoke", "--run"], { ask: () => "yes" }), 0);
  assert.equal(r.run(["promote", "--run"], { spawn }), 0, r.errs.join("\n"));
  assert.ok(!r.calls.some((c) => c.join(" ").includes("release create desktop-updates")));
  assert.ok(uploaded());
});

for (const fail of ["view", "download"]) test("promote stops, uploading nothing, when it cannot " + (fail === "view" ? "read the feed release" : "fetch the served latest.json") + " (never taken as 'first one')", (t) => {
  const { r, spawn, uploaded } = promoteRig(t, "1.5.0", { fail });
  assert.equal(r.run(["smoke", "--run"], { ask: () => "yes" }), 0);
  assert.equal(r.run(["promote", "--run"], { spawn }), 1);
  assert.ok(!uploaded());
  assert.ok(!r.calls.some((c) => c.join(" ").includes("release create desktop-updates")));
});

test("sign refuses an artefact signed for another version or with another key (what requireSignedVersion and the updater would refuse later)", (t) => {
  const k = keypair(), other = keypair();
  const conf = { version: "../../package.json", plugins: { updater: { pubkey: k.pub, endpoints: [L.updatesUrl("svumo/byx-releases")] } } };
  const r = rig(t, { conf });
  signedRelease(r, k);
  const deb = path.join(r.out, "byx-desktop_1.4.0_amd64.deb");
  const spawn = (cmd, args) => { r.calls.push([cmd, ...args]); return { status: 0, stdout: "" }; };   // "tauri signer sign" leaves the .sig files as they are
  assert.equal(r.run(["sign", "--run"], { spawn }), 0, r.errs.join("\n"));
  assert.equal(r.calls.filter((c) => c.slice(0, 4).join(" ") === "npx tauri signer sign").length, 3);
  fs.writeFileSync(deb + ".sig", k.sign(fs.readFileSync(deb), "1.3.9"));
  assert.equal(r.run(["sign", "--run"], { spawn }), 1);
  assert.match(r.errs.join("\n"), /signed for version 1\.3\.9/);
  fs.writeFileSync(deb + ".sig", other.sign(fs.readFileSync(deb), "1.4.0"));
  assert.equal(r.run(["manifest", "--run"], { spawn }), 1);
  assert.match(r.errs.join("\n"), /another key/);
});

test("prerelease refuses artefacts built from a --ref instead of the tag, or not recorded by build for every OS", (t) => {
  const k = keypair();
  const conf = { version: "../../package.json", plugins: { updater: { pubkey: k.pub, endpoints: [L.updatesUrl("svumo/byx-releases")] } } };
  const r = rig(t, { conf });
  signedRelease(r, k);
  const spawn = (cmd, args) => { r.calls.push([cmd, ...args]); return { status: 1, stdout: "" }; };
  for (const [from, why] of [[{ windows: "feat/x", linux: "v1.4.0" }, /built from feat\/x/], [{ windows: "v1.4.0" }, /no linux build/], [null, /no built-from\.json/]]) {
    if (from) fs.writeFileSync(path.join(r.out, "built-from.json"), JSON.stringify(from)); else fs.rmSync(path.join(r.out, "built-from.json"));
    r.errs.length = 0;
    assert.equal(r.run(["prerelease", "--run"], { spawn }), 1);
    assert.match(r.errs.join("\n"), why);
  }
  assert.deepEqual(r.calls, []);
});
