"use strict";
// scripts/mac-test.sh and scripts/mac-test-remote.zsh: the harness that runs this suite on a Mac over ssh.
// The Mac itself is not needed here: ssh and scp are fakes on PATH that record what they were asked to do.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const SH = path.join(ROOT, "scripts", "mac-test.sh"), ZSH = path.join(ROOT, "scripts", "mac-test-remote.zsh");
const read = (f) => fs.readFileSync(f, "utf8");
const hasBash = (() => { try { cp.execFileSync("bash", ["-c", "true"], { stdio: "ignore" }); return true; } catch { return false; } })();
const RUN = process.platform !== "win32" && hasBash;

test("the scripts have LF line endings (zsh reads the remote one from stdin as it is) and .gitattributes keeps them so", () => {
  for (const f of [SH, ZSH]) assert.ok(!read(f).includes("\r"), path.basename(f) + " has no CR");
  const attrs = read(path.join(ROOT, ".gitattributes"));
  assert.match(attrs, /^\*\.sh text eol=lf$/m); assert.match(attrs, /^\*\.zsh text eol=lf$/m);
});

test("the remote script: login zsh, everything inside main() with stdin from /dev/null, the suite with two workers and a junit file", () => {
  const z = read(ZSH);
  assert.match(z, /^main "\$@" <\/dev\/null\s*$/m, "a child that reads stdin cannot eat the rest of the script");
  assert.match(z, /npm ci --no-audit --no-fund/); assert.match(z, /npm run typecheck/);
  assert.match(z, /node scripts\/run-tests\.js --test-concurrency=2/, "the runner, so the Mac keeps no temp folders"); assert.match(z, /BYX_TEST_RUN_MINUTES=90 node scripts\/run-tests\.js/, "two workers take longer than the default time limit"); assert.match(z, /--test-reporter=junit --test-reporter-destination=mac-results\.xml/);
  assert.match(z, /LC_ALL=C TZ=UTC \/bin\/ps -o lstart=/, "it prints the lstart format the session files use");
  assert.ok(!/\bsudo\b/.test(z.replace(/#[^\n]*/g, "")), "never sudo");
});

test("mac-test.sh: syntax is valid bash", { skip: !hasBash && "needs bash" }, () => {
  cp.execFileSync("bash", ["-n", SH]);
});

test("mac-test.sh: with no host it prints the usage and exits 2; a host that looks like an option is refused", { skip: !RUN && "needs bash on Linux or macOS" }, () => {
  const env = { ...process.env }; delete env.BYX_MAC_HOST;
  let r = cp.spawnSync("bash", [SH], { env, encoding: "utf8" });
  assert.equal(r.status, 2); assert.match(r.stderr, /usage: scripts\/mac-test\.sh <ssh host>/);
  r = cp.spawnSync("bash", [SH, "-oProxyCommand=x"], { env, encoding: "utf8" });
  assert.equal(r.status, 2); assert.match(r.stderr, /must not start with '-'/);
});

test("mac-test.sh: bundles HEAD, copies it, pipes the remote script to `zsh -l -s` with the ref and commit, brings the junit file back into local/, and exits with the remote code", { skip: !RUN && "needs bash on Linux or macOS" }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-mactest-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // a copy of the repo's scripts in a small git repo of its own, so local/ is written there and not in this checkout
  const repo = path.join(dir, "repo"), bin = path.join(dir, "bin"), log = path.join(dir, "calls.log");
  fs.mkdirSync(path.join(repo, "scripts"), { recursive: true }); fs.mkdirSync(bin);
  for (const f of [SH, ZSH]) fs.copyFileSync(f, path.join(repo, "scripts", path.basename(f)));
  const git = (...a) => cp.execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "feat/x"); git("add", "."); git("commit", "-qm", "init");
  const sha = git("rev-parse", "HEAD");
  // fake ssh: records its arguments and the first line of its stdin, prints a line, exits 7. fake scp: records, makes the junit file on the way back.
  fs.writeFileSync(path.join(bin, "ssh"), "#!/usr/bin/env bash\nprintf 'ssh' >> \"$CALLS\"; printf ' [%s]' \"$@\" >> \"$CALLS\"; printf '\\n' >> \"$CALLS\"\nhead -n 1 >> \"$CALLS\"\necho remote-output\nexit 7\n", { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "scp"), "#!/usr/bin/env bash\nprintf 'scp' >> \"$CALLS\"; printf ' [%s]' \"$@\" >> \"$CALLS\"; printf '\\n' >> \"$CALLS\"\nlast=\"${@: -1}\"\ncase \"$last\" in *:*) test -s \"$2\" || exit 9 ;; *) echo '<testsuites/>' > \"$last\" ;; esac\n", { mode: 0o755 });
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH, CALLS: log, BYX_MAC_HOST: "mac.example" };
  const r = cp.spawnSync("bash", [path.join(repo, "scripts", "mac-test.sh")], { cwd: repo, env, encoding: "utf8" });
  assert.equal(r.status, 7, "the remote exit code comes back: " + r.stderr);
  const calls = read(log);
  assert.match(calls, /^scp \[-q\] \[[^\]]+byx\.bundle\] \[mac\.example:byx-test\.bundle\]$/m, "the bundle goes to ~/byx-test.bundle");
  assert.ok(calls.includes("ssh [mac.example] [zsh -l -s] [--] [feat/x] [" + sha + "]"), "a login zsh reads the script from stdin, with the ref and commit: " + calls);
  assert.match(calls, /^# Runs ON THE MAC/m, "the remote script is what ssh reads");
  assert.match(calls, /^scp \[-q\] \[mac\.example:byx-test\/mac-results\.xml\] \[local\/mac-test-results\.xml\]$/m);
  assert.equal(read(path.join(repo, "local", "mac-test-results.xml")).trim(), "<testsuites/>");
  assert.match(read(path.join(repo, "local", "mac-test-output.txt")), /remote-output/);
});
