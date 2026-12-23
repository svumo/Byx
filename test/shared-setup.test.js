// Share my setup between accounts: links for named items only, never over a real file, MCP as launch flags. Temp folders only; no real account is touched.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createSharedSetup, projectRoot } = require("../v2/shared-setup");
const { slugOf } = require("../v2/claude-memory");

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
  // Project memory: the store folder (mem) is not made here, and "the OS temp folder" is a folder of the rig's, because the whole rig lives in the real one
  const mem = path.join(root, "mem"), tmpDir = path.join(root, "ostmp");
  const make = () => createSharedSetup({ file: path.join(root, "data", "shared-setup.json"), dir: shared, home: root, accounts: () => accounts, mcpFile: () => mcp, memoryDir: mem, memoryGit: false, tmpDir, env: { HAVE: "1" }, dataDir: path.join(root, "terms"), audit: (e) => audits.push(e), ...extra });
  const s = make(); s.slug = slugOf;
  return { root, shared, mcp, mem, tmpDir, accounts, s, audits, again: () => { const x = make(); x.slug = slugOf; return x; }, rm: () => rm(root) };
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

// ---- Project memory (Claude accounts): <folder>/projects/<slug>/memory -> <memory store>/<slug>. The rig's store folder (r.mem) is not there until a test makes it.
const SLUG = "-home-you-projects-myapp", LINK = process.platform === "win32" ? "junction" : "dir";
const memOf = (r, i, slug = SLUG) => path.join(r.accounts[i].folder, "projects", slug, "memory");
const hubNote = (r, slug = SLUG, name = "one.md", text = "from the store\n") => { fs.mkdirSync(path.join(r.mem, slug), { recursive: true }); fs.writeFileSync(path.join(r.mem, slug, name), text); };
const project = (r, i, slug = SLUG) => fs.mkdirSync(path.join(r.accounts[i].folder, "projects", slug), { recursive: true });
const isLinkTo = (p, to) => fs.lstatSync(p).isSymbolicLink() && fs.realpathSync(p) === fs.realpathSync(to);
const memOnSet = { enabled: true, items: { memory: true } };

test("Project memory is off by default, also on an install that already has shared setup on: nothing is listed or linked", { skip: !canLink && "this PC does not allow links" }, () => {
  const r = rig(); try {
    assert.equal(r.s.state().items.memory, false);
    hubNote(r); project(r, 0);
    fs.mkdirSync(path.join(r.root, "data"), { recursive: true });
    fs.writeFileSync(path.join(r.root, "data", "shared-setup.json"), JSON.stringify({ enabled: true, items: { instructions: true, skills: true, commands: true, agents: true, mcp: true } }));
    const up = r.again();
    assert.equal(up.state().enabled, true); assert.equal(up.state().items.memory, false, "a saved file without the key reads as off");
    up.recheck();
    assert.equal(fs.existsSync(memOf(r, 0)), false);
    assert.equal(up.linkMemory("a", path.join(r.root, "work")), false);
    assert.equal(fs.existsSync(path.join(r.accounts[0].folder, "projects", up.slug(path.join(r.root, "work")))), false);
    const v = up.view(); assert.equal(v.memory, undefined); assert.equal(v.accounts[0].memory, undefined);
    up.set({ enabled: false }); assert.equal(fs.existsSync(path.join(r.mem, SLUG, "one.md")), true);
  } finally { r.rm(); }
});

test("Project memory on: two Claude accounts end on the same store folder; Copilot and Codex are untouched", { skip: !canLink && "this PC does not allow links" }, () => {
  const r = rig(); try {
    hubNote(r); project(r, 0); project(r, 1); project(r, 2); project(r, 3);
    const out = r.s.set(memOnSet, "me");
    assert.equal(out.problems.length, 0, JSON.stringify(out.problems));
    for (const i of [0, 1]) assert.ok(isLinkTo(memOf(r, i), path.join(r.mem, SLUG)), "account " + i);
    assert.equal(fs.readFileSync(path.join(memOf(r, 1), "one.md"), "utf8"), "from the store\n");
    fs.writeFileSync(path.join(memOf(r, 0), "two.md"), "learned on a\n");
    assert.equal(fs.readFileSync(path.join(memOf(r, 1), "two.md"), "utf8"), "learned on a\n", "what one account learns, the other reads");
    for (const i of [2, 3]) assert.deepEqual(fs.readdirSync(path.join(r.accounts[i].folder, "projects", SLUG)), [], "account " + i);
    const v = r.s.view();
    assert.deepEqual(v.accounts[0].memory, { store: true, shared: 1, own: 0, other: 0, missing: 0 });
    assert.equal(v.accounts[2].memory, undefined); assert.equal(v.memory.available, true);
    assert.ok(r.audits.some((e) => e.event === "shared_link" && e.item === "memory" && e.account === "b"));
    assert.equal(r.s.recheck().linked, 0, "a second look links nothing more");
  } finally { r.rm(); }
});

