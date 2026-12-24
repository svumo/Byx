// Security review of the unified setup (scan, adopt, MCP): what the review found, one test per finding. Each of these fails on the code as reviewed
// and passes once the finding is fixed. Temp folders only, made-up accounts; nothing here touches a real home folder.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const { createSetupAdopt } = require("../v2/setup-adopt");
const { createSetupMcp } = require("../v2/setup-mcp");
const { createSetupScan, mcpFacts } = require("../v2/setup-scan");
const MCPS = require("../server/mcp");

const tmp = (p = "ssr-") => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const hasGit = (() => { try { cp.execFileSync("git", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const canLink = (() => { const d = tmp(); try { fs.mkdirSync(path.join(d, "a")); fs.symlinkSync(path.join(d, "a"), path.join(d, "l"), process.platform === "win32" ? "junction" : "dir"); return true; } catch { return false; } finally { fs.rmSync(d, { recursive: true, force: true }); } })();
const SKIP = !canLink ? "this PC does not allow links" : !hasGit ? "git is not installed here" : false;
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^BYX_/i.test(k) && !/^GIT_/i.test(k)));
// made-up values that stand in for secrets, put together from pieces so the repo's own secret scan does not take this file for a leak
const PASS1 = ["Winter", "2026", "!"].join(""), PASS2 = ["Tr0ub", "4dor", "&3!"].join(""), PASS3 = ["my", "api", "key", "value"].join("");
const ref = (n) => "$" + "{" + n + "}";

function adoptRig() {
  const root = tmp(), store = path.join(root, "store"), dataDir = path.join(root, "data"), A = path.join(root, "ca");
  const cfg = path.join(root, "empty.cfg"); fs.writeFileSync(cfg, "");
  const accounts = [{ id: "work", label: "work", kind: "claude", folder: A }];
  fs.mkdirSync(A, { recursive: true });
  const state = { consent: true };
  const git = (...args) => cp.execFileSync("git", ["-C", store, "-c", "user.name=you", "-c", "user.email=you@localhost", ...args], { encoding: "utf8", env: { ...ENV, GIT_CONFIG_GLOBAL: cfg } }).trim();
  const s = createSetupAdopt({ home: root, dataDir, accounts: () => accounts, defaultStore: () => store, env: { ...ENV }, consent: () => state.consent });
  return { root, store, dataDir, A, state, git, cfg, s, rm: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// FINDING 1 (major). The store's commits are made with "git add -A -f", and the "changed outside Byx" sweep stages a whole top folder (skills, commands, agents).
// So a file the person's own .gitignore keeps out of the folder's history (a keys file beside a skill) is committed by Byx the next time anything changes.
// With "Use this folder as the store" that folder is the person's own repository, which may have a remote: the next push publishes it.
test("the store's history never takes a file the store's own .gitignore keeps out", { skip: SKIP }, async () => {
  const r = adoptRig();
  try {
    put(path.join(r.store, ".gitignore"), "*.env\n");
    put(path.join(r.store, "skills", "deploy", "SKILL.md"), "---\nname: deploy\n---\nDeploy it.\n");
    cp.execFileSync("git", ["init", "-q", r.store], { env: { ...ENV, GIT_CONFIG_GLOBAL: r.cfg } });
    r.git("add", "-A"); r.git("commit", "-q", "-m", "mine");
    put(path.join(r.store, "skills", "deploy", "keys.env"), "DEPLOY_VALUE=made-up\n");                 // ignored, on purpose
    assert.ok(!r.git("ls-files").split("\n").includes("skills/deploy/keys.env"), "the rig: the keys file starts outside the history");
    fs.appendFileSync(path.join(r.store, "skills", "deploy", "SKILL.md"), "One more line, written by a chat.\n");      // a change outside Byx to a tracked file
    put(path.join(r.A, "agents", "reviewer.md"), "review it\n");
    const out = await r.s.adopt([{ item: "agent:reviewer.md", account: "work" }], "you");
    assert.deepEqual(out.problems, []);
    assert.ok(!r.git("ls-files").split("\n").includes("skills/deploy/keys.env"), "an ignored file was committed into the store's history: " + r.git("log", "--oneline", "--name-only"));
  } finally { r.rm(); }
});
test("adopting a skill does not commit a file the skill's own .gitignore keeps out", { skip: SKIP }, async () => {
  const r = adoptRig();
  try {
    put(path.join(r.A, "skills", "ship", "SKILL.md"), "---\nname: ship\n---\nShip it.\n");
    put(path.join(r.A, "skills", "ship", ".gitignore"), "local.env\n");
    put(path.join(r.A, "skills", "ship", "local.env"), "SHIP_VALUE=made-up\n");
    const out = await r.s.adopt([{ item: "skill:ship", account: "work" }], "you");
    assert.deepEqual(out.problems, []);
    assert.ok(fs.existsSync(path.join(r.store, "skills", "ship", "local.env")), "the file itself still moves with the skill, so the skill keeps working");
    assert.ok(!r.git("ls-files").split("\n").includes("skills/ship/local.env"), "the ignored file is in the store's history, where Undo cannot take it out again");
  } finally { r.rm(); }
});

// FINDING 2 (major). A password on an MCP server's command line is hidden only when it looks like a token or follows a flag whose name says secret.
// A plain password (attached to -p, positional, after -k, in user:password form) is shown in the map's hint, answered by the API, and copied as it is
// into Byx's MCP file by Adopt. PLAN decision 3: secrets are never stored or shown.
const ARGV = {
  "attached to a short flag": { command: "mysql-mcp", args: ["-u", "root", "-p" + PASS1], secret: PASS1 },
  "a positional word": { command: "db-mcp", args: ["connect", "admin", PASS2], secret: PASS2 },
  "after a short flag": { command: "x-mcp", args: ["-k", PASS3], secret: PASS3 },
  "a login pair": { command: "x-mcp", args: ["--login", "admin:" + PASS1], secret: PASS1 },
};
test("the scan's hint never shows a value from an MCP server's command line", () => {
  const key = Buffer.alloc(32, 7);
  for (const [name, c] of Object.entries(ARGV)) {
    const f = mcpFacts({ command: c.command, args: c.args }, key);
    assert.ok(!JSON.stringify(f).includes(c.secret), name + ": the value is in what the scan answers (hint " + JSON.stringify(f.hint).replace(c.secret, "<the value>") + ")");
  }
});
test("the scan's answer and an adopt never carry a plain password from a command line", async () => {
  const root = tmp(), data = path.join(root, "data"), mcp = path.join(root, ".byx", "mcp.json"), A = path.join(root, "cw");
  try {
    const servers = Object.fromEntries(Object.entries(ARGV).map(([, c], i) => ["s" + i, { command: c.command, args: c.args }]));
    put(path.join(A, ".claude.json"), JSON.stringify({ mcpServers: servers }));
    const accounts = () => [{ id: "work", label: "work", kind: "claude", folder: A }];
    const scan = createSetupScan({ home: root, dataDir: data, accounts, mcpFile: () => mcp, env: {} });
    scan.setConsent(true, "you");
    const answered = JSON.stringify(await scan.scan());
    for (const [name, c] of Object.entries(ARGV)) assert.ok(!answered.includes(c.secret), name + ": the value is in the inventory the page gets");
    const m = createSetupMcp({ home: root, dataDir: data, accounts, mcpFile: () => mcp, termsDir: path.join(root, "terms"), env: {}, consent: () => true });
    Object.keys(servers).forEach((n) => { try { m.adopt([{ account: "work", name: n, scope: "user" }], "you"); } catch { /* refused: that is the safe answer */ } });
    const file = fs.existsSync(mcp) ? fs.readFileSync(mcp, "utf8") : "", view = JSON.stringify(m.view());
    for (const [name, c] of Object.entries(ARGV)) {
      assert.ok(!file.includes(c.secret), name + ": the value was copied into Byx's MCP file");
      assert.ok(!view.includes(c.secret), name + ": the value is in what GET /api/v2/setup/mcp answers");
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// FINDING 3 (major). "Use only Byx's MCP servers" leaves a server out of a chat without a word: nothing in the log, and the view still says the server is used.
function mcpRig() {
  const root = tmp(), data = path.join(root, "data"), terms = path.join(root, "terms"), mcp = path.join(root, ".byx", "mcp.json"), CX = path.join(root, "cdx"), proj = path.join(root, "proj", "web-shop");
  fs.mkdirSync(terms, { recursive: true }); fs.mkdirSync(path.join(proj, ".git"), { recursive: true }); fs.mkdirSync(path.join(root, "cw"), { recursive: true });
  put(mcp, JSON.stringify({ mcpServers: { files: { command: "npx", args: ["-y", "files-mcp"] }, tracker: { command: "tracker-mcp", args: [] } } }));
  put(path.join(CX, "config.toml"), '[mcp_servers.files]\ncommand = "npx"\nargs = ["-y", "files-mcp", "--root", "/srv"]\n');      // the same name, another definition
  put(path.join(proj, ".mcp.json"), JSON.stringify({ mcpServers: { lint: { command: "node", args: ["lint.js"], env: { K: ref("UNSET_HERE") } } } }));
  put(path.join(data, "setup", "mcp.json"), JSON.stringify({ v: 1, only: true, onlySetBy: "you", approved: {}, ops: [] }));
  const logs = [];
  const m = createSetupMcp({ home: root, dataDir: data, accounts: () => [{ id: "cx", label: "cx", kind: "codex", folder: CX }, { id: "work", label: "work", kind: "claude", folder: path.join(root, "cw") }], mcpFile: () => mcp,
    projects: () => [{ name: "web-shop", path: proj }], termsDir: terms, env: {}, consent: () => true, log: (x) => logs.push(x) });
  return { root, proj, logs, m, rm: () => fs.rmSync(root, { recursive: true, force: true }) };
}
test("Codex: a Byx server left out because the account has the same name with other settings is said somewhere", () => {
  const r = mcpRig();
  try {
    const flags = r.m.chatFlags({ kind: "codex", account: "cx", id: "t1", cwd: r.root });
    assert.ok(Array.isArray(flags) && /files=\{enabled=false\}/.test(flags[1]) && !/files=\{command/.test(flags[1]), "the rig: neither Byx's files server nor the account's is on in this chat: " + JSON.stringify(flags));
    const row = r.m.view().servers.find((s) => s.name === "files");
    const said = r.logs.some((l) => /files/.test(l)) || row.codex === false || !!row.why;
    assert.ok(said, "the chat has no files server at all, the log is empty and the view says codex: " + row.codex + " with no reason");
  } finally { r.rm(); }
});
test("Claude Code: an approved project server left out for a variable that is not set is said somewhere", () => {
  const r = mcpRig();
  try {
    const hash = r.m.view().project.find((p) => p.name === "lint").hash;
    r.m.approve("web-shop", "lint", true, "you", hash); r.logs.length = 0;
    const flags = r.m.chatFlags({ kind: "claude", account: "work", id: "t2", cwd: r.proj });
    const given = JSON.parse(fs.readFileSync(flags[2], "utf8")).mcpServers;
    assert.ok(flags[0] === "--strict-mcp-config" && !given.lint, "the rig: strict is on and the approved server is not in the chat's file");
    const row = r.m.view().project.find((p) => p.name === "lint");
    const said = r.logs.some((l) => /lint|UNSET_HERE/.test(l)) || row.approved === false || (Array.isArray(row.missingEnv) && row.missingEnv.includes("UNSET_HERE")) || !!row.why;
    assert.ok(said, "the row says approved with nothing missing, the log is empty, and the chat does not have the server: " + JSON.stringify(row));
  } finally { r.rm(); }
});

// FINDING 4 (minor). After "Turn off scanning", Undo of an adopt still works (as the spec says) but it opens and hashes the files it put back inside the login
// folder. The spec's promise is lstat and readlink only once consent is off; the memory module refuses its Undo without consent for this very reason.
test("with consent turned off again, Undo of an adopt opens no file inside the login folder", { skip: SKIP }, async () => {
  const r = adoptRig(), real = { readFileSync: fs.readFileSync, openSync: fs.openSync, readdirSync: fs.readdirSync };
  try {
    put(path.join(r.A, "skills", "ship", "SKILL.md"), "---\nname: ship\n---\nShip it.\n");
    put(path.join(r.A, "skills", "ship", "notes.txt"), "notes\n");
    const out = await r.s.adopt([{ item: "skill:ship", account: "work" }], "you");
    assert.deepEqual(out.problems, []);
    r.state.consent = false;
    const opened = [], inLogin = (p) => typeof p === "string" && (p === r.A || p.startsWith(r.A + path.sep));
    for (const fn of Object.keys(real)) fs[fn] = function (p, ...rest) { if (inLogin(p)) opened.push(fn + " " + path.relative(r.root, p)); return real[fn].call(this, p, ...rest); };
    let undone; try { undone = await r.s.undo(out.op, "you"); } finally { Object.assign(fs, real); }
    assert.equal(undone.undone, out.op, "Undo still works with consent off");
    assert.deepEqual(opened, [], "Undo read inside the login folder with consent off");
  } finally { Object.assign(fs, real); r.rm(); }
});
