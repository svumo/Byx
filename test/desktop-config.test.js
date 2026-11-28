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

test("a CSP is set: own origin only, the engine on loopback, nothing remote", () => {
  const csp = conf.app.security.csp;
  assert.equal(typeof csp, "string");
  const dir = Object.fromEntries(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  assert.deepEqual(dir["default-src"], ["'self'"]);
  assert.deepEqual(dir["script-src"], ["'self'"]);
  assert.deepEqual(dir["object-src"], ["'none'"]);
  assert.deepEqual(dir["frame-ancestors"], ["'none'"]);
  for (const [k, v] of Object.entries(dir)) for (const src of v) {
    if (/^(https?|wss?):/.test(src)) assert.match(src, /^(https?|wss?):\/\/(127\.0\.0\.1|ipc\.localhost)(:\*)?$/, k + " allows " + src);
    assert.notEqual(src, "*", k + " allows everything");
  }
  assert.equal(conf.app.security.dangerousDisableAssetCspModification, undefined);
  assert.equal(JSON.stringify(conf).match(/https?:\/\/(?!127\.0\.0\.1|ipc\.localhost|schema\.tauri\.app)[^"\s]*/), null, "no remote URL anywhere in the config");
});

test("the main window's capability grants no Tauri API", () => {
  assert.deepEqual(conf.app.security.capabilities, ["default"]);
  assert.deepEqual(cap.windows, ["main"]);
  assert.deepEqual(cap.permissions, []);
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

test("a chat's BROWSER and its marker reach the chat's CLI; only the relayed form opens a page in the running shell", () => {
  const { scrubEnv } = require("../child-env");
  const marker = rust("policy.rs").match(/pub const CHAT_MARKER: &str = "([^"]+)"/)[1];
  // child-env.js drops BYX_ names from a chat's environment: the marker must survive it, or every chat's sign-in page opens a Byx window instead
  const env = scrubEnv({ BROWSER: "C:\\PROGRA~1\\BYXDES~1\\byx.exe", [marker]: "1", BYX_LAUNCH_SECRET: "x" });
  assert.strictEqual(env.BROWSER, "C:\\PROGRA~1\\BYXDES~1\\byx.exe");
  assert.strictEqual(env[marker], "1");
  assert.strictEqual(env.BYX_LAUNCH_SECRET, undefined);
  const eng = rust("engine.rs");
  assert.match(eng, /cmd\.env\("BROWSER", b\)\.env\(policy::CHAT_MARKER, "1"\)/, "the marker is set together with BROWSER");
  const main = rust("main.rs");
  assert.match(main, /var_os\(policy::CHAT_MARKER\)/, "a one-argument start is a browser open only with the marker");
  assert.match(main, /fn on_second_launch[\s\S]*?start_kind\(args\.get\(1\.\.\)\.unwrap_or\(&\[\]\), false\)/, "the running shell never trusts the marker of a hand-off");
  // the address-only copy opens and exits before the engine or the tray exist
  const setup = main.slice(main.indexOf(".setup(move |app| {"));
  assert.ok(setup.indexOf("open_url.as_deref()") < setup.indexOf("engine::Engine::new"), "open-and-exit comes first in setup");
});
