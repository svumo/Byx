// What a terminal gets for the live browser (terminals.js): the byx-browser MCP file, its pre-approval, and the key: in an owner-only key file the environment names when the tmux
// backend can keep the chat alive across a restart, else (Windows, tmux off, these fake-pty tests) in the environment. Fake pty, no Chrome.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createTerminals, browserGrant } = require("../server/terminals");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");      // never the real ~/.byx/chrome-profiles
const { createLiveBrowser } = require("../v2/livebrowser");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lb-t-"));
function fakePty() { const spawned = []; return { spawned, spawn(file, args, opts) { const h = { file, args, opts }; h.p = { pid: 4000 + spawned.length, onData() {}, onExit() {}, resize() {}, kill() {}, write() {} }; spawned.push(h); return h.p; } }; }
const lb = createLiveBrowser({ slots: ["livetest"], chromeDir: TEST_CHROME_DIR, log() {} });
const rig = (dir, pty, extra) => createTerminals({ pty, claudeBin: "C:\\fake\\claude.exe", dataDir: dir, hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", env: { PATH: "x", USERPROFILE: dir },
  browserMcp: (id, file) => lb.mcpFor(id, { url: "http://127.0.0.1:8601", file, script: "C:\\app\\scripts\\browser-mcp.js", node: "C:\\node\\node.exe" }), ...(extra || {}) });

test("a normal terminal gets the byx-browser MCP file next to the person's own servers (no strict flag), its tools pre-approved; without tmux (Windows) the key is in its environment and no key file is made", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = rig(dir, pty);
  const t = m.create({ cwd, name: "x", permissionMode: "default" });
  const h = pty.spawned[0], a = h.args, f = a[a.indexOf("--mcp-config") + 1];
  assert.equal(f, path.join(dir, t.id + ".browser.mcp.json")); assert.notEqual(a[a.indexOf("--mcp-config") + 2], "--strict-mcp-config", "the account's own MCP servers still load");
  assert.deepEqual(JSON.parse(fs.readFileSync(f, "utf8")).mcpServers["byx-browser"].args, ["C:/app/scripts/browser-mcp.js"]);
  assert.equal(fs.readFileSync(f, "utf8").includes(lb.keyFor(t.id)), false, "the key is not in the MCP file");
  const kf = path.join(dir, t.id + ".browser.key.json"); assert.equal(fs.existsSync(kf), false, "no key file (and so no icacls call on Windows) when no tmux keeps the chat alive");
  assert.equal(h.opts.env.BYX_BROWSER_KEY, lb.keyFor(t.id)); assert.equal(h.opts.env.BYX_BROWSER_URL, "http://127.0.0.1:8601"); assert.equal(h.opts.env.BYX_BROWSER_TERM, t.id); assert.equal(h.opts.env.BYX_BROWSER_FILE, undefined);
  assert.equal(a.join(" ").includes(lb.keyFor(t.id)), false, "never in argv");
  assert.equal(a[a.indexOf("--allowedTools") + 1], "mcp__byx-browser__snapshot,mcp__byx-browser__screenshot,mcp__byx-browser__scroll,mcp__byx-browser__wait_for", "only the read-only browser tools are pre-approved (SG-7)");
  assert.notEqual(h.opts.env.BYX_BROWSER_KEY, lb.keyFor("t99"), "each terminal has its own key");
  const hint = a[a.indexOf("--append-system-prompt") + 1]; assert.match(hint, /mcp__byx-browser__navigate/); assert.match(hint, /Web tab/); assert.match(hint, /do not use a Chrome extension/);
  assert.equal(hint.includes('"'), false, "one plain argument: no quotes to mangle on the command line"); assert.equal(hint.includes("\n"), false);
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});

