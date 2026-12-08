"use strict";
// The profile switch (src/profile.ts) and what it moves (src/platform/dirs.ts DIRS.own, the tmux socket, the Chrome profiles, the Files tab's protected data folder).
// The regression line: with BYX_PROFILE unset or "server", every path is exactly what it was before the switch existed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { profileOf, profileOrExit, isDesktop, PROFILES } = require("../src/profile.ts");
const PLAT = require("../src/platform/index.ts");
const { runOnce, startServer, startDesktop, request, ID, LAUNCH_SECRET } = require("./helpers/server");
require("./helpers/chrome-dir");      // a server this file starts must never resolve the real Chrome profiles (test-chrome-dir.test.js)

const tmp = (t) => { const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "byx-prof-"))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test("profileOf: unset, empty or server is a Server; desktop is the Desktop engine; anything else is refused", () => {
  assert.deepEqual(PROFILES, ["server", "desktop"]);
  assert.equal(profileOf({}), "server"); assert.equal(profileOf({ BYX_PROFILE: "" }), "server"); assert.equal(profileOf({ BYX_PROFILE: "server" }), "server");
  assert.equal(profileOf({ BYX_PROFILE: "desktop" }), "desktop");
  for (const bad of ["Desktop", "DESKTOP", " desktop", "desktop ", "local", "1", "servers"]) assert.throws(() => profileOf({ BYX_PROFILE: bad }), (e) => e.code === "bad_profile" && /Refusing to start/.test(e.message), bad);
  assert.ok(isDesktop({ BYX_PROFILE: "desktop" })); assert.ok(!isDesktop({})); assert.ok(!isDesktop({ BYX_PROFILE: "server" })); assert.ok(!isDesktop({ BYX_PROFILE: "Desktop" }), "never throws, and an unknown value is not desktop");
});

test("an unknown BYX_PROFILE: one byx: line on stderr and exit 1 from profileOrExit, supervise.js and accounts.js, never a stack trace", (t) => {
  const said = [], codes = [], exit = (c) => { codes.push(c); throw Object.assign(new Error("exit"), { exitStub: true }); };
  assert.equal(profileOrExit({ BYX_PROFILE: "desktop" }, { err: (s) => said.push(s), exit }), "desktop"); assert.equal(profileOrExit({}, { exit }), "server");
  assert.throws(() => profileOrExit({ BYX_PROFILE: "bogus" }, { err: (s) => said.push(s), exit }), (e) => e.exitStub);
  assert.deepEqual(codes, [1]); assert.equal(said.length, 1); assert.match(said[0], /^byx: BYX_PROFILE="bogus" is not a profile .*Refusing to start\.$/);
  const { supervise } = require("../server/supervise");
  let spawned = 0; codes.length = 0;
  assert.throws(() => supervise({ env: { BYX_PROFILE: "Desktop" }, logFile: null, warn: () => {}, exit, spawn: () => { spawned++; throw new Error("no"); } }), (e) => e.exitStub);
  assert.deepEqual(codes, [1]); assert.equal(spawned, 0, "no server.js started (and restarted every 2 seconds) on a bad profile, even with a log file given");
  assert.throws(() => profileOrExit({ BYX_PROFILE: "x" }, { err: () => {}, exit: () => {} }), (e) => e.code === "bad_profile", "an exit that returns still lets nothing through");
  const root = path.join(__dirname, ".."), home = tmp(t);
  const env = { ...process.env, HOME: home, USERPROFILE: home, BYX_PROFILE: "bogus", BYX_ACCOUNTS_FILE: "" };
  for (const [name, args] of [["supervise.js", ["server/supervise.js"]], ["accounts.js", ["-e", "require('./server/accounts').configure()"]]]) {
    const r = require("node:child_process").spawnSync(process.execPath, args, { cwd: root, env, encoding: "utf8", timeout: 20000 });
    assert.equal(r.status, 1, name + ": exit 1 (" + r.stderr + ")");
    assert.equal(r.stderr.trim().split("\n").length, 1, name + ": one line: " + r.stderr);
    assert.match(r.stderr, /^byx: BYX_PROFILE="bogus" is not a profile/, name); assert.doesNotMatch(r.stderr, /\n\s+at |profile\.ts:/, name + ": no stack trace");
  }
});

