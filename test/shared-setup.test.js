// Share my setup between accounts: links for named items only, never over a real file, MCP as launch flags. Temp folders only; no real account is touched.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createSharedSetup } = require("../v2/shared-setup");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "shr-"));
const rm = (...d) => { for (const x of d) fs.rmSync(x, { recursive: true, force: true }); };
function rig(extra = {}) {
  const root = tmp(), shared = path.join(root, "shared"), mcp = path.join(root, "mcp.json");
  const acc = (id, kind, sub) => ({ id, label: id, kind, folder: path.join(root, sub) });
  const accounts = [acc("a", "claude", "ca"), acc("b", "claude", "cb"), acc("cp", "copilot", "cop"), acc("cx", "codex", "cdx"), { id: "p", label: "p", kind: "api", folder: "" }];
  for (const a of accounts) if (a.folder) fs.mkdirSync(a.folder, { recursive: true });
  fs.mkdirSync(path.join(shared, "skills", "demo"), { recursive: true }); fs.writeFileSync(path.join(shared, "skills", "demo", "SKILL.md"), "---\nname: demo\n---\n");
  fs.writeFileSync(path.join(shared, "instructions.md"), "be brief\n");
  const audits = [];
  const s = createSharedSetup({ file: path.join(root, "data", "shared-setup.json"), dir: shared, home: root, accounts: () => accounts, mcpFile: () => mcp, env: { HAVE: "1" }, dataDir: path.join(root, "terms"), audit: (e) => audits.push(e), ...extra });
  return { root, shared, mcp, accounts, s, audits, rm: () => rm(root) };
}
const canLink = (() => { const d = tmp(); try { fs.mkdirSync(path.join(d, "a")); fs.symlinkSync(path.join(d, "a"), path.join(d, "l"), process.platform === "win32" ? "junction" : "dir"); fs.writeFileSync(path.join(d, "x"), "1"); try { fs.symlinkSync(path.join(d, "x"), path.join(d, "f"), "file"); } catch { fs.linkSync(path.join(d, "x"), path.join(d, "f")); } return true; } catch { return false; } finally { rm(d); } })();

test("off by default: nothing is linked and no MCP flags", () => {
  const r = rig(); try {
    assert.equal(r.s.view().enabled, false);
    assert.deepEqual(r.s.mcpFlags("claude", "x"), []);
    assert.equal(fs.existsSync(path.join(r.accounts[0].folder, "CLAUDE.md")), false);
  } finally { r.rm(); }
});

test("ticking links the named items into every account of the three tools, and nothing else", { skip: !canLink && "this PC does not allow links" }, () => {
  const r = rig(); try {
    const out = r.s.set({ enabled: true }, "me");
    assert.equal(out.problems.length, 0, JSON.stringify(out.problems));
    for (const [folder, name] of [["ca", "CLAUDE.md"], ["cb", "CLAUDE.md"], ["cop", "copilot-instructions.md"], ["cdx", "AGENTS.md"]]) assert.equal(fs.readFileSync(path.join(r.root, folder, name), "utf8"), "be brief\n", folder);
    for (const f of ["ca", "cb", "cop", "cdx"]) assert.ok(fs.existsSync(path.join(r.root, f, "skills", "demo", "SKILL.md")), f);
    assert.ok(!fs.existsSync(path.join(r.accounts[0].folder, "agents")), "no source folder, no link");
    assert.deepEqual(fs.readdirSync(r.accounts[2].folder).sort(), ["copilot-instructions.md", "skills"]);
    assert.ok(r.audits.some((e) => e.event === "shared_link"));
    assert.equal(r.s.view().accounts.find((a) => a.id === "a").rows.find((x) => x.item === "instructions").state, "shared");
  } finally { r.rm(); }
});

