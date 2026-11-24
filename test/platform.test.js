// The platform layer (src/platform/*.ts): what differs per operating system. These run on every OS; the per-OS answers are read through forPlatform(name).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const PLAT = require("../src/platform/index.ts");

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "byx-plat-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test("the module chosen is this machine's: win32 on Windows, linux on Linux, darwin on macOS, the shared Unix one elsewhere", () => {
  const want = ["win32", "linux", "darwin"].includes(process.platform) ? process.platform : "posix";
  assert.equal(PLAT.name, want);
  assert.equal(PLAT.current.name, want);
  assert.equal(PLAT.forPlatform().name, want);
  assert.equal(PLAT.forPlatform(process.platform), PLAT.forPlatform(), "one object per platform");
  for (const n of ["win32", "linux", "darwin"]) assert.equal(PLAT.forPlatform(n).name, n);
  assert.equal(PLAT.forPlatform("freebsd").name, "posix");
  for (const k of ["procStartTime", "killTree", "killPtyGroup", "chromeArgs", "OTHER_USER", "findBinary", "openUrl", "chromeCandidates", "chromeProfileBase", "killProfileHolders", "defaultDirs", "pathKey", "hostname", "tailscaleBin", "sshBin"]) assert.ok(PLAT[k], k + " is exported");
});

test("pathKey folds case only where the file system ignores it (Windows, macOS); Linux keeps it", () => {
  assert.equal(PLAT.forPlatform("win32").pathKey("C:/Users/You/Repo"), "c:/users/you/repo");
  assert.equal(PLAT.forPlatform("darwin").pathKey("/Users/You/Repo"), "/users/you/repo");
  assert.equal(PLAT.forPlatform("linux").pathKey("/home/You/Repo"), "/home/You/Repo");
  assert.equal(PLAT.pathKey("AbC"), PLAT.foldsCase ? "abc" : "AbC");
});

test("defaultDirs: the home prefers USERPROFILE on Windows and HOME elsewhere; BYX_PROJECTS and BYX_DATA override; the defaults sit under home and the root", () => {
  const env = { USERPROFILE: path.join(os.tmpdir(), "up"), HOME: path.join(os.tmpdir(), "hm") };
  const w = PLAT.forPlatform("win32").defaultDirs(env, { root: "R" }), l = PLAT.forPlatform("linux").defaultDirs(env, { root: "R" });
  assert.equal(w.home, env.USERPROFILE); assert.equal(l.home, env.HOME);
  assert.equal(w.projects, path.join(env.USERPROFILE, "Documents/github")); assert.equal(l.projects, path.join(env.HOME, "Documents/github"));
  assert.equal(w.data, path.join("R", "data"));
  assert.equal(PLAT.forPlatform("linux").defaultDirs({ USERPROFILE: "u" }).home, "u", "either name works when only one is set");
  assert.equal(PLAT.defaultDirs({}).home, os.homedir(), "no name set: the OS's own answer");
  assert.equal(PLAT.homeDir({}), "", "homeDir says when the environment names no home");
  const o = PLAT.defaultDirs({ HOME: "h", USERPROFILE: "h", BYX_PROJECTS: "P", BYX_DATA: "D" });
  assert.deepEqual([o.projects, o.data], ["P", "D"]);
  assert.equal(PLAT.defaultDirs({ HOME: "h", USERPROFILE: "h" }).data, path.join(__dirname, "..", "data"), "the repo's data folder by default");
});