test("dirs, server profile (unset or server): Byx's own things keep their home-folder names on every OS", () => {
  for (const name of ["linux", "darwin", "win32"]) for (const env of [{}, { BYX_PROFILE: "server" }]) {
    const r = PLAT.resolveDirs({ name, env, home: "/h", root: "/r", isDir: () => false, isFile: () => false, chromeBase: "/cb" });
    assert.deepEqual(r.own, {
      dir: "/h", totp: path.join("/h", ".byx-totp"), passkeys: path.join("/h", ".byx-passkeys.json"), sessions: path.join("/h", ".byx", "sessions"), mcp: path.join("/h", ".byx", "mcp.json"),
      shared: path.join("/h", ".byx", "shared"), worktrees: path.join("/h", "byx-worktrees"), chromeProfiles: "/cb",
    }, name + " " + JSON.stringify(env));
  }
  assert.equal(PLAT.resolveDirs({ name: "linux", env: {}, home: "/h", root: "/r", isDir: () => false }).own.chromeProfiles, path.join("/h", ".byx", "chrome-profiles"), "no chromeBase given: ~/.byx/chrome-profiles");
  for (const name of ["linux", "darwin", "win32"]) {
    const P = PLAT.forPlatform(name), env = { HOME: "/h", USERPROFILE: "/h", LOCALAPPDATA: "/L" };
    assert.equal(P.defaultDirs(env, { root: "/r" }).own.chromeProfiles, P.chromeProfileBase(env), name + ": the Server's Chrome profiles are the platform's, as before");
  }
});

test("dirs, server profile: the data and terminals folders do not change with the switch (BYX_DATA, the repo folder, the legacy terminals folder)", (t) => {
  const d = tmp(t), root = path.join(d, "repo"), home = path.join(d, "home"), mine = path.join(d, "mine"); fs.mkdirSync(home); fs.mkdirSync(root);
  const legacy = path.join(root, "data", "terminals"); fs.mkdirSync(legacy, { recursive: true }); fs.writeFileSync(path.join(legacy, "terminals.json"), "[]");
  for (const name of ["linux", "darwin", "win32"]) {
    const dirs = (env) => PLAT.forPlatform(name).defaultDirs({ HOME: home, USERPROFILE: home, ...env }, { root });
    for (const env of [{}, { BYX_DATA: mine }]) {
      const a = dirs(env), b = dirs({ ...env, BYX_PROFILE: "server" });
      assert.deepEqual(b, a, name + ": BYX_PROFILE=server is the same as unset");
    }
    assert.equal(dirs({ BYX_DATA: mine }).terminals, legacy, name + ": BYX_DATA set, chats only in the old place: still kept");
    assert.equal(dirs({}).data, path.join(root, "data"));
  }
});

test("dirs, desktop profile: needs an absolute BYX_DATA, and everything Byx owns sits under it (library, memory and CLI logins stay out of Dirs)", (t) => {
  const d = tmp(t), root = path.join(d, "repo"), home = path.join(d, "home"), data = path.join(d, "app data", "Byx"); fs.mkdirSync(home); fs.mkdirSync(path.join(root, "data"), { recursive: true });
  for (const name of ["linux", "darwin", "win32"]) {
    const dirs = (env) => PLAT.forPlatform(name).defaultDirs({ HOME: home, USERPROFILE: home, LOCALAPPDATA: path.join(home, "L"), BYX_PROFILE: "desktop", ...env }, { root });
    assert.throws(() => dirs({}), (e) => e.code === "no_data" && /BYX_DATA/.test(e.message), name + ": no BYX_DATA (never <repo>/data, the install folder)");
    assert.throws(() => dirs({ BYX_DATA: "" }), (e) => e.code === "no_data");
    assert.throws(() => dirs({ BYX_DATA: "relative/data" }), (e) => e.code === "no_data", name + ": a relative BYX_DATA would follow the working folder");
    const r = dirs({ BYX_DATA: data });
    assert.equal(r.data, data); assert.equal(r.terminals, path.join(data, "terminals")); assert.equal(r.home, home, "the home folder is still the person's (the CLIs' logins live there)");
    assert.deepEqual(r.own, {
      dir: data, totp: path.join(data, "totp"), passkeys: path.join(data, "passkeys.json"), sessions: path.join(data, "sessions"), mcp: path.join(data, "mcp.json"),
      shared: path.join(data, "shared"), worktrees: path.join(data, "worktrees"), chromeProfiles: path.join(data, "chrome-profiles"),
    }, name);
    assert.ok(!Object.values(r.own).some((p) => p.startsWith(home + path.sep)), name + ": nothing of Byx's own in the home folder");
    assert.equal(dirs({ BYX_DATA: data, BYX_TERMINALS_DIR: path.join(d, "t") }).terminals, path.join(d, "t"), "BYX_TERMINALS_DIR still wins");
  }
  const legacy = path.join(root, "data", "terminals"); fs.mkdirSync(legacy, { recursive: true }); fs.writeFileSync(path.join(legacy, "terminals.json"), "[]");
  assert.equal(PLAT.forPlatform("win32").defaultDirs({ USERPROFILE: home, BYX_PROFILE: "desktop", BYX_DATA: data }, { root }).terminals, path.join(data, "terminals"), "no move of an older install's terminals folder");
  assert.throws(() => PLAT.resolveDirs({ name: "linux", env: { BYX_PROFILE: "bogus" }, home: "/h", root: "/r" }), (e) => e.code === "bad_profile", "an unknown profile resolves no folders");
});