test("a real file or folder already there is kept, never replaced", { skip: !canLink && "this PC does not allow links" }, () => {
  const r = rig(); try {
    fs.writeFileSync(path.join(r.accounts[0].folder, "CLAUDE.md"), "mine");
    fs.mkdirSync(path.join(r.accounts[1].folder, "skills")); fs.writeFileSync(path.join(r.accounts[1].folder, "skills", "own.txt"), "x");
    const out = r.s.set({ enabled: true });
    assert.ok(out.kept >= 2);
    assert.equal(fs.readFileSync(path.join(r.accounts[0].folder, "CLAUDE.md"), "utf8"), "mine");
    assert.deepEqual(fs.readdirSync(path.join(r.accounts[1].folder, "skills")), ["own.txt"]);
    const v = r.s.view().accounts;
    assert.equal(v[0].rows.find((x) => x.item === "instructions").state, "own");
    assert.equal(v[1].rows.find((x) => x.item === "skills").state, "own");
  } finally { r.rm(); }
});

test("a link of your own that points somewhere else is kept", { skip: !canLink && "this PC does not allow links" }, () => {
  const r = rig(); try {
    const other = path.join(r.root, "other"); fs.mkdirSync(other);
    fs.symlinkSync(other, path.join(r.accounts[0].folder, "skills"), process.platform === "win32" ? "junction" : "dir");
    r.s.set({ enabled: true });
    assert.equal(r.s.view().accounts[0].rows.find((x) => x.item === "skills").state, "linked-other");
    assert.equal(fs.realpathSync(path.join(r.accounts[0].folder, "skills")), fs.realpathSync(other));
  } finally { r.rm(); }
});

test("unticking removes only the links into the shared folder; the shared files and your own files stay", { skip: !canLink && "this PC does not allow links" }, () => {
  const r = rig(); try {
    fs.writeFileSync(path.join(r.accounts[1].folder, "CLAUDE.md"), "mine");
    r.s.set({ enabled: true });
    const out = r.s.set({ enabled: false });
    assert.ok(out.removed >= 4);
    assert.equal(fs.existsSync(path.join(r.accounts[0].folder, "CLAUDE.md")), false);
    assert.equal(fs.existsSync(path.join(r.accounts[0].folder, "skills")), false);
    assert.equal(fs.readFileSync(path.join(r.accounts[1].folder, "CLAUDE.md"), "utf8"), "mine");
    assert.equal(fs.readFileSync(path.join(r.shared, "instructions.md"), "utf8"), "be brief\n");
    assert.ok(fs.existsSync(path.join(r.shared, "skills", "demo", "SKILL.md")));
  } finally { r.rm(); }
});

test("a single item can be switched off: it is not linked", { skip: !canLink && "this PC does not allow links" }, () => {
  const r = rig(); try {
    r.s.set({ enabled: true, items: { skills: false } });
    assert.equal(fs.existsSync(path.join(r.accounts[0].folder, "skills")), false);
    assert.ok(fs.existsSync(path.join(r.accounts[0].folder, "CLAUDE.md")));
    assert.equal(r.s.view().accounts[0].rows.some((x) => x.item === "skills"), false);
  } finally { r.rm(); }
});

test("saving instructions writes the shared file (LF) and links it into an account that has none", { skip: !canLink && "this PC does not allow links" }, () => {
  const r = rig(); try {
    fs.rmSync(path.join(r.shared, "instructions.md"));
    r.s.set({ enabled: true });
    assert.equal(fs.existsSync(path.join(r.accounts[0].folder, "CLAUDE.md")), false, "no source yet, no link");
    r.s.saveInstructions("one\r\ntwo");
    assert.equal(fs.readFileSync(path.join(r.accounts[0].folder, "CLAUDE.md"), "utf8"), "one\ntwo");
    assert.throws(() => r.s.saveInstructions("x".repeat(20001)), /over 20000/);
    assert.throws(() => r.s.saveInstructions(5), /required/);
  } finally { r.rm(); }
});

test("import copies one account's own file once; it refuses to overwrite shared instructions unless told to", () => {
  const r = rig(); try {
    fs.writeFileSync(path.join(r.accounts[3].folder, "AGENTS.md"), "from codex");
    assert.throws(() => r.s.importInstructions("cx"), (e) => e.code === "exists");
    r.s.importInstructions("cx", { overwrite: true });
    assert.equal(fs.readFileSync(path.join(r.shared, "instructions.md"), "utf8"), "from codex");
    assert.throws(() => r.s.importInstructions("b", { overwrite: true }), (e) => e.code === "missing");
    assert.throws(() => r.s.importInstructions("../../etc"), /no such account/);
    assert.throws(() => r.s.importInstructions("p", { overwrite: true }), /no such account/);
  } finally { r.rm(); }
});

