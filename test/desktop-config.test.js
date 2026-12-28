// Byx Desktop's shell config (desktop/): the hardening the spec asks of the Tauri window (section 4, M2) stays in place. No Rust toolchain
// needed: these read the JSON only. The shell's own rules (restart budget, ready line, navigation lock) and the engine supervisor (what the engine is
// started with, Quit against the other stops: src/engine/tests.rs, with a fake engine process) are Rust unit tests (cargo test in desktop/src-tauri).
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

test("the test build has its own identifier and no update address; the shipped one is unchanged", () => {
  const t = JSON.parse(fs.readFileSync(path.join(tauri, "tauri.test.conf.json"), "utf8"));
  assert.equal(conf.identifier, "io.github.svumo.byx");
  assert.equal(t.identifier, "io.github.svumo.byx.test");
  assert.equal(t.productName, "Byx Desktop Test");
  assert.deepEqual(t.plugins.updater.endpoints, []);
  assert.match(rust("policy.rs"), /pub const SHIPPED_IDENTIFIER: &str = "io\.github\.svumo\.byx";/);
  assert.match(rust("policy.rs"), /pub const DATA_DIR_NAME: &str = "Byx Desktop";/);
  assert.match(rust("linked.rs"), /pub const KEYCHAIN_SERVICE: &str = "io\.github\.svumo\.byx\.device";/);
});