test("Chrome profiles: a Server keeps the platform's folder; the desktop profile uses <data>/chrome-profiles; BYX_CHROME_DIR wins over both", (t) => {
  const d = tmp(t), { baseDir } = require("../server/chrome-profile");
  const keys = ["BYX_CHROME_DIR", "BYX_PROFILE", "BYX_DATA"], saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  t.after(() => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
  for (const k of keys) delete process.env[k];
  assert.equal(baseDir(), PLAT.chromeProfileBase(process.env), "server: as before");
  process.env.BYX_PROFILE = "desktop"; process.env.BYX_DATA = path.join(d, "data");
  assert.equal(baseDir(), path.join(d, "data", "chrome-profiles"), "desktop: never a Server's profiles on the same machine");
  process.env.BYX_CHROME_DIR = path.join(d, "over"); assert.equal(baseDir(), path.join(d, "over"));
});

test("tmux: on by default for the desktop profile (Linux, macOS), never on Windows; its socket is byx-desktop unless BYX_TMUX_SOCKET names one", (t) => {
  const TX = require("../src/terminals/tmux.ts");
  assert.doesNotMatch(TX.tmuxWanted({ BYX_PROFILE: "desktop", PATH: "", BYX_TMUX_BIN: "" }, "linux", []).why, /outside the server profile/, "desktop asks for tmux");
  assert.match(TX.tmuxWanted({ BYX_PROFILE: "desktop", PATH: "", BYX_TMUX_BIN: "" }, "linux", []).why, /not installed/);
  assert.equal(TX.tmuxWanted({ BYX_PROFILE: "desktop" }, "win32").on, false);
  assert.equal(TX.tmuxWanted({ BYX_PROFILE: "desktop", BYX_TMUX: "0" }, "linux").on, false, "BYX_TMUX=0 still wins");
  assert.ok(!TX.serverProfile({ BYX_PROFILE: "desktop" }), "serverProfile keeps its meaning: no systemd scope, no service memory limits");
  let n = 0;      // short data folder names: <data>/tmux has to fit a socket path even below macOS's long temp folder (/private/var/folders/...)
  const d = tmp(t), mk = (env, socket, dataDir = path.join(d, "d" + ++n)) => TX.createTmux({ bin: "/nonexistent/tmux", dataDir, socket, env, log: () => {}, platform: "linux" }).socket;
  assert.equal(mk({}), "byx", "a Server: the socket it always had");
  assert.equal(mk({ BYX_PROFILE: "server" }), "byx");
  assert.equal(mk({ BYX_PROFILE: "desktop" }), "byx-desktop", "a Desktop never sees a Server's sessions on the same machine");
  assert.equal(mk({ BYX_PROFILE: "desktop" }, "mine"), "mine", "BYX_TMUX_SOCKET still wins");
  // Outside <data>/tmux (a data path too long for a socket, or the person's TMUX_TMPDIR) the folder is shared, so the name carries the data folder: two Desktops never meet there.
  const long = (n) => path.join(d, n + "-" + "x".repeat(90)), a = mk({ BYX_PROFILE: "desktop" }, undefined, long("a")), b = mk({ BYX_PROFILE: "desktop" }, undefined, long("b"));
  assert.match(a, /^byx-desktop-[0-9a-f]{12}$/); assert.notEqual(a, b, "two data folders, two sockets");
  assert.equal(mk({ BYX_PROFILE: "desktop" }, undefined, long("a")), a, "the same data folder finds its own socket again after a restart");
  const ta = mk({ BYX_PROFILE: "desktop", TMUX_TMPDIR: d }, undefined, path.join(d, "ta")), tb = mk({ BYX_PROFILE: "desktop", TMUX_TMPDIR: d }, undefined, path.join(d, "tb"));
  assert.match(ta, /^byx-desktop-[0-9a-f]{12}$/); assert.notEqual(ta, tb, "the same with a shared TMUX_TMPDIR");
  assert.equal(mk({ TMUX_TMPDIR: d }, undefined, long("a")), "byx", "a Server keeps its socket name");
  assert.equal(mk({ BYX_PROFILE: "desktop", TMUX_TMPDIR: d }, "mine"), "mine", "and BYX_TMUX_SOCKET still wins there");
});

test("tmux, desktop: a launch that picks the other socket place goes back to the one holding its live sessions, so chats tmux kept are found again", { skip: process.platform !== "linux" && "Linux paths (sun_path 108, a short tmp folder)" }, (t) => {
  const TX = require("../src/terminals/tmux.ts"), d = tmp(t), data = path.join(d, "data"), uid = 3000000000 + Math.floor(Math.random() * 1e6);
  fs.mkdirSync(data, { recursive: true });
  const hash = TX.desktopSocket(data);
  assert.deepEqual(TX.desktopPlaces(data), [{ socket: "byx-desktop", dir: path.join(data, "tmux") }, { socket: hash, dir: null }], "two places, each with a fixed name for this data folder");
  // A stand-in tmux: list-sessions answers with a Byx session only on the socket named in it.
  const fake = (live) => { const f = path.join(d, "tmux-" + live); fs.writeFileSync(f, '#!/bin/sh\nfor a in "$@"; do [ "$a" = "' + live + '" ] && { echo byx-t1; exit 0; }; done\nexit 1\n', { mode: 0o755 }); return f; };
  const sockFile = (dir, name) => { const f = TX.socketPath(dir, uid, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ""); };
  const mk = (bin, env) => { const lines = [], tx = TX.createTmux({ bin, dataDir: data, env: { BYX_PROFILE: "desktop", ...env }, log: (l) => lines.push(l), platform: "linux", uid }); return { socket: tx.socket, dir: tx.socketDir, lines }; };
  // The last launch had TMUX_TMPDIR unset (byx-desktop in <data>/tmux); this one has it set, so it would pick the shared folder's name.
  sockFile(path.join(data, "tmux"), "byx-desktop");
  const back = mk(fake("byx-desktop"), { TMUX_TMPDIR: path.join(d, "shared") });
  assert.deepEqual([back.socket, back.dir], ["byx-desktop", path.join(data, "tmux")]); assert.match(back.lines.join("\n"), /chats tmux kept are on socket byx-desktop/);
  // The other way: the last launch used the shared folder (tmux's own /tmp here), this one gets <data>/tmux.
  const tmpOwn = path.join("/tmp", "tmux-" + uid); t.after(() => fs.rmSync(tmpOwn, { recursive: true, force: true }));
  fs.rmSync(path.join(data, "tmux"), { recursive: true, force: true }); sockFile("/tmp", hash);
  const fwd = mk(fake(hash), {});
  assert.deepEqual([fwd.socket, fwd.dir], [hash, null], "the shared folder's socket, under the name derived from the data folder");
  // No live sessions in the other place (or live ones here): the usual choice.
  assert.deepEqual([mk(fake("nobody"), {}).socket, mk(fake("nobody"), {}).dir], ["byx-desktop", path.join(data, "tmux")]);
  sockFile(path.join(data, "tmux"), "byx-desktop");
  fs.writeFileSync(path.join(d, "both"), '#!/bin/sh\necho byx-t1\n', { mode: 0o755 });
  const both = mk(path.join(d, "both"), {});
  assert.equal(both.socket, "byx-desktop", "live in both: this launch's own place wins"); assert.match(both.lines.join("\n"), /only the first are re-attached/);
  // The last launch had its own TMUX_TMPDIR; this one has none: the recorded place (<data>/tmux-socket.json) is found, not just /tmp.
  const mine = path.join(d, "x"); mk(fake("nobody"), { TMUX_TMPDIR: mine });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, "tmux-socket.json"), "utf8")), { socket: hash, dir: mine });
  fs.rmSync(tmpOwn, { recursive: true, force: true }); fs.rmSync(path.join(data, "tmux"), { recursive: true, force: true }); sockFile(mine, hash);
  const rec = mk(fake(hash), {});
  assert.deepEqual([rec.socket, rec.dir], [hash, mine], "the folder the earlier launch used");
  assert.equal(TX.createTmux({ bin: fake(hash), dataDir: data, socket: "mine", env: { BYX_PROFILE: "desktop" }, log: () => {}, platform: "linux", uid }).socket, "mine", "BYX_TMUX_SOCKET still wins");
});

