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
  const { endpoints, ...rest } = conf.plugins.updater;
  assert.equal(JSON.stringify({ ...conf, plugins: { ...conf.plugins, updater: rest } }).match(/https?:\/\/(?!127\.0\.0\.1|ipc\.localhost|schema\.tauri\.app)[^"\s]*/), null, "no remote URL anywhere in the config but the update feed");
  assert.equal(endpoints.length, 1);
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

test("updates: the fixed desktop-updates feed over https, signature and signed version required, no downgrades, no updater API for the window", () => {
  const u = conf.plugins.updater;
  const L = require("../scripts/release/lib");
  assert.deepEqual(u.endpoints, ["https://github.com/svumo/releases-repo/releases/download/desktop-updates/latest.json"]);
  assert.deepEqual(u.endpoints, [L.updatesUrl("svumo/releases-repo")], "the release scripts publish where the app looks");
  assert.equal(u.requireSignedVersion, true, "a signature must name the version latest.json announces (no old artefact under a new number)");
  for (const k of ["allowDowngrades", "dangerousInsecureTransportProtocol", "dangerousAcceptInvalidCerts", "dangerousAcceptInvalidHostnames"]) assert.equal(u[k], undefined, k);
  assert.equal(u.windows.installMode, "passive");
  assert.ok(!JSON.stringify(cap).includes("updater"), "the window gets no updater:* permission (spec 4: checks run from Rust only)");
  assert.equal(conf.bundle.createUpdaterArtifacts, false, "build hosts never hold the update key: artefacts are signed by scripts/release/release.js sign");
  assert.deepEqual(conf.bundle.linux.rpm.compression, { type: "xz", level: 9 });
  assert.match(rust("main.rs"), /tauri_plugin_updater::Builder::new\(\)\.build\(\)/);
  assert.match(rust("update.rs"), /policy::offer_is_newer\(&installed, &update\.version\)/, "the shell's own no-downgrade check runs before the download");
  assert.doesNotMatch(rust("update.rs"), /version_comparator|default_version_comparator/, "the updater's own comparison is not overridden");
});

test("the committed update pubkey is the TEST key, marked as such: the release scripts refuse it unless --test-key", () => {
  const L = require("../scripts/release/lib");
  const u = conf.plugins.updater;
  assert.equal(L.keyId(u.pubkey), L.TEST_KEY_ID);
  assert.ok(L.usesTestKey(conf));
  assert.match(u._TEST_KEY_WARNING, /TEST-ONLY KEY.*MUST be replaced by the owner's real update key.*before any public release/);
  assert.ok(u._TEST_KEY_WARNING.includes(L.TEST_KEY_ID));
  assert.match(Buffer.from(u.pubkey, "base64").toString(), /^untrusted comment: minisign public key: [0-9A-F]{16}\nRW/);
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
  assert.ok(u.indexOf("linux_plan(&bytes)") < u.indexOf("e.stop_for_update(QUIT_GRACE)"), "the package is checked before the engine (and the chats) are stopped");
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

test("an in-app update keeps tmux chats: the update path stops the engine with stop_for_update, which only closes stdin and never sends the quit line", () => {
  const u = rust("update.rs").replace(/^\s*\/\/.*$/gm, ""), e = rust("engine.rs");
  assert.match(u, /e\.stop_for_update\(QUIT_GRACE\)/, "the update path uses the update stop");
  assert.doesNotMatch(u, /\.stop\(/, "the update path never calls Engine::stop (Quit's stop, which may end every chat)");
  assert.doesNotMatch(u, /"quit"|b"quit|quit\\n/, "update.rs never writes the quit line itself");
  // stop_for_update and everything it calls on self: no write to the engine, no quit line
  const body = rustFnBody(e, "stop_for_update"), seen = new Set(["stop_for_update"]), todo = [body];
  while (todo.length) {
    const b = /** @type {string} */ (todo.pop()).replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(b, /quit\\n|"quit"|b"quit|write_all|writeln!|\.write\(/, "the update stop writes nothing to the engine's stdin");
    for (const m of b.matchAll(/self\.(\w+)\(/g)) if (!seen.has(m[1]) && new RegExp("fn " + m[1] + "\\s*\\(").test(e)) { seen.add(m[1]); todo.push(rustFnBody(e, m[1])); }
  }
  assert.ok(seen.has("shut"), "stop_for_update goes through the common stop");
});