test("Project memory never replaces notes: a folder with notes is kept, an empty one is replaced, your own link is kept", { skip: !canLink && "this PC does not allow links" }, () => {
  const r = rig(); try {
    hubNote(r); hubNote(r, "-p-two"); hubNote(r, "-p-three");
    fs.mkdirSync(memOf(r, 0), { recursive: true }); fs.writeFileSync(path.join(memOf(r, 0), "mine.md"), "mine\n");
    fs.mkdirSync(memOf(r, 0, "-p-two"), { recursive: true });
    const other = path.join(r.root, "elsewhere"); fs.mkdirSync(other); project(r, 0, "-p-three"); fs.symlinkSync(other, memOf(r, 0, "-p-three"), LINK);
    const out = r.s.set(memOnSet);
    assert.deepEqual(fs.readdirSync(memOf(r, 0)), ["mine.md"]); assert.equal(fs.lstatSync(memOf(r, 0)).isSymbolicLink(), false);
    assert.ok(isLinkTo(memOf(r, 0, "-p-two"), path.join(r.mem, "-p-two")), "the empty folder became the link");
    assert.ok(isLinkTo(memOf(r, 0, "-p-three"), other), "a link of your own stays");
    assert.ok(out.kept >= 2);
    assert.deepEqual(r.s.view().accounts[0].memory, { store: true, shared: 1, own: 1, other: 1, missing: 0 });
  } finally { r.rm(); }
});

test("linkMemory at a chat's start: makes the project folder and the hub, and does nothing when off, for a provider, for a temp folder or for another tool", { skip: !canLink && "this PC does not allow links" }, () => {
  const r = rig(); try {
    fs.mkdirSync(r.mem); const work = path.join(r.root, "work"); fs.mkdirSync(work);
    assert.equal(r.s.linkMemory("a", work), false, "off");
    r.s.set(memOnSet);
    const slug = r.s.slug(work);
    assert.equal(r.s.linkMemory("p", work), false, "a provider added in Settings");
    assert.equal(r.s.linkMemory("cp", work), false, "Copilot");
    assert.equal(r.s.linkMemory("nobody", work), false);
    assert.equal(r.s.linkMemory("a", path.join(r.tmpDir, "scratch", "x")), false, "under the temp folder");
    assert.deepEqual(fs.readdirSync(r.mem), [], "no hub so far"); assert.equal(fs.existsSync(path.join(r.accounts[0].folder, "projects")), false);
    assert.equal(r.s.linkMemory("a", work), true);
    assert.ok(isLinkTo(memOf(r, 0, slug), path.join(r.mem, slug)));
    assert.equal(r.s.linkMemory("a", work), false, "already linked");
    assert.equal(r.s.linkMemory("b", work), true); assert.equal(fs.realpathSync(memOf(r, 1, slug)), fs.realpathSync(memOf(r, 0, slug)));
    fs.mkdirSync(memOf(r, 0, r.s.slug(path.join(r.root, "w2"))), { recursive: true }); fs.writeFileSync(path.join(memOf(r, 0, r.s.slug(path.join(r.root, "w2"))), "n.md"), "kept\n");
    assert.equal(r.s.linkMemory("a", path.join(r.root, "w2")), false); assert.equal(fs.readFileSync(path.join(memOf(r, 0, r.s.slug(path.join(r.root, "w2"))), "n.md"), "utf8"), "kept\n");
  } finally { r.rm(); }
});

