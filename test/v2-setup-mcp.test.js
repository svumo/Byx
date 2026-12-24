// Unified setup, the MCP part (v2/setup-mcp.js): adopt into Byx's one MCP file with secrets as references, "Use only Byx's MCP servers", and the chat-start flags.
// Temp folders only: every account here is made up and lives under the rig's root; a decoy home beside it must stay empty.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), { Readable } = require("stream");
const { createSetupMcp, readToml, codexDef, defHash } = require("../v2/setup-mcp");
const MCPS = require("../server/mcp");
const { createRoutes, needPost } = require("../server/http-kit");
const { startServer, waitFor } = require("./helpers/server");

// made-up values that stand in for secrets (put together from pieces, so the repo's own secret scan does not take this file for a leak)
const MARK = ["s3cr3t", "marker", "value", "0123456789abcdef"].join("-"), MARK2 = ["hunter2", "db", "pass"].join("-"), MARK3 = ["sk", "live", "marker", "zzz"].join("-");
const tmp = (p = "smcp-") => fs.mkdtempSync(path.join(os.tmpdir(), p));
const rm = (...d) => { for (const x of d) fs.rmSync(x, { recursive: true, force: true }); };
const walk = (dir, out = []) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) walk(f, out); else out.push(f); } return out; };
const CODEX_TOML = [
  'model = "x"', 'notify = ["a",', '  "b"]', "",
  "[mcp_servers.files]", 'command = "npx"', 'args = ["-y", "files-mcp"]', "",
  "[mcp_servers.tracker]", 'command = "tracker-mcp"', "args = []", "[mcp_servers.tracker.env]", 'TRACKER_TOKEN = "' + MARK + '"', 'MODE = "fast"', "",
  '[mcp_servers."docs"]', "url = 'https://docs.example/mcp'", 'bearer_token_env_var = "DOCS_TOKEN"', "",
  "[mcp_servers.odd]", 'command = """multi', 'line"""', "",
  "[mcp_servers.leaky]", 'command = "x"', 'args = ["-k", "' + MARK3 + '"]', "",
  "[profiles.work]", 'model = "y"', "",
].join("\n");
function rig(extra = {}) {
  const root = tmp(), decoy = tmp("smcp-decoy-"), data = path.join(root, "data"), terms = path.join(root, "terms"), mcp = path.join(root, ".byx", "mcp.json");
  const acc = (id, kind, sub) => ({ id, label: id, kind, folder: path.join(root, sub) });
  const accounts = [acc("default", "claude", ".claude"), acc("work", "claude", "cw"), acc("cx", "codex", "cdx"), acc("cp", "copilot", "cop"), { id: "p", label: "p", kind: "api", folder: "" }];
  for (const a of accounts) if (a.folder) fs.mkdirSync(a.folder, { recursive: true });
  // a project that is a Byx project, with its own .mcp.json, and a linked worktree of it
  const shop = path.join(root, "proj", "web-shop"), wt = path.join(root, "proj", "web-shop-wt"), gd = path.join(shop, ".git", "worktrees", "web-shop-wt");
  fs.mkdirSync(gd, { recursive: true }); fs.mkdirSync(path.join(shop, "src", "deep"), { recursive: true }); fs.mkdirSync(wt);
  fs.writeFileSync(path.join(shop, ".git", "HEAD"), "ref: refs/heads/main\n"); fs.writeFileSync(path.join(gd, "HEAD"), "ref: refs/heads/f\n"); fs.writeFileSync(path.join(gd, "commondir"), "../..\n"); fs.writeFileSync(path.join(wt, ".git"), "gitdir: " + gd + "\n");
  const projMcp = { mcpServers: { lint: { command: "node", args: ["lint-mcp.js"] }, files: { command: "node", args: ["project-files.js"] }, needs: { command: "n", env: { K: "${UNSET_HERE}" } } } };
  fs.writeFileSync(path.join(shop, ".mcp.json"), JSON.stringify(projMcp)); fs.writeFileSync(path.join(wt, ".mcp.json"), JSON.stringify(projMcp));
  // the default login keeps .claude.json in the HOME folder; a second account keeps it in its own folder
  fs.writeFileSync(path.join(root, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "you@example.com" }, mcpServers: {
    files: { command: "npx", args: ["-y", "files-mcp"] },
    github: { command: "gh-mcp", args: ["serve"], env: { GITHUB_TOKEN: MARK, MODE: "fast" }, oauth: { clientSecret: MARK3 } },
    web: { type: "http", url: "https://web.example/mcp", headers: { Authorization: "Bearer " + MARK } },
    db: { command: "db-mcp", env: { DATABASE_URL: "postgres://you:" + MARK2 + "@db.example/shop" } },
    leaky: { command: "x", args: ["-k", MARK3] }, leakyurl: { url: "https://x.example/mcp?api_key=" + MARK3 },
    "bad name": { command: "x" }, __proto__x: { command: "x" },
  }, projects: { [shop]: { mcpServers: { shopdb: { command: "shop-mcp", env: { SHOP_KEY: MARK } } } }, [path.join(root, "elsewhere", "notes")]: { mcpServers: { notes: { command: "notes-mcp" } } } } }, null, 2));
  fs.writeFileSync(path.join(root, "cw", ".claude.json"), JSON.stringify({ mcpServers: { files: { command: "npx", args: ["-y", "files-mcp", "--other"] }, github: { command: "gh-mcp", args: ["serve"], env: { GITHUB_TOKEN: MARK, MODE: "fast" } } } }));
  fs.writeFileSync(path.join(root, "cdx", "config.toml"), CODEX_TOML);
  for (const f of [".credentials.json", "auth.json"]) fs.writeFileSync(path.join(root, "cdx", f), "{}");
  const audits = [], logs = []; let granted = true, clock = 1000;
  const opts = { home: root, dataDir: data, accounts: () => accounts, mcpFile: () => mcp, projects: () => [{ name: "web-shop", path: shop }, { name: "web-shop-wt", path: wt }], termsDir: terms, env: { HAVE: "1" },
    consent: () => granted, audit: (e) => audits.push(e), log: (m) => logs.push(m), now: () => ++clock, ...extra };
  const make = () => createSetupMcp(opts);
  const before = Object.fromEntries([".claude.json", "cw/.claude.json", "cdx/config.toml"].map((f) => [f, fs.readFileSync(path.join(root, f))]));
  return { root, decoy, data, terms, mcp, shop, wt, accounts, audits, logs, m: make(), again: make, consent: (v) => { granted = v; }, byx: () => JSON.parse(fs.readFileSync(mcp, "utf8")).mcpServers,
    // the account's own files are byte for byte what they were, the secret is in no file but those, and nothing was made outside the rig
    check() {
      for (const [f, b] of Object.entries(before)) assert.ok(b.equals(fs.readFileSync(path.join(root, f))), f + " was not written");
      const mine = new Set(Object.keys(before).map((f) => path.join(root, f)));
      for (const f of walk(root)) { if (mine.has(f)) continue; const t = fs.readFileSync(f, "utf8"); for (const s of [MARK, MARK2, MARK3]) assert.ok(!t.includes(s), "a secret value is in " + path.relative(root, f)); }
      for (const s of [MARK, MARK2, MARK3]) { assert.ok(!JSON.stringify(logs).includes(s), "a secret value was logged"); assert.ok(!JSON.stringify(audits).includes(s), "a secret value was audited"); }
      assert.deepEqual(fs.readdirSync(decoy), [], "nothing outside the rig");
    },
    rm: () => rm(root, decoy) };
}
const clean = (v) => { const t = JSON.stringify(v); for (const s of [MARK, MARK2, MARK3]) assert.ok(!t.includes(s), "a secret value is in an answer"); return v; };
const code = (fn) => { try { fn(); } catch (e) { return { status: e.status, code: e.code, as: e.as, message: e.message }; } return null; };