test("Files tab: a protected folder can except a folder inside it, compared by real path (the desktop profile's worktrees inside its data folder)", (t) => {
  const { isProtected } = require("../v2/files");
  const d = tmp(t), data = path.join(d, "data"), wt = path.join(data, "worktrees"); fs.mkdirSync(path.join(wt, "chat"), { recursive: true });
  const prot = [{ dir: data, except: [wt] }];
  assert.ok(!isProtected(path.join(wt, "chat"), prot), "a worktree is browsable");
  assert.ok(isProtected(path.join(data, "audit.jsonl"), prot), "the rest of the data folder is not");
  assert.ok(isProtected(data, prot));
  assert.ok(isProtected(wt, prot), "the worktrees root itself is not: only the folders inside it are");
  assert.ok(isProtected(path.join(data, "audit.jsonl"), [{ dir: data, except: [] }]) && isProtected(path.join(wt, "chat"), [{ dir: data, except: [] }]), "no exception: the whole folder, as before");
  assert.ok(isProtected(path.join(wt, "chat"), [data]), "a plain path entry is unchanged");
  if (process.platform !== "win32") {
    fs.symlinkSync(data, path.join(wt, "chat", "back"));
    assert.ok(isProtected(fs.realpathSync(path.join(wt, "chat", "back")), prot), "a link from a worktree back into the data folder lands outside the exception");
  }
});