test("with the tmux backend (keyFile) the grant puts the address and key in an owner-only key file and the environment names only the file", () => {
  const dir = tmp(), seen = [];
  const grant = browserGrant({ browserMcp: (id, file) => { seen.push(file); return lb.mcpFor(id, { url: "http://127.0.0.1:8601", file, script: "C:\\app\\scripts\\browser-mcp.js", node: "node" }); } }, dir, () => {});
  const g = grant({ id: "t5", allowedTools: [] }, false, { keyFile: true }), kf = path.join(dir, "t5.browser.key.json");
  assert.deepEqual(seen, [kf]); assert.deepEqual(g.env, { BYX_BROWSER_FILE: kf, BYX_BROWSER_TERM: "t5" }, "no key, no port in the environment");
  assert.deepEqual(JSON.parse(fs.readFileSync(kf, "utf8")), { url: "http://127.0.0.1:8601", key: lb.keyFor("t5") });
  grant({ id: "t6", allowedTools: [] }, false); assert.equal(seen[1], "", "without keyFile no file is asked for"); assert.equal(fs.existsSync(path.join(dir, "t6.browser.key.json")), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a chat that exits or is removed loses its key file and the live browser forgets it (forget)", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), forgot = [], m = rig(dir, pty, { browserForget: (id) => forgot.push(id) });
  let exit = null; const spawn = pty.spawn; pty.spawn = (f, a, o) => { const p = spawn(f, a, o); p.onExit = (cb) => { exit = cb; }; return p; };
  const t = m.create({ cwd, name: "x", permissionMode: "default" }), kf = path.join(dir, t.id + ".browser.key.json");
  fs.writeFileSync(kf, "{}"); exit({ exitCode: 0 }); assert.equal(fs.existsSync(kf), false, "gone with the process"); assert.deepEqual(forgot, [t.id]);
  fs.writeFileSync(kf, "{}"); m.remove(t.id); assert.equal(fs.existsSync(kf), false, "a removed chat's key file goes with it"); assert.deepEqual(forgot, [t.id, t.id]);
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});

test("livebrowser forget: a forgotten chat's file is not written again by rewrite()", () => {
  const dir = tmp(), l2 = createLiveBrowser({ slots: [], chromeDir: TEST_CHROME_DIR, log() {} }), kf = path.join(dir, "t3.browser.key.json");
  l2.mcpFor("t3", { url: "http://127.0.0.1:1", file: kf, script: "x.js" }); assert.equal(l2.rewrite(), 1);
  l2.forget("t3"); assert.equal(l2.rewrite(), 0, "nothing left to write");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the pre-approval joins a terminal's own allow list instead of replacing it", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = rig(dir, pty);
  m.create({ cwd, name: "x", permissionMode: "default", allowedTools: ["Bash(git status:*)"] });
  const a = pty.spawned[0].args; assert.equal(a.filter((x) => x === "--allowedTools").length, 1, "one flag");
  assert.equal(a[a.indexOf("--allowedTools") + 1], "Bash(git status:*),mcp__byx-browser__snapshot,mcp__byx-browser__screenshot,mcp__byx-browser__scroll,mcp__byx-browser__wait_for");
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});

test("open_my_chrome: the ask rule and the tool flag come together or not at all, and it is never pre-approved", () => {
  const NAME = "mcp__byx-browser__open_my_chrome";
  for (const offered of [true, false]) {
    const dir = tmp(), cwd = tmp(), pty = fakePty(), m = rig(dir, pty, { chromeOffered: () => offered });
    m.create({ cwd, name: "x", permissionMode: "default", allowedTools: [NAME] });
    const h = pty.spawned[0], a = h.args, settings = JSON.parse(a[a.indexOf("--settings") + 1]);
    assert.deepEqual(settings.permissions, offered ? { ask: [NAME] } : undefined);
    assert.equal(h.opts.env.BYX_BROWSER_CHROME, offered ? "1" : undefined);
    assert.equal(a[a.indexOf("--allowedTools") + 1].includes(NAME), false);
    assert.equal(a[a.indexOf("--append-system-prompt") + 1].includes("open_my_chrome"), offered);
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("without the option nothing changes: no MCP flag, no environment", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = createTerminals({ pty, claudeBin: "C:\\fake\\claude.exe", dataDir: dir, hookScript: "C:\\x\\h.js", nodeBin: "C:\\node\\node.exe", env: { PATH: "x", USERPROFILE: dir } });
  m.create({ cwd, name: "p", permissionMode: "default" }); const h = pty.spawned[0];
  assert.equal(h.args.includes("--mcp-config"), false); assert.equal(h.opts.env.BYX_BROWSER_KEY, undefined);
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});
