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
  for (const k of ["procStartTime", "killTree", "killPtyGroup", "killPtyGroupSync", "chromeArgs", "OTHER_USER", "findBinary", "openUrl", "chromeCandidates", "chromeProfileBase", "killProfileHolders", "defaultDirs", "pathKey", "hostname", "tailscaleBin", "sshBin"]) assert.ok(PLAT[k], k + " is exported");
});

test("pathKey folds case only where the file system ignores it (Windows, macOS); Linux keeps it", () => {
  assert.equal(PLAT.forPlatform("win32").pathKey("C:/Users/You/Repo"), "c:/users/you/repo");
  const mac = PLAT.forPlatform("darwin");
  assert.equal(mac.pathKey("/Users/You/Repo"), mac.foldsCase ? "/users/you/repo" : "/Users/You/Repo", "macOS: what the home volume says (case-insensitive APFS by default)");
  if (process.platform !== "darwin") assert.equal(mac.foldsCase, true, "asked for from another OS: macOS's default");
  assert.equal(PLAT.forPlatform("linux").pathKey("/home/You/Repo"), "/home/You/Repo");
  assert.equal(PLAT.pathKey("AbC"), PLAT.foldsCase ? "abc" : "AbC");
  const nfd = "/Users/you/Café", nfc = "/Users/you/Café";
  assert.equal(PLAT.forPlatform("darwin").pathKey(nfd), PLAT.forPlatform("darwin").pathKey(nfc), "macOS: NFD and NFC spellings of one folder are one key");
  assert.notEqual(PLAT.forPlatform("linux").pathKey(nfd), PLAT.forPlatform("linux").pathKey(nfc), "Linux compares the bytes as they are");
});

test("defaultDirs: the home prefers USERPROFILE on Windows and HOME elsewhere; BYX_PROJECTS and BYX_DATA override; the defaults sit under home and the root", () => {
  const env = { USERPROFILE: path.join(os.tmpdir(), "up"), HOME: path.join(os.tmpdir(), "hm") };
  const w = PLAT.forPlatform("win32").defaultDirs(env, { root: "R" }), l = PLAT.forPlatform("linux").defaultDirs(env, { root: "R" });
  assert.equal(w.home, env.USERPROFILE); assert.equal(l.home, env.HOME);
  assert.equal(w.projects, path.join(env.USERPROFILE, "Documents/github")); assert.equal(l.projects, env.HOME, "Linux: no projects folder exists there, so the home folder");
  assert.equal(w.data, path.join("R", "data")); assert.equal(w.terminals, path.join("R", "data", "terminals"));
  assert.equal(PLAT.forPlatform("linux").defaultDirs({ USERPROFILE: "u" }).home, "u", "either name works when only one is set");
  assert.equal(PLAT.defaultDirs({}).home, os.homedir(), "no name set: the OS's own answer");
  assert.equal(PLAT.homeDir({}), "", "homeDir says when the environment names no home");
  const o = PLAT.defaultDirs({ HOME: "h", USERPROFILE: "h", BYX_PROJECTS: "P", BYX_DATA: "D" });
  assert.deepEqual([o.projects, o.data], ["P", "D"]);
  const repoData = path.join(__dirname, "..", "data");
  if ((PLAT.name !== "linux" && PLAT.name !== "darwin") || fs.existsSync(repoData)) assert.equal(PLAT.defaultDirs({ HOME: "h", USERPROFILE: "h" }).data, repoData, "the repo's data folder by default");
});