test("server.js refuses to start with an unknown BYX_PROFILE, and on the desktop profile without an absolute BYX_DATA", () => {
  const bad = runOnce({ env: { BYX_PROFILE: "Desktop" } });
  assert.equal(bad.status, 1, "exit 1, got " + bad.status + " / " + bad.signal); assert.match(bad.stderr, /BYX_PROFILE="Desktop" is not a profile/); assert.doesNotMatch(bad.stdout, /listening|security:/i);
  for (const data of [undefined, "", "rel/data"]) {
    const r = runOnce({ env: { BYX_PROFILE: "desktop", BYX_DATA: data, BYX_LAUNCH_SECRET: LAUNCH_SECRET, BYX_ALLOWED: undefined, BYX_DEVICES: undefined } });
    assert.equal(r.status, 1, JSON.stringify(data) + ": exit 1, got " + r.status + " / " + r.signal); assert.match(r.stderr, /desktop profile needs BYX_DATA/); assert.doesNotMatch(r.stdout, /listening|security:/i);
  }
});

test("a running engine: the desktop profile never reads the home folder's second factor; a Server with no profile still does (the regression line)", async (t) => {
  const plant = (home) => fs.writeFileSync(path.join(home, ".byx-totp"), "JBSWY3DPEHPK3PXP\n");
  const own = (extra) => (home) => ({ BYX_TOTP: undefined, BYX_PASSKEYS: undefined, ...extra(home) });
  const stepup = async (s) => (await s.req("GET", "/api/stepup", ID)).json;
  const server = await startServer(t, { prefix: "byx-prof-s-", factor: false, setup: plant, env: own(() => ({})) });
  assert.equal((await stepup(server)).enabled, true, "a Server reads ~/.byx-totp, as before");
  // The desktop engine as the shell runs it (PORT=0, the BYX_READY port, no tailnet settings): its local gate (test/local-auth.test.js) answers /api/stepup to the app.
  const desk = await startDesktop(t, { prefix: "byx-prof-d-", setup: plant, env: { BYX_UI_ORIGIN: "tauri://localhost" } });
  const deskStep = (await request(desk.port, "GET", "/api/stepup", { origin: "tauri://localhost", "x-byx-launch": desk.secret })).json;
  assert.equal(deskStep.enabled, false, "the desktop profile looks in its own data folder only"); assert.equal(deskStep.profile, "desktop");
  assert.ok(fs.existsSync(path.join(desk.home, "app-data")), "and made that folder");
});