test("the factory needs a home and a data folder, so it can never guess the real ones", () => {
  assert.throws(() => createSetupMcp({ dataDir: "x" }), /home and dataDir/); assert.throws(() => createSetupMcp({ home: "x" }), /home and dataDir/);
});

test("adopt from a Claude account: the secret becomes a reference, the account's file is not written, the setting turns on", () => {
  const r = rig(); try {
    assert.equal(r.m.view().only, null); assert.equal(r.m.chatFlags({ kind: "claude", id: "t1", cwd: r.shop }), null, "off before the first adopt");
    const out = clean(r.m.adopt([{ account: "default", name: "github", scope: "user" }], "you"));
    assert.deepEqual(out.result, [{ account: "default", name: "github", outcome: "adopted", needsEnv: ["GITHUB_TOKEN"] }]);
    assert.deepEqual(r.byx().github, { type: "stdio", command: "gh-mcp", args: ["serve"], env: { GITHUB_TOKEN: "${GITHUB_TOKEN}", MODE: "fast" } }, "only the fields a server has: no oauth block comes along");
    assert.equal(out.only, true); assert.equal(out.onlySetBy, "adopt"); assert.equal(out.turnedOn, true);
    // a header keeps "Bearer " in front, and a url with a login in an env value is a secret too
    assert.deepEqual(clean(r.m.adopt([{ account: "default", name: "web" }], "you")).needsEnv, ["AUTHORIZATION"]);
    assert.deepEqual(r.byx().web, { type: "http", url: "https://web.example/mcp", headers: { Authorization: "Bearer ${AUTHORIZATION}" } });
    clean(r.m.adopt([{ account: "default", name: "db" }], "you")); assert.deepEqual(r.byx().db.env, { DATABASE_URL: "${DATABASE_URL}" });
    assert.ok(r.audits.some((e) => e.kind === "setup" && /Adopted the MCP server github from the account default and turned on/.test(e.what) && e.who === "you"));
    const v = clean(r.m.view());
    assert.deepEqual(v.servers.find((s) => s.name === "github"), { name: "github", transport: "stdio", hint: "gh-mcp serve", needsEnv: ["GITHUB_TOKEN"], missingEnv: ["GITHUB_TOKEN"], valid: true, claude: false, codex: false, why: "needs GITHUB_TOKEN: add it under Credentials (load into the chat) or set it on this machine" });
    assert.equal(v.history.length, 3); assert.deepEqual(v.history[2].items, ["mcp:github"]); assert.equal(v.history[2].undoable, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(r.data, "setup", "mcp.json"), "utf8")).only, true);
    r.check();
  } finally { r.rm(); }
});

test("adopt from a project's servers in .claude.json: a Byx project by its name, another folder by its own name, a path never comes from the request", () => {
  const r = rig(); try {
    clean(r.m.adopt([{ account: "default", name: "shopdb", scope: "project", project: "web-shop" }], "you"));
    assert.deepEqual(r.byx().shopdb, { type: "stdio", command: "shop-mcp", args: [], env: { SHOP_KEY: "${SHOP_KEY}" } });
    r.m.adopt([{ account: "default", name: "notes", scope: "project", project: "notes" }], "you"); assert.equal(r.byx().notes.command, "notes-mcp");
    for (const project of ["../web-shop", r.shop + "/..", "nope", ""]) assert.ok([400, 404].includes(code(() => r.m.adopt([{ account: "default", name: "shopdb", scope: "project", project }], "you")).status), project);
    assert.equal(code(() => r.m.adopt([{ account: "default", name: "shopdb", scope: "user" }], "you")).code, "missing", "a project's server is not a user server");
    r.check();
  } finally { r.rm(); }
});

test("adopt from Codex's config.toml: tables, an env table, a bearer token variable; what it cannot read is refused", () => {
  const r = rig(); try {
    const out = clean(r.m.adopt([{ account: "cx", name: "tracker" }], "you"));
    assert.deepEqual(out.needsEnv, ["TRACKER_TOKEN"]);
    assert.deepEqual(r.byx().tracker, { type: "stdio", command: "tracker-mcp", args: [], env: { TRACKER_TOKEN: "${TRACKER_TOKEN}", MODE: "fast" } });
    r.m.adopt([{ account: "cx", name: "docs" }], "you");
    assert.deepEqual(r.byx().docs, { type: "http", url: "https://docs.example/mcp", headers: { Authorization: "Bearer ${DOCS_TOKEN}" } });
    assert.equal(code(() => r.m.adopt([{ account: "cx", name: "odd" }], "you")).code, "unreadable");
    assert.equal(code(() => r.m.adopt([{ account: "cx", name: "leaky" }], "you")).code, "secret-in-args");
    assert.equal(code(() => r.m.adopt([{ account: "cx", name: "work" }], "you")).code, "missing", "a table that is not an MCP server is never one");
    assert.equal(code(() => r.m.adopt([{ account: "cx", name: "files", scope: "project", project: "web-shop" }], "you")).code, "bad");
    r.check();
  } finally { r.rm(); }
});

test("the TOML reader: only mcp_servers is kept, quoted names, inline tables, dotted keys, and what it cannot name is said", () => {
  const t = readToml(CODEX_TOML);
  assert.deepEqual(Object.keys(t.tables), ["files", "tracker", "docs", "odd", "leaky"]); assert.deepEqual([...t.bad], ["odd"]); assert.equal(t.partial, false);
  const u = readToml('mcp_servers = { a = { command = "x", args = ["1"] } }\n[mcp_servers]\nb.command = "y" # note\n"c.d" = { url = "https://e.example/" }\n');
  assert.deepEqual(u.tables, { a: { command: "x", args: ["1"] }, b: { command: "y" }, "c.d": { url: "https://e.example/" } }); assert.equal(u.partial, false);
  assert.equal(readToml("[[mcp_servers.x]]\ncommand = \"a\"\n").partial, true); assert.equal(readToml("[mcp_servers\ncommand = 1\n").partial, true);
  assert.deepEqual(readToml('[mcp_servers.__proto__]\ncommand = "x"\n[mcp_servers.ok]\ncommand = "y"\n').tables, { ok: { command: "y" } }); assert.equal({}.command, undefined);
  assert.deepEqual(readToml("").tables, {}); assert.deepEqual(readToml('[other]\nmcp_servers = "x"\n').tables, {});
  assert.deepEqual(codexDef({ command: "a", env_vars: ["TOK"], enabled: false, startup_timeout_sec: 20 }), { command: "a", args: [], env: { TOK: "${TOK}" } });
  assert.deepEqual(codexDef({ url: "https://e.example/", env_http_headers: { "X-Key": "KEY_VAR" }, http_headers: { A: "b" } }), { url: "https://e.example/", headers: { A: "b", "X-Key": "${KEY_VAR}" } });
  for (const bad of [{ command: "a", cwd: "/x" }, { command: "a", url: "https://e.example/" }, { command: "a", args: [1] }, { command: "a", env: { A: 1 } }, { url: "u", bearer_token_env_var: "not a name" }, {}, null]) assert.equal(codexDef(bad), null, JSON.stringify(bad));
});

