// My setup, what the review gates found (security, end to end): one test per fix, beside test/v2-setup-security-review.test.js.
// Temp folders only, made-up accounts; nothing here touches a real home folder.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const { createSetupAdopt } = require("../v2/setup-adopt");
const { createSetupMcp } = require("../v2/setup-mcp");
const { createSetupScan, mcpFacts } = require("../v2/setup-scan");
const { createSetupMemory } = require("../v2/setup-memory");
const MCPS = require("../server/mcp");

const tmp = (p = "sgf-") => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const hasGit = (() => { try { cp.execFileSync("git", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const canLink = (() => { const d = tmp(); try { fs.mkdirSync(path.join(d, "a")); fs.symlinkSync(path.join(d, "a"), path.join(d, "l"), process.platform === "win32" ? "junction" : "dir"); fs.writeFileSync(path.join(d, "x"), "1"); try { fs.symlinkSync(path.join(d, "x"), path.join(d, "f"), "file"); } catch { fs.linkSync(path.join(d, "x"), path.join(d, "f")); } return true; } catch { return false; } finally { fs.rmSync(d, { recursive: true, force: true }); } })();
const SKIP = !canLink ? "this PC does not allow links" : !hasGit ? "git is not installed here" : false;
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^BYX_/i.test(k) && !/^GIT_/i.test(k)));
const ref = (n) => "$" + "{" + n + "}";

function adoptRig(extra = {}) {
  const root = tmp(), store = path.join(root, "store"), dataDir = path.join(root, "data"), A = path.join(root, "ca"), decoy = path.join(root, "decoy-home");
  const cfg = path.join(root, "empty.cfg"); fs.writeFileSync(cfg, ""); fs.mkdirSync(A, { recursive: true }); fs.mkdirSync(decoy);
  const accounts = [{ id: "work", label: "work", kind: "claude", folder: A }];
  const state = { consent: true }; let t = 1766534400000;
  const git = (...args) => cp.execFileSync("git", ["-C", store, "-c", "user.name=you", "-c", "user.email=you@localhost", ...args], { encoding: "utf8", env: { ...ENV, GIT_CONFIG_GLOBAL: cfg } }).trim();
  const s = createSetupAdopt({ home: root, dataDir, accounts: () => accounts, defaultStore: () => store, env: { ...ENV, HOME: decoy, USERPROFILE: decoy }, consent: () => state.consent, now: () => ++t, ...extra });
  return { root, store, dataDir, A, state, git, cfg, s, tracked: () => git("ls-files").split("\n"), rm: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const rejects = async (p, status, code) => { let e = null; try { await p; } catch (x) { e = x; } assert.ok(e, "it should have been refused"); assert.equal(e.status, status, e.message); assert.equal(e.code, code); return e; };

// ---- security 1: the store's history and the folder's own ignore rules
test("an item the store's own .gitignore keeps out whole is still adopted and undone, and never committed", { skip: SKIP }, async () => {
  const r = adoptRig();
  try {
    put(path.join(r.store, ".gitignore"), "agents/private-*.md\n*.env\n");
    put(path.join(r.A, "agents", "private-notes.md"), "mine\n"); put(path.join(r.A, "agents", "reviewer.md"), "review it\n");
    const out = await r.s.adopt([{ item: "agent:private-notes.md", account: "work" }, { item: "agent:reviewer.md", account: "work" }], "you");
    assert.deepEqual(out.problems, []);
    assert.ok(fs.existsSync(path.join(r.store, "agents", "private-notes.md")), "the file is in the store, so the account's link works");
    assert.equal(fs.readFileSync(path.join(r.A, "agents", "private-notes.md"), "utf8"), "mine\n");
    assert.ok(r.tracked().includes("agents/reviewer.md")); assert.ok(!r.tracked().includes("agents/private-notes.md"), "an ignored item is not in the history");
    const un = await r.s.undo(out.op, "you");
    assert.deepEqual(un.problems, []);
    assert.ok(!fs.lstatSync(path.join(r.A, "agents", "private-notes.md")).isSymbolicLink()); assert.equal(fs.readFileSync(path.join(r.A, "agents", "private-notes.md"), "utf8"), "mine\n");
    assert.ok(!fs.existsSync(path.join(r.store, "agents", "private-notes.md")), "Undo dropped the store's copy");
  } finally { r.rm(); }
});
test("what changed outside Byx is committed path by path: an ignored file beside a changed one stays out, an untracked one that is not ignored goes in", { skip: SKIP }, async () => {
  const r = adoptRig();
  try {
    put(path.join(r.A, "skills", "ship", "SKILL.md"), "---\nname: ship\n---\nShip it.\n");
    put(path.join(r.A, "skills", "ship", ".gitignore"), "local.env\n");
    assert.deepEqual((await r.s.adopt([{ item: "skill:ship", account: "work" }], "you")).problems, []);
    // a chat writes through the link: one tracked file changes, one new file appears, one ignored file appears
    fs.appendFileSync(path.join(r.A, "skills", "ship", "SKILL.md"), "More.\n"); put(path.join(r.A, "skills", "ship", "notes.txt"), "notes\n"); put(path.join(r.A, "skills", "ship", "local.env"), "SHIP_VALUE=made-up\n");
    put(path.join(r.A, "agents", "reviewer.md"), "review it\n");
    assert.deepEqual((await r.s.adopt([{ item: "agent:reviewer.md", account: "work" }], "you")).problems, []);
    assert.ok(r.tracked().includes("skills/ship/notes.txt")); assert.ok(!r.tracked().includes("skills/ship/local.env"));
    assert.match(r.git("log", "--format=%s"), /setup: changed outside Byx/);
    assert.equal(r.git("status", "--porcelain"), "", "nothing that is not ignored is left uncommitted");
    const src = fs.readFileSync(path.join(__dirname, "..", "v2", "setup-adopt.js"), "utf8");
    assert.ok(!/"add",\s*"-A",\s*"-f"/.test(src) && !/["']--force["']/.test(src), "git add is never forced");
  } finally { r.rm(); }
});
test("an edit of a file the store's ignore rules keep out is saved, has no history, and says so", { skip: SKIP }, async () => {
  const r = adoptRig();
  try {
    put(path.join(r.A, "skills", "ship", "SKILL.md"), "---\nname: ship\n---\nShip it.\n"); put(path.join(r.A, "skills", "ship", ".gitignore"), "local.txt\n"); put(path.join(r.A, "skills", "ship", "local.txt"), "one\n");
    const a = await r.s.adopt([{ item: "skill:ship", account: "work" }], "you");
    const cur = r.s.read("skill:ship", "local.txt"), sv = await r.s.save("skill:ship", "local.txt", "two\n", cur.hash, "you");
    assert.equal(fs.readFileSync(path.join(r.store, "skills", "ship", "local.txt"), "utf8"), "two\n"); assert.ok(!r.tracked().includes("skills/ship/local.txt"));
    const h = (await r.s.view()).history.find((o) => o.op === sv.op);
    assert.equal(h.undoable, false); assert.match(h.why, /no history/);
    await rejects(r.s.undo(sv.op), 409, "stale");
    assert.equal((await r.s.view()).history.find((o) => o.op === a.op).undoable, true, "and it does not stand in the way of undoing the adopt");
  } finally { r.rm(); }
});

// ---- end to end: an adopt can always be undone
test("adopt, edit in the Library, then a chat edits the same file through its link: the edit says it cannot be undone, and the adopt still can", { skip: SKIP }, async () => {
  const r = adoptRig();
  try {
    const dest = path.join(r.A, "agents", "reviewer.md"); put(dest, "review it\n");
    const a = await r.s.adopt([{ item: "agent:reviewer.md", account: "work" }], "you");
    const cur = r.s.read("agent:reviewer.md"), sv = await r.s.save("agent:reviewer.md", "", "review it well\n", cur.hash, "you");
    let hist = (await r.s.view()).history;
    assert.equal(hist.find((o) => o.op === sv.op).undoable, true); assert.equal(hist.find((o) => o.op === a.op).undoable, false, "while the edit can be undone, it goes first");
    assert.match(hist.find((o) => o.op === a.op).why, /Undo the later change first: Edit agent reviewer\.md/);
    fs.appendFileSync(dest, "and be kind\n");      // the chat, through the account's link
    hist = (await r.s.view()).history;
    assert.equal(hist.find((o) => o.op === sv.op).undoable, false, "the list no longer offers an Undo that would be refused");
    assert.match(hist.find((o) => o.op === sv.op).why, /changed since that edit/);
    assert.equal(hist.find((o) => o.op === a.op).undoable, true, "the adopt is not held by an edit that can never be undone");
    await rejects(r.s.undo(sv.op), 409, "stale");
    const un = await r.s.undo(a.op, "you");
    assert.equal(un.undone, a.op);
    assert.ok(!fs.lstatSync(dest).isSymbolicLink()); assert.equal(fs.readFileSync(dest, "utf8"), "review it\n", "what was there before the adopt is back");
    assert.equal(fs.readFileSync(path.join(r.store, "agents", "reviewer.md"), "utf8"), "review it well\nand be kind\n", "the changed copy is kept in the store");
    assert.equal(un.problems.length, 1); assert.match(un.problems[0].error, /changed copy was kept in the store/);
    assert.equal(un.history.find((o) => o.op === a.op).status, "undone");
  } finally { r.rm(); }
});
test("an edit that can still be undone keeps its place in the order: the adopt waits for it, then both undo", { skip: SKIP }, async () => {
  const r = adoptRig();
  try {
    const dest = path.join(r.A, "agents", "reviewer.md"); put(dest, "review it\n");
    const a = await r.s.adopt([{ item: "agent:reviewer.md", account: "work" }], "you");
    const sv = await r.s.save("agent:reviewer.md", "", "review it well\n", r.s.read("agent:reviewer.md").hash, "you");
    await rejects(r.s.undo(a.op), 409, "later-change");
    await r.s.undo(sv.op, "you"); const un = await r.s.undo(a.op, "you");
    assert.deepEqual(un.problems, []); assert.equal(fs.readFileSync(dest, "utf8"), "review it\n"); assert.ok(!fs.existsSync(path.join(r.store, "agents", "reviewer.md")));
  } finally { r.rm(); }
});

// ---- security 2: a command line is shown and copied default-deny
test("a command line: the usual ways to start a server stay readable and adoptable", () => {
  const ok = [["npx", "-y", "files-mcp"], ["npx", "-y", "@scope/pkg@1.2.3", "--root", "/srv/data"], ["docker", "run", "-i", "--rm", "-e", "TRACKER_NAME", "registry.example.test/tools/tracker-mcp"], ["docker", "run", "-i", "--rm", "tools/fetch:latest"],
    ["python3", "-m", "mcp_server.fetch"], ["node", "/opt/tools/server.js", "--port", "8080"], ["uvx", "mcp-server-git", "--repository", "C:\\Users\\you\\repo"], ["C:\\Program Files\\nodejs\\node.exe", "server.js"],
    ["npx", "mcp-remote", "https://mcp.example.test/sse"], ["x-mcp", "--transport=stdio", "LOG=debug"], ["java", "-jar", "/opt/x.jar"], ["x-mcp", "-p", "8080"], ["x-mcp", "--host", "localhost:5432"], ["gh-mcp", "serve"], ["x-mcp", "--config", ref("CONFIG_FILE")]];
  for (const c of ok) {
    const def = { command: c[0], args: c.slice(1) };
    assert.equal(MCPS.argvUnclear(def), false, c.join(" ")); assert.ok(MCPS.adoptable(def).def, c.join(" "));
    assert.equal(MCPS.safeHint(def), c.join(" ").slice(0, 80)); assert.equal(mcpFacts(def, Buffer.alloc(32, 1)).why, "", c.join(" "));
  }
});
test("a command line: a word that could be a password is dots, and the server is not adopted", () => {
  const W1 = ["Winter", "2026", "!"].join(""), W2 = ["hun", "ter"].join("");
  const bad = [[["mysql-mcp", "-u", "root", "-p" + W1], "mysql-mcp -u ••• •••"], [["mysql-mcp", "-u", "root"], "mysql-mcp -u •••"], [["x-mcp", "-k", W2], "x-mcp -k •••"], [["x-mcp", "--login", "admin:" + W1], "x-mcp --login •••"],
    [["x-mcp", "--conn", W2], "x-mcp --conn •••"], [["x-mcp", "--pwd", W2], "x-mcp --pwd •••"], [["x-mcp", "-p" + W2], "x-mcp •••"], [["x-mcp", "PASSWORD=" + W2], "x-mcp •••"], [["x-mcp", "two words"], "x-mcp •••"], [["x-mcp", "name@" + W2], "x-mcp •••"], [["x-mcp", "-p", "123456"], "x-mcp -p •••"]];
  for (const [c, hint] of bad) {
    const def = { command: c[0], args: c.slice(1) }, f = mcpFacts(def, Buffer.alloc(32, 1)), a = MCPS.adoptable(def);
    assert.equal(f.hint, hint); assert.equal(f.why, "secret-in-args"); assert.equal(f.hash, "");
    assert.equal(a.code, "secret-in-args", c.join(" ")); assert.ok(!a.def);
    assert.equal(MCPS.describe("x", def, {}).hint, hint, "the MCP page's own row is shown the same way");
  }
});

// ---- security 3: a server left out of a chat is always said
function mcpRig(byx, toml, project) {
  const root = tmp(), data = path.join(root, "data"), terms = path.join(root, "terms"), mcp = path.join(root, ".byx", "mcp.json"), CX = path.join(root, "cdx"), proj = path.join(root, "proj", "web-shop");
  fs.mkdirSync(terms, { recursive: true }); fs.mkdirSync(path.join(proj, ".git"), { recursive: true }); fs.mkdirSync(path.join(root, "cw"), { recursive: true });
  put(mcp, JSON.stringify({ mcpServers: byx })); put(path.join(CX, "config.toml"), toml);
  if (project) put(path.join(proj, ".mcp.json"), JSON.stringify({ mcpServers: project }));
  put(path.join(data, "setup", "mcp.json"), JSON.stringify({ v: 1, only: true, onlySetBy: "you", approved: {}, ops: [] }));
  const logs = [], st = { consent: true };
  const m = createSetupMcp({ home: root, dataDir: data, accounts: () => [{ id: "cx", label: "cx", kind: "codex", folder: CX }, { id: "work", label: "work", kind: "claude", folder: path.join(root, "cw") }], mcpFile: () => mcp,
    projects: () => [{ name: "web-shop", path: proj }], termsDir: terms, env: {}, consent: () => st.consent, log: (x) => logs.push(x) });
  return { root, proj, logs, m, st, rm: () => fs.rmSync(root, { recursive: true, force: true }) };
}
test("Codex: each server a chat does not get is logged with its reason, and the view names the real reason", () => {
  const r = mcpRig({ files: { command: "npx", args: ["-y", "files-mcp"] }, same: { command: "same-mcp", args: [] }, "dotted.name": { command: "d-mcp", args: [] }, feed: { type: "sse", url: "https://feed.example.test/sse" },
    keyed: { command: "k-mcp", args: [], env: { K: ref("K_VALUE") } }, half: { command: "h-mcp", args: [] } },
  '[mcp_servers.files]\ncommand = "npx"\nargs = ["-y", "files-mcp", "--root", "/srv"]\n\n[mcp_servers.same]\ncommand = "same-mcp"\nargs = []\n\n[mcp_servers.half]\nenabled = true\n');
  try {
    const flags = r.m.chatFlags({ kind: "codex", account: "cx", id: "t1", cwd: r.root });
    assert.match(flags[1], /files=\{enabled=false\}/); assert.match(flags[1], /same=\{command="same-mcp",args=\[\],enabled=true\}/); assert.ok(!/half=/.test(flags[1]));
    const said = (name) => r.logs.filter((l) => l.startsWith("setup mcp: the server " + name + " is left out of the Codex chat t1: "));
    assert.match(said("files")[0], /other settings/); assert.match(said("dotted.name")[0], /characters Codex does not take/); assert.match(said("feed")[0], /SSE/); assert.match(said("keyed")[0], /variable, a header or a secret/); assert.match(said("half")[0], /unfinished entry/);
    assert.deepEqual(said("same"), [], "a server the chat gets is not in the log");
    const rows = Object.fromEntries(r.m.view().servers.map((s) => [s.name, s]));
    assert.deepEqual(rows.files.codexOff, [{ account: "cx", why: "the account has a server of this name with other settings, so neither is used: rename one of them" }]); assert.match(rows.files.why, /Codex chats of cx do not get this server/);
    assert.equal(rows.same.why, ""); assert.equal(rows.same.codexOff, undefined);
    assert.equal(rows["dotted.name"].codex, false); assert.match(rows["dotted.name"].why, /its name has characters Codex does not take/);
    assert.equal(rows.feed.codex, false); assert.match(rows.feed.why, /cannot use an SSE server/);
    assert.equal(rows.keyed.codex, false); assert.match(rows.keyed.why, /^needs K_VALUE/);
    r.st.consent = false;
    assert.equal(r.m.view().servers.find((s) => s.name === "files").codexOff, undefined, "with the scan off no account file is read for the view");
  } finally { r.rm(); }
});
test("Claude Code: an approved project server with a variable that is not set is logged, and its row says what is missing", () => {
  const r = mcpRig({ tracker: { command: "tracker-mcp", args: [], env: { T: ref("TRACKER_UNSET") } } }, "", { lint: { command: "node", args: ["lint.js"], env: { K: ref("UNSET_HERE") } }, fmt: { command: "node", args: ["fmt.js"] } });
  try {
    for (const n of ["lint", "fmt"]) r.m.approve("web-shop", n, true, "you", r.m.view().project.find((p) => p.name === n).hash);
    r.logs.length = 0;
    const flags = r.m.chatFlags({ kind: "claude", account: "work", id: "t2", cwd: r.proj });
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(flags[2], "utf8")).mcpServers), ["fmt"]);
    assert.ok(r.logs.includes("setup mcp: the server lint is left out of the Claude Code chat t2: it needs UNSET_HERE, which this chat does not have"));
    assert.ok(r.logs.includes("setup mcp: the server tracker is left out of the Claude Code chat t2: it needs TRACKER_UNSET, which this chat does not have"));
    const rows = Object.fromEntries(r.m.view().project.map((p) => [p.name, p]));
    assert.deepEqual([rows.lint.approved, rows.lint.missingEnv], [true, ["UNSET_HERE"]]); assert.match(rows.lint.why, /needs UNSET_HERE: until it is set, chats start without this server/);
    assert.deepEqual([rows.fmt.missingEnv, rows.fmt.why], [[], ""]);
  } finally { r.rm(); }
});

// ---- end to end: two memory folders of one project, merged into one hub
test("memory: after two folders of one project are merged into a hub, the scan says nothing is left to merge", { skip: !hasGit && "git is not installed here" }, async () => {
  const root = tmp(), home = path.join(root, "home"), dataDir = path.join(root, "data"), mem = path.join(root, "byx-memory");
  try {
    const accounts = [{ id: "work", label: "Work", kind: "claude", folder: path.join(home, "ca") }, { id: "home", label: "Home", kind: "claude", folder: path.join(home, "cb") }];
    const slug = "-srv-web-shop", note = (n, d, b) => "---\nname: " + n + "\ndescription: " + d + "\n---\n\n" + b + "\n";
    const dir = (a) => path.join(a.folder, "projects", slug, "memory");
    put(path.join(dir(accounts[0]), "ship-flow.md"), note("Ship flow", "how to ship", "one way")); put(path.join(dir(accounts[0]), "guard.md"), note("Guard", "the guard", "same"));
    put(path.join(dir(accounts[0]), "MEMORY.md"), "- [Ship flow](ship-flow.md) - how to ship\n- [Guard](guard.md) - the guard\n");
    put(path.join(dir(accounts[1]), "ship-flow.md"), note("Ship flow", "how to ship", "another way")); put(path.join(dir(accounts[1]), "guard.md"), note("Guard", "the guard", "same")); put(path.join(dir(accounts[1]), "extra.md"), note("Extra", "only here", "x"));
    put(path.join(dir(accounts[1]), "MEMORY.md"), "- [Ship flow](ship-flow.md) - how to ship\n- [Guard](guard.md) - the guard\n- [Extra](extra.md) - only here\n");
    fs.mkdirSync(mem, { recursive: true }); fs.writeFileSync(path.join(mem, "hubs.json"), "{}\n");
    const g = (...a) => cp.execFileSync("git", ["-C", mem, "-c", "user.name=t", "-c", "user.email=t@localhost", ...a], { stdio: "ignore", env: ENV });
    g("init", "-q"); g("add", "-A"); g("commit", "-q", "-m", "seed");
    const scan = createSetupScan({ home, dataDir, accounts: () => accounts, memoryDir: mem, env: {} });
    const M = createSetupMemory({ home, dataDir, accounts: () => accounts, memoryDir: mem, consent: () => true });
    scan.setConsent(true, "you");
    const item = async () => (await scan.scan()).items.find((i) => i.id === "memory:" + slug), of = (it, id) => it.sources.find((s) => s.account === id);
    let it = await item();
    assert.deepEqual([of(it, "work").notes, of(it, "work").new, of(it, "home").notes, of(it, "home").new], [2, 2, 3, 3], "MEMORY.md is the index, not a note");
    assert.deepEqual([it.flags.match, it.flags.differs], [false, true], "the two folders differ, so the person looks first");
    const [a] = await M.adopt([{ account: "work", slug }], "you"); assert.deepEqual([a.ok, a.copied, a.renamed], [true, 2, 0]);
    it = await item();
    assert.deepEqual([of(it, "work").same, of(it, "work").new, of(it, "work").differ, of(it, "work").index], [2, 0, 0, 0]);
    assert.deepEqual([of(it, "home").same, of(it, "home").new, of(it, "home").differ, of(it, "home").index], [1, 1, 1, 1], "one note is the same, one is new, one differs, and one index line is new");
    assert.deepEqual([it.flags.match, it.flags.differs], [false, true]);
    const [b] = await M.adopt([{ account: "home", slug }], "you"); assert.deepEqual([b.ok, b.copied, b.renamed, b.same], [true, 1, 1, 1]);
    assert.ok(fs.existsSync(path.join(mem, slug, "ship-flow-home.md")), "the differing note is kept beside the hub's own");
    it = await item();
    for (const id of ["work", "home"]) assert.deepEqual([id, of(it, id).new, of(it, id).differ, of(it, id).index], [id, 0, 0, 0]);
    assert.deepEqual([of(it, "work").same, of(it, "home").same], [2, 3], "a note kept as <name>-<account>.md counts as the same");
    assert.deepEqual([it.flags.match, it.flags.differs, it.flags.inStore], [false, false, true], "nothing is left to merge, and nothing differs");
    assert.equal(it.sources.find((s) => s.where === "byx").notes, 4, "the hub: three notes and the one kept side by side, without the index");
    const [again] = await M.adopt([{ account: "home", slug }], "you"); assert.deepEqual([again.copied, again.renamed, again.index], [0, 0, 0], "and a second merge copies nothing, as the scan said");
    // a third account's folder for a hub others merged into: only new notes, so it is a match
    accounts.push({ id: "lab", label: "Lab", kind: "claude", folder: path.join(home, "cc") });
    put(path.join(dir(accounts[2]), "guard.md"), note("Guard", "the guard", "same")); put(path.join(dir(accounts[2]), "lab.md"), note("Lab", "lab only", "y"));
    it = await item();
    assert.deepEqual([of(it, "lab").same, of(it, "lab").new, of(it, "lab").differ], [1, 1, 0]); assert.equal(it.flags.match, true, "Adopt all that match takes a folder whose hub another account already merged into");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