test("MCP flags: Claude gets everything it can expand, Copilot and Codex only servers with no secret", () => {
  const r = rig(); try {
    fs.writeFileSync(r.mcp, JSON.stringify({ mcpServers: {
      plain: { command: "node", args: ["-e", "1"] },
      remote: { url: "https://example.com/mcp" },
      keyed: { command: "node", args: ["s.js"], env: { TOKEN: "${TOKEN_NOT_SET}" } },
      ok_env: { url: "https://x.example/mcp", headers: { Authorization: "Bearer ${HAVE}" } },
    } }));
    r.s.set({ enabled: true });
    const cl = r.s.mcpFlags("claude", "t1"); assert.equal(cl[0], "--mcp-config");
    const cj = JSON.parse(fs.readFileSync(cl[1], "utf8")).mcpServers; assert.deepEqual(Object.keys(cj).sort(), ["ok_env", "plain", "remote"]);
    const cp = r.s.mcpFlags("copilot", "t2"); assert.equal(cp[0], "--additional-mcp-config"); assert.ok(cp[1].startsWith("@"));
    const pj = JSON.parse(fs.readFileSync(cp[1].slice(1), "utf8")).mcpServers; assert.deepEqual(Object.keys(pj).sort(), ["plain", "remote"]);
    assert.deepEqual(pj.plain, { type: "local", command: "node", args: ["-e", "1"], tools: ["*"] });
    assert.deepEqual(pj.remote, { type: "http", url: "https://example.com/mcp", tools: ["*"] });
    const cx = r.s.mcpFlags("codex", "t3");
    assert.deepEqual(cx, ["-c", 'mcp_servers.plain.command="node"', "-c", 'mcp_servers.plain.args=["-e","1"]', "-c", 'mcp_servers.remote.url="https://example.com/mcp"']);
    const view = r.s.view().mcp.servers.find((x) => x.name === "keyed");
    assert.equal(view.claude, false); assert.equal(view.copilot, false); assert.match(view.why, /TOKEN_NOT_SET/);
    assert.match(r.s.view().mcp.servers.find((x) => x.name === "ok_env").why, /secret/);
  } finally { r.rm(); }
});

test("MCP flags: off when the tick is off, when the MCP item is off, or when there is no MCP file", () => {
  const r = rig(); try {
    assert.deepEqual(r.s.mcpFlags("claude", "t"), []);
    r.s.set({ enabled: true });
    assert.deepEqual(r.s.mcpFlags("claude", "t"), [], "no file");
    fs.writeFileSync(r.mcp, JSON.stringify({ mcpServers: { plain: { command: "node" } } }));
    assert.equal(r.s.mcpFlags("claude", "t").length, 2);
    r.s.set({ items: { mcp: false } });
    assert.deepEqual(r.s.mcpFlags("claude", "t"), []);
    assert.deepEqual(r.s.mcpFlags("api", "t"), []);
  } finally { r.rm(); }
});

test("the choice is remembered across a restart, and a bad file means the defaults", () => {
  const r = rig(); try {
    r.s.set({ enabled: true, items: { commands: false } });
    const again = createSharedSetup({ file: path.join(r.root, "data", "shared-setup.json"), dir: r.shared, accounts: () => [], mcpFile: () => r.mcp });
    assert.equal(again.state().enabled, true); assert.equal(again.state().items.commands, false); assert.equal(again.state().items.skills, true);
    fs.writeFileSync(path.join(r.root, "data", "shared-setup.json"), "{nope");
    assert.equal(createSharedSetup({ file: path.join(r.root, "data", "shared-setup.json"), dir: r.shared, accounts: () => [], mcpFile: () => r.mcp }).state().enabled, false);
  } finally { r.rm(); }
});