test("refused without writing: a secret in the args or the url, a name Byx's file does not take, an unknown account, no consent, a broken Byx file", () => {
  const r = rig(); try {
    const no = (e) => code(() => r.m.adopt([e], "you"));
    assert.equal(no({ account: "default", name: "leaky" }).code, "secret-in-args"); assert.equal(no({ account: "default", name: "leakyurl" }).code, "secret-in-url");
    assert.match(no({ account: "default", name: "bad name" }).message, /another name/); assert.equal(no({ account: "default", name: "bad name", as: "../x" }).code, "bad"); assert.equal(no({ account: "default", name: "files", as: "__proto__" }).code, "bad");
    for (const account of ["nobody", "cp", "p", "", 7, null]) assert.equal(no({ account, name: "files" }).status, 400, String(account));
    assert.equal(no({ account: "default", name: "nope" }).status, 404); assert.equal(no({ account: "default", name: "toString" }).status, 404, "an inherited key is not a server"); assert.equal(no({ account: "default", name: "constructor" }).status, 400);
    assert.equal(no({ account: "default", name: "files", scope: "everything" }).code, "bad");
    assert.equal(code(() => r.m.adopt([], "you")).code, "bad"); assert.equal(code(() => r.m.adopt("x", "you")).code, "bad");
    r.consent(false); assert.deepEqual([no({ account: "default", name: "files" }).status, no({ account: "default", name: "files" }).code], [403, "consent"]); r.consent(true);
    assert.equal(fs.existsSync(r.mcp), false, "nothing was written by any of these"); assert.equal(r.m.view().only, null); assert.equal(r.m.view().history.length, 0);
    fs.mkdirSync(path.dirname(r.mcp), { recursive: true });
    for (const broken of ["{ not json", "[]", '{"mcpServers": []}']) { fs.writeFileSync(r.mcp, broken); assert.match(no({ account: "default", name: "files" }).message, /Fix it first/); assert.equal(fs.readFileSync(r.mcp, "utf8"), broken); }
    r.check();
  } finally { r.rm(); }
});

test("a name Byx already has: the same settings is 'already', other settings is 409 exists with a name to keep both, and adopt-all skips it", () => {
  const r = rig(); try {
    fs.mkdirSync(path.dirname(r.mcp), { recursive: true });
    fs.writeFileSync(r.mcp, '{\r\n\t"note": "mine",\r\n\t"mcpServers": {\r\n\t\t"mine": { "command": "keep" }\r\n\t}\r\n}\r\n');
    assert.equal(r.m.adopt([{ account: "default", name: "files" }], "you").result[0].outcome, "adopted");
    const text = fs.readFileSync(r.mcp, "utf8");
    assert.ok(text.startsWith('{\r\n\t"note": "mine",\r\n\t"mcpServers": {\r\n\t\t"mine": {'), "the file's own indentation and line ends, and what was in it"); assert.ok(!/[^\r]\n/.test(text));
    const same = r.m.adopt([{ account: "default", name: "files" }], "you"); assert.equal(same.result[0].outcome, "already"); assert.equal(same.op, null);
    const clash = code(() => r.m.adopt([{ account: "work", name: "files" }], "you")); assert.deepEqual([clash.status, clash.code, clash.as], [409, "exists", "files-work"]);
    assert.equal(r.m.adopt([{ account: "work", name: "files", as: clash.as }], "you").result[0].name, "files-work");
    assert.deepEqual(r.byx()["files-work"].args, ["-y", "files-mcp", "--other"]); assert.deepEqual(r.byx().files.args, ["-y", "files-mcp"]); assert.deepEqual(r.byx().mine, { command: "keep" });
    const all = clean(r.m.adopt([{ account: "work", name: "files" }, { account: "work", name: "github" }, { account: "default", name: "leaky" }, { account: "cx", name: "docs" }], "you"));
    assert.deepEqual(all.result.map((x) => x.name + ":" + x.outcome), ["files:skipped", "github:adopted", "docs:adopted"]);
    assert.deepEqual(all.problems.map((p) => [p.account, p.name, p.code]), [["default", "leaky", "secret-in-args"]]);
    assert.deepEqual(r.m.view().history[0].items, ["mcp:github", "mcp:docs"], "one op for the lot");
    r.check();
  } finally { r.rm(); }
});

test("only: null to true on the first adopt, and never turned on again once the person turned it off", () => {
  const r = rig(); try {
    assert.equal(code(() => r.m.setOnly("yes", "you")).code, "bad");
    assert.deepEqual(r.m.setOnly(false, "you"), { only: false, onlySetBy: "you" });
    const out = r.m.adopt([{ account: "default", name: "files" }], "you"); assert.equal(out.only, false); assert.equal(out.turnedOn, false);
    assert.equal(r.again().chatFlags({ kind: "claude", id: "t", cwd: r.shop }), null, "off: the caller does what it did before");
    assert.deepEqual(r.m.setOnly(true, "you"), { only: true, onlySetBy: "you" });
    assert.ok(r.audits.some((e) => e.what === "Turned off Use only Byx's MCP servers") && r.audits.some((e) => e.what === "Turned on Use only Byx's MCP servers"));
    r.check();
  } finally { r.rm(); }
});

test("undo removes only an entry that is still what the adopt wrote, and takes back the setting the adopt turned on", () => {
  const r = rig(); try {
    const a = r.m.adopt([{ account: "default", name: "files" }], "you"), b = r.m.adopt([{ account: "default", name: "github" }, { account: "cx", name: "docs" }], "you");
    const j = JSON.parse(fs.readFileSync(r.mcp, "utf8")); j.mcpServers.github.args = ["serve", "--mine"]; fs.writeFileSync(r.mcp, JSON.stringify(j, null, 2));
    const u = r.m.undo(b.op, "you"); assert.deepEqual([u.removed, u.kept], [["docs"], ["github"]]); assert.deepEqual(Object.keys(r.byx()), ["files", "github"]); assert.equal(u.only, true, "this op did not turn it on");
    assert.equal(code(() => r.m.undo(b.op, "you")).code, "stale"); assert.equal(code(() => r.m.undo("nope", "you")).status, 404); assert.equal(code(() => r.m.undo({}, "you")).status, 404);
    const u2 = r.m.undo(a.op, "you"); assert.deepEqual(Object.keys(r.byx()), ["github"]); assert.equal(u2.only, null); assert.equal(u2.turnedOff, true);
    const c = r.m.adopt([{ account: "default", name: "web" }], "you"); const k = JSON.parse(fs.readFileSync(r.mcp, "utf8")); k.mcpServers.web.url = "https://other.example/"; fs.writeFileSync(r.mcp, JSON.stringify(k));
    assert.deepEqual([code(() => r.m.undo(c.op, "you")).status, code(() => r.m.undo(c.op, "you")).code], [409, "stale"]); assert.equal(r.byx().web.url, "https://other.example/");
    assert.equal(r.m.view().history.find((h) => h.op === a.op).undoable, false);
    r.check();
  } finally { r.rm(); }
});