test("the packaged engine keeps the byx-browser server's second file", () => {
  assert.match(fs.readFileSync(path.join(desktop, "scripts", "assemble.js"), "utf8"), /KEEP_FILES = new Set\(\[[^\]]*"scripts\/browser-mcp\.js", "scripts\/browser-mcp-chrome\.js"/);
});

test("the window loads the bundled Web console, never a dev server or a remote page", () => {
  const dist = path.resolve(tauri, conf.build.frontendDist);
  assert.equal(dist, path.join(__dirname, "..", "public"));
  assert.ok(fs.existsSync(path.join(dist, "v2", "index.html")), "public/v2/index.html (the window opens v2/index.html)");
  assert.equal(conf.build.devUrl, undefined);
  assert.deepEqual(conf.app.windows, [], "the window is built in code, after the engine is ready");
  assert.notEqual(conf.app.withGlobalTauri, true);
});

test("a CSP is set: own origin only, the engine on loopback, Linked Servers on *.ts.net only (spec 6), nothing else remote", () => {
  // frame-src 'none' here; at start the shell swaps in the isolation frame's own origin and a Linked Server's pages on https://*.ts.net:* (ui/serverPage.js), nothing
  // else (main.rs context(), policy::frame_sources, policy::csp_with_frame_src), because Tauri adds that origin only to default-src, which a frame-src overrides
  const csp = conf.app.security.csp;
  assert.equal(typeof csp, "string");
  const dir = Object.fromEntries(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  assert.deepEqual(dir["default-src"], ["'self'"]);
  assert.deepEqual(dir["script-src"], ["'self'"]);
  assert.deepEqual(dir["object-src"], ["'none'"]);
  assert.deepEqual(dir["frame-ancestors"], ["'none'"]);
  assert.deepEqual(dir["frame-src"], ["'none'"]);
  const main = rust("main.rs");
  assert.match(main, /\.build\(context\(\)\)/, "the app is built from the context whose frame-src names the isolation origin");
  assert.match(main, /tauri::Pattern::Isolation \{ schema, \.\. \} => policy::isolation_frame_src\(schema, cfg!\(windows\)\)/);
  assert.match(main, /policy::csp_with_frame_src\(p, &policy::frame_sources\(&src\)\)/, "frame-src: the isolation frame and the Linked Servers' pages");
  assert.match(rust("policy.rs"), /pub const LINKED_FRAME_SRC: &str = "https:\/\/\*\.ts\.net:\*";/, "a Server page frame is https on the tailnet only");
  for (const [k, v] of Object.entries(dir)) for (const src of v) {
    if (/^(https?|wss?):/.test(src)) assert.match(src, k === "connect-src" ? /^((https?|wss?):\/\/(127\.0\.0\.1|ipc\.localhost)(:\*)?|(https|wss):\/\/\*\.ts\.net:\*)$/ : /^(https?|wss?):\/\/(127\.0\.0\.1|ipc\.localhost)(:\*)?$/, k + " allows " + src);
    assert.notEqual(src, "*", k + " allows everything");
  }
  assert.equal(conf.app.security.dangerousDisableAssetCspModification, undefined);
  for (const s of ["https://*.ts.net:*", "wss://*.ts.net:*"]) assert.ok(dir["connect-src"].includes(s), "connect-src " + s + " (lib/transport.js serverRequest, serverSocket)");
  assert.ok(!dir["connect-src"].some((s) => /^(https?|wss?):\/\/\*(:|$)/.test(s)), "no wildcard host but *.ts.net");
  const { endpoints, ...rest } = conf.plugins.updater;
  assert.equal(JSON.stringify({ ...conf, plugins: { ...conf.plugins, updater: rest } }).match(/https?:\/\/(?!127\.0\.0\.1|ipc\.localhost|schema\.tauri\.app|\*\.ts\.net:\*)[^"\s]*/), null, "no remote URL anywhere in the config but the update feed and the Linked Servers' *.ts.net");
  assert.equal(endpoints.length, 1);
});

test("the main window's capability grants no Tauri or plugin API, only Byx's own allow-listed commands", () => {
  assert.deepEqual(conf.app.security.capabilities, ["default"]);
  assert.deepEqual(cap.windows, ["main"]);
  assert.deepEqual(cap.permissions, ["allow-open-external", "allow-start-at-login", "allow-set-start-at-login", "allow-quit-app", "allow-window-control", "allow-open-notify-settings", "allow-pick-folder",
    "allow-server-links", "allow-server-link-start", "allow-server-link-status", "allow-server-access-token", "allow-server-reconfirm", "allow-server-unlink",
    "allow-update-status", "allow-install-update", "allow-set-update-check"], "no plugin permission (autostart:*, dialog:*, ...) and nothing else");
  for (const p of cap.permissions) assert.ok(!/^(core|shell|fs|updater|http|dialog|notification|opener|process|os|clipboard|autostart)/.test(p), p);
  assert.equal(cap.remote, undefined, "no remote origin may call into the shell");
});

// The command allow-list (spec 6): the same names in policy.rs COMMANDS, build.rs's AppManifest (commands.in), main.rs's generate_handler!, the capability and the isolation hook.
test("the command allow-list is one list everywhere: policy.rs, build.rs, main.rs, the capability and the isolation hook", () => {
  const listOf = (src, re, what) => { const m = re.exec(src); assert.ok(m, what); return m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean).sort(); };
  const policy = listOf(rust("policy.rs"), /pub const COMMANDS: \[&str; \d+\] = \[([^\]]*)\]/, "policy.rs COMMANDS");
  assert.equal(policy.length, 16, "13 before the updates' three");
  assert.deepEqual(policy, ["open_external", "open_notify_settings", "pick_folder", "quit_app", "server_access_token", "server_link_start", "server_link_status", "server_links", "server_reconfirm", "server_unlink", "set_start_at_login", "set_update_check", "start_at_login", "update_status", "install_update", "window_control"].sort());
  assert.deepEqual(listOf(fs.readFileSync(path.join(tauri, "commands.in"), "utf8"), /^&\[([^\]]*)\]/m, "commands.in"), policy);
  const build = fs.readFileSync(path.join(tauri, "build.rs"), "utf8");
  assert.match(build, /const APP_COMMANDS: &\[&str\] = include!\("commands\.in"\);/);
  assert.match(build, /\.commands\(APP_COMMANDS\)/, "build.rs makes the permissions from that list");
  assert.match(rust("main.rs"), /include!\("\.\.\/commands\.in"\)/, "and main.rs's debug check reads the same file");
  assert.deepEqual(listOf(rust("main.rs"), /generate_handler!\[([^\]]*)\]/, "main.rs generate_handler!").map((c) => c.replace(/^linked::/, "")).sort(), policy, "the server_* commands are linked.rs's");
  assert.deepEqual(listOf(rust("linked.rs"), /pub const COMMANDS: \[&str; \d+\] = \[([^\]]*)\]/, "linked.rs COMMANDS"), policy.filter((c) => c.startsWith("server_")));
  assert.deepEqual(cap.permissions.map((p) => p.replace(/^allow-/, "").replace(/-/g, "_")).sort(), policy);
  const commandsIn = (f) => (rust(f).match(/#\[tauri::command\]/g) || []).length;
  assert.equal(commandsIn("main.rs") + commandsIn("linked.rs"), policy.length, "no command outside the list");
  const sources = fs.readdirSync(path.join(tauri, "src"), { recursive: true }).map((f) => String(f).replace(/\\/g, "/")).filter((f) => f.endsWith(".rs"));
  assert.ok(sources.includes("engine/tests.rs") && sources.includes("policy.rs"), "every Rust source is read, the engine's folder too");
  for (const f of sources) if (f !== "main.rs" && f !== "linked.rs") assert.equal(commandsIn(f), 0, f + " has no window command");
});

test("Tauri hardening: isolation pattern, no global API, no asset protocol, no devtools or remote features", () => {
  const sec = conf.app.security;
  assert.deepEqual(sec.pattern, { use: "isolation", options: { dir: "../isolation" } });
  assert.equal(conf.app.withGlobalTauri, false);
  assert.equal(sec.assetProtocol, undefined, "the asset protocol stays off");
  assert.equal(sec.dangerousRemoteDomainIpcAccess, undefined);
  const cargo = fs.readFileSync(path.join(tauri, "Cargo.toml"), "utf8");
  const feats = /^tauri = \{[^}]*features = \[([^\]]*)\]/m.exec(cargo);
  assert.ok(feats, "tauri features in Cargo.toml");
  assert.deepEqual(feats[1].split(",").map((s) => s.trim().replace(/"/g, "")).sort(), ["isolation", "tray-icon"], "isolation on; no devtools, protocol-asset or unstable feature");
  assert.ok(!/tauri-plugin-(shell|fs|http|opener)/.test(cargo), "no plugin that gives the window a shell, files, http or an opener (the updater runs from Rust only, no permission)");
  const iso = path.resolve(tauri, sec.pattern.options.dir);
  assert.match(fs.readFileSync(path.join(iso, "index.html"), "utf8"), /<script src="index\.js"><\/script>/);
  assert.match(fs.readFileSync(path.join(iso, "index.js"), "utf8"), /window\.__TAURI_ISOLATION_HOOK__ = /);
});

test("the navigation lock: the window stays on the bundled console and never opens a second window", () => {
  const main = rust("main.rs");
  assert.match(main, /\.on_navigation\(\|url\| policy::is_app_url\(url\.scheme\(\), url\.host_str\(\)\)\)/);
  assert.match(main, /\.on_new_window\(\|_, _\| NewWindowResponse::Deny\)/);
  assert.match(main, /fn open_external\(url: String\) -> Result<\(\), String> \{\s*let Some\(u\) = policy::external_url\(&url\)/, "open_external checks before it opens");
});

// Spec 6 asks for freezePrototype, but the bundled xterm.js (strict mode) assigns toString on a plain object while its modules load, which throws once
// Object.prototype is frozen: the terminal would not start. It stays off while that is so; this test says when it can be turned on.
test("freezePrototype stays off while the bundled xterm.js cannot run with a frozen Object.prototype", () => {
  const xterm = fs.readFileSync(path.join(__dirname, "..", "public", "vendor", "xterm", "xterm.js"), "utf8");
  const breaks = xterm.includes('"use strict"') && /[^\w.]e\.toString=function/.test(xterm);
  if (breaks) assert.notEqual(conf.app.security.freezePrototype, true, "xterm.js would throw at load (Cannot assign to read only property 'toString')");
  else assert.equal(conf.app.security.freezePrototype, true, "xterm.js no longer assigns toString: turn freezePrototype on (spec 6)");
  const vm = require("vm");
  assert.throws(() => vm.runInNewContext('"use strict"; Object.freeze(Object.prototype); var u; (function (e) { e.toString = function () {}; })(u || (u = {}));'), /read only property 'toString'/, "the pattern xterm.js uses fails under a frozen prototype");
});

// The isolation hook, run as the frame runs it: only open_external with an https link passes, anything else is renamed so the shell refuses it.
test("the isolation hook passes the allow-listed commands with their exact arguments only (open_external: an https link)", () => {
  const vm = require("vm");
  const win = {};
  vm.runInNewContext(fs.readFileSync(path.join(desktop, "isolation", "index.js"), "utf8"), { window: win, URL });
  const hook = win.__TAURI_ISOLATION_HOOK__;
  assert.equal(typeof hook, "function");
  const msg = (cmd, payload) => ({ cmd, callback: 1, error: 2, payload, options: undefined });
  const ok = msg("open_external", { url: "https://github.com/openai/codex" });
  assert.equal(hook(ok), ok, "passed on unchanged");
  for (const good of [msg("start_at_login", {}), msg("set_start_at_login", { on: true }), msg("set_start_at_login", { on: false }), msg("quit_app", {}), msg("window_control", { action: "minimize" }), msg("window_control", { action: "toggle_maximize" }), msg("window_control", { action: "close" }), msg("window_control", { action: "drag" }), msg("open_notify_settings", {}), msg("pick_folder", {}),
    msg("server_links", {}), msg("server_link_start", { address: "box.example.ts.net", name: "Laptop" }), msg("server_link_status", { origin: "https://box.example.ts.net" }), msg("server_access_token", { origin: "https://box.example.ts.net", fresh: false }),
    msg("server_reconfirm", { origin: "https://box.example.ts.net", code: "123456" }), msg("server_unlink", { origin: "https://box.example.ts.net" }),
    msg("update_status", {}), msg("install_update", {}), msg("set_update_check", { on: true }), msg("set_update_check", { on: false })]) assert.equal(hook(good), good, good.cmd);
  for (const bad of [msg("open_external", { url: "http://example.com/" }), msg("open_external", { url: "file:///etc/passwd" }), msg("open_external", { url: "https://u:p@example.com/" }),
    msg("open_external", { url: "https://example.com/", extra: 1 }), msg("open_external", { url: ["https://example.com/"] }), msg("open_external", null), msg("open_external", { url: "https://localhost/" }), msg("open_external", { url: "https://127.0.0.1/" }), msg("open_external", { url: "https://tauri.localhost/" }),
    msg("set_start_at_login", { on: "yes" }), msg("set_start_at_login", {}), msg("set_start_at_login", { on: true, x: 1 }), msg("quit_app", { now: true }), msg("start_at_login", null), msg("open_notify_settings", { url: "x-apple.systempreferences:" }), msg("open_notify_settings", null), msg("pick_folder", { path: "/" }), msg("pick_folder", null), msg("plugin:dialog|open", { options: { directory: true } }),
    msg("window_control", { action: "fullscreen" }), msg("window_control", { action: "close", x: 1 }), msg("window_control", {}), msg("window_control", { action: ["close"] }), msg("plugin:window|start_dragging", {}), msg("plugin:window|close", {}),
    msg("server_links", { x: 1 }), msg("server_link_start", { address: "a" }), msg("server_link_status", { origin: 1 }), msg("server_access_token", { origin: "https://box.example.ts.net", fresh: "yes" }), msg("server_access_token", { origin: "https://box.example.ts.net" }),
    msg("server_reconfirm", { origin: "https://box.example.ts.net", code: 123456 }), msg("server_unlink", { origin: "x".repeat(5000) }), msg("server_unlink", null),
    msg("update_status", { x: 1 }), msg("update_status", null), msg("install_update", { version: "9.9.9" }), msg("install_update", { url: "https://example.com/x.exe" }), msg("install_update", null), msg("install_update", []),
    msg("set_update_check", {}), msg("set_update_check", { on: "yes" }), msg("set_update_check", { on: 1 }), msg("set_update_check", { on: true, x: 1 }), msg("set_update_check", null), msg("plugin:updater|check", {}), msg("plugin:updater|download_and_install", {}),
    msg("plugin:autostart|enable", {}), msg("plugin:notification|notify", { options: {} }), msg("plugin:shell|open", { path: "https://example.com/" }), msg("toString", {}), msg("__proto__", {}), null]) {
    const out = hook(bad);
    assert.equal(out.cmd, "refused_by_isolation", JSON.stringify(bad));
    assert.deepEqual(out.payload, {});
    if (bad) assert.deepEqual([out.callback, out.error], [1, 2], "the caller still gets its answer (an error)");
  }
});

test("the Tauri CLI is pinned and the bundle carries the engine and node", () => {
  assert.match(pkg.devDependencies["@tauri-apps/cli"], /^\d+\.\d+\.\d+$/);
  assert.deepEqual(conf.bundle.resources, { "../engine-dist/": "engine/", "../node/": "node/", "../THIRD_PARTY_NOTICES.md": "THIRD_PARTY_NOTICES.md" });
  assert.equal(conf.version, "../../package.json", "one shared Byx version (spec 11)");
  for (const i of conf.bundle.icon) assert.ok(fs.existsSync(path.join(tauri, i)), i);
  const mac = JSON.parse(fs.readFileSync(path.join(tauri, "tauri.macos.conf.json"), "utf8"));      // the Dock's own icon: a dark rounded square (macOS puts a bare glyph on a light plate, and the white C vanished); the PNGs, which the menu bar uses, stay transparent
  for (const i of mac.bundle.icon) assert.ok(fs.existsSync(path.join(tauri, i)), "macos " + i);
  assert.ok(mac.bundle.icon.includes("icons/macos/icon.icns") && !mac.bundle.icon.includes("icons/icon.icns"), "the Mac bundle takes the Dock icon");
  const lin = JSON.parse(fs.readFileSync(path.join(tauri, "tauri.linux.conf.json"), "utf8"));      // Linux: the dark rounded square for the dock and app menu (128 px and up, the sizes a .desktop entry uses); 32 and 64 px stay transparent and come first (the window's own and the tray icon)
  for (const i of lin.bundle.icon) assert.ok(fs.existsSync(path.join(tauri, i)), "linux " + i);
  assert.equal(lin.bundle.icon[0], "icons/32x32.png", "the transparent icon stays first (tray)"); assert.ok(lin.bundle.icon.includes("icons/linux/icon.png"));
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

// What the engine is started with (the desktop profile, PORT=0, the launch secret, its own data folder, the person's own HOME) is a Rust unit test:
// src/engine/tests.rs the_engine_gets_a_clean_environment_and_the_startup_contract.
test("the B3 stand-in hook is gone: the engine's own ts-hook.js is the one hook", () => {
  assert.ok(!fs.existsSync(path.join(desktop, "scripts", "tshook.js")), "the B3 stand-in hook is gone (ts-hook.js is the engine's own)");
});

test("the data folder is Byx Desktop's own, never a Server's %LOCALAPPDATA%\\byx", () => {
  assert.match(rust("policy.rs"), /pub const DATA_DIR_NAME: &str = "Byx Desktop";/);
  assert.match(rust("engine.rs"), /let name = policy::data_dir_name\(&app\.config\(\)\.identifier\);/);
  assert.match(rust("engine.rs"), /local_data_dir\(\)\?\.join\(name\)/);
  assert.match(rust("policy.rs"), /"Byx Desktop Test"/);
  assert.match(rust("policy.rs"), /if shipped \{ "byx-desktop" \} else \{ "byx-desktop-test" \}/);
});

test("the .deb names a real Maintainer, not the 'github' Tauri takes from the identifier", () => {
  // Tauri 2.12 writes the .deb Maintainer from Cargo.toml authors, then bundle.publisher, then the identifier's second part (config.schema.json "publisher")
  const cargo = fs.readFileSync(path.join(tauri, "Cargo.toml"), "utf8");
  const authors = /^authors = \["([^"]+)"\]/m.exec(cargo);
  const maintainer = (authors && authors[1]) || conf.bundle.publisher;
  assert.ok(maintainer, "Cargo.toml authors or bundle.publisher is set");
  assert.notEqual(maintainer, conf.identifier.split(".")[1]);
  assert.equal(maintainer, "svumo <svumo@users.noreply.github.com>");
});

test("packaging pre-strips the engine and starts it with the hook and the size flags (prestrip.js is the one list of flags)", () => {
  const P = require("../server/prestrip");
  const A = require("../desktop/scripts/assemble");
  for (const f of ["server/prestrip.js", "server/ts-hook.js", "server/server.js", "ts-hook.js", "server.js", "src/profile.ts", "public/v2/index.html"]) assert.ok(A.keep(f), f + " is bundled");
  for (const f of ["test/x.test.js", "web/src/main.js", "desktop/scripts/assemble.js", "docs/SETTINGS.md"]) assert.ok(!A.keep(f), f + " is not");
  assert.deepEqual(A.engineConfig(P), { nodeArgs: [...P.SIZE_FLAGS], hook: "ts-hook.js" });
  const m = /pub const SIZE_FLAGS: \[&str; 2\] = \[([^\]]*)\]/.exec(rust("engine/rules.rs"));
  assert.ok(m, "engine/rules.rs SIZE_FLAGS");
  assert.deepEqual(JSON.parse("[" + m[1] + "]"), [...P.SIZE_FLAGS], "the shell's fallback flags are prestrip.js's");
});

test("packaging copies the console build into the engine, and stops when the page or its script is missing", (t) => {
  const { copyConsole } = require("../desktop/scripts/assemble");
  const dir = () => { const d = fs.mkdtempSync(path.join(require("os").tmpdir(), "byx-asm-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
  const repo = dir(), v2 = path.join(repo, "public", "v2");
  assert.throws(() => copyConsole(repo, dir()), /engine-dist has no console/);
  fs.mkdirSync(path.join(v2, "assets"), { recursive: true });
  fs.writeFileSync(path.join(v2, "index.html"), '<script src="/v2/assets/index-a.js"></script>');
  assert.throws(() => copyConsole(repo, dir()), /engine-dist has no console/);
  fs.writeFileSync(path.join(v2, "assets", "index-a.js"), "1");
  const out = dir(); copyConsole(repo, out);
  assert.ok(fs.existsSync(path.join(out, "public", "v2", "assets", "index-a.js")));
});

test("the shell's own connection sends this platform's app origin, one the engine's local gate accepts", () => {
  const { platformOrigins } = require("../server/local-auth");
  const src = rust("policy.rs");
  const m = /if cfg!\(windows\) \{ "([^"]+)" \} else \{ "([^"]+)" \}/.exec(src);
  assert.ok(m, "app_origin in policy.rs");
  assert.ok(platformOrigins("win32").includes(m[1]), m[1]);
  assert.ok(platformOrigins("linux").includes(m[2]) && platformOrigins("darwin").includes(m[2]), m[2]);
  assert.match(rust("notify.rs"), /POST|ticket_request/);
  assert.match(src, /POST \/api\/local\/ws-ticket HTTP\/1\.1/);
});

test("start at login (spec 4.4): the official autostart plugin starting Byx with --tray, off until the person turns it on", () => {
  const main = rust("main.rs");
  assert.match(fs.readFileSync(path.join(tauri, "Cargo.toml"), "utf8"), /^tauri-plugin-autostart = "2"$/m);
  assert.match(main, /tauri_plugin_autostart::init\(MacosLauncher::LaunchAgent, Some\(vec!\["--tray"\]\)\)/);
  assert.match(main, /let tray_only = std::env::args(_os)?\(\)\.any\(\|a\| a == "--tray"\)/, "--tray starts without the window");
  assert.equal(main.match(/\.enable\(\)/g).length, 1, "enabled in one place only: set_login_start, which the tray item and the Settings switch call");
});

test("updates: the fixed desktop-updates feed over https, signature and signed version required, no downgrades, no updater API for the window", () => {
  const u = conf.plugins.updater;
  const L = require("../scripts/release/lib");
  assert.deepEqual(u.endpoints, ["https://github.com/svumo/Byx/releases/download/desktop-updates/latest.json"]);
  assert.deepEqual(u.endpoints, [L.updatesUrl(L.PUBLIC_REPO)], "the release scripts publish where the app looks");
  assert.equal(u.requireSignedVersion, true, "a signature must name the version latest.json announces (no old artefact under a new number)");
  for (const k of ["allowDowngrades", "dangerousInsecureTransportProtocol", "dangerousAcceptInvalidCerts", "dangerousAcceptInvalidHostnames"]) assert.equal(u[k], undefined, k);
  assert.equal(u.windows.installMode, "passive");
  assert.ok(!JSON.stringify(cap).includes("updater"), "the window gets no updater:* permission (spec 4: checks run from Rust only)");
  assert.equal(conf.bundle.createUpdaterArtifacts, false, "off in the repo: local builds are signed by scripts/release/release.js sign; the hosted release turns it on with --config");
  assert.deepEqual(conf.bundle.linux.rpm.compression, { type: "xz", level: 9 });
  assert.match(rust("main.rs"), /tauri_plugin_updater::Builder::new\(\)\.build\(\)/);
  assert.match(rust("update.rs"), /policy::offer_is_newer\(&installed, &update\.version\)/, "the shell's own no-downgrade check runs before the download");
  assert.doesNotMatch(rust("update.rs"), /version_comparator|default_version_comparator/, "the updater's own comparison is not overridden");
});

test("the committed update pubkey is the owner's real key (03C39B35976FDC11), not the TEST key, and carries no test warning", () => {
  const L = require("../scripts/release/lib");
  const u = conf.plugins.updater;
  assert.equal(L.keyId(u.pubkey), "03C39B35976FDC11");
  assert.notEqual(L.keyId(u.pubkey), L.TEST_KEY_ID);
  assert.ok(!L.usesTestKey(conf));
  assert.equal(u._TEST_KEY_WARNING, undefined);
  assert.match(Buffer.from(u.pubkey, "base64").toString(), /^untrusted comment: minisign public key: [0-9A-F]{16}\nRW/);
});

test("only the shell's Quit sends the quit line; any other app exit is a bare EOF, so tmux chats outlive it", () => {
  // that only Engine::quit writes it, and stop and stop_for_update write nothing, is a Rust unit test (src/engine/tests.rs)
  const main = rust("main.rs");
  assert.match(rust("engine/rules.rs"), /pub const QUIT_LINE: &\[u8\] = b"quit\\n";/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "src", "desktop", "startup.ts"), "utf8"), /export const QUIT_LINE = "quit";/, "the shell and the engine agree on the line");
  // quit() (asked first) is the one caller of Engine::quit; RunEvent::Exit only stops
  assert.deepStrictEqual(main.match(/\.quit\(QUIT_GRACE\)/g), [".quit(QUIT_GRACE)"]);
  assert.match(main.slice(main.indexOf("fn quit(app: &AppHandle)")), /^fn quit\(app: &AppHandle\) \{[\s\S]*?confirm_quit[\s\S]*?e\.quit\(QUIT_GRACE\)/);
  const exit = main.slice(main.indexOf("RunEvent::Exit =>"));
  assert.match(exit.slice(0, 200), /e\.stop\(QUIT_GRACE\)/);
});

test("a chat's BROWSER and its marker reach the chat's CLI; only the relayed form opens a page in the running shell", () => {
  const { scrubEnv } = require("../server/child-env");
  const marker = rust("policy.rs").match(/pub const CHAT_MARKER: &str = "([^"]+)"/)[1];
  // child-env.js drops BYX_ names from a chat's environment: the marker must survive it, or every chat's sign-in page opens a Byx window instead
  const env = scrubEnv({ BROWSER: "C:\\PROGRA~1\\BYXDES~1\\byx.exe", [marker]: "1", BYX_LAUNCH_SECRET: "x" });
  assert.strictEqual(env.BROWSER, "C:\\PROGRA~1\\BYXDES~1\\byx.exe");
  assert.strictEqual(env[marker], "1");
  assert.strictEqual(env.BYX_LAUNCH_SECRET, undefined);
  // that the marker is set together with BROWSER is a Rust unit test (src/engine/tests.rs on_windows_the_engine_hands_its_chats_this_program_as_browser_with_the_marker)
  const main = rust("main.rs");
  assert.match(main, /var_os\(policy::CHAT_MARKER\)/, "a one-argument start is a browser open only with the marker");
  assert.match(main, /fn on_second_launch[\s\S]*?start_kind\(args\.get\(1\.\.\)\.unwrap_or\(&\[\]\), false\)/, "the running shell never trusts the marker of a hand-off");
  // the address-only copy opens and exits before the engine or the tray exist
  const setup = main.slice(main.indexOf(".setup(move |app| {"));
  assert.ok(setup.indexOf("open_url.as_deref()") < setup.indexOf("engine::Engine::new"), "open-and-exit comes first in setup");
});

test("macOS: the .app is ad-hoc signed for 13.5 and up (the bundled node's minimum), the native parts are signed, and launchd's bare PATH is filled in", () => {
  const mac = JSON.parse(fs.readFileSync(path.join(tauri, "tauri.macos.conf.json"), "utf8"));
  assert.deepEqual(Object.keys(mac).filter((k) => k !== "$schema"), ["bundle"], "the macOS file only changes how the bundle is made");
  assert.deepEqual(mac.bundle.targets, ["app", "dmg"], "the .app is what updates; the .dmg is for a first install");
  assert.equal(mac.bundle.macOS.signingIdentity, "-", "ad-hoc until Developer ID (spec 11)");
  assert.equal(mac.bundle.macOS.minimumSystemVersion, "13.5");
  assert.equal(JSON.stringify(mac).match(/https?:\/\/(?!schema\.tauri\.app)[^"\s]*/), null, "no remote URL");
  const A = require("../desktop/scripts/assemble");
  for (const f of ["x/prebuilds/darwin-x64/pty.node", "x/prebuilds/darwin-x64/spawn-helper"]) assert.ok(A.isMacNative(f), f);
  for (const f of ["x/lib/index.js", "x/spawn-helper.c"]) assert.ok(!A.isMacNative(f), f);
  // the PATH and LANG rules, and that the engine is started with them, are Rust unit tests (src/engine/rules.rs mac_env, src/engine/tests.rs); the
  // read of the login shell is compiled on macOS only, so it is read here
  assert.match(rust("engine/process.rs"), /login_path: login_shell_path\(\)\.map\(str::to_string\)/);
  // nvm / custom npm prefix CLIs: the login shell's PATH, read once per app start (a OnceLock), with a time limit
  assert.match(rust("engine/process.rs"), /static PATH: std::sync::OnceLock<Option<String>>/);
  assert.match(rust("engine/process.rs"), /\.args\(\["-l", "-i", "-c", rules::LOGIN_PATH_SCRIPT\]\)[\s\S]*?recv_timeout\(LOGIN_SHELL_WAIT\)/);
  assert.match(rust("main.rs"), /RunEvent::Reopen \{ has_visible_windows: false, \.\. \} => open_window\(app\)/);
});

test("Linux packages: tmux is a dependency (chats outlive the engine), and the Depends list stays this one (dpkg -i and rpm -U fetch nothing new)", () => {
  const min = /MIN_VERSION\s*=\s*\[(\d+),\s*(\d+)\]/.exec(fs.readFileSync(path.join(__dirname, "..", "src", "terminals", "tmux.ts"), "utf8"));
  assert.ok(min, "src/terminals/tmux.ts MIN_VERSION");
  assert.deepEqual(conf.bundle.linux.deb.depends, ["tmux (>= " + min[1] + "." + min[2] + ")"], "the oldest tmux the engine uses (older: node-pty, and chats end with the engine)");
  // the rpm bundler writes a Requires string as one package name ("tmux >= 3.2" would need a package of that name), so the rpm cannot say the
  // version; every rpm distribution with webkit2gtk-4.1 ships tmux 3.2 or newer
  assert.deepEqual(conf.bundle.linux.rpm.depends, ["tmux"]);
  assert.equal(conf.bundle.linux.deb.compression, undefined, "the .deb is repacked with xz by the release build (scripts/release/lib.js), not by the bundler");
  const L = require("../scripts/release/lib");
  assert.deepEqual(L.artefacts("linux", "1.4.0").flatMap((a) => a.keys), ["linux-x86_64-deb", "linux-x86_64-rpm"], "the keys the updater looks up for a .deb and an .rpm install");
});

test("Linux updates install through pkexec only: the shell's own install, never the plugin's zenity or sudo fallback", () => {
  const u = rust("update.rs");
  assert.match(u, /Command::new\("\/usr\/bin\/pkexec"\)\.arg\(how\.tool\)\.arg\(how\.arg\)\.arg\(&file\)/);
  assert.match(u, /#\[cfg\(not\(target_os = "linux"\)\)\]\s*let done = update\.install\(&bytes\)/, "the plugin installs everywhere but Linux");
  assert.doesNotMatch(u.replace(/^\s*\/\/.*$/gm, ""), /Command::new\("(sudo|zenity|kdialog)"\)/);
  const p = rust("policy.rs");
  assert.match(p, /tool: "\/usr\/bin\/dpkg", arg: "-i", ext: "deb"/);
  assert.match(p, /tool: "\/usr\/bin\/rpm", arg: "-U", ext: "rpm"/);
  const code = u.replace(/^\s*\/\/.*$/gm, "");
  const at = (s) => { const i = code.indexOf(s); assert.ok(i >= 0, s); return i; };
  assert.ok(at(".download(") < at("linux_plan(&bytes)"), "the download (which checks the signature) comes before the package check");
  assert.ok(at("linux_plan(&bytes)") < at("e.stop_for_update(QUIT_GRACE)"), "the package is checked before the engine (and the chats) are stopped");
  assert.ok(at("e.stop_for_update(QUIT_GRACE)") < at("install_package(&how, &bytes)"), "the engine is stopped before pkexec installs");
  assert.ok(at("e.stop_for_update(QUIT_GRACE)") < at("update.install(&bytes)"), "the engine is stopped before the plugin installs");
});

test("updates: a check or a download that hangs ends by itself, and the claim is released by a drop guard", () => {
  const u = rust("update.rs").replace(/^\s*\/\/.*$/gm, "");
  assert.match(u, /const CHECK_TIMEOUT: Duration = Duration::from_secs\(60\);/);
  assert.match(u, /const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs\(15 \* 60\);/);
  assert.match(u, /app\.updater_builder\(\)\.timeout\(CHECK_TIMEOUT\)\.build\(\)\?\.check\(\)\.await/);
  assert.doesNotMatch(u, /app\.updater\(\)/, "the plugin's own updater() has no timeout");
  const set = u.indexOf("update.timeout = Some(DOWNLOAD_TIMEOUT);");
  assert.ok(set >= 0 && set < u.indexOf(".download("), "the download's limit is set before the download starts");
  assert.match(u, /impl Drop for Claim \{/);
});

/** The body of fn name in Rust source src (from its opening brace to the matching closing one). */
function rustFnBody(src, name) {
  const at = src.search(new RegExp("fn " + name + "\\s*\\("));
  assert.ok(at >= 0, "fn " + name);
  const open = src.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open, i + 1);
  }
  throw new Error("unbalanced fn " + name);
}

// That stop_for_update only closes stdin and never sends the quit line is a Rust unit test (src/engine/tests.rs stop_and_the_update_stop_close_stdin_and_write_nothing).
test("an in-app update keeps tmux chats: the update path stops the engine with stop_for_update, never with Quit's stop", () => {
  const u = rust("update.rs").replace(/^\s*\/\/.*$/gm, "");
  assert.match(u, /e\.stop_for_update\(QUIT_GRACE\)/, "the update path uses the update stop");
  assert.doesNotMatch(u, /\.stop\(/, "the update path never calls Engine::stop (Quit's stop, which may end every chat)");
  assert.doesNotMatch(u, /"quit"|b"quit|quit\\n/, "update.rs never writes the quit line itself");
});

test("the interface scale follows the screen the window is on, is set from Rust on Windows only, and survives an engine restart", () => {
  const main = rust("main.rs");
  const fit = rustFnBody(main, "fit_scale");
  assert.match(fit, /if !cfg!\(windows\) \{\s*return;\s*\}/, "Windows only, checked at run time so every OS compiles the rule");
  assert.match(fit, /let Ok\(Some\((\w+)\)\) = w\.current_monitor\(\) else \{\s*return\s*\};/, "no monitor found: the zoom is left as it is");
  assert.match(fit, /policy::ui_scale\((\w+)\.size\(\)\.width, \1\.size\(\)\.height, \1\.scale_factor\(\)\)/, "the monitor's size and scaling");
  assert.doesNotMatch(fit, /inner_size|outer_size/, "never the window's size: Byx is the same size maximized or not");
  assert.match(fit, /if \*applied == Some\(scale\) \{\s*return;\s*\}/, "set only when it changes");
  assert.match(fit, /\.set_zoom\(scale\)\.is_ok\(\)\s*\{\s*\*applied = Some\(scale\);/, "remembered only once the webview took it");
  assert.equal(main.split(".set_zoom(").length, 2, "one place sets the zoom");
  const build = rustFnBody(main, "build_window");
  assert.match(build, /\.build\(\)[\s\S]*\*applied_scale\(\) = None;[\s\S]*fit_scale\(&/, "a new webview starts at zoom 1: forget the old one's value, then fit");
  const renew = rustFnBody(main, "renew_window");
  const at = (s) => { const i = renew.indexOf(s); assert.ok(i >= 0, "renew_window has " + s); return i; };
  assert.ok(at("set_position(") < at("fit_scale(") && at("fit_scale(") < at(".minimize()"), "renew_window fits once the window is back on its screen, before it is minimized again");
  const events = main.slice(main.indexOf(".on_window_event("), main.indexOf(".build(context())"));
  // Moved: a move between two screens of different size at one display scaling fires no ScaleFactorChanged
  assert.match(events, /WindowEvent::Moved\(_\) \| WindowEvent::ScaleFactorChanged \{ \.\. \} \| WindowEvent::Resized\(_\) => \{[^}]*fit_scale\(/);
  assert.match(events, /WindowEvent::CloseRequested \{ \.\. \}[\s\S]*destroy\(\)/);
  for (const p of cap.permissions) assert.doesNotMatch(p, /webview|zoom/, "no window permission for it");
});