test("dirs (Linux, macOS): an install with a repo data folder or BYX_DATA keeps it; otherwise $XDG_STATE_HOME/byx (else ~/.local/state/byx) on Linux and ~/Library/Application Support/byx on macOS; Windows keeps <repo>/data", (t) => {
  const d = tmp(t), root = path.join(d, "repo"), home = path.join(d, "home"); fs.mkdirSync(root); fs.mkdirSync(home);
  const lin = (env) => PLAT.forPlatform("linux").defaultDirs({ HOME: home, ...env }, { root });
  assert.equal(lin({}).data, path.join(home, ".local", "state", "byx"), "no repo data folder, no XDG_STATE_HOME: ~/.local/state/byx");
  assert.equal(lin({ XDG_STATE_HOME: path.join(d, "xdg") }).data, path.join(d, "xdg", "byx"));
  assert.equal(lin({ XDG_STATE_HOME: "relative/dir" }).data, path.join(home, ".local", "state", "byx"), "a relative XDG_STATE_HOME is ignored (XDG spec)");
  assert.equal(lin({}).terminals, path.join(home, ".local", "state", "byx", "terminals"), "the terminals folder follows the data folder");
  assert.equal(PLAT.forPlatform("win32").defaultDirs({ USERPROFILE: home }, { root }).data, path.join(root, "data"), "Windows: the repo folder, as before, even when it does not exist yet");
  const mac = (env) => PLAT.forPlatform("darwin").defaultDirs({ HOME: home, ...env }, { root });
  assert.equal(mac({}).data, path.join(home, "Library", "Application Support", "byx"), "macOS: Application Support (the space is on purpose)");
  assert.equal(mac({}).terminals, path.join(home, "Library", "Application Support", "byx", "terminals"));
  assert.equal(mac({ XDG_STATE_HOME: path.join(d, "xdg") }).data, path.join(home, "Library", "Application Support", "byx"), "XDG_STATE_HOME is Linux's, not macOS's");
  fs.mkdirSync(path.join(root, "data"));
  assert.equal(mac({}).data, path.join(root, "data"), "macOS: a repo data folder that exists wins too");
  assert.equal(lin({ XDG_STATE_HOME: path.join(d, "xdg") }).data, path.join(root, "data"), "a repo data folder that exists wins: nothing moves for an existing install");
  assert.equal(lin({ BYX_DATA: path.join(d, "mine") }).data, path.join(d, "mine"), "BYX_DATA wins over everything");
});

test("dirs: the terminals folder follows BYX_DATA unless BYX_TERMINALS_DIR is set; an older install's chats in <repo>/data/terminals are kept", (t) => {
  const d = tmp(t), root = path.join(d, "repo"), home = path.join(d, "home"), mine = path.join(d, "mine"); fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(root);
  for (const name of ["win32", "linux"]) {
    const dirs = (env) => PLAT.forPlatform(name).defaultDirs({ HOME: home, USERPROFILE: home, ...env }, { root });
    assert.equal(dirs({ BYX_DATA: mine }).terminals, path.join(mine, "terminals"), name + ": BYX_DATA moves the terminals folder too (it used to stay in the repo)");
    assert.equal(dirs({ BYX_DATA: mine, BYX_TERMINALS_DIR: path.join(d, "t") }).terminals, path.join(d, "t"), name + ": BYX_TERMINALS_DIR wins");
  }
  const legacy = path.join(root, "data", "terminals"); fs.mkdirSync(legacy, { recursive: true }); fs.writeFileSync(path.join(legacy, "terminals.json"), "[]");
  const win = (env) => PLAT.forPlatform("win32").defaultDirs({ USERPROFILE: home, ...env }, { root });
  assert.equal(win({ BYX_DATA: mine }).terminals, legacy, "BYX_DATA set, chats only in the old place: the old place is kept (no surprise move)");
  fs.mkdirSync(path.join(mine, "terminals"), { recursive: true });
  assert.equal(win({ BYX_DATA: mine }).terminals, path.join(mine, "terminals"), "once the new folder exists it is used");
  assert.equal(win({}).terminals, legacy, "no BYX_DATA: the repo's own, as before");
});