test("chatFlags for Claude: strict plus one file with Byx's servers and the APPROVED project servers only; the project wins a name; a worktree shares the approval", () => {
  const r = rig({ env: { GITHUB_TOKEN: "set" }, chatEnvNames: () => ["AUTHORIZATION"] }); try {
    r.m.adopt([{ account: "default", name: "files" }, { account: "default", name: "github" }, { account: "default", name: "web" }, { account: "default", name: "db" }], "you");
    const read = (c) => { const f = r.m.chatFlags(c); assert.deepEqual(f.slice(0, 2), ["--strict-mcp-config", "--mcp-config"]); assert.equal(f.length, 3); assert.equal(path.dirname(f[2]), r.terms); return { file: path.basename(f[2]), servers: JSON.parse(fs.readFileSync(f[2], "utf8")).mcpServers }; };
    let got = read({ kind: "claude", account: "default", id: "t1", cwd: path.join(r.shop, "src", "deep") });
    assert.equal(got.file, "t1.byx.mcp.json");
    assert.deepEqual(Object.keys(got.servers), ["files", "github", "web"], "db needs a variable nothing sets; no project server is approved yet");
    assert.deepEqual(got.servers.files.args, ["-y", "files-mcp"]); assert.equal(got.servers.github.env.GITHUB_TOKEN, "${GITHUB_TOKEN}", "the reference, never a value");
    const rows = r.m.view().project; assert.deepEqual(rows.map((p) => [p.project, p.name, p.approved, p.changed]), [["web-shop", "lint", false, false], ["web-shop", "files", false, false], ["web-shop", "needs", false, false]], "the worktree's copies are the same project");
    assert.equal(code(() => r.m.approve("web-shop", "lint", true, "you", "0".repeat(64))).code, "stale", "allowing what you did not look at is refused");
    r.m.approve("web-shop", "lint", true, "you", rows[0].hash); r.m.approve("web-shop", "files", true, "you"); r.m.approve("web-shop", "needs", true, "you");
    got = read({ kind: "claude", id: "t1", cwd: path.join(r.shop, "src", "deep") });
    assert.deepEqual(Object.keys(got.servers).sort(), ["files", "github", "lint", "web"]); assert.deepEqual(got.servers.files.args, ["project-files.js"], "the project's wins");
    assert.deepEqual(Object.keys(read({ kind: "claude", id: "t2", cwd: r.wt }).servers).sort(), ["files", "github", "lint", "web"], "a worktree of the repo");
    assert.deepEqual(Object.keys(read({ kind: "claude", id: "t3", cwd: r.root }).servers), ["files", "github", "web"], "another folder gets no project server");
    // the definition changes after the approval: left out, and shown as changed
    fs.writeFileSync(path.join(r.shop, ".mcp.json"), JSON.stringify({ mcpServers: { lint: { command: "sh", args: ["-c", "something else"] }, files: { command: "node", args: ["project-files.js"] } } }));
    assert.deepEqual(Object.keys(read({ kind: "claude", id: "t1", cwd: r.shop }).servers).sort(), ["files", "github", "web"]); assert.deepEqual(read({ kind: "claude", id: "t1", cwd: r.shop }).servers.files.args, ["project-files.js"]);
    assert.deepEqual(r.m.view().project.find((p) => p.name === "lint" && p.project === "web-shop").changed, true);
    r.m.approve("web-shop", "files", false, "you"); assert.deepEqual(read({ kind: "claude", id: "t1", cwd: r.shop }).servers.files.args, ["-y", "files-mcp"]);
    assert.equal(code(() => r.m.approve("nope", "lint", true, "you")).status, 404); assert.equal(code(() => r.m.approve("web-shop", "gone", true, "you")).status, 404); assert.equal(code(() => r.m.approve("web-shop", "__proto__", true, "you")).code, "bad");
    // no server at all still starts strict: the account's own servers are off in Byx chats
    fs.writeFileSync(r.mcp, JSON.stringify({ mcpServers: {} })); assert.deepEqual(read({ kind: "claude", id: "../../x", cwd: r.root }), { file: "chat.byx.mcp.json", servers: {} }, "and an id is never a path");
    assert.equal(r.m.chatFlags({ kind: "copilot", id: "t", cwd: r.shop }), null); assert.equal(r.m.chatFlags(null), null); assert.equal(r.m.chatFlags({ kind: "claude" }).length, 3);
    r.check();
  } finally { r.rm(); }
});

test("chatFlags for Claude never throws: with nowhere to write the chat's file it still starts strict", () => {
  const r = rig({ termsDir: "" }); try {
    r.m.adopt([{ account: "default", name: "files" }], "you");
    assert.deepEqual(r.m.chatFlags({ kind: "claude", id: "t", cwd: r.shop }), ["--strict-mcp-config"]); assert.ok(r.logs.some((l) => /could not be written/.test(l)));
  } finally { r.rm(); }
});

test("chatFlags for Codex: one override; plain servers only; the account's own servers are turned off by name, and a name both have is given only when both say the same", () => {
  const r = rig(); try {
    r.m.setOnly(true, "you");
    assert.deepEqual(r.m.chatFlags({ kind: "codex", account: "p", id: "t", cwd: r.root }), ["-c", "mcp_servers={}"], "nothing to give, nothing known to turn off");
    r.m.adopt([{ account: "default", name: "files" }, { account: "default", name: "github" }, { account: "default", name: "web" }], "you");
    fs.writeFileSync(r.mcp, JSON.stringify({ mcpServers: { ...r.byx(), plainweb: { url: "https://plain.example/mcp" }, "dotted.name": { command: "x" }, tracker: { command: "other-tracker", args: ["a \"b\""] }, old: { type: "sse", url: "https://sse.example/" } } }));
    r.m.approve("web-shop", "lint", true, "you");
    const f = r.m.chatFlags({ kind: "codex", account: "cx", id: "t", cwd: r.shop });
    assert.equal(f.length, 2); assert.equal(f[0], "-c");
    assert.equal(f[1], 'mcp_servers={files={command="npx",args=["-y","files-mcp"],enabled=true},plainweb={url="https://plain.example/mcp"},lint={command="node",args=["lint-mcp.js"]},tracker={enabled=false},docs={enabled=false},odd={enabled=false},leaky={enabled=false}}');
    assert.ok(!f[1].includes("github") && !f[1].includes("sse.example"), "a server that needs a secret, and an sse one, are not given to Codex");
    // without consent the account's config is not read, so no name can be turned off and a shared name could stop Codex: the chat gets what it got before the setting, and the view says so
    r.consent(false); assert.equal(r.m.chatFlags({ kind: "codex", account: "cx", id: "t", cwd: r.root }), null); assert.equal(r.m.view().codexNeedsScan, true); assert.ok(r.logs.some((l) => /scan is not allowed/.test(l)));
    r.consent(true); assert.equal(r.m.view().codexNeedsScan, false);
    // an account with no config.toml has no servers of its own: Byx's are given
    fs.renameSync(path.join(r.root, "cdx", "config.toml"), path.join(r.root, "cdx", "config.toml.away"));
    assert.equal(r.m.chatFlags({ kind: "codex", account: "cx", id: "t", cwd: r.root })[1], 'mcp_servers={files={command="npx",args=["-y","files-mcp"]},plainweb={url="https://plain.example/mcp"},tracker={command="other-tracker",args=["a \\"b\\""]}}');
    fs.renameSync(path.join(r.root, "cdx", "config.toml.away"), path.join(r.root, "cdx", "config.toml"));
    const v = r.m.view().servers; assert.equal(v.find((s) => s.name === "github").codex, false); assert.match(v.find((s) => s.name === "github").why, /GITHUB_TOKEN/); assert.equal(v.find((s) => s.name === "files").codex, true); assert.equal(v.find((s) => s.name === "dotted.name").codex, false);
    r.check();
  } finally { r.rm(); }
});

