// What a terminal gets for the live browser (terminals.js): the pi-browser MCP file, its pre-approval, and the key only in the environment. Fake pty, no Chrome.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createTerminals } = require("../terminals");
const { createLiveBrowser } = require("../v2/livebrowser");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lb-t-"));
function fakePty() { const spawned = []; return { spawned, spawn(file, args, opts) { const h = { file, args, opts }; h.p = { pid: 4000 + spawned.length, onData() {}, onExit() {}, resize() {}, kill() {}, write() {} }; spawned.push(h); return h.p; } }; }
const lb = createLiveBrowser({ slots: ["livetest"], log() {} });
const rig = (dir, pty, extra) => createTerminals({ pty, claudeBin: "C:\\fake\\claude.exe", dataDir: dir, hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", env: { PATH: "x", USERPROFILE: dir },
  browserMcp: (id) => lb.mcpFor(id, { url: "http://127.0.0.1:8601", script: "C:\\app\\scripts\\browser-mcp.js", node: "C:\\node\\node.exe" }), ...(extra || {}) });

test("a normal terminal gets the pi-browser MCP file next to the person's own servers (no strict flag), its tools pre-approved, and the key only in its environment", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = rig(dir, pty);
  const t = m.create({ cwd, name: "x", permissionMode: "default" });
  const h = pty.spawned[0], a = h.args, f = a[a.indexOf("--mcp-config") + 1];
  assert.equal(f, path.join(dir, t.id + ".browser.mcp.json")); assert.notEqual(a[a.indexOf("--mcp-config") + 2], "--strict-mcp-config", "the account's own MCP servers still load");
  assert.deepEqual(JSON.parse(fs.readFileSync(f, "utf8")).mcpServers["pi-browser"].args, ["C:/app/scripts/browser-mcp.js"]);
  assert.equal(fs.readFileSync(f, "utf8").includes(lb.keyFor(t.id)), false, "the key is not in the file");
  assert.equal(h.opts.env.PI_BROWSER_KEY, lb.keyFor(t.id)); assert.equal(h.opts.env.PI_BROWSER_TERM, t.id); assert.equal(h.opts.env.PI_BROWSER_URL, "http://127.0.0.1:8601");
  assert.equal(a[a.indexOf("--allowedTools") + 1], "mcp__pi-browser");
  assert.notEqual(h.opts.env.PI_BROWSER_KEY, lb.keyFor("t99"), "each terminal has its own key");
  const hint = a[a.indexOf("--append-system-prompt") + 1]; assert.match(hint, /mcp__pi-browser__navigate/); assert.match(hint, /Web tab/); assert.match(hint, /do not use a Chrome extension/);
  assert.equal(hint.includes('"'), false, "one plain argument: no quotes to mangle on the command line"); assert.equal(hint.includes("\n"), false);
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});

test("the pre-approval joins a terminal's own allow list instead of replacing it", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = rig(dir, pty);
  m.create({ cwd, name: "x", permissionMode: "default", allowedTools: ["Bash(git status:*)"] });
  const a = pty.spawned[0].args; assert.equal(a.filter((x) => x === "--allowedTools").length, 1, "one flag");
  assert.equal(a[a.indexOf("--allowedTools") + 1], "Bash(git status:*),mcp__pi-browser");
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});

test("a workflow step that pinned its own MCP servers gets no browser and no pre-approval", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = rig(dir, pty);
  m.create({ cwd, name: "w", permissionMode: "acceptEdits", source: "workflow", mcp: { mcpServers: { "web-reader": { type: "http", url: "https://h/mcp" } } } });
  const a = pty.spawned[0].args; assert.equal(a[a.indexOf("--mcp-config") + 2], "--strict-mcp-config");
  assert.equal(fs.readFileSync(a[a.indexOf("--mcp-config") + 1], "utf8").includes("pi-browser"), false); assert.equal(a.includes("--allowedTools"), false);
  assert.equal(pty.spawned[0].opts.env.PI_BROWSER_KEY, undefined); assert.equal(a.includes("--append-system-prompt"), false, "nothing about a browser it does not have");
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});

test("without the option nothing changes: no MCP flag, no environment", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = createTerminals({ pty, claudeBin: "C:\\fake\\claude.exe", dataDir: dir, hookScript: "C:\\x\\h.js", nodeBin: "C:\\node\\node.exe", env: { PATH: "x", USERPROFILE: dir } });
  m.create({ cwd, name: "p", permissionMode: "default" }); const h = pty.spawned[0];
  assert.equal(h.args.includes("--mcp-config"), false); assert.equal(h.opts.env.PI_BROWSER_KEY, undefined);
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});
