// Byx Desktop's shell config (desktop/): the hardening the spec asks of the Tauri window (section 4, M2) stays in place. No Rust toolchain
// needed: these read the JSON only. The shell's own rules (restart budget, ready line, navigation lock) are Rust unit tests (cargo test in desktop/src-tauri).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");

const desktop = path.join(__dirname, "..", "desktop");
const tauri = path.join(desktop, "src-tauri");
const conf = JSON.parse(fs.readFileSync(path.join(tauri, "tauri.conf.json"), "utf8"));
const cap = JSON.parse(fs.readFileSync(path.join(tauri, "capabilities", "default.json"), "utf8"));
const pkg = JSON.parse(fs.readFileSync(path.join(desktop, "package.json"), "utf8"));
const rust = (f) => fs.readFileSync(path.join(tauri, "src", f), "utf8");
const cspOf = (csp) => Object.fromEntries(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));

test("the window loads the bundled Web console, never a dev server or a remote page", () => {
  const dist = path.resolve(tauri, conf.build.frontendDist);
  assert.equal(dist, path.join(__dirname, "..", "public"));
  assert.ok(fs.existsSync(path.join(dist, "v2", "index.html")), "public/v2/index.html (the window opens v2/index.html)");
  assert.equal(conf.build.devUrl, undefined);
  assert.deepEqual(conf.app.windows, [], "the window is built in code, after the engine is ready");
  assert.notEqual(conf.app.withGlobalTauri, true);
});