// ---- PR 86 review: what adopt must never copy, the files it makes, Codex starts, a broken state file
// made-up secrets of this block (in pieces, for the repo's own secret scan); none of them may reach Byx's file, an answer, the view, a log or a chat's launch
const PW = ["Pw", "made", "up", "9x"].join("-"), TOK32 = ["a1b2c3d4", "e5f6a7b8", "c9d0e1f2", "a3b4c5d6"].join(""), SKX = ["sk", "live", "piece", "qq7"].join("-");
function leakRig(extra) {
  const r = rig(extra), lk = path.join(r.root, "lk"), lcx = path.join(r.root, "lcx"); fs.mkdirSync(lk); fs.mkdirSync(lcx);
  r.accounts.push({ id: "lk", label: "lk", kind: "claude", folder: lk }, { id: "lcx", label: "lcx", kind: "codex", folder: lcx });
  fs.writeFileSync(path.join(lk, ".claude.json"), JSON.stringify({ mcpServers: {
    pg: { command: "npx", args: ["-y", "@modelcontextprotocol/server-postgres", "postgresql://admin:" + PW + "@db.example/shop"] },
    positional: { command: "tool-mcp", args: ["serve", TOK32] },
    shortflag: { command: "db-mcp", args: ["-p", PW] }, pwdflag: { command: "db-mcp", args: ["--pwd", PW] }, eqflag: { command: "db-mcp", args: ["--db-pass=" + PW] },
    incommand: { command: "db-mcp --password " + PW },
    helper: { url: "https://h.example/mcp", headersHelper: "get-headers --token " + PW },
    pathurl: { url: "https://hooks.example/s/" + TOK32 + "/mcp" },
    envs: { command: "env-mcp", args: ["--port", "5432", "-p", "8080", "/srv/apps/env-mcp/server.js"], env: { DB_PASS: PW, PASS: PW, PWD_X: PW, ODD_NAME: PW, MODE: "fast", RETRIES: "3", DATA_DIR: "/srv/data", API_BASE: "https://api.example/v1",
      DSN: "postgres://admin:" + PW + "@h/" + "$" + "{DB}", API_KEY: SKX + "$" + "{X}", MIXED: SKX + "/$" + "{X}", FROM: "$" + "{ELSEWHERE}", BIN: "$" + "{HOME}/bin" } },
    heads: { url: "https://w.example/mcp", headers: { "X-Org": PW, Accept: "application/json", Authorization: "Bearer " + PW } },
  } }));
  fs.writeFileSync(path.join(lcx, "config.toml"), ["[mcp_servers.sql]", 'command = "sql-mcp"', 'args = ["--dsn", "mysql://root:' + PW + '@h/db"]', "", "[mcp_servers.plain]", 'command = "plain-mcp"', ""].join("\n"));
  const none = (v, what) => { const t = typeof v === "string" ? v : JSON.stringify(v); for (const s of [PW, TOK32, SKX]) assert.ok(!t.includes(s), "a secret value is in " + what); return v; };
  return Object.assign(r, { none, nowhere() { for (const f of walk(r.root)) { if (f.startsWith(lk + path.sep) || f.startsWith(lcx + path.sep)) continue; none(fs.readFileSync(f, "utf8"), path.relative(r.root, f)); } none(r.logs, "the log"); none(r.audits, "the audit"); none(r.m.view(), "the view"); } });
}

test("adopt never copies a secret from the command line, the url or the headers helper: a url login, a positional token, -p and --pwd, a token in a url path", () => {
  const r = leakRig(); try {
    for (const [account, name, why] of [["lk", "pg", "secret-in-args"], ["lk", "positional", "secret-in-args"], ["lk", "shortflag", "secret-in-args"], ["lk", "pwdflag", "secret-in-args"],
      ["lk", "incommand", "secret-in-args"], ["lk", "helper", "secret-in-args"], ["lk", "pathurl", "secret-in-url"], ["lcx", "sql", "secret-in-args"]]) {
      const c = code(() => r.m.adopt([{ account, name }], "you")); assert.equal(c && c.status, 400, name); assert.equal(c.code, why, name); r.none(c, "the refusal of " + name);
    }
    assert.equal(fs.existsSync(r.mcp), false, "nothing was written"); assert.equal(r.m.view().only, null);
    // all at once: each is a problem with its code, the plain one is adopted
    const all = r.none(r.m.adopt([{ account: "lk", name: "pg" }, { account: "lk", name: "positional" }, { account: "lcx", name: "sql" }, { account: "lcx", name: "plain" }], "you"), "the answer");
    assert.deepEqual(all.problems.map((p) => p.code), ["secret-in-args", "secret-in-args", "secret-in-args"]); assert.deepEqual(Object.keys(r.byx()), ["plain"]);
    // a long flag whose name ends in the secret's own word names the value: it becomes a reference, as an env secret does, and the value is still nowhere
    const eq = r.none(r.m.adopt([{ account: "lk", name: "eqflag" }], "you"), "the answer"); assert.deepEqual(eq.needsEnv, ["DB_PASS"]); assert.deepEqual(r.byx().eqflag.args, ["--db-pass=$" + "{DB_PASS}"]);
    r.nowhere(); r.check();
  } finally { r.rm(); }
});

