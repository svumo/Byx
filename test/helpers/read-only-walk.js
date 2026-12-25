"use strict";
// The Server the read-only walks ask (test/read-only-walk*.test.js): the real server.js, with words planted in every place a Read only paired device must not see (WORDS: the login folders,
// the library, the memory store, the shared folder, the MCP file, a credential's reference), and two paired devices, Read only and Full control. Each walk fails on a word sent to the Read only
// one, and on a word that Full control does not come across either: then it is not where the walk looks. The walks are separate files, so each has a server and a time limit of its own.
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { execFileSync } = require("child_process");
const { startServer, request } = require("./server");
const { newDevice } = require("./device-client");
const { createCredentialStore } = require("../../server/credentials");
const { DEVICE_ROUTES: R } = require("../../src/protocol.ts");

const J = { "content-type": "application/json", "x-byx": "1" }, APP = "http://tauri.localhost", ROOT = path.join(__dirname, "..", "..");
const MACHINE = { full: { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.3.3.3" }, read: { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.5.5.5" } };      // helpers/whois-stub.js
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof text === "string" ? text : JSON.stringify(text)); };
const sid = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const HUB = "-srv-zqhub-zqtitle", NOTE = "zqnote.md";

// word -> where it is planted. None of them is in a chat, a transcript or a project file, which a Read only device may see.
const WORDS = { zqperson: "who an account is signed in as", zqorg: "an account's organisation", zqdotlogin: "a login folder's name", zqplainlogin: "a login folder with an ordinary name", zqfound: "a login folder that is no account", zqunder: "a login folder that is a repository in the project folder", zqgone: "the folder of an account that was removed", zqloginfile: "a file in a login folder", zqendpoint: "the address a routed login uses", zqprovider: "an added provider's address",
  zqlibrary: "the library's folder", zqorigin: "where a library item came from", zqskilltext: "a library skill", zqagent: "a library agent", zqcommand: "a library command", zqtool: "a library MCP server", zqtoolcmd: "its command", ZQTOOLVAR: "its variable",
  zqmemory: "the memory store's folder", zqhub: "a memory folder", zqtitle: "a memory project's title", zqnote: "a memory note", zqfirst: "a note's older text", zqsecond: "a note's text", zqwriter: "who changed a note", zqauthor: "the same, as git has it",
  zqshared: "the shared folder", zqrules: "the shared instructions", zqmcp: "the MCP file", zqserver: "an MCP server", zqservercmd: "its command", ZQSERVERVAR: "its variable", ZQREFERENCE: "what a credential refers to", zqloadedvalue: "the value of a credential that is loaded", zqflow: "a workflow, or a run of one, in such a folder", zqlonely: "a skill that is only in such a project",
  zqchromename: "a Chrome profile's name", zqchromefolder: "a Chrome profile's folder", chromeProfile: "the Chrome profile matched to an account", chromeAsk: "the engine's note of a chat that asked to open Chrome", stoppedAt: "its note of the last Stop" };
const words = (text) => Object.keys(WORDS).filter((w) => text.includes(w));