test("linkMemory in a git worktree, or a folder inside a repo, uses the main checkout's project", { skip: !canLink && "this PC does not allow links" }, () => {
  const r = rig(); try {
    fs.mkdirSync(r.mem);
    const main = path.join(r.root, "repo"), wt = path.join(r.root, "wt", "feature"), gd = path.join(main, ".git", "worktrees", "feature");
    fs.mkdirSync(gd, { recursive: true }); fs.mkdirSync(path.join(wt, "src"), { recursive: true }); fs.mkdirSync(path.join(main, "docs"));
    fs.writeFileSync(path.join(gd, "HEAD"), "ref: refs/heads/feature\n"); fs.writeFileSync(path.join(gd, "commondir"), "../..\n"); fs.writeFileSync(path.join(wt, ".git"), "gitdir: " + gd + "\n");
    assert.equal(projectRoot(wt), main); assert.equal(projectRoot(path.join(wt, "src")), main); assert.equal(projectRoot(path.join(main, "docs")), main);
    assert.equal(projectRoot(path.join(r.root, "plain")), path.join(r.root, "plain"), "no repo: the folder itself");
    r.s.set(memOnSet);
    assert.equal(r.s.linkMemory("a", path.join(wt, "src")), true);
    assert.deepEqual(fs.readdirSync(path.join(r.accounts[0].folder, "projects")), [r.s.slug(main)]);
    assert.deepEqual(fs.readdirSync(r.mem), [r.s.slug(main)]);
  } finally { r.rm(); }
});

test("a recheck makes no hub and no link for a project without notes anywhere, and links one whose notes are in another account", { skip: !canLink && "this PC does not allow links" }, () => {
  const r = rig(); try {
    fs.mkdirSync(r.mem); project(r, 0, "-p-empty"); project(r, 1, "-p-empty"); fs.mkdirSync(memOf(r, 1, "-p-empty"));
    fs.mkdirSync(memOf(r, 0, "-p-a"), { recursive: true }); fs.writeFileSync(path.join(memOf(r, 0, "-p-a"), "n.md"), "a\n"); project(r, 1, "-p-a");
    r.s.set(memOnSet); r.s.recheck();
    assert.deepEqual(fs.readdirSync(r.mem), ["-p-a"], "only the project that has notes got a hub");
    assert.equal(fs.existsSync(memOf(r, 0, "-p-empty")), false); assert.equal(fs.lstatSync(memOf(r, 1, "-p-empty")).isSymbolicLink(), false);
    assert.ok(isLinkTo(memOf(r, 1, "-p-a"), path.join(r.mem, "-p-a"))); assert.deepEqual(fs.readdirSync(memOf(r, 0, "-p-a")), ["n.md"], "the account that has them keeps them until Merge");
  } finally { r.rm(); }
});

test("Merge into shared moves one account's own notes into the store, keeps both of two that differ, then links; only an account id is taken", { skip: !canLink && "this PC does not allow links" }, async () => {
  const r = rig(); try {
    hubNote(r, SLUG, "same.md", "same\n"); hubNote(r, SLUG, "diff.md", "store\n"); fs.writeFileSync(path.join(r.mem, SLUG, "MEMORY.md"), "- [Same](same.md)\n");
    fs.mkdirSync(memOf(r, 0), { recursive: true });
    for (const [n, t] of [["same.md", "same\n"], ["diff.md", "account\n"], ["new.md", "new\n"], ["MEMORY.md", "- [Same](same.md)\n- [New](new.md)\n"]]) fs.writeFileSync(path.join(memOf(r, 0), n), t);
    await assert.rejects(r.s.merge("a"), /off/);
    r.s.set(memOnSet);
    await assert.rejects(r.s.merge("../x"), /no such account/); await assert.rejects(r.s.merge("cp"), /no such account/);
    const out = await r.s.merge("a", "me");
    assert.equal(out.merged, 3); assert.equal(out.both, 1); assert.equal(out.linked, 1); assert.deepEqual(out.problems, []);
    assert.ok(isLinkTo(memOf(r, 0), path.join(r.mem, SLUG)));
    const hub = path.join(r.mem, SLUG);
    assert.deepEqual(fs.readdirSync(hub).sort(), ["MEMORY.md", "diff-a.md", "diff.md", "new.md", "same.md"]);
    assert.equal(fs.readFileSync(path.join(hub, "diff.md"), "utf8"), "store\n"); assert.equal(fs.readFileSync(path.join(hub, "diff-a.md"), "utf8"), "account\n");
    assert.deepEqual(fs.readFileSync(path.join(hub, "MEMORY.md"), "utf8").trim().split("\n"), ["- [Same](same.md)", "- [New](new.md)", "- [diff-a](diff-a.md)"]);
    assert.equal(out.view.accounts[0].memory.own, 0); assert.equal(out.view.accounts[0].memory.shared, 1);
    assert.ok(r.audits.some((e) => e.event === "shared_merge" && e.account === "a" && e.notes === 3 && /Merged 3 memory notes/.test(e.what)));
    assert.equal((await r.s.merge("a")).merged, 0, "nothing left to merge");
  } finally { r.rm(); }
});