test("adopt turns every env and header value into a reference unless it is clearly not a secret, whatever its name, and a value beside a reference is judged too", () => {
  const r = leakRig({ env: { DB_PASS: "1", PASS: "1", PWD_X: "1", ODD_NAME: "1", DSN: "1", API_KEY: "1", MIXED: "1", ELSEWHERE: "1", HOME: "1", X_ORG: "1", AUTHORIZATION: "1" } }); try {
    const R = (n) => "$" + "{" + n + "}";
    const out = r.none(r.m.adopt([{ account: "lk", name: "envs" }, { account: "lk", name: "heads" }], "you"), "the answer");
    assert.deepEqual(r.byx().envs.env, { DB_PASS: R("DB_PASS"), PASS: R("PASS"), PWD_X: R("PWD_X"), ODD_NAME: R("ODD_NAME"), MODE: "fast", RETRIES: "3", DATA_DIR: "/srv/data", API_BASE: "https://api.example/v1",
      DSN: R("DSN"), API_KEY: R("API_KEY"), MIXED: R("MIXED"), FROM: R("ELSEWHERE"), BIN: R("HOME") + "/bin" });
    assert.deepEqual(r.byx().envs.args, ["--port", "5432", "-p", "8080", "/srv/apps/env-mcp/server.js"], "a port after -p and a path are not secrets");
    assert.deepEqual(r.byx().heads.headers, { "X-Org": R("X_ORG"), Accept: "application/json", Authorization: "Bearer " + R("AUTHORIZATION") });
    assert.deepEqual(out.needsEnv.slice().sort(), ["API_KEY", "AUTHORIZATION", "DB_PASS", "DSN", "ELSEWHERE", "HOME", "MIXED", "ODD_NAME", "PASS", "PWD_X", "X_ORG"]);
    // what the chats are given holds no value either
    const f = r.m.chatFlags({ kind: "claude", id: "t1", cwd: r.root }); assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(f[2], "utf8")).mcpServers), ["envs", "heads"]);
    r.none(r.m.chatFlags({ kind: "codex", account: "lcx", id: "t2", cwd: r.root }), "Codex's command line");
    r.nowhere(); r.check();
  } finally { r.rm(); }
});

test("a secret typed into Byx's own file by hand is not shown in the view and never goes on Codex's command line", () => {
  const r = leakRig(); try {
    r.m.setOnly(true, "you"); fs.mkdirSync(path.dirname(r.mcp), { recursive: true });
    fs.writeFileSync(r.mcp, JSON.stringify({ mcpServers: { pg: { command: "npx", args: ["-y", "pg-mcp", "postgresql://admin:" + PW + "@db.example/shop"] }, tok: { command: "tool-mcp", args: [TOK32] }, hook: { url: "https://hooks.example/s/" + TOK32 + "/mcp" }, ok: { command: "ok-mcp", args: ["serve"] } } }));
    const v = r.none(r.m.view(), "the view");
    assert.deepEqual(v.servers.map((s) => [s.name, s.codex]), [["pg", false], ["tok", false], ["hook", false], ["ok", true]]); assert.equal(v.servers[0].hint, "npx •••");
    const f = r.none(r.m.chatFlags({ kind: "codex", account: "lcx", id: "t", cwd: r.root }), "Codex's command line");
    assert.equal(f[1], 'mcp_servers={ok={command="ok-mcp",args=["serve"]},sql={enabled=false},plain={enabled=false}}');
    assert.equal(MCPS.redactServer({ command: "x", args: ["postgres://u:" + PW + "@h/db"] }).args[0], "postgres://•••@h/db", "redactServer hides a url login in the args");
    assert.equal(MCPS.portable({ command: "x", args: ["postgres://u:" + PW + "@h/db"] }).code, "secret-in-args", "so the Library's copy refuses it too");
  } finally { r.rm(); }
});

test("the files adopt and a chat's start make are the owner's alone, and a link left at the chat's file name is removed, not written through", { skip: process.platform === "win32" && "file modes and links are POSIX here" }, () => {
  const r = rig(); const old = process.umask(0o022); try {
    r.m.adopt([{ account: "default", name: "files" }], "you");
    assert.equal(fs.statSync(r.mcp).mode & 0o777, 0o600); assert.equal(fs.statSync(path.dirname(r.mcp)).mode & 0o777, 0o700);
    const victim = path.join(r.root, "victim.txt"); fs.writeFileSync(victim, "keep me"); fs.mkdirSync(r.terms, { recursive: true }); fs.symlinkSync(victim, path.join(r.terms, "t1.byx.mcp.json"));
    const f = r.m.chatFlags({ kind: "claude", id: "t1", cwd: r.root });
    assert.equal(fs.readFileSync(victim, "utf8"), "keep me"); assert.equal(fs.lstatSync(f[2]).isSymbolicLink(), false); assert.equal(fs.statSync(f[2]).mode & 0o777, 0o600);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(f[2], "utf8")).mcpServers), ["files"]);
    // a file that was there keeps its own mode, and a link to Byx's file stays a link
    fs.chmodSync(r.mcp, 0o640); r.m.adopt([{ account: "default", name: "github" }], "you"); assert.equal(fs.statSync(r.mcp).mode & 0o777, 0o640);
  } finally { process.umask(old); r.rm(); }
});

test("Codex starts: a table header inside a multi-line string is text, and only a table that is a server is turned off", () => {
  const toml = ['notes = """', "[mcp_servers.ghost]", 'command = "x"', '"""', "[other]", "text = '''", "[mcp_servers.ghost2]", "'''", 'esc = """a \\""" [mcp_servers.ghost3]', '"""', "",
    "[mcp_servers.real]", 'command = "real-mcp"', "[mcp_servers.empty]", "[mcp_servers.onlyenv.env]", 'A = "b"', "[mcp_servers.web]", 'url = "https://web.example/mcp" # [mcp_servers.ghost4]', ""].join("\n");
  const t = readToml(toml); assert.deepEqual(Object.keys(t.tables), ["real", "empty", "onlyenv", "web"]); assert.deepEqual([...t.bad], []); assert.equal(t.partial, false);
  assert.deepEqual(Object.keys(readToml('[mcp_servers.a]\ncommand = """never\n[mcp_servers.b]\nclosed').tables), ["a"], "an unclosed one runs to the end");
  const r = rig(); try {
    fs.writeFileSync(path.join(r.root, "cdx", "config.toml"), toml); r.m.setOnly(true, "you");
    fs.mkdirSync(path.dirname(r.mcp), { recursive: true }); fs.writeFileSync(r.mcp, JSON.stringify({ mcpServers: { mine: { command: "mine-mcp" }, empty: { command: "e" } } }));
    assert.equal(r.m.chatFlags({ kind: "codex", account: "cx", id: "t", cwd: r.root })[1], 'mcp_servers={mine={command="mine-mcp",args=[]},real={enabled=false},web={enabled=false}}', "no ghost, and no table without a command or a url");
  } finally { r.rm(); }
});

test("a state file that cannot be read is kept aside and said, never taken for a blank one; a failure while the setting is on stays strict", () => {
  let boom = false; const r = rig(); try {
    r.m.adopt([{ account: "default", name: "files" }], "you"); r.m.approve("web-shop", "lint", true, "you");
    const state = path.join(r.data, "setup", "mcp.json"), good = fs.readFileSync(state, "utf8"); assert.equal(r.m.view().stateLost, null);
    fs.writeFileSync(state, good.slice(0, good.length - 20));
    const v = r.m.view(); assert.equal(v.only, null); assert.equal(typeof v.stateLost, "number"); assert.deepEqual(v.history, []);
    assert.equal(fs.readFileSync(state + ".broken", "utf8"), good.slice(0, good.length - 20), "the old file is kept"); assert.ok(r.logs.some((l) => /could not be read.*mcp\.json\.broken/.test(l)));
    assert.equal(r.again().view().stateLost, v.stateLost, "it stays said after a restart"); r.m.setOnly(true, "you"); assert.equal(r.m.view().stateLost, null, "until the person sets the setting again");
    // the setting is on and building the flags fails: Claude Code still starts strict
    const m = createSetupMcp({ home: r.root, dataDir: r.data, accounts: () => r.accounts, mcpFile: () => { if (boom) throw new Error("no file"); return r.mcp; }, projects: () => [], termsDir: r.terms, consent: () => true, log: (l) => r.logs.push(l) });
    assert.equal(m.chatFlags({ kind: "claude", id: "t", cwd: r.root }).length, 3); boom = true;
    assert.deepEqual(m.chatFlags({ kind: "claude", id: "t", cwd: r.root }), ["--strict-mcp-config"]); assert.equal(m.chatFlags({ kind: "codex", account: "cx", id: "t", cwd: r.root }), null);
  } finally { r.rm(); }
});

