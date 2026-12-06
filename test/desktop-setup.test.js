// Byx Setup (desktop/setup): the branded Windows installer in front of Byx Desktop's NSIS installer. No Rust toolchain needed: these read the config,
// the capability, the screens and the sources. Setup's own rules (screens, folders, progress, causes, data removal) are Rust unit tests (cargo test in
// desktop/setup/src-tauri, src/model.rs).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");

const root = path.join(__dirname, "..");
const setup = path.join(root, "desktop", "setup");
const tauri = path.join(setup, "src-tauri");
const read = (...p) => fs.readFileSync(path.join(...p), "utf8");
const json = (...p) => JSON.parse(read(...p));
const COMMANDS = ["close", "copy_details", "install", "open_byx", "pick_folder", "uninstall"];
const listOf = (src, re, what) => { const m = re.exec(src); assert.ok(m, what); return m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean).sort(); };
function walk(d) {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    if (["target", "gen", "fonts", "node_modules", "permissions"].includes(e.name)) return [];
    return e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)];
  });
}

test("Byx Setup is one small window: 540x420, no OS frame, not resizable, centred, with the shared Byx version", () => {
  const conf = json(tauri, "tauri.conf.json");
  assert.equal(conf.productName, "Byx Setup");
  assert.equal(conf.identifier, "io.github.svumo.byx.setup");
  assert.equal(path.resolve(tauri, conf.version), path.join(root, "package.json"), "the one shared Byx version, as Byx Desktop's own");
  assert.equal((/^version = "([^"]+)"/m.exec(read(tauri, "Cargo.toml")) || [])[1], json(root, "package.json").version, "Cargo.toml says the same");
  assert.equal(conf.app.windows.length, 1);
  const w = conf.app.windows[0];
  assert.deepEqual([w.width, w.height, w.decorations, w.resizable, w.center], [540, 420, false, false, true]);
  assert.equal(w.theme, undefined, "the theme follows Windows");
  assert.equal(conf.build.devUrl, undefined);
  assert.equal(path.resolve(tauri, conf.build.frontendDist), path.join(setup, "ui"));
  assert.equal(conf.bundle.active, false, "Setup is a bare exe: no installer for the installer");
});