test("turning Project memory off removes only the links it made; the notes stay in the store", { skip: !canLink && "this PC does not allow links" }, () => {
  const r = rig(); try {
    hubNote(r); hubNote(r, "-p-two"); hubNote(r, "-p-three"); project(r, 0); project(r, 1);
    fs.mkdirSync(memOf(r, 0, "-p-two"), { recursive: true }); fs.writeFileSync(path.join(memOf(r, 0, "-p-two"), "mine.md"), "mine\n");
    const other = path.join(r.root, "elsewhere"); fs.mkdirSync(other); project(r, 1, "-p-three"); fs.symlinkSync(other, memOf(r, 1, "-p-three"), LINK);
    r.s.set(memOnSet);
    const out = r.s.set({ items: { memory: false } });
    assert.equal(out.memoryRemoved, 2); assert.equal(out.removed, 2);
    assert.equal(fs.existsSync(memOf(r, 0)), false); assert.equal(fs.existsSync(memOf(r, 1)), false);
    assert.equal(fs.readFileSync(path.join(memOf(r, 0, "-p-two"), "mine.md"), "utf8"), "mine\n"); assert.ok(isLinkTo(memOf(r, 1, "-p-three"), other));
    assert.equal(fs.readFileSync(path.join(r.mem, SLUG, "one.md"), "utf8"), "from the store\n");
    assert.ok(fs.existsSync(path.join(r.accounts[0].folder, "CLAUDE.md")), "the other items stay linked");
    r.s.set({ items: { memory: true } }); assert.ok(isLinkTo(memOf(r, 0), path.join(r.mem, SLUG)));
    const off = r.s.set({ enabled: false });
    assert.equal(off.memoryRemoved, 2); assert.equal(fs.existsSync(memOf(r, 0)), false); assert.equal(fs.readFileSync(path.join(r.mem, SLUG, "one.md"), "utf8"), "from the store\n");
  } finally { r.rm(); }
});

test("no memory store yet: nothing is linked, the store is not made from here, and the view says so", async () => {
  const r = rig(); try {
    fs.mkdirSync(memOf(r, 0), { recursive: true }); fs.writeFileSync(path.join(memOf(r, 0), "n.md"), "a\n"); project(r, 1);
    const out = r.s.set(memOnSet);
    assert.equal(out.problems.length, 0);
    assert.equal(r.s.linkMemory("b", path.join(r.root, "work")), false);
    assert.equal(fs.existsSync(r.mem), false); assert.equal(fs.existsSync(memOf(r, 1)), false);
    const v = r.s.view(); assert.equal(v.memory.available, false); assert.equal(v.accounts[1].memory.store, false);
    await assert.rejects(r.s.merge("a"), (e) => e.code === "missing" && /Memory page/.test(e.message));
    assert.deepEqual(fs.readdirSync(memOf(r, 0)), ["n.md"]);
  } finally { r.rm(); }
});

test("a project folder name the memory store cannot hold is skipped and reported", { skip: !canLink && "this PC does not allow links" }, async () => {
  const r = rig(); try {
    hubNote(r); project(r, 0);
    const badSlug = "a..b"; fs.mkdirSync(memOf(r, 0, badSlug), { recursive: true }); fs.writeFileSync(path.join(memOf(r, 0, badSlug), "n.md"), "a\n");
    const out = r.s.set(memOnSet);
    assert.equal(out.problems.length, 1); assert.equal(out.problems[0].item, "memory"); assert.match(out.problems[0].error, /skipped/);
    assert.deepEqual(fs.readdirSync(r.mem), [SLUG]); assert.deepEqual(fs.readdirSync(memOf(r, 0, badSlug)), ["n.md"]);
    assert.ok(isLinkTo(memOf(r, 0), path.join(r.mem, SLUG)), "the others are linked");
    const m = await r.s.merge("a"); assert.equal(m.merged, 0); assert.equal(m.problems.length, 1); assert.deepEqual(fs.readdirSync(memOf(r, 0, badSlug)), ["n.md"]);
  } finally { r.rm(); }
});