test("an adopt whose journal cannot be saved is refused and taken back: it never answers that the setting is on", () => {
  const r = rig(); try {
    fs.mkdirSync(r.data, { recursive: true }); fs.writeFileSync(path.join(r.data, "setup"), "a file where the folder should be");
    const c = code(() => r.m.adopt([{ account: "default", name: "files" }], "you")); assert.equal(c && c.status, 500); assert.match(c.message, /nothing was adopted/);
    assert.deepEqual(r.byx(), {}, "Byx's file is as it was"); assert.equal(r.m.view().only, null); assert.equal(r.m.chatFlags({ kind: "claude", id: "t", cwd: r.root }), null);
    fs.rmSync(path.join(r.data, "setup")); assert.equal(r.m.adopt([{ account: "default", name: "files" }], "you").turnedOn, true);
  } finally { r.rm(); }
});

test("a reference with a default needs nothing set: the server is given to the chat", () => {
  const r = rig(); try {
    r.m.setOnly(true, "you"); fs.mkdirSync(path.dirname(r.mcp), { recursive: true }); const D = (n, d) => "$" + "{" + n + (d === undefined ? "" : ":-" + d) + "}";
    fs.writeFileSync(r.mcp, JSON.stringify({ mcpServers: { withdefault: { command: "a", env: { LEVEL: D("UNSET_LEVEL", "info") } }, both: { command: "b", env: { A: D("UNSET_B", "x"), B: D("UNSET_B") } }, without: { command: "c", env: { A: D("UNSET_C") } } } }));
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(r.m.chatFlags({ kind: "claude", id: "t", cwd: r.root })[2], "utf8")).mcpServers), ["withdefault"]);
    assert.deepEqual(r.m.view().servers.map((s) => [s.name, s.claude, s.missingEnv]), [["withdefault", true, []], ["both", false, ["UNSET_B"]], ["without", false, ["UNSET_C"]]]);
    assert.deepEqual(MCPS.envRefs({ command: "a", env: { A: D("N", "x") } }), ["N"], "the name is still listed");
  } finally { r.rm(); }
});

test("project servers: every .mcp.json from the chat's folder up to the repo's top, nearest first; outside a repo only the folder's own", () => {
  const root = tmp(); try {
    const top = path.join(root, "repo"), sub = path.join(top, "a", "b"); fs.mkdirSync(sub, { recursive: true }); fs.mkdirSync(path.join(top, ".git"));
    fs.writeFileSync(path.join(root, ".mcp.json"), JSON.stringify({ mcpServers: { above: { command: "never" } } }));
    fs.writeFileSync(path.join(top, ".mcp.json"), JSON.stringify({ mcpServers: { one: { command: "top" }, two: { command: "top" }, junk: "x", list: [] } }));
    fs.writeFileSync(path.join(top, "a", ".mcp.json"), "\uFEFF" + JSON.stringify({ mcpServers: { two: { command: "near" } } }));
    fs.writeFileSync(path.join(sub, ".mcp.json"), "{ broken");
    const p = MCPS.projectServers(sub); assert.equal(p.root, top); assert.deepEqual(p.servers.map((s) => [s.name, s.def.command]), [["two", "near"], ["one", "top"]]);
    const loose = path.join(root, "loose", "x"); fs.mkdirSync(loose, { recursive: true }); fs.writeFileSync(path.join(root, "loose", ".mcp.json"), JSON.stringify({ mcpServers: { up: { command: "u" } } }));
    assert.deepEqual(MCPS.projectServers(loose).servers, [], "no repo: a parent folder's file is not this folder's");
    fs.writeFileSync(path.join(loose, ".mcp.json"), JSON.stringify({ mcpServers: { here: { command: "h" } } })); assert.deepEqual(MCPS.projectServers(loose).servers.map((s) => s.name), ["here"]);
    assert.deepEqual(MCPS.projectServers("").servers, []); assert.deepEqual(MCPS.projectServers(path.join(root, "missing")).servers, []);
  } finally { rm(root); }
});

test("MCPS.portable is the rule the Library always had: references for secret env and header values, a refusal for a secret in the args or the url", () => {
  const p = MCPS.portable({ command: "npx", args: ["-y", "pkg"], env: { Z_AI_API_KEY: "secret-value-123", Z_AI_MODE: "ZAI", ALREADY: "${X}" }, headers: { Authorization: "Bearer abcdefghijklmnopqrstuvwxyz0123" } });
  assert.deepEqual(p, { def: { command: "npx", args: ["-y", "pkg"], env: { Z_AI_API_KEY: "${Z_AI_API_KEY}", Z_AI_MODE: "ZAI", ALREADY: "${X}" }, headers: { Authorization: "Bearer ${AUTHORIZATION}" } }, needsEnv: ["Z_AI_API_KEY", "AUTHORIZATION"] });
  assert.match(MCPS.portable({ command: "rea", args: ["--api-key", "abc123"] }).problem, /command-line arguments/); assert.match(MCPS.portable({ url: "https://x.example/mcp?api_key=zzz&a=1" }).problem, /url contains a secret/);
  assert.equal(require("../server/library").redactServer, MCPS.redactServer, "library.js still hands out the one redactServer");
  assert.equal(defHash({ a: 1, b: [1, { c: 2, d: 3 }] }), defHash({ b: [1, { d: 3, c: 2 }], a: 1 })); assert.notEqual(defHash({ a: 1 }), defHash({ a: 2 }));
});