test("Files tab: a chat in the desktop profile's worktrees under a hidden app-data folder opens files; without the exception it is too broad, as before", { skip: process.platform === "win32" && "os.homedir() follows USERPROFILE there" }, (t) => {
  const { readFile } = require("../v2/files");
  const d = tmp(t), home = path.join(d, "home"), data = path.join(home, ".local", "share", "byx-desktop"), wt = path.join(data, "worktrees"), chat = path.join(wt, "chat1");
  fs.mkdirSync(chat, { recursive: true }); fs.writeFileSync(path.join(chat, "a.txt"), "hi"); fs.writeFileSync(path.join(data, "mcp.json"), "{}");
  const saved = process.env.HOME; process.env.HOME = home; t.after(() => { process.env.HOME = saved; });
  assert.equal(readFile(chat, "a.txt", [{ dir: data, except: [wt] }]).text, "hi");
  assert.throws(() => readFile(chat, "a.txt", [{ dir: data, except: [] }]), (e) => e.code === "too_broad" || e.code === "denied");
  assert.throws(() => readFile(data, "mcp.json", [{ dir: data, except: [wt] }]), (e) => e.code === "too_broad" || e.code === "denied", "the rest of the data folder stays shut");
});

test("tmux on the desktop profile keeps its socket in <data>/tmux on Linux too; a Server on Linux keeps tmux's own folder", (t) => {
  const TX = require("../src/terminals/tmux.ts"), d = tmp(t), lockDown = () => {};
  assert.equal(TX.socketDir({ dataDir: d, socket: "byx", env: {}, platform: "linux", lockDown }).dir, null);
  assert.equal(TX.socketDir({ dataDir: d, socket: "byx-desktop", env: { BYX_PROFILE: "desktop" }, platform: "linux", uid: 1000, lockDown }).dir, path.join(d, "tmux"));
  assert.equal(TX.socketDir({ dataDir: d, socket: "byx-desktop", env: { BYX_PROFILE: "desktop", TMUX_TMPDIR: "/x" }, platform: "linux", lockDown }).dir, null, "the person's own TMUX_TMPDIR is kept");
});

test("start.js refuses the desktop profile (it sets up a Server; Byx Desktop's app starts its engine) and never reaches --enrol", async () => {
  const { run } = require("../server/start");
  const errs = [], r = await run(["--enrol"], { env: { BYX_PROFILE: "desktop", BYX_DATA: path.join(os.tmpdir(), "nope") }, err: (s) => errs.push(s), out: () => {} });
  assert.equal(r.code, 1); assert.match(errs.join("\n"), /Refusing to start/);
  await assert.rejects(run([], { env: { BYX_PROFILE: "bogus" }, err: () => {}, out: () => {} }), (e) => e.code === "bad_profile");
});