test("dirs (Linux): the projects root is ~/projects, else ~/src, else ~/Documents/github, else home; BYX_PROJECTS wins; Windows keeps ~/Documents/github", (t) => {
  const home = tmp(t), lin = (env = {}) => PLAT.forPlatform("linux").defaultDirs({ HOME: home, ...env }, { root: home }).projects;
  assert.equal(lin(), home);
  fs.mkdirSync(path.join(home, "Documents", "github"), { recursive: true }); assert.equal(lin(), path.join(home, "Documents", "github"));
  fs.mkdirSync(path.join(home, "src")); assert.equal(lin(), path.join(home, "src"));
  fs.writeFileSync(path.join(home, "projects"), ""); assert.equal(lin(), path.join(home, "src"), "a file called projects is not a folder");
  fs.rmSync(path.join(home, "projects")); fs.mkdirSync(path.join(home, "projects")); assert.equal(lin(), path.join(home, "projects"));
  assert.equal(lin({ BYX_PROJECTS: "P" }), "P");
  assert.equal(PLAT.forPlatform("win32").defaultDirs({ USERPROFILE: home }).projects, path.join(home, "Documents/github"));
  const r = PLAT.resolveDirs({ name: "linux", env: {}, home: "/h", root: "/r", isDir: (p) => p === path.join("/h", "src"), isFile: () => false });
  assert.deepEqual(r, { home: "/h", projects: path.join("/h", "src"), data: path.join("/h", ".local", "state", "byx"), terminals: path.join("/h", ".local", "state", "byx", "terminals"), own: PLAT.ownPaths({ desktop: false, home: "/h", data: "" }) }, "the pure form takes its own file-system answers");
});