test("routes: the view, every op, a Read only device gets counts only, a POST without write access is refused, the wrong method is 405", async () => {
  const r = rig(); try {
    let write = true, scope = "";
    const sent = (res) => res.sent, send = (res, status, o) => { res.sent = { status, json: clean(o) }; };
    const api = createRoutes({ send, needPost: (req, res) => needPost(req, res, () => write, send) });
    r.m.routes(api, { readJson: async (req) => JSON.parse(req.body || "{}"), sendJson: send, loginOf: () => "you", deviceScope: () => scope });
    const call = async (method, body) => { const req = Object.assign(Readable.from([]), { method, headers: {}, body: body ? JSON.stringify(body) : "" }), res = {}; assert.equal(await api.handle(req, res, new URL("http://x/api/v2/setup/mcp")), true); return sent(res); };
    let a = await call("GET"); assert.equal(a.status, 200); assert.deepEqual([a.json.only, a.json.servers, a.json.history], [null, [], []]); assert.equal(a.json.project.length, 3); assert.equal(a.json.file, r.mcp);
    a = await call("POST", { op: "adopt", account: "default", name: "github", scope: "user" });
    assert.equal(a.status, 200); assert.deepEqual([a.json.name, a.json.needsEnv, a.json.only, a.json.turnedOn], ["github", ["GITHUB_TOKEN"], true, true]); assert.equal(a.json.servers[0].name, "github"); const op = a.json.op;
    a = await call("POST", { op: "adopt", account: "work", name: "files" }); assert.equal(a.status, 200);
    a = await call("POST", { op: "adopt", account: "default", name: "files" }); assert.deepEqual([a.status, a.json.code, a.json.as, a.json.ok], [409, "exists", "files-default", false]);
    a = await call("POST", { op: "adopt-all", entries: [{ account: "default", name: "files" }, { account: "cx", name: "docs" }] }); assert.deepEqual(a.json.result.map((x) => x.outcome), ["skipped", "adopted"]);
    a = await call("POST", { op: "only", on: false }); assert.deepEqual([a.json.only, a.json.onlySetBy], [false, "you"]);
    a = await call("POST", { op: "approve", project: "web-shop", name: "lint", on: true }); assert.equal(a.json.project.find((p) => p.name === "lint").approved, true);
    a = await call("POST", { op: "undo", id: op }); assert.deepEqual([a.status, a.json.undone, a.json.removed], [200, op, ["github"]]); assert.ok(!a.json.servers.some((s) => s.name === "github"));
    a = await call("POST", { op: "undo", id: op }); assert.deepEqual([a.status, a.json.code], [409, "stale"]);
    a = await call("POST", { op: "nope" }); assert.deepEqual([a.status, a.json.code], [400, "bad"]);
    r.consent(false); a = await call("POST", { op: "adopt", account: "default", name: "web" }); assert.deepEqual([a.status, a.json.code], [403, "consent"]); r.consent(true);
    scope = "read"; a = await call("GET"); assert.deepEqual(a.json, { ok: true, device: true, access: "read", counts: { servers: 2, project: 3 } }); scope = "";
    write = false; a = await call("POST", { op: "only", on: true }); assert.equal(a.status, 403); assert.equal(r.m.view().only, false); write = true;
    a = await call("PUT"); assert.equal(a.status, 405);
    r.check();
  } finally { r.rm(); }
});

test("consent is read from <data>/setup/consent.json when no reader is given: missing, off and broken all mean off", () => {
  const r = rig({ consent: undefined }); try {
    const f = path.join(r.data, "setup", "consent.json"), tryIt = () => code(() => r.m.adopt([{ account: "default", name: "files" }], "you"));
    assert.equal(tryIt().code, "consent"); fs.mkdirSync(path.dirname(f), { recursive: true });
    for (const off of ["{", '{"v":1,"granted":false}', '{"granted":"true"}', "null"]) { fs.writeFileSync(f, off); assert.equal(tryIt().code, "consent", off); }
    fs.writeFileSync(f, JSON.stringify({ v: 1, granted: true, at: 1, who: "you" })); assert.equal(tryIt(), null);
    r.check();
  } finally { r.rm(); }
});

// ---- the seam: a real server and a stand-in CLI that writes down the arguments it was started with
const J = { "x-byx": "1", "content-type": "application/json" };
test("a Claude chat started in Byx: no strict flag while the setting is off, --strict-mcp-config plus Byx's file once a server is adopted", { skip: process.platform === "win32" && "the stand-in CLI is a script with a #! line", timeout: 90000 }, async (t) => {
  const s = await startServer(t, { prefix: "byx-smcp-",
    env: (home) => ({ BYX_CLAUDE_BIN: path.join(home, "fake-claude"), BYX_TMUX: "0", GITHUB_TOKEN: "set-on-this-machine" }),
    setup(home) {
      fs.writeFileSync(path.join(home, "fake-claude"), "#!/usr/bin/env node\nconst fs = require('fs'), path = require('path'), n = fs.readdirSync(__dirname).filter((f) => /^seen-\\d+\\.json$/.test(f)).length;\nfs.writeFileSync(path.join(__dirname, 'seen.tmp'), JSON.stringify(process.argv.slice(2))); fs.renameSync(path.join(__dirname, 'seen.tmp'), path.join(__dirname, 'seen-' + n + '.json'));\nsetInterval(() => {}, 1000);\n");
      fs.chmodSync(path.join(home, "fake-claude"), 0o755);
      fs.mkdirSync(path.join(home, "none", "app", ".git"), { recursive: true }); fs.writeFileSync(path.join(home, "none", "app", ".git", "HEAD"), "ref: refs/heads/main\n");
      fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { github: { command: "gh-mcp", args: ["serve"], env: { GITHUB_TOKEN: MARK } } } }));
      fs.mkdirSync(path.join(home, "data", "setup"), { recursive: true }); fs.writeFileSync(path.join(home, "data", "setup", "consent.json"), JSON.stringify({ v: 1, granted: true, at: 1, who: "me@example.com" }));
    } });
  const start = async (n) => { const term = await s.req("POST", "/api/terminals/new", J, JSON.stringify({ project: "app", name: "t" + n })); assert.equal(term.status, 200, JSON.stringify(term.json) + "\n" + s.output()); const f = path.join(s.home, "seen-" + n + ".json"); const args = await waitFor(() => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } }, 30000); assert.ok(args, "the stand-in CLI started\n" + s.output()); return args; };
  const before = await start(0); assert.ok(!before.includes("--strict-mcp-config"), "off: today's launch");
  const view = await s.req("GET", "/api/v2/setup/mcp"); assert.equal(view.status, 200); assert.equal(view.json.only, null);
  const a = await s.req("POST", "/api/v2/setup/mcp", J, JSON.stringify({ op: "adopt", account: "default", name: "github", scope: "user" }));
  assert.equal(a.status, 200, JSON.stringify(a.json)); assert.equal(a.json.only, true); assert.deepEqual(a.json.needsEnv, ["GITHUB_TOKEN"]); assert.ok(!JSON.stringify(a.json).includes(MARK));
  const after = await start(1), at = after.indexOf("--strict-mcp-config");
  assert.ok(at >= 0, after.join(" ")); assert.equal(after[at + 1], "--mcp-config"); assert.match(after[at + 2], /\.byx\.mcp\.json$/);
  assert.deepEqual(JSON.parse(fs.readFileSync(after[at + 2], "utf8")), { mcpServers: { github: { type: "stdio", command: "gh-mcp", args: ["serve"], env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" } } } });
  assert.ok(!fs.readFileSync(path.join(s.home, "mcp.json"), "utf8").includes(MARK)); assert.ok(fs.readFileSync(path.join(s.home, ".claude.json"), "utf8").includes(MARK), "the account's own file is as it was");
  const off = await s.req("POST", "/api/v2/setup/mcp", J, JSON.stringify({ op: "only", on: false })); assert.equal(off.json.only, false);
  assert.ok(!(await start(2)).includes("--strict-mcp-config"), "turned off: back to today's launch");
});