test("findBinary: PATH first (a file, not a folder of that name), then the extra folders; the names follow the platform", (t) => {
  const d = tmp(t), a = path.join(d, "a"), b = path.join(d, "b"), c = path.join(d, "c"), extra = path.join(d, "extra");
  for (const x of [a, b, c, extra]) fs.mkdirSync(x);
  const names = PLAT.binaryNames("tool"), shimNames = PLAT.binaryNames("tool", { shims: true });
  fs.mkdirSync(path.join(a, names[0]));                                   // a folder called like the program is skipped
  assert.equal(PLAT.findBinary("tool", { env: { PATH: [a, b].join(path.delimiter) } }), null);
  fs.writeFileSync(path.join(extra, names[0]), "");
  assert.equal(PLAT.findBinary("tool", { env: { PATH: a }, extraDirs: [extra] }), path.join(extra, names[0]), "an extra folder is the fallback");
  fs.writeFileSync(path.join(b, names[0]), "");
  assert.equal(PLAT.findBinary("tool", { env: { Path: [a, b].join(path.delimiter) }, extraDirs: [extra] }), path.join(b, names[0]), "PATH wins, and Windows' Path spelling is read");
  fs.writeFileSync(path.join(c, shimNames[shimNames.length - 1]), "");
  assert.equal(PLAT.findBinary("tool", { env: { PATH: [a, c, b].join(path.delimiter) }, shims: true }), path.join(c, shimNames[shimNames.length - 1]), "shims: an npm wrapper counts");
  assert.deepEqual(PLAT.forPlatform("win32").binaryNames("codex", { shims: true }), ["codex.exe", "codex.cmd", "codex.bat"]);
  assert.deepEqual(PLAT.forPlatform("win32").binaryNames("claude"), ["claude.exe"]);
  assert.deepEqual(PLAT.forPlatform("linux").binaryNames("codex", { shims: true }), ["codex"]);
});

test("hostname is the OS's name for this machine", () => {
  assert.equal(PLAT.hostname(), os.hostname());
  assert.ok(PLAT.hostname().length > 0);
});

test("tools: tailscale and ssh by their override, else the platform's default; Chrome candidates are absolute", () => {
  assert.equal(PLAT.tailscaleBin({ TAILSCALE_BIN: "ts" }), "ts"); assert.equal(PLAT.sshBin({ BYX_SSH_BIN: "s" }), "s");
  assert.equal(PLAT.forPlatform("win32").tailscaleBin({}), "C:\\Program Files\\Tailscale\\tailscale.exe");
  assert.equal(PLAT.forPlatform("linux").tailscaleBin({}), "tailscale"); assert.equal(PLAT.forPlatform("linux").sshBin({}), "ssh");
  for (const n of ["win32", "linux", "darwin"]) assert.ok(PLAT.forPlatform(n).chromeCandidates().every((c) => path.posix.isAbsolute(c) || path.win32.isAbsolute(c)), n);
  assert.equal(PLAT.forPlatform("win32").chromeProfileBase({ LOCALAPPDATA: "L" }), path.join("L", "byx", "chrome-profiles"));
});

test("openUrl runs explorer.exe with the address as one argument on Windows only; elsewhere it opens nothing", async () => {
  const calls = [], execFile = async (file, args) => { calls.push({ file, args }); throw new Error("explorer exits 1"); };
  assert.equal(await PLAT.forPlatform("win32").openUrl("http://127.0.0.1:1/setup?token=x", { env: { SystemRoot: "C:\\W" }, execFile }), true);
  assert.equal(calls.length, 1); assert.equal(path.win32.basename(calls[0].file), "explorer.exe"); assert.deepEqual(calls[0].args, ["http://127.0.0.1:1/setup?token=x"]);
  assert.equal(await PLAT.forPlatform("linux").openUrl("http://x", { execFile }), false); assert.equal(calls.length, 1);
  assert.equal(PLAT.forPlatform("win32").canOpenUrl, true); assert.equal(PLAT.forPlatform("linux").canOpenUrl, false);
});

test("killTree never signals a bad pid or Byx itself; procStartTime reads this process on Windows and Linux and says null elsewhere", async () => {
  for (const pid of [0, -1, 1.5, NaN, process.pid]) assert.equal(await PLAT.killTree(pid), false, String(pid));
  for (const pid of [0, -1, 1.5, NaN, process.pid]) assert.equal(await PLAT.killPtyGroup(pid), false, "killPtyGroup " + pid);
  if (process.platform !== "linux") { assert.equal(PLAT.forPlatform("linux").procStartTime.sync(process.pid), null, "no /proc here"); assert.equal(await PLAT.forPlatform("linux").procStartTime.async(process.pid), null); }
  assert.equal(PLAT.forPlatform("darwin").procStartTime.sync(process.pid), null);
  if (process.platform === "win32") assert.match(String(await PLAT.procStartTime.async(process.pid)), /^\d{15,20}$/);
  if (process.platform === "linux") assert.match(String(await PLAT.procStartTime.async(process.pid)), /^\d{1,20}$/);
  assert.equal(PLAT.forPlatform("win32").procStartTime.tolerance, 20000000); assert.equal(PLAT.forPlatform("linux").procStartTime.tolerance, 0);
});