function plant(home, devs) {
  const now = Date.now(), room = path.join(home, "box", "room"), at = (n) => path.join(room, n), proj = path.join(home, "box", "projects", "proj"), notesCopy = path.join(home, "box", "copies", "wt");
  const git = (dir, ...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const device = (id, name, k, machine) => ({ id, name, os: "linux", publicKey: devs[k].publicKey, login: "me@example.com", tailnetDevice: machine, pairedAt: now, confirmedAt: now, lastSeen: null, scope: k });
  put(path.join(home, "data", "devices.json"), { v: 1, devices: [device("devFullCtl01", "Laptop", "full", "d-100-3-3-3"), device("devReadOnly1", "Tablet", "read", "d-100-5-5-5")] });
  // logins: one listed with an ordinary folder name, one found with a dot name
  const login = { oauthAccount: { emailAddress: "zqperson@identity.example", accountUuid: "acc-1", organizationUuid: "org-1", organizationName: "zqorg" } };
  put(path.join(at("zqplainlogin"), ".claude.json"), login); put(path.join(home, ".claude-zqdotlogin", ".claude.json"), login);
  put(path.join(at("zqplainlogin"), "CLAUDE.md"), "zqloginfile\n");
  put(path.join(home, ".claude-zqdotlogin", "skills", "tidy", "SKILL.md"), "---\nname: tidy\ndescription: Tidies up\n---\nx\n");
  put(path.join(home, ".claude-zqfound", ".claude.json"), { oauthAccount: { emailAddress: "zqperson2@identity.example", accountUuid: "acc-2", organizationUuid: "org-2", organizationName: "zqorg" } }); put(path.join(home, ".claude-zqfound", "skills", "apart", "SKILL.md"), "---\nname: apart\n---\nx\n");
  const under = path.join(home, "box", "projects", "zqunder"); put(path.join(under, ".claude.json"), login); put(path.join(under, ".claude", "skills", "zqlonely", "SKILL.md"), "---\nname: zqlonely\n---\nx\n"); git(under, "init", "-q"); put(path.join(at("zqgone"), "CLAUDE.md"), "zqloginfile\n");
  put(path.join(home, "accounts.json"), { accounts: [{ id: "plain", label: "Plain", kind: "claude", configDir: at("zqplainlogin") }, { id: "under", label: "Under", kind: "claude", configDir: under }, { id: "gone", label: "Gone", kind: "claude", configDir: at("zqgone") }, { id: "twin", label: "Twin", kind: "claude", configDir: path.join(home, ".claude-zqdotlogin") }, { id: "routed", label: "Routed", kind: "claude", configDir: path.join(home, ".claude-zqdotlogin-r") }] });
  put(path.join(home, ".claude-zqdotlogin-r", "settings.json"), { env: { ANTHROPIC_BASE_URL: "https://zqendpoint.example/x", ANTHROPIC_AUTH_TOKEN: "k" } });
  put(path.join(home, "data", "custom-providers.json"), { providers: [{ id: "added", label: "Added", preset: "custom", baseUrl: "https://zqprovider.example/a", modelsUrl: "https://zqprovider.example/m", models: { sonnet: "big-model" }, key: "not-a-real-key" }] });
  // library, with the credentials list in it
  const lib = at("zqlibrary"), from = [{ tag: "zqorigin", path: path.join(home, ".claude-zqdotlogin", "skills") }];
  put(path.join(lib, "skills", "kept", "SKILL.md"), "---\nname: kept\n---\nzqskilltext\n"); put(path.join(lib, "agents", "helper.md"), "zqagent\n"); put(path.join(lib, "commands", "go.md"), "zqcommand\n");
  put(path.join(lib, "_provenance.json"), { skills: { kept: from }, agents: { "helper.md": from }, commands: { "go.md": from } });
  put(path.join(lib, "mcp", "group.json"), { mcpServers: { zqtool: { command: "zqtoolcmd", env: { ZQTOOLVAR: "x" } } } });
  assert.equal(createCredentialStore({ file: path.join(lib, "credentials.json") }).save({ name: "deploy", manager: "env", ref: "ZQREFERENCE", envVar: "DEPLOY_TOKEN", load: true }).ok, true);
  assert.equal(createCredentialStore({ file: path.join(lib, "credentials.json") }).save({ name: "ready", manager: "env", ref: "WALK_READY", envVar: "READY_TOKEN", load: true }).ok, true);
  // memory store: a repository with an older version of its one note
  const store = at("zqmemory"), note = (text) => put(path.join(store, HUB, NOTE), "---\nname: zqnote title\ndescription: zqnote summary\n---\n" + text + "\n");
  note("zqfirst"); git(store, "init", "-q"); const by = "--author=zqauthor <a@example.com>"; git(store, "add", "-A"); git(store, "commit", by, "-qm", "memory: add by zqwriter@identity.example"); const first = git(store, "rev-parse", "HEAD"); note("zqsecond"); git(store, "commit", by, "-qam", "memory: edit by zqwriter@identity.example");
  git(store, "worktree", "add", "-q", notesCopy, "-b", "copy"); put(path.join(notesCopy, HUB, NOTE), "zqsecond, changed in the worktree\n");
  put(path.join(at("zqshared"), "instructions.md"), "zqrules\n"); put(path.join(at("zqshared"), "commands", "one.md"), "x\n"); put(path.join(home, "data", "shared-setup.json"), { enabled: true, items: { mcp: true, memory: true } });
  put(at("zqmcp.json"), { mcpServers: { zqserver: { command: "zqservercmd", env: { A: "${ZQSERVERVAR}" } } } });
  // the folder they are all in is a repository of its own, with a change in each
  put(at("plain.txt"), "plainword\n"); git(room, "init", "-q"); git(room, "add", "-f", "plain.txt", "zqshared", "zqlibrary", "zqmcp.json", "zqplainlogin/CLAUDE.md"); git(room, "commit", "-qm", "one");
  for (const f of ["zqshared/instructions.md", "zqplainlogin/CLAUDE.md", "zqlibrary/agents/helper.md"]) fs.appendFileSync(at(f), "zqrules, changed\n"); fs.appendFileSync(at("plain.txt"), "changedword\n");
  // a project: its own files, its own .mcp.json, a skill, and links that lead out
  put(path.join(proj, "readme.md"), "projectword\n"); put(path.join(proj, ".mcp.json"), { mcpServers: { projecttool: { command: "projectcmd" } } }); put(path.join(proj, ".claude", "skills", "own", "SKILL.md"), "---\nname: own\n---\nx\n");
  git(proj, "init", "-q"); git(proj, "add", "readme.md"); git(proj, "commit", "-qm", "one"); fs.appendFileSync(path.join(proj, "readme.md"), "editedword\n");
  for (const [name, to] of [["l1", store], ["l2", at("zqshared")], ["l3", at("zqplainlogin")], ["l4", lib]]) try { fs.symlinkSync(to, path.join(proj, name), "junction"); } catch { /* no links here */ }
  // chats, one per folder; and one Claude Code history that says a chat ran in the memory store
  const folders = { t1: proj, t2: home, t3: room, t4: store, t5: path.join(store, HUB), t6: at("zqshared"), t7: at("zqplainlogin"), t8: lib, t9: notesCopy };
  put(path.join(home, "terminals", "terminals.json"), { v: 1, terminals: Object.entries(folders).map(([id, cwd], i) => ({ id, name: "chat " + id, cwd, sid: sid(i + 1), account: "default", turns: 2, source: "ui", createdAt: now })) });
  put(path.join(home, ".claude", "projects", "x", sid(77) + ".jsonl"), [store, at("zqshared"), at("zqplainlogin"), lib].map((cwd) => JSON.stringify({ type: "user", cwd, timestamp: new Date().toISOString() })).slice(0, 1).join("\n") + "\n");
  put(path.join(home, "data", "attachments.json"), { everywhere: [{ type: "memory", id: HUB, mode: "on" }, { type: "credential", id: "deploy", mode: "on" }, { type: "credential", id: "ready", mode: "on" }], "project:zqunder": [{ type: "skill", id: "own", mode: "on" }], ["chat:" + path.join(at("zqplainlogin"), "projects", "a.jsonl")]: [{ type: "skill", id: "own", mode: "on" }] });
  // Workflows: one in a project and one in a login folder; and runs, each with one of its folders in a protected place (and one with none)
  const flow = (kind, id, row) => put(path.join(home, "data", "flows", kind, id + ".json"), { id, createdAt: now, name: "zqflow", steps: [], limitUsd: 5, limitTokens: 1000, ...row }), run = (id, row) => flow("runs", id, { state: "done", wait: null, at: 0, task: "", cwd: proj, project: proj, ...row });
  flow("defs", "d-aaaaaaaa", { name: "fine", project: proj }); flow("defs", "d-bbbbbbbb", { project: under }); run("r-aaaaaaaa", { name: "fine" }); run("r-bbbbbbbb", { project: under }); run("r-cccccccc", { cwd: store }); run("r-dddddddd", { repo: at("zqshared") }); run("r-eeeeeeee", { tree: notesCopy });
  // Google Chrome's own folder (on Linux it is where XDG_CONFIG_HOME says) and the profile matched to an account
  if (process.platform === "linux") put(path.join(at("conf"), "google-chrome", "zqchromefolder", "Preferences"), "zqchromename\n"); put(path.join(home, "data", "chrome-matches.json"), { matches: { plain: { folder: "zqchromefolder", name: "zqchromename" } } });
  put(path.join(home, "data", "term-images", "t1-1700000000000-0a1b2c.png"), "x");
  return { first, folders, proj };
}

const agentBin = (dir) => {
  const js = path.join(ROOT, "test", "fixtures", "cred-agent.js"), f = path.join(dir, process.platform === "win32" ? "claude.cmd" : "claude");
  if (process.platform === "win32") put(f, "@\"" + process.execPath + "\" \"" + js + "\" %*\r\n"); else { fs.mkdirSync(dir, { recursive: true }); fs.copyFileSync(js, f); fs.chmodSync(f, 0o755); }
  put(path.join(dir, "cred-go"), ""); return f;
};

/**
 * The Server with everything in it. live: also a chat really started, one of whose credentials does not load and which asks to open Chrome; the other's value is in the chat's name, and nobody is sent it.
 * more(home), nodeArgs: what else to plant, and node's own flags (a --require that counts).
 */
async function walkRig(t, { live: start = false, more = () => {}, nodeArgs = [] } = {}) {
  const devs = { full: newDevice(), read: newDevice() }, ids = { full: "devFullCtl01", read: "devReadOnly1" }; let P = null, live = "";
  const room = (home, n) => path.join(home, "box", "room", n);
  const s = await startServer(t, { prefix: "byx-rowalk-", setup: (home) => { P = plant(home, devs); more(home); }, nodeArgs, env: (home) => ({ BYX_CLAUDE_BIN: agentBin(path.join(home, "bin")), BYX_PROJECTS: path.join(home, "box", "projects"), BYX_ACCOUNTS_FILE: path.join(home, "accounts.json"),
    BYX_SHARED: room(home, "zqshared"), BYX_LIBRARY: room(home, "zqlibrary"), BYX_MEMORY: room(home, "zqmemory"), BYX_MCP: room(home, "zqmcp.json"), WALK_READY: "zqloadedvalue-1", BYX_TMUX: "0", BYX_IDLE_CLOSE_MIN: "0",
    ...(process.platform === "linux" ? { XDG_CONFIG_HOME: room(home, "conf"), CHROME_USER_DATA_DIR: undefined, CHROME_CONFIG_HOME: undefined } : {}) }) });
  const as = (k) => (method, p, headers = {}, body) => request(s.port, method, p, { ...MACHINE[k], ...headers }, body);
  const token = async (k) => {
    const c = await as(k)("POST", R.challenge, J, JSON.stringify({ deviceId: ids[k] })), tk = await as(k)("POST", R.token, J, JSON.stringify({ deviceId: ids[k], challenge: c.json.challenge, signature: devs[k].sign("token", ids[k], c.json.challenge) }));
    assert.equal(tk.status, 200, tk.body); return { authorization: "Bearer " + tk.json.token };
  };
  const auth = { full: await token("full"), read: await token("read") }, get = (k, p) => as(k)("GET", p, auth[k]);
  const post = async (p, o) => { const r = await s.req("POST", p, J, JSON.stringify(o)); assert.equal(r.status, 200, p + " " + r.body); return r.json; };

  await post("/api/v2/logins", { op: "remove", id: "gone" }); await post("/api/v2/flows", { op: "enable", on: true });
  // the sidebar as a person would leave it: project groups moved, folded and coloured, a Memory folder coloured, two skills put away (keys as web/src/lib/group.js and sidebarPrefs.js make them)
  const low = (p) => p.replace(/\\/g, "/").toLowerCase(), hid = [path.join(s.home, "box", "projects", "zqunder"), P.folders.t4, P.folders.t6];
  await post("/api/v2/settings", { sidebar: { order: [...hid, P.proj].map(low), collapsed: [P.proj, ...hid].map(low).concat("project:zqunder", "project:elsewhere"), projectColors: [...hid, P.proj].map((p) => p.replace(/\\/g, "/") + "=#46d6c8").concat("memory-hub:" + HUB + "=#46d6c8"), archivedSkills: ["zqlonely", "own"], names: ["t1\tNamed"], width: 300 } });
  if (start) {
    // a chat really started, whose credential does not load
    live = (await post("/api/terminals/new", { project: "proj", name: "live zqloadedvalue-1" })).terminal.id;
    const row = async () => (await s.req("GET", "/api/terminals")).json.terminals.find((x) => x.id === live);
    for (let i = 0; i < 100 && !(await row()).credentialNotes; i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(String((await row()).credentialNotes), /^Credential deploy was not loaded/);
    // and it asks to open Chrome (v2/chrome-tool.js), as Byx's permission hook would say it (server/terminal-perm-hook.js)
    put(path.join(s.home, "terminals", live + ".perm", "0a1b2c3d4e5f.req.json"), { rid: "0a1b2c3d4e5f", pid: process.pid, at: Date.now(), tool: "mcp__byx-browser__open_my_chrome", label: "", preview: "{}", input: {}, canAlways: false, agent: "" });
    for (let i = 0; i < 100 && !(await row()).needsInput; i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(String(((await row()).needsInput || {}).message), /open_my_chrome/);
  }
  // A chat's own folder is part of the chat, wherever it runs: its cwd is left out of the search, and nothing else is.
  const cwds = [...Object.values(P.folders)].map((d) => '"cwd":' + JSON.stringify(d)), search = (text) => words(cwds.reduce((a, c) => a.split(c).join(""), text));
  const seen = new Set(), left = {}, note = (k, where, text) => { const w = search(text); if (k === "full") w.forEach((x) => seen.add(x)); else if (w.length) left[where] = [...new Set([...(left[where] || []), ...w])]; };
  const each = async (list, f) => { for (let i = 0; i < list.length; i += 8) await Promise.all(list.slice(i, i + 8).map(f)); };
  /** Nothing in `left`, and Full control came across each of these words. */
  const check = (what, list) => { assert.deepEqual(left, {}, "sent to a Read only device " + what); assert.deepEqual(list.filter((w) => !seen.has(w)), [], "planted, but Full control does not come across it either: the walk is not looking there"); };
  return { s, P, live, chats: [...Object.keys(P.folders), ...(live ? [live] : [])], as, auth, get, post, note, left, seen, each, check };
}

module.exports = { walkRig, WORDS, HUB, NOTE, MACHINE, J, APP, R, ROOT, sid };