test("hardening as in Byx Desktop: isolation, a self-only CSP, no remote URL, no plugin API, only Setup's own commands", () => {
  const conf = json(tauri, "tauri.conf.json"), cap = json(tauri, "capabilities", "default.json");
  assert.deepEqual(conf.app.security.pattern, { use: "isolation", options: { dir: "../isolation" } });
  assert.notEqual(conf.app.withGlobalTauri, true);
  assert.equal(conf.app.security.assetProtocol, undefined);
  assert.equal(conf.plugins, undefined, "no plugin is configured");
  const dir = Object.fromEntries(conf.app.security.csp.split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  for (const k of ["default-src", "script-src", "style-src", "font-src"]) assert.deepEqual(dir[k], ["'self'"], k);
  for (const [k, v] of Object.entries(dir)) for (const s of v) assert.ok(["'self'", "'none'", "data:", "ipc:", "http://ipc.localhost"].includes(s), k + " allows " + s);
  assert.equal(dir["frame-src"], undefined, "Tauri adds the isolation frame's origin to default-src, which a frame-src would override");
  assert.equal(JSON.stringify(conf).match(/https?:\/\/(?!ipc\.localhost|schema\.tauri\.app)[^"\s]*/), null, "no remote URL in the config");
  assert.deepEqual(conf.app.security.capabilities, ["default"]);
  assert.equal(cap.remote, undefined);
  assert.deepEqual(cap.permissions.map((p) => p.replace(/^allow-/, "").replace(/-/g, "_")).sort(), COMMANDS);
  for (const p of cap.permissions) assert.match(p, /^allow-[a-z-]+$/, "no plugin permission: " + p);
  assert.deepEqual(listOf(read(tauri, "build.rs"), /\.commands\(&\[([^\]]*)\]\)/, "build.rs commands"), COMMANDS);
  assert.deepEqual(listOf(read(tauri, "src", "main.rs"), /generate_handler!\[([^\]]*)\]/, "generate_handler!"), COMMANDS);
  assert.equal((read(tauri, "src", "main.rs").match(/#\[tauri::command\]/g) || []).length, COMMANDS.length, "no command outside the list");
  const iso = read(setup, "isolation", "index.js");
  assert.match(iso, /window\.__TAURI_ISOLATION_HOOK__ = /);
  for (const c of COMMANDS) assert.match(iso, new RegExp("\\b" + c + ": "), "the isolation hook checks " + c);
});

test("the screens keep the approved prototype's copy", () => {
  const html = read(setup, "ui", "index.html");
  const screen = (id) => { const m = new RegExp('<section[^>]*data-screen="' + id + '"[\\s\\S]*?</section>').exec(html); assert.ok(m, "screen " + id); return m[0]; };
  for (const [id, copy] of [
    ["welcome", ["Install Byx", "One home for all your coding-agent accounts: Claude Code, Copilot and Codex, with shared memory and projects.", "Install location", "Browse", ">Install<", "No admin rights needed.", "Remove Byx"]],
    ["working", ["Installing Byx", "Unpack Byx Desktop", "Install the engine and Node 24", "Add the Start menu shortcut", "Register for updates"]],
    ["done", ["Byx is ready", "Find it in the Start menu any time.", "Start Byx when I sign in", "Open Byx", ">Close<"]],
    ["uninstall", ["Remove Byx?", "This removes Byx Desktop from this PC. Your coding CLIs, their sign-ins and your project folders are not touched.", "Also remove Byx's chats, memory and settings on this PC", ">Remove<", ">Cancel<"]],
    ["error", ["Byx wasn't installed", "Try again", "Copy details"]],
  ]) for (const c of /** @type {string[]} */ (copy)) assert.ok(screen(/** @type {string} */ (id)).includes(c), id + ": " + c);
  assert.ok(html.includes("github.com/svumo/Byx"), "the footer");
  const model = read(tauri, "src", "model.rs"), js = read(setup, "ui", "setup.js");
  assert.ok(model.includes("Byx is still running. Close it from the tray, then try again."));
  assert.ok(js.includes("Reinstall"));
  assert.ok(model.includes("is already installed. This Setup holds"), "the newer-version message");
});

test("fonts are local, copied in at build time, and nothing on the screens loads from elsewhere", () => {
  const css = read(setup, "ui", "setup.css"), html = read(setup, "ui", "index.html"), js = read(setup, "ui", "setup.js");
  const urls = [...css.matchAll(/url\(\s*["']?([^"')]+)/g)].map((m) => m[1]);
  assert.deepEqual(urls.sort(), ["fonts/Inter-variable.woff2", "fonts/JetBrainsMono.woff2"]);
  const build = read(tauri, "build.rs");
  for (const f of urls.map((u) => path.basename(u))) {
    assert.ok(build.includes(f), "build.rs copies " + f);
    assert.ok(fs.existsSync(path.join(root, "docs", "design", "byx-design-system", "fonts", f)));
  }
  assert.match(read(root, ".gitignore"), /^desktop\/setup\/ui\/fonts\/$/m, "the copies are not committed");
  for (const [name, src] of [["css", css], ["html", html], ["js", js]]) assert.doesNotMatch(src, /(src|href)=["']https?:|@import|fonts\.googleapis|fetch\(/, name);
  assert.doesNotMatch(html, /\sstyle=|\son\w+=|<script>/, "no inline style, handler or script: the CSP is self-only");
});

test("Setup installs the program Byx Desktop's installer really writes, under the Desktop's own names", () => {
  const model = read(tauri, "src", "model.rs"), desk = json(root, "desktop", "src-tauri", "tauri.conf.json");
  const cargo = read(root, "desktop", "src-tauri", "Cargo.toml");
  const bin = desk.mainBinaryName || /^name = "([^"]+)"/m.exec(cargo)[1];
  const konst = (n) => (new RegExp('pub const ' + n + ': &str = "([^"]+)"').exec(model) || [])[1];
  assert.equal(konst("MAIN_EXE"), bin + ".exe");
  assert.equal(konst("PRODUCT_NAME"), desk.productName, "the uninstall key, the shortcut and the Run value are named after it");
  assert.equal(konst("DATA_DIR_NAME"), /pub const DATA_DIR_NAME: &str = "([^"]+)"/.exec(read(root, "desktop", "src-tauri", "src", "policy.rs"))[1]);
  assert.equal(desk.bundle.windows.nsis.installMode, "currentUser");
});

test("Q3: Byx Desktop gains no uninstall command, and Setup never kills a process or takes a silent flag", () => {
  const policy = read(root, "desktop", "src-tauri", "src", "policy.rs");
  assert.doesNotMatch(/pub const COMMANDS: \[&str; \d+\] = \[([^\]]*)\]/.exec(policy)[1], /uninstall/);
  assert.doesNotMatch(read(root, "desktop", "src-tauri", "build.rs"), /"[a-z_]*uninstall[a-z_]*"/);
  const rust = ["main.rs", "win.rs", "model.rs"].map((f) => read(tauri, "src", f).split("#[cfg(test)]")[0]).join("\n");
  assert.doesNotMatch(rust, /TerminateProcess|taskkill|PROCESS_TERMINATE|\.kill\(\)/, "Q4: never kills");
  assert.doesNotMatch(rust, /"--(silent|quiet|update|passive|yes)"/, "no automation flag");
});

test("no private-layer name or personal data under desktop/setup", () => {
  // the prepush scan's own list is the owner's local denylist (BYX_DENYLIST or scripts/.pii-denylist.txt); the words below are the private layer's own
  const file = process.env.BYX_DENYLIST || path.join(root, "scripts", ".pii-denylist.txt");
  const deny = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => new RegExp(l, "i")) : [];
  const words = [/\bworkflows?\b/i, /private-app/i, /private-repo/i, /\.ts\.net/i, /\btailnet\b/i, /account[ -]?pool/i, /usage[ -]poll/i];
  const files = walk(setup).filter((f) => !/\.(png|ico|woff2?|lock)$/.test(f));
  assert.ok(files.length >= 9);
  files.forEach((f) => read(f).split(/\r?\n/).forEach((line, i) => {
    [...words, ...deny].forEach((re, k) => assert.ok(!re.test(line), path.relative(root, f) + ":" + (i + 1) + " matches private-name rule " + k));
  }));
});

test("no em dash in any Byx Setup text: the UI, the window config, the Rust strings, the docs", () => {
  const files = [...walk(setup).filter((f) => /\.(html|css|js|json|rs|toml|md)$/.test(f)), path.join(root, "docs", "adr", "0001-byx-setup-wraps-nsis.md")];
  assert.ok(files.some((f) => f.endsWith("index.html")) && files.some((f) => f.endsWith("model.rs")) && files.some((f) => f.endsWith("win.rs")), "the scan sees the UI and the Rust sources");
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    assert.doesNotMatch(src, /\u2014|&mdash;|&#8212;|&#x2014;|\\u2014|\\u\{2014\}/i, path.relative(root, f) + " has an em dash: use a full stop, comma or colon");
  }
  assert.ok(read(setup, "ui", "index.html").includes('>No admin rights needed.<'), "the line under the Install button");
});