test("Files tab, desktop: a chat's worktree under <data>/worktrees opens on every OS's app-data layout, though ~/AppData and ~/.config are protected; the rest stays shut", { skip: process.platform === "win32" && "os.homedir() follows USERPROFILE there" }, (t) => {
  const F = require("../v2/files"), d = tmp(t), home = path.join(d, "home");
  const saved = process.env.HOME; process.env.HOME = home; t.after(() => { process.env.HOME = saved; });
  const layouts = { win32: ["AppData", "Local", "Byx"], darwin: ["Library", "Application Support", "Byx"], linux: [".local", "share", "byx-desktop"], "linux .config": [".config", "byx-desktop"] };
  const isDenied = (e) => e.code === "too_broad" || e.code === "denied";
  for (const [os_, parts] of Object.entries(layouts)) {
    const data = path.join(home, ...parts), wt = path.join(data, "worktrees"), chat = path.join(wt, "chat1"), side = path.join(path.dirname(data), "other");
    fs.mkdirSync(chat, { recursive: true }); fs.mkdirSync(side, { recursive: true });
    fs.writeFileSync(path.join(chat, "a.txt"), "hi"); fs.writeFileSync(path.join(data, "mcp.json"), "{}"); fs.writeFileSync(path.join(side, "s.txt"), "secret");
    fs.symlinkSync(path.join(data, "mcp.json"), path.join(chat, "back.json"));
    const prot = F.protectedDirs({ desktop: true, dataDir: data, worktreeRoot: wt, termsDir: path.join(data, "terminals"), chromeBase: path.join(data, "chrome-profiles"), env: {}, home });
    assert.equal(F.readFile(chat, "a.txt", prot).text, "hi", os_ + ": the chat's own file");
    assert.deepEqual(F.browse(chat, "", prot).entries.map((e) => e.name).sort(), ["a.txt"], os_ + ": the link back into the data folder is not listed");
    assert.throws(() => F.readFile(chat, "back.json", prot), isDenied, os_ + ": nor read");
    assert.throws(() => F.readFile(data, "mcp.json", prot), isDenied, os_ + ": the rest of the data folder stays shut");
    assert.throws(() => F.readFile(side, "s.txt", prot), isDenied, os_ + ": and so does the rest of the app-data parent");
    fs.writeFileSync(path.join(wt, "root.txt"), "r");
    assert.throws(() => F.browse(wt, "", prot), isDenied, os_ + ": the worktrees root itself is not listed (only a chat's folder inside it opens)");
    assert.throws(() => F.readFile(wt, "root.txt", prot), isDenied, os_ + ": nor are its files read");
    assert.throws(() => F.readFile(wt, "chat1/a.txt", prot), isDenied, os_ + ": nor a chat's file through the root");
    const server = F.protectedDirs({ desktop: false, dataDir: data, worktreeRoot: wt, env: {}, home });
    assert.throws(() => F.readFile(chat, "a.txt", server), isDenied, os_ + ": a Server keeps the whole data folder shut");
    const elsewhere = path.join(data, "wt2"); fs.mkdirSync(path.join(elsewhere, "c"), { recursive: true }); fs.writeFileSync(path.join(elsewhere, "c", "b.txt"), "x");
    assert.throws(() => F.readFile(path.join(elsewhere, "c"), "b.txt", F.protectedDirs({ desktop: true, dataDir: data, worktreeRoot: elsewhere, env: {}, home })), isDenied, os_ + ": the hole is exactly <data>/worktrees");
    assert.throws(() => F.readFile(chat, "a.txt", F.protectedDirs({ desktop: true, dataDir: data, worktreeRoot: data, env: {}, home })), isDenied, os_ + ": a worktree root at the data folder opens nothing");
  }
});

test("Files tab, desktop: a <data>/worktrees that is a link out of the data folder opens no hole (real paths decide)", { skip: process.platform === "win32" && "os.homedir() follows USERPROFILE there" }, (t) => {
  const F = require("../v2/files"), d = tmp(t), home = path.join(d, "home"), data = path.join(home, ".config", "byx-desktop"), gh = path.join(home, ".config", "gh");
  const saved = process.env.HOME; process.env.HOME = home; t.after(() => { process.env.HOME = saved; });
  fs.mkdirSync(path.join(gh, "chat1"), { recursive: true }); fs.writeFileSync(path.join(gh, "chat1", "hosts.yml"), "token"); fs.mkdirSync(data, { recursive: true });
  fs.symlinkSync(gh, path.join(data, "worktrees"));
  const prot = F.protectedDirs({ desktop: true, dataDir: data, worktreeRoot: path.join(data, "worktrees"), env: {}, home });
  assert.ok(prot.every((q) => typeof q === "string"), "no exception is made");
  assert.throws(() => F.readFile(path.join(data, "worktrees", "chat1"), "hosts.yml", prot), (e) => e.code === "too_broad" || e.code === "denied");
  const data2 = path.join(home, ".local", "share", "byx-desktop"), shared = path.join(data2, "shared", "x");      // nor a link to another folder inside the data folder
  fs.mkdirSync(shared, { recursive: true }); fs.writeFileSync(path.join(shared, "s.json"), "{}"); fs.symlinkSync(path.join(data2, "shared"), path.join(data2, "worktrees"));
  const prot2 = F.protectedDirs({ desktop: true, dataDir: data2, worktreeRoot: path.join(data2, "worktrees"), env: {}, home });
  assert.ok(prot2.every((q) => typeof q === "string"), "no exception for a link inside the data folder either");
  assert.throws(() => F.readFile(path.join(data2, "worktrees", "x"), "s.json", prot2), (e) => e.code === "too_broad" || e.code === "denied");
});