test("a CSP is set: own origin only, the engine on loopback, Linked Servers on *.ts.net only (spec 6), nothing else remote", () => {
  const csp = conf.app.security.csp;
  assert.equal(typeof csp, "string");
  const dir = Object.fromEntries(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  assert.deepEqual(dir["default-src"], ["'self'"]);
  assert.deepEqual(dir["script-src"], ["'self'"]);
  assert.deepEqual(dir["object-src"], ["'none'"]);
  assert.deepEqual(dir["frame-ancestors"], ["'none'"]);
  for (const [k, v] of Object.entries(dir)) for (const src of v) {
    if (/^(https?|wss?):/.test(src)) assert.match(src, k === "connect-src" ? /^((https?|wss?):\/\/(127\.0\.0\.1|ipc\.localhost)(:\*)?|(https|wss):\/\/\*\.ts\.net:\*)$/ : /^(https?|wss?):\/\/(127\.0\.0\.1|ipc\.localhost)(:\*)?$/, k + " allows " + src);
    assert.notEqual(src, "*", k + " allows everything");
  }
  assert.equal(conf.app.security.dangerousDisableAssetCspModification, undefined);
  for (const s of ["https://*.ts.net:*", "wss://*.ts.net:*"]) assert.ok(dir["connect-src"].includes(s), "connect-src " + s + " (lib/transport.js serverRequest, serverSocket)");
  assert.ok(!dir["connect-src"].some((s) => /^(https?|wss?):\/\/\*(:|$)/.test(s)), "no wildcard host but *.ts.net");
  assert.equal(JSON.stringify(conf).match(/https?:\/\/(?!127\.0\.0\.1|ipc\.localhost|schema\.tauri\.app|\*\.ts\.net:\*)[^"\s]*/), null, "no remote URL anywhere in the config");
});

test("the main window's capability grants no Tauri API, only the Linked Server commands, which are all the window can call", () => {
  assert.deepEqual(conf.app.security.capabilities, ["default"]);
  assert.deepEqual(cap.windows, ["main"]);
  // build.rs declares the app's commands (AppManifest): a command not listed there and allowed here cannot be called; no core:, plugin or shell permission at all
  const build = fs.readFileSync(path.join(tauri, "build.rs"), "utf8"), m = /const COMMANDS: &\[&str\] = &\[([^\]]*)\]/.exec(build);
  assert.ok(m, "build.rs COMMANDS"); const commands = JSON.parse("[" + m[1] + "]");
  assert.deepEqual(commands, ["server_links", "server_link_start", "server_link_status", "server_access_token", "server_reconfirm", "server_unlink"]);
  assert.deepEqual(cap.permissions, commands.map((c) => "allow-" + c.replace(/_/g, "-")));
  const main = rust("main.rs"), handler = /generate_handler!\[([^\]]*)\]/.exec(main);
  assert.ok(handler, "main.rs invoke_handler"); assert.deepEqual(handler[1].split(",").map((s) => s.trim()).filter(Boolean), commands.map((c) => "linked::" + c));
  assert.equal(cap.remote, undefined, "no remote origin may call into the shell");
});

test("the Tauri CLI is pinned and the bundle carries the engine and node", () => {
  assert.match(pkg.devDependencies["@tauri-apps/cli"], /^\d+\.\d+\.\d+$/);
  assert.deepEqual(conf.bundle.resources, { "../engine-dist/": "engine/", "../node/": "node/" });
  assert.equal(conf.version, "../../package.json", "one shared Byx version (spec 11)");
  for (const i of conf.bundle.icon) assert.ok(fs.existsSync(path.join(tauri, i)), i);
});

test("the bundled console has its static files: /v2 and /vendor/xterm come with the app, not from the engine", () => {
  const dist = path.resolve(tauri, conf.build.frontendDist);
  for (const f of ["v2/index.html", "v2/theme-init.js", "vendor/xterm/xterm.js", "vendor/xterm/xterm.css", "vendor/xterm/addon-fit.js"]) assert.ok(fs.existsSync(path.join(dist, f)), f);
});

test("the CSP lets the console reach its engine on loopback only, and pictures arrive as data: URLs (web/src/lib/transport.js)", () => {
  const dir = cspOf(conf.app.security.csp);
  for (const src of ["http://127.0.0.1:*", "ws://127.0.0.1:*"]) assert.ok(dir["connect-src"].includes(src), "connect-src " + src);
  assert.deepEqual(dir["img-src"], ["'self'", "data:"]);
  assert.ok(!conf.app.security.csp.includes("blob:"), "no blob: anywhere");
});

test("the shell starts the real desktop profile: PORT=0 and the ready line, no Server login placeholder, no private HOME, no fixed port", () => {
  const eng = rust("engine.rs");
  assert.match(eng, /\.env\("BYX_PROFILE", "desktop"\)/);
  assert.match(eng, /\.env\("PORT", "0"\)/);
  assert.match(eng, /\.env\("BYX_LAUNCH_SECRET", secret\)/);
  assert.match(eng, /\.env\("BYX_DATA", /);
  for (const gone of ["BYX_ALLOWED", "temp-home", '.env("HOME"', '.env("USERPROFILE"', "47123", "fallback"]) assert.ok(!eng.includes(gone), "engine.rs still has " + gone);
  assert.ok(!fs.existsSync(path.join(desktop, "scripts", "tshook.js")), "the B3 stand-in hook is gone (ts-hook.js is the engine's own)");
});

test("the data folder is Byx Desktop's own, never a Server's %LOCALAPPDATA%\\byx", () => {
  assert.match(rust("policy.rs"), /pub const DATA_DIR_NAME: &str = "Byx Desktop";/);
  assert.match(rust("engine.rs"), /local_data_dir\(\)\?\.join\(policy::DATA_DIR_NAME\)/);
  assert.match(rust("engine.rs"), /join\("byx-desktop"\)/);
});

test("packaging pre-strips the engine and starts it with the hook and the size flags (prestrip.js is the one list of flags)", () => {
  const P = require("../prestrip");
  const A = require("../desktop/scripts/assemble");
  for (const f of ["prestrip.js", "ts-hook.js", "server.js", "src/profile.ts", "public/v2/index.html"]) assert.ok(A.keep(f), f + " is bundled");
  for (const f of ["test/x.test.js", "web/src/main.js", "desktop/scripts/assemble.js", "docs/SETTINGS.md"]) assert.ok(!A.keep(f), f + " is not");
  assert.deepEqual(A.engineConfig(P), { nodeArgs: [...P.SIZE_FLAGS], hook: "ts-hook.js" });
  const m = /pub const SIZE_FLAGS: \[&str; 2\] = \[([^\]]*)\]/.exec(rust("policy.rs"));
  assert.ok(m, "policy.rs SIZE_FLAGS");
  assert.deepEqual(JSON.parse("[" + m[1] + "]"), [...P.SIZE_FLAGS], "the shell's fallback flags are prestrip.js's");
});

test("the shell's own connection sends this platform's app origin, one the engine's local gate accepts", () => {
  const { platformOrigins } = require("../local-auth");
  const src = rust("policy.rs");
  const m = /if cfg!\(windows\) \{ "([^"]+)" \} else \{ "([^"]+)" \}/.exec(src);
  assert.ok(m, "app_origin in policy.rs");
  assert.ok(platformOrigins("win32").includes(m[1]), m[1]);
  assert.ok(platformOrigins("linux").includes(m[2]) && platformOrigins("darwin").includes(m[2]), m[2]);
  assert.match(rust("notify.rs"), /POST|ticket_request/);
  assert.match(src, /POST \/api\/local\/ws-ticket HTTP\/1\.1/);
});