test("dirs (macOS): the projects root is the first of ~/Developer, ~/projects, ~/src, ~/code, ~/github, ~/Documents/github (TCC-protected, so last), else home", () => {
  const order = ["Developer", "projects", "src", "code", "github", path.join("Documents", "github")].map((n) => path.join("/h", n));
  const mac = (have) => PLAT.resolveDirs({ name: "darwin", env: {}, home: "/h", root: "/r", isDir: (p) => have.includes(p), isFile: () => false });
  assert.equal(mac([]).projects, "/h", "none of them: the home folder");
  for (let i = 0; i < order.length; i++) assert.equal(mac(order.slice(i)).projects, order[i], "the earliest that exists: " + order[i]);
  assert.equal(PLAT.resolveDirs({ name: "darwin", env: { BYX_PROJECTS: "P" }, home: "/h", root: "/r", isDir: () => true }).projects, "P");
  assert.deepEqual(mac([]), { home: "/h", projects: "/h", data: path.join("/h", "Library", "Application Support", "byx"), terminals: path.join("/h", "Library", "Application Support", "byx", "terminals"), own: PLAT.ownPaths({ desktop: false, home: "/h", data: "" }) });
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

test("hostname is the OS's name for this machine (macOS without its .local)", () => {
  assert.equal(PLAT.hostname(), process.platform === "darwin" ? os.hostname().replace(/\.local$/i, "") : os.hostname());
  assert.ok(!/\.local$/i.test(PLAT.forPlatform("darwin").hostname()));
  assert.ok(PLAT.hostname().length > 0);
});

test("a Chrome data folder moved by the environment is not known on Linux", () => {
  const { makeLinux } = require("../src/platform/linux.ts"), at = makeLinux().chromeUserDataDir;
  assert.equal(at({ HOME: "/home/x" }), path.join("/home/x", ".config", "google-chrome"));
  assert.equal(at({ HOME: "/home/x", CHROME_USER_DATA_DIR: "/elsewhere" }), null);
  assert.equal(at({ HOME: "/home/x", CHROME_CONFIG_HOME: "/elsewhere" }), null);
});

test("tools: tailscale and ssh by their override, else the platform's default; Chrome candidates are absolute", () => {
  assert.equal(PLAT.tailscaleBin({ TAILSCALE_BIN: "ts" }), "ts"); assert.equal(PLAT.sshBin({ BYX_SSH_BIN: "s" }), "s");
  assert.equal(PLAT.forPlatform("win32").tailscaleBin({}), "C:\\Program Files\\Tailscale\\tailscale.exe");
  assert.equal(PLAT.forPlatform("linux").tailscaleBin({}), "tailscale"); assert.equal(PLAT.forPlatform("linux").sshBin({}), "ssh");
  for (const n of ["win32", "linux", "darwin"]) assert.ok(PLAT.forPlatform(n).chromeCandidates().every((c) => path.posix.isAbsolute(c) || path.win32.isAbsolute(c)), n);
  assert.equal(PLAT.forPlatform("win32").chromeProfileBase({ LOCALAPPDATA: "L" }), path.join("L", "byx", "chrome-profiles"));
  const mac = PLAT.forPlatform("darwin");
  assert.equal(mac.chromeProfileBase({ HOME: "/Users/you" }), "/Users/you/Library/Caches/byx/chrome-profiles");
  assert.equal(mac.chromeCandidates()[0], "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  assert.equal(mac.sshBin({}), "/usr/bin/ssh"); assert.equal(mac.tailscaleBin({ TAILSCALE_BIN: "ts" }), "ts");
  assert.ok(["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale", "tailscale"].includes(mac.tailscaleBin({})));
});

test("openUrl runs explorer.exe on Windows and /usr/bin/open on macOS, with the address as one argument; Linux opens nothing", async () => {
  const calls = [], execFile = async (file, args) => { calls.push({ file, args }); throw new Error("explorer exits 1"); };
  assert.equal(await PLAT.forPlatform("win32").openUrl("http://127.0.0.1:1/setup?token=x", { env: { SystemRoot: "C:\\W" }, execFile }), true);
  assert.equal(calls.length, 1); assert.equal(path.win32.basename(calls[0].file), "explorer.exe"); assert.deepEqual(calls[0].args, ["http://127.0.0.1:1/setup?token=x"]);
  assert.equal(await PLAT.forPlatform("linux").openUrl("http://x", { execFile }), false); assert.equal(calls.length, 1);
  assert.equal(PLAT.forPlatform("win32").canOpenUrl, true); assert.equal(PLAT.forPlatform("linux").canOpenUrl, false);
  calls.length = 0; const ok = async (file, args) => { calls.push({ file, args }); };
  assert.equal(await PLAT.forPlatform("darwin").openUrl("http://127.0.0.1:1/setup?token=x", { execFile: ok }), true);
  assert.deepEqual(calls, [{ file: "/usr/bin/open", args: ["http://127.0.0.1:1/setup?token=x"] }]);
  assert.equal(PLAT.forPlatform("darwin").canOpenUrl, true);
});

test("killTree never signals a bad pid or Byx itself; procStartTime reads this process on Windows, Linux and macOS", async () => {
  for (const pid of [0, -1, 1.5, NaN, process.pid]) assert.equal(await PLAT.killTree(pid), false, String(pid));
  for (const pid of [0, -1, 1.5, NaN, process.pid]) assert.equal(await PLAT.killPtyGroup(pid), false, "killPtyGroup " + pid);
  if (process.platform !== "linux") { assert.equal(PLAT.forPlatform("linux").procStartTime.sync(process.pid), null, "no /proc here"); assert.equal(await PLAT.forPlatform("linux").procStartTime.async(process.pid), null); }
  // macOS's reader runs /bin/ps: epoch seconds on macOS; elsewhere null where there is no /bin/ps (Windows), else whatever that ps says (digits or null)
  const macStart = PLAT.forPlatform("darwin").procStartTime.sync(process.pid);
  if (process.platform === "darwin") assert.match(String(macStart), /^\d{9,11}$/);
  else if (!fs.existsSync("/bin/ps")) assert.equal(macStart, null);
  else assert.ok(macStart === null || /^\d+$/.test(macStart), String(macStart));
  if (process.platform === "win32") assert.match(String(await PLAT.procStartTime.async(process.pid)), /^\d{15,20}$/);
  if (process.platform === "linux") assert.match(String(await PLAT.procStartTime.async(process.pid)), /^\d{1,20}$/);
  if (process.platform === "darwin") assert.match(String(await PLAT.procStartTime.async(process.pid)), /^\d{9,11}$/);
  assert.equal(PLAT.forPlatform("win32").procStartTime.tolerance, 20000000); assert.equal(PLAT.forPlatform("linux").procStartTime.tolerance, 0);
  assert.equal(PLAT.forPlatform("darwin").procStartTime.tolerance, 1);
  for (const n of ["win32", "linux"]) assert.equal(PLAT.forPlatform(n).procStartTime.fromFile, undefined, n + ": the file already holds the reader's digits");
  for (const pid of [0, -1, 1.5, NaN, process.pid]) assert.equal(PLAT.killPtyGroupSync(pid), false, "killPtyGroupSync " + pid);
});
