// The setup map: the Library's first tab (web/src/ui/setupMap.js, lib/setupView.js). Four parts:
//   1. the pure shaping in node: grouping and order, the chip for every flag, the actions, "Adopt all that match", the merged history, the wording;
//   2. the same shaping over the REAL modules' answers, in a temp home with made-up accounts: what the map sends is what the routes take, Adopt all and
//      Undo leave the account folders byte for byte as they were, and a planted secret is in nothing the page gets;
//   3. source guards: no em dash, text goes in as text, every class the map uses has a rule, one accent-filled action;
//   4. the page in the mini DOM (test/helpers/mini-dom.js) against test/fixtures/v2-term/setup-map-fixture.js: consent, scan, adopt, undo, the MCP switch.
// No real account folder is read: the rigs live under the OS temp folder and are removed. The screens were also driven in a real browser by
// scripts/shots/setup-map.js (not part of this run).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const { createSetupFixture, inventory, LONG_NAME } = require("./fixtures/v2-term/setup-map-fixture.js");

const ROOT = path.join(__dirname, ".."), WEB = path.join(ROOT, "web", "src");
const lib = (f) => import(pathToFileURL(path.join(WEB, f)).href);
const src = (f) => fs.readFileSync(path.join(WEB, f), "utf8");
const NOW = 1766534400000;
const get = (inv, id) => inv.items.find((i) => i.id === id);
const texts = (tags) => tags.map((t) => t.text);

// ---------------------------------------------------------------- 1. the pure shaping

test("groups: the five kinds in their order, what needs a choice first, then what can be adopted; a search keeps only the groups with a hit", async () => {
  const V = await lib("lib/setupView.js"), inv = inventory(NOW);
  const g = V.groupsOf(inv);
  assert.deepEqual(g.map((x) => [x.key, x.label, x.n]), [["skills", "Skills", 8], ["mcp", "MCP servers", 5], ["instructions", "Instructions, commands and agents", 4], ["memory", "Memory", 3], ["folders", "Project folders", 3]]);
  assert.deepEqual(g[0].items.map((i) => i.name), ["release-notes", "code-review", "deploy", "grilling", "ui-check", "pdf-tools", "site-audit", LONG_NAME], "differs, then adoptable by name, then the rest");
  assert.deepEqual(g[2].items.map((i) => i.id), ["instructions:instructions", "command:review.md", "command:git/sync.md", "agent:explore.md"], "instructions, then commands, then agents");
  assert.deepEqual(V.groupsOf(inv, "plan").map((x) => [x.key, x.items.map((i) => i.name)]), [["skills", ["grilling"]]]);
  assert.deepEqual(V.groupsOf(inv, "codex").map((x) => x.key), ["mcp", "instructions", "memory"], "an account's name finds what it holds");
  assert.deepEqual(V.groupsOf(inv, "web-shop release").map((x) => x.key), [], "every word must hit");
  assert.deepEqual(V.groupsOf(inv, "nothing-like-this"), []);
  assert.deepEqual(V.groupsOf(null).map((x) => x.n), [0, 0, 0, 0, 0], "no inventory: the five groups, empty");
  assert.deepEqual(V.groupsOf({ items: [null, { kind: "skill" }, { id: "x:1", kind: "other" }] }).map((x) => x.n), [0, 0, 0, 0, 0], "rows without an id or of an unknown kind are left out");
});

test("a chip for every state: adopted, in the store, same in N accounts, differs, from plugin, duplicates a local skill, typed only, also set in, not adoptable", async () => {
  const V = await lib("lib/setupView.js"), inv = inventory(NOW), tags = (id, ctx) => V.rowTags(get(inv, id), inv, ctx);
  assert.deepEqual(tags("skill:release-notes"), [{ text: "Differs", warn: true }]);
  assert.deepEqual(tags("skill:grilling"), [{ text: "Same in 2 accounts" }]);
  assert.deepEqual(tags("skill:ui-check"), [{ text: "Adopted", pill: "run" }], "one account links into the store: adopted (the copy that is left can still be adopted)");
  assert.deepEqual(tags("skill:deploy"), [{ text: "Typed only" }]);
  assert.deepEqual(tags("skill:pdf-tools"), [{ text: "From plugin" }]);
  assert.deepEqual(tags("skill:code-review"), [{ text: "Duplicates a local skill", warn: true }]);
  assert.deepEqual(tags("skill:site-audit"), [], "a project's own skill: its project tag says where it is");
  assert.deepEqual(tags("mcp:files"), [{ text: "Adopted", pill: "run" }, { text: "Also set in Work" }]);
  assert.deepEqual(texts(tags("mcp:search", { mcpServers: [{ name: "search", missingEnv: ["SEARCH_KEY"] }] })), ["Adopted", "Needs SEARCH_KEY"]);
  assert.deepEqual(tags("mcp:tickets"), [{ text: "Not adoptable" }]);
  assert.deepEqual(tags("memory:codex:cx"), [{ text: "Not adoptable" }]);
  assert.deepEqual(tags("memory:-home-you-projects-web-shop"), [{ text: "In the memory store", pill: "info" }]);
  assert.deepEqual(tags("folder:000000000000"), [{ text: "Added as a project" }]); assert.deepEqual(tags("folder:000000000001"), []);
  const one = (flags, sources) => texts(V.rowTags({ kind: "skill", flags, sources }, inv));
  assert.deepEqual(one({ inStore: true, duplicate: true }, [{ where: "account", account: "work", state: "own" }, { where: "store" }]), ["In the store", "Same as the store"]);
  assert.deepEqual(one({ inStore: true }, [{ where: "store" }]), ["In the store"]);
  assert.deepEqual(one({ duplicate: true }, [{ where: "account", parent: true, accounts: ["work", "home", "cx"], state: "own" }]), ["Same in 3 accounts", "Not adoptable"], "one source for a wholly linked folder counts each account, and says it cannot be adopted item by item");
  assert.deepEqual(one({}, [{ where: "account", account: "work", state: "linked-other" }]), ["Linked elsewhere"]);
  assert.deepEqual(one({}, [{ where: "account", account: "work", state: "broken" }]), ["Broken link"]);
  assert.deepEqual(texts(V.rowTags({ kind: "mcp", flags: { inStore: true, alsoIn: ["work", "home", "cx"] }, sources: [] }, inv)), ["Adopted", "Also set in 3 accounts"]);
  assert.deepEqual(V.rowTags(null, null), []);
});

test("where it was found: accounts once each with their colour, projects, the state in words, the size, and why a copy cannot be adopted", async () => {
  const V = await lib("lib/setupView.js"), inv = inventory(NOW);
  assert.deepEqual(V.rowAccounts(get(inv, "skill:release-notes"), inv).map((a) => [a.label, a.color]), [["Work", "#5db8ff"], ["Home", "#ff8fb1"]]);
  assert.deepEqual(V.rowAccounts(get(inv, "skill:code-review"), inv).map((a) => a.label), ["Home", "Work"], "a plugin's account counts");
  assert.deepEqual(V.rowAccounts({ sources: [{ where: "account", account: "", found: ".claude-old" }, { where: "store" }] }, inv).map((a) => [a.label, a.inTable]), [["old", false]], "a folder that is not an account yet goes by its label");
  assert.deepEqual(V.rowAccounts({ sources: [{ where: "account", account: "gone" }] }, inv).map((a) => a.label), ["gone"]);
  assert.deepEqual(V.rowProjects(get(inv, "skill:site-audit")), ["web-shop"]);
  const words = (s, k) => V.stateWords(s, k);
  assert.equal(words({ where: "account", state: "own" }), "Its own copy");
  assert.equal(words({ where: "account", state: "own", parent: true }), "Its own copy, in a folder that is a link");
  assert.equal(words({ where: "account", state: "linked" }), "A link into the store"); assert.equal(words({ where: "account", state: "linked" }, "memory"), "A link into the memory store");
  assert.equal(words({ where: "account", state: "linked-other" }), "A link to another folder"); assert.equal(words({ where: "account", state: "broken" }), "A broken link");
  assert.equal(words({ where: "plugin", plugin: "doc-tools" }), "From the plugin doc-tools"); assert.equal(words({ where: "project", project: "web-shop" }), "In the project web-shop");
  assert.equal(words({ where: "store" }), "In the store"); assert.equal(words({ where: "byx" }, "memory"), "In the memory store"); assert.equal(words({ where: "byx" }, "folder"), "Added as a project");
  assert.equal(words({ where: "account", state: "own", scope: "project", project: "web-shop" }, "mcp"), "Set for the project web-shop"); assert.equal(words({ where: "account", state: "own", scope: "user" }, "mcp"), "Set for every project");
  assert.equal(V.sizeWords({ files: 3, bytes: 5120 }), "3 files, 5 KB"); assert.equal(V.sizeWords({ files: 1, bytes: 700 }), "1 file, 700 bytes"); assert.equal(V.sizeWords({ notes: 8, bytes: 3 * 1048576 }), "8 notes, 3.0 MB"); assert.equal(V.sizeWords({}), "");
  assert.match(V.whyWords({ adoptable: false, why: "secret-in-args" }), /could be a password or a key/); assert.match(V.whyWords({ adoptable: false, why: "database" }), /database/);
  assert.equal(V.whyWords({ adoptable: true, why: "name" }), ""); assert.equal(V.whyWords({ adoptable: false, why: "linked" }), "", "the state already says it");
  assert.equal(V.whyWords({ adoptable: false, why: "linked", state: "linked-other" }), "This is a link to another folder, so it stays where it is.", "no Adopt on a link to another folder: the detail says why"); assert.equal(V.whyWords({ adoptable: false, why: "linked", state: "linked" }), ""); assert.equal(V.whyWords({ adoptable: false, why: "linked", state: "broken" }), ""); assert.equal(V.whyWords(null), "");
  assert.deepEqual(V.rowText(get(inv, "memory:-home-you-projects-web-shop")), { title: "web-shop", sub: "8 notes: 5 new, 2 the same, 1 differs" });
  assert.equal(V.rowText(get(inv, "memory:codex:cx")).sub, "Codex keeps its memory in a database.");
  assert.equal(V.rowText(get(inv, "memory:-home-you-projects-docs-site")).sub, "3 notes: 3 new");
  assert.deepEqual(V.rowText(get(inv, "folder:000000000000")), { title: "web-shop", sub: "~/projects/web-shop", mono: true });
  assert.equal(V.rowText(get(inv, "instructions:instructions")).title, "Instructions");
  assert.deepEqual(V.rowText(get(inv, "mcp:tickets")), { title: "tickets", sub: "npx tickets-mcp --key \u2022\u2022\u2022", mono: true });
});

test("actions: one copy is one Adopt, the same copy in several accounts goes together, differing copies give a choice and Keep both; plugin and project items give none", async () => {
  const V = await lib("lib/setupView.js"), inv = inventory(NOW), acts = (id, h) => V.rowActions(get(inv, id), h || [], inv);
  let a = acts("skill:deploy");
  assert.deepEqual(a.adopt.map((x) => [x.to, x.entry, x.label]), [["adopt", { item: "skill:deploy", account: "work" }, "Work"]]); assert.equal(a.together, false); assert.equal(a.keepBoth, false); assert.equal(a.verb, "Adopt"); assert.equal(a.edit, false);
  a = acts("skill:grilling"); assert.equal(a.adopt.length, 2); assert.equal(a.together, true); assert.equal(a.keepBoth, false);
  a = acts("skill:release-notes"); assert.deepEqual(a.adopt.map((x) => x.label), ["Work", "Home"]); assert.equal(a.together, false); assert.equal(a.keepBoth, true);
  a = acts("skill:ui-check"); assert.deepEqual(a.adopt.map((x) => x.account), ["work"], "the account that already links to the store has nothing left to adopt"); assert.equal(a.edit, true, "the store holds it: Edit");
  for (const id of ["skill:pdf-tools", "skill:site-audit", "mcp:tickets", "mcp:search", "memory:codex:cx", "folder:000000000000"]) assert.deepEqual(acts(id).adopt, [], id);
  assert.deepEqual(acts("mcp:tracker").adopt.map((x) => [x.to, x.entry]), [["mcp", { account: "work", name: "tracker", scope: "user" }], ["mcp", { account: "home", name: "tracker", scope: "user" }]]);
  assert.deepEqual(V.entryOf({ kind: "mcp", name: "shopdb" }, { where: "account", account: "work", adoptable: true, scope: "project", project: "web-shop" }), { to: "mcp", entry: { account: "work", name: "shopdb", scope: "project", project: "web-shop" } });
  a = acts("memory:-home-you-projects-web-shop"); assert.equal(a.verb, "Merge"); assert.deepEqual(a.adopt.map((x) => [x.to, x.entry]), [["memory", { account: "work", slug: "-home-you-projects-web-shop" }]]); assert.equal(a.edit, false);
  assert.equal(V.entryOf({ kind: "skill", id: "skill:x" }, { where: "account", account: "", found: ".claude-old", adoptable: true }), null, "never from a folder that is not an account");
  assert.equal(V.entryOf({ kind: "folder", id: "folder:x" }, { where: "account", account: "work", adoptable: true }), null, "folders are listed only");
  assert.equal(V.entryOf({ kind: "skill", id: "skill:x" }, { where: "plugin", account: "work", adoptable: true }), null);
  const h = [{ op: "o3", src: "adopt", items: ["skill:deploy"], undoable: false }, { op: "o2", src: "adopt", items: ["skill:deploy", "skill:grilling"], undoable: true, what: "Adopt 2 items" }, { op: "o1", src: "adopt", items: ["skill:deploy"], undoable: true }];
  assert.equal(acts("skill:deploy", h).undo.op, "o2", "the newest change to it that can still be undone"); assert.equal(acts("skill:release-notes", h).undo, null);
});

test("Adopt all that match is exactly the adoptable sources of the items with match: true, sorted by the route each goes to", async () => {
  const V = await lib("lib/setupView.js"), inv = inventory(NOW), m = V.matchEntries(inv);
  const want = { adopt: [], mcp: [], memory: [] };
  for (const it of inv.items) if (it.flags.match && it.id !== "mcp:files") for (const s of it.sources) if (s.adoptable) { if (it.kind === "mcp") want.mcp.push({ account: s.account, name: it.name, scope: "user" }); else if (it.kind === "memory") want.memory.push({ account: s.account, slug: s.slug }); else want.adopt.push({ item: it.id, account: s.account }); }
  assert.deepEqual({ adopt: m.adopt, mcp: m.mcp, memory: m.memory }, want);
  assert.equal(m.total, 12); assert.equal(m.adopt.length, 9); assert.equal(m.mcp.length, 2); assert.equal(m.memory.length, 1);
  assert.deepEqual(m.byKind, [{ key: "skills", label: "Skills", n: 5 }, { key: "mcp", label: "MCP servers", n: 2 }, { key: "instructions", label: "Instructions, commands and agents", n: 4 }, { key: "memory", label: "Memory", n: 1 }]);
  for (const id of ["skill:release-notes", "instructions:instructions", "mcp:docs", "memory:-home-you-projects-web-shop"]) assert.ok(!JSON.stringify(m).includes(JSON.stringify(id.replace(/^(mcp|memory):/, ""))), id + " differs, so it is never in it");
  assert.ok(!m.adopt.some((e) => e.item === "skill:ui-check" && e.account === "home"), "a copy that is already a link is not adopted again");
  assert.ok(get(inv, "mcp:files").flags.match && !m.mcp.some((e) => e.name === "files"), "a server whose adopted copy says the same is done: the account keeps its own entry, so the scan goes on calling it adoptable");
  const done = { id: "memory:h", kind: "memory", flags: { match: true }, sources: [{ where: "account", account: "work", adoptable: true, slug: "s", hub: "h", notes: 4, new: 0, same: 4, differ: 0 }] };
  assert.equal(V.matchEntries({ items: [done] }).total, 0, "a memory folder with nothing new is done too"); assert.equal(V.matchEntries({ items: [{ ...done, sources: [{ ...done.sources[0], new: 1, same: 3 }] }] }).total, 1);
  assert.deepEqual(V.matchEntries(null), { adopt: [], mcp: [], memory: [], total: 0, byKind: [] });
  assert.equal(V.matchEntries({ items: [{ id: "skill:x", kind: "skill", flags: { match: true }, sources: [{ where: "plugin", account: "work", adoptable: true }, { where: "account", account: "work", adoptable: false }] }] }).total, 0);
});

test("the summary, the times, the merged history and which screen shows", async () => {
  const V = await lib("lib/setupView.js");
  assert.equal(V.summaryLine({ skill: 12, mcp: 5, instructions: 2, command: 4, agent: 1, memory: 3, folder: 9 }, NOW - 120000, NOW), "12 skills, 5 MCP servers, 7 instructions, commands and agents, 3 memory folders and 9 project folders. Scanned 2 minutes ago.");
  assert.equal(V.summaryLine({ skill: 1, mcp: 1, instructions: 1, memory: 1, folder: 1 }, NOW - 5000, NOW), "1 skill, 1 MCP server, 1 instruction, command or agent, 1 memory folder and 1 project folder. Scanned just now.");
  assert.equal(V.summaryLine({ skill: 2 }, 0, NOW), "2 skills."); assert.equal(V.summaryLine({}, NOW - 3 * 3600000, NOW), "Nothing was found in the accounts. Scanned 3 hours ago.");
  assert.equal(V.countsLine(null), "Nothing was found in the accounts.");
  assert.deepEqual([59, 60, 3599, 3600, 86400, 3 * 86400].map((s) => V.agoWords(NOW - s * 1000, NOW)), ["just now", "1 minute ago", "59 minutes ago", "1 hour ago", "1 day ago", "3 days ago"]);
  assert.equal(V.agoWords(0, NOW), ""); assert.equal(V.agoWords(NOW + 5000, NOW), "just now", "a clock a little ahead is not the future");
  const h = V.mergeHistory(
    [{ op: "a2", type: "adopt", at: 300, what: "Adopt skill notes from work", items: ["skill:notes"], status: "done", undoable: false, why: "Undo the later change first: Edit skill notes" }, { op: "a1", type: "adopt", at: 100, what: "x", items: [], status: "undone", undoable: false, why: "" }],
    [{ op: "m1", type: "adopt", at: 200, what: "Adopted tracker from work", items: ["mcp:tracker"], status: "done", undoable: true, why: "" }],
    [{ id: "n1", kind: "adopt", at: 400, account: "work", slug: "s", hub: "hub-1", hubTitle: "web-shop", copied: 4, same: 2, renamed: 1, status: "done", undoable: true }, { id: "n0", at: 50, hub: "h", hubTitle: "", copied: 1, status: "undone", undoable: false, kept: ["a.md", "b.md"] }, null]);
  assert.deepEqual(h.map((o) => [o.key, o.src, o.op, o.undoable]), [["memory:n1", "memory", "n1", true], ["adopt:a2", "adopt", "a2", false], ["mcp:m1", "mcp", "m1", true], ["adopt:a1", "adopt", "a1", false], ["memory:n0", "memory", "n0", false]], "newest first, each with the module that undoes it");
  assert.equal(h[0].what, "Merged 5 notes into web-shop from work"); assert.deepEqual(h[0].items, ["memory:hub-1"]); assert.equal(h[4].what, "Merged 1 note into h"); assert.equal(h[4].why, "2 notes were kept");
  assert.equal(V.mergeHistory(Array.from({ length: 50 }, (_, i) => ({ op: "o" + i, at: i })), null, undefined).length, 30); assert.deepEqual(V.mergeHistory(), []);
  const S = (setup, loaded = true) => V.mapState({ loaded, setup });
  assert.equal(S(null, false), "loading"); assert.equal(S(null), "failed"); assert.equal(S({ ok: true, device: true, access: "read", counts: {} }), "read-only");
  assert.equal(S({ consent: { granted: false }, inventory: null }), "ask"); assert.equal(S({ consent: { granted: true }, inventory: null }), "rescan", "allowed, but nothing kept since the restart"); assert.equal(S({ consent: { granted: true }, inventory: { items: [] } }), "map");
  assert.equal(S({ inventory: { items: [] } }), "ask", "an inventory without the consent is not shown");
});

test("the shared-folder offer needs both modules to agree; results and failures as plain sentences", async () => {
  const V = await lib("lib/setupView.js"), inv = inventory(NOW), cand = { candidates: [{ key: "9f2c41aa07be", usable: true }] };
  assert.deepEqual(V.storeOffers(inv, cand), [{ key: "9f2c41aa07be", dir: "~/dotfiles/claude", names: ["Work", "Home"] }]);
  assert.deepEqual(V.storeOffers(inv, { candidates: [{ key: "9f2c41aa07be", usable: false, why: "in-repo" }] }), []); assert.deepEqual(V.storeOffers(inv, null), []);
  assert.deepEqual(V.storeOffers({ ...inv, sharedFolders: [{ key: "9f2c41aa07be", dir: "x", accounts: [], usable: false, why: "env" }] }, cand), []);
  assert.equal(V.outcomeWords("adopted", "notes", "Work"), "Adopted notes from Work."); assert.match(V.outcomeWords("linked", "notes", "Home"), /already had the same copy/);
  assert.match(V.outcomeWords("side-by-side", "notes", "Home"), /^Kept notes from Home beside the other copy/); assert.equal(V.outcomeWords("already", "notes"), "notes is already adopted."); assert.equal(V.outcomeWords("new-word", "n", ""), "Adopted n.");
  assert.match(V.errorWords({ ok: false, code: "consent", error: "x" }), /^Scanning is off/); assert.equal(V.errorWords({ code: "read-only" }), "This device can only read.");
  assert.equal(V.errorWords({ ok: false, error: "undo the later change to notes first", code: "later-change" }), "Undo the later change to notes first.");
  assert.equal(V.errorWords({ ok: false, error: "internal error" }, "adopt it"), "Could not adopt it. Try again."); assert.equal(V.errorWords(null, "scan"), "Could not scan. Try again.");
  assert.equal(V.errorWords({ ok: false, error: "TypeError: fetch failed" }, "scan"), "Could not scan. Try again.", "a browser's own error text is not shown");
});

// ---------------------------------------------------------------- 2. the real modules, in a temp home

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const canLink = (() => { const d = tmp("smap-link-"); try { fs.mkdirSync(path.join(d, "a")); fs.symlinkSync(path.join(d, "a"), path.join(d, "l"), process.platform === "win32" ? "junction" : "dir"); fs.writeFileSync(path.join(d, "x"), "1"); try { fs.symlinkSync(path.join(d, "x"), path.join(d, "f"), "file"); } catch { fs.linkSync(path.join(d, "x"), path.join(d, "f")); } return true; } catch { return false; } finally { fs.rmSync(d, { recursive: true, force: true }); } })();
let hasGit = true; try { cp.execFileSync("git", ["--version"], { stdio: "ignore", windowsHide: true }); } catch { hasGit = false; }
const SKIP = !canLink ? "this PC does not allow links" : !hasGit ? "git is not installed here" : false;
// every path under a folder with what it is: "byte for byte as before" also means no extra file and no link left behind
const shape = (d) => { const out = []; const walk = (p, rel) => { const st = fs.lstatSync(p); out.push(rel + "|" + (st.isSymbolicLink() ? "l:" + fs.readlinkSync(p) : st.isDirectory() ? "d" : "f:" + fs.readFileSync(p).toString("hex"))); if (st.isDirectory() && !st.isSymbolicLink()) for (const n of fs.readdirSync(p).sort()) walk(path.join(p, n), rel + "/" + n); }; walk(d, ""); return out.join("\n"); };
const SECRET = ["zq", "marker", "value", "0001", "Zq9xZq9xZq9x"].join("-");      // made up, built from parts so no scanner takes it for a real key
const skillText = (name, body) => "---\nname: " + name + "\ndescription: Does " + name + "\n---\n" + body + "\n";

function rig() {
  const root = tmp("smap-"), decoy = tmp("smap-decoy-"), home = path.join(root, "home"), dataDir = path.join(root, "data");
  const store = path.join(home, ".byx", "shared"), mcpFile = path.join(home, ".byx", "mcp.json"), mem = path.join(home, "byx-memory");
  const accounts = [{ id: "work", label: "Work", kind: "claude", color: "#5db8ff", folder: path.join(home, ".claude-work") }, { id: "home", label: "Home", kind: "claude", color: "#ff8fb1", folder: path.join(home, ".claude-home") }, { id: "cx", label: "Codex", kind: "codex", color: "#ff9d5c", folder: path.join(home, ".codex") }];
  const [A, B, CX] = accounts.map((a) => a.folder);
  for (const d of [A, B, CX, path.join(home, ".byx")]) fs.mkdirSync(d, { recursive: true });
  put(path.join(A, "skills", "notes", "SKILL.md"), skillText("notes", "take notes")); put(path.join(B, "skills", "notes", "SKILL.md"), skillText("notes", "take notes"));
  put(path.join(A, "skills", "diff", "SKILL.md"), skillText("diff", "one way")); put(path.join(B, "skills", "diff", "SKILL.md"), skillText("diff", "another way"));
  put(path.join(A, "CLAUDE.md"), "be brief\n"); put(path.join(A, "commands", "git", "tidy.md"), "tidy the branch\n"); put(path.join(B, "agents", "reviewer.md"), "review it\n");
  put(path.join(A, ".claude.json"), JSON.stringify({ mcpServers: { tracker: { command: "tracker-mcp", args: ["serve"], env: { TRACKER_TOKEN: SECRET, MODE: "fast" } }, leaky: { command: "x", args: ["-k", SECRET] } } }));      // after a short flag nothing names the value, so the server is refused (after --api-key it would become a reference)
  put(path.join(A, ".credentials.json"), JSON.stringify({ token: SECRET })); put(path.join(CX, "auth.json"), JSON.stringify({ token: SECRET }));
  const slug = "-made-up-projects-web-shop";
  put(path.join(A, "projects", slug, "memory", "invoice-numbers.md"), "---\nname: Invoice numbers\ndescription: never reused\n---\n\nbody\n"); put(path.join(A, "projects", slug, "memory", "MEMORY.md"), "- [Invoice numbers](invoice-numbers.md) - never reused\n");
  fs.mkdirSync(mem, { recursive: true }); put(path.join(mem, "hubs.json"), JSON.stringify({ hosts: {} }, null, 2) + "\n");
  const g = (...a) => cp.execFileSync("git", ["-C", mem, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { stdio: "ignore", windowsHide: true });
  g("init", "-q", "-b", "main"); g("add", "-A"); g("commit", "-q", "-m", "seed");
  fs.mkdirSync(path.join(dataDir, "setup"), { recursive: true });
  const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^BYX_/i.test(k) && !/^GIT_/i.test(k)));
  const env = { ...ENV, HOME: decoy, USERPROFILE: decoy }, list = () => accounts, logs = [], log = (m) => logs.push(String(m)), audit = () => {};
  const scan = require("../v2/setup-scan").createSetupScan({ home, dataDir, accounts: list, found: () => [], projects: () => [], storeDir: () => store, mcpFile: () => mcpFile, memoryDir: mem, env: {}, log, audit });
  const adopt = require("../v2/setup-adopt").createSetupAdopt({ home, dataDir, accounts: list, defaultStore: () => store, env, log, audit });
  const mcp = require("../v2/setup-mcp").createSetupMcp({ home, dataDir, accounts: list, mcpFile: () => mcpFile, projects: () => [], termsDir: path.join(root, "terms"), env: {}, log, audit });
  const memory = require("../v2/setup-memory").createSetupMemory({ home, dataDir, accounts: list, memoryDir: mem, git: true, log, audit });
  // the same calls the routes make for the map's requests (v2/setup-*.js routes())
  const post = { adopt: (entries) => adopt.adopt(entries, "you", { all: true }), mcp: async (entries) => mcp.adopt(entries, "you"), memory: (entries) => memory.adopt(entries, "you") };
  const undo = { adopt: (id) => adopt.undo(id, "you"), mcp: async (id) => mcp.undo(id, "you"), memory: (id) => memory.undo(id, "you") };
  const views = async () => ({ adopt: await adopt.view(), mcp: mcp.view(), memory: memory.view() });
  return { root, decoy, home, dataDir, store, mcpFile, mem, accounts, A, B, CX, slug, scan, adopt, post, undo, views, logs,
    done() { try { assert.deepEqual(fs.readdirSync(decoy), [], "nothing was made outside the rig"); assert.deepEqual(fs.readdirSync(root).sort().filter((n) => n !== "terms"), ["data", "home"]); } finally { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(decoy, { recursive: true, force: true }); } } };
}

test("over the real modules: nothing is read before the consent, and a planted secret is in nothing the page gets", { skip: SKIP }, async () => {
  const V = await lib("lib/setupView.js"), r = rig();
  try {
    assert.equal(r.scan.consent().granted, false);
    assert.equal(V.mapState({ loaded: true, setup: { ok: true, consent: r.scan.consent(), inventory: r.scan.last() } }), "ask", "off until Scan my setup is pressed");
    await assert.rejects(r.scan.scan(), (e) => e.code === "consent");
    await assert.rejects(r.post.adopt([{ item: "skill:notes", account: "work" }]), (e) => e.status === 403 && e.code === "consent", "Adopt is refused too while it is off");
    r.scan.setConsent(true, "you");
    const inv = await r.scan.scan(), v = await r.views();
    const page = JSON.stringify([inv, v, V.groupsOf(inv), inv.items.map((it) => [V.rowText(it), V.rowTags(it, inv, { mcpServers: v.mcp.servers }), V.rowActions(it, [], inv), it.sources.map((s) => [V.stateWords(s, it.kind), V.whyWords(s), V.sizeWords(s)])]), V.matchEntries(inv)]);
    assert.ok(!page.includes(SECRET), "the secret's value is in no answer and in nothing shaped from one");
    assert.ok(page.includes("TRACKER_TOKEN"), "only the NAME of the variable");
    const leaky = get(inv, "mcp:leaky");
    assert.deepEqual(V.rowActions(leaky, [], inv).adopt, [], "a server with a secret on its command line has no Adopt"); assert.deepEqual(texts(V.rowTags(leaky, inv)), ["Not adoptable"]);
    assert.match(V.whyWords(leaky.sources[0]), /Add this one by hand/);
    assert.ok(!V.matchEntries(inv).mcp.some((e) => e.name === "leaky"));
  } finally { r.done(); }
});

test("over the real modules: Adopt all that match sends what the routes take, links what matches, leaves what differs; Undo puts every account folder back byte for byte", { skip: SKIP }, async () => {
  const V = await lib("lib/setupView.js"), r = rig();
  try {
    r.scan.setConsent(true, "you");
    const before = { A: shape(r.A), B: shape(r.B), CX: shape(r.CX) };
    const inv = await r.scan.scan(), m = V.matchEntries(inv);
    assert.deepEqual(m.adopt.map((e) => e.item + " " + e.account).sort(), ["agent:reviewer.md home", "command:git/tidy.md work", "instructions:instructions work", "skill:notes home", "skill:notes work"]);
    assert.deepEqual(m.mcp, [{ account: "work", name: "tracker", scope: "user" }]); assert.deepEqual(m.memory, [{ account: "work", slug: r.slug }]);
    assert.ok(get(inv, "skill:diff").flags.differs && !m.adopt.some((e) => e.item === "skill:diff"), "the differing skill waits for the person");
    assert.deepEqual(V.rowActions(get(inv, "skill:diff"), [], inv).adopt.map((a) => a.label), ["Work", "Home"]); assert.equal(V.rowActions(get(inv, "skill:diff"), [], inv).keepBoth, true);
    assert.deepEqual(texts(V.rowTags(get(inv, "skill:notes"), inv)), ["Same in 2 accounts"]); assert.equal(V.rowActions(get(inv, "skill:notes"), [], inv).together, true);

    const a = await r.post.adopt(m.adopt), c = await r.post.mcp(m.mcp), n = await r.post.memory(m.memory);
    assert.deepEqual(a.problems, []); assert.deepEqual(a.result.map((x) => x.outcome).sort(), ["adopted", "adopted", "adopted", "adopted", "linked"]);
    assert.deepEqual(c.result.map((x) => [x.name, x.outcome]), [["tracker", "adopted"]]); assert.deepEqual(c.needsEnv, ["TRACKER_TOKEN"]); assert.equal(c.turnedOn, true, "the first MCP adopt turns the setting on");
    assert.equal(n.length, 1); assert.equal(n[0].ok, true); assert.equal(n[0].copied, 1);
    for (const p of [path.join(r.A, "skills", "notes"), path.join(r.B, "skills", "notes")]) assert.ok(fs.lstatSync(p).isSymbolicLink(), "each account's copy is a link into the store now");
    assert.ok(!fs.lstatSync(path.join(r.A, "skills", "diff")).isSymbolicLink(), "the differing skill was not touched");
    assert.ok(!fs.readFileSync(r.mcpFile, "utf8").includes(SECRET), "the MCP file got a reference, not the value");
    assert.ok(fs.readFileSync(path.join(r.A, ".claude.json"), "utf8").includes(SECRET), "and the account's own entry is left alone");

    const inv2 = await r.scan.scan(), v = await r.views(), h = V.mergeHistory(v.adopt.history, v.mcp.history, v.memory.history);
    assert.deepEqual(V.matchEntries(inv2), { adopt: [], mcp: [], memory: [], total: 0, byKind: [] }, "nothing is left that matches");
    assert.deepEqual(texts(V.rowTags(get(inv2, "skill:notes"), inv2)), ["Adopted"]); assert.equal(V.rowActions(get(inv2, "skill:notes"), h, inv2).edit, true);
    assert.deepEqual(texts(V.rowTags(get(inv2, "mcp:tracker"), inv2, { mcpServers: v.mcp.servers })), ["Adopted", "Also set in Work", "Needs TRACKER_TOKEN"]);
    assert.equal(v.mcp.only, true);
    assert.deepEqual(h.map((o) => o.src).sort(), ["adopt", "mcp", "memory"]); assert.ok(h.every((o) => o.undoable && o.what), "each change is in Recent changes with an Undo");
    for (const id of ["skill:notes", "mcp:tracker"]) assert.ok(V.rowActions(get(inv2, id), h, inv2).undo, id + " has Undo on its row");
    const memItem = inv2.items.find((it) => it.kind === "memory" && it.sources.some((s) => s.slug === r.slug));
    assert.ok(V.rowActions(memItem, h, inv2).undo, "the merged memory folder has Undo on its row (the history names the hub the item is named after)");
    assert.ok(!JSON.stringify([inv2, v, h]).includes(SECRET));

    for (const o of h) { const u = await r.undo[o.src](o.op); assert.ok(u && (u.undone || u.ok), o.key); }
    assert.equal(shape(r.A), before.A, "Work's folder is byte for byte what it was"); assert.equal(shape(r.B), before.B, "Home's folder too"); assert.equal(shape(r.CX), before.CX);
    const inv3 = await r.scan.scan(), v3 = await r.views();
    assert.equal(V.matchEntries(inv3).total, m.total, "and the map offers the same again");
    assert.ok(V.mergeHistory(v3.adopt.history, v3.mcp.history, v3.memory.history).every((o) => !o.undoable && o.status === "undone"), "an undone change stays in the list, without Undo");
  } finally { r.done(); }
});

test("over the real modules: after Keep both the detail offers both copies, the item's own first, and the pick goes both ways", { skip: SKIP }, async () => {
  const V = await lib("lib/setupView.js"), r = rig();
  try {
    r.scan.setConsent(true, "you"); await r.scan.scan();
    // Keep both: the map sends the two sources one by one (op "adopt"), so the second lands beside the first
    const a = await r.adopt.adopt([{ item: "skill:diff", account: "work" }], "you"), b = await r.adopt.adopt([{ item: "skill:diff", account: "home" }], "you");
    assert.deepEqual([a.result[0].outcome, b.result[0].outcome], ["adopted", "side-by-side"]);
    const inv = await r.scan.scan(), row = (await r.adopt.view()).items.find((x) => x.id === "skill:diff");
    assert.deepEqual(row.variants, ["diff-home"], "the engine answers the side-by-side copies WITHOUT the item's own");
    const c = V.copyOptions(row, inv);
    assert.deepEqual(c.options, [{ value: "diff", label: "diff, used by Work" }, { value: "diff-home", label: "diff-home, used by Home" }], "both copies are offered, with who reads each");
    assert.equal(c.current, "", "the accounts are split, so no copy is the one in use");
    const target = (acc) => path.basename(fs.realpathSync(path.join(acc, "skills", "diff"))), body = (acc) => fs.readFileSync(path.join(acc, "skills", "diff", "SKILL.md"), "utf8");
    assert.deepEqual([target(r.A), target(r.B)], ["diff", "diff-home"]);
    for (const [want, text] of [["diff", "one way"], ["diff-home", "another way"], ["diff", "one way"]]) {
      const p = await r.adopt.pick("skill:diff", want, "you");      // the value the picker holds is what the route takes
      assert.deepEqual(p.problems, []); assert.ok(p.op, "a change with an Undo");
      assert.deepEqual([target(r.A), target(r.B)], [want, want], "every account reads " + want); assert.ok(body(r.A).includes(text) && body(r.B).includes(text));
      const now = V.copyOptions((await r.adopt.view()).items.find((x) => x.id === "skill:diff"), inv);
      assert.equal(now.current, want, "and the picker shows it as the copy in use"); assert.deepEqual(now.options.map((o) => o.value), ["diff", "diff-home"], "the other copy stays in the store, still offered");
      assert.equal(now.options.find((o) => o.value === want).label, want + ", used by Work and Home");
    }
    await assert.rejects(r.adopt.pick("skill:diff", "diff-nobody", "you"), (e) => e.status === 404);
    assert.deepEqual(V.copyOptions((await r.adopt.view()).items.find((x) => x.id === "skill:notes") || { id: "skill:notes", variants: [] }, inv), { options: [], current: "" }, "one copy: nothing to choose");
    assert.deepEqual(V.copyOptions(null), { options: [], current: "" });
    assert.deepEqual(V.copyOptions({ id: "command:git/tidy.md", variants: ["git/tidy-home.md"], using: [] }).options.map((o) => o.value), ["git/tidy.md", "git/tidy-home.md"], "a command's own copy goes by its path");
  } finally { r.done(); }
});

test("over the real modules: a memory Undo that kept an edited note says so, and Recent changes says it too", { skip: SKIP }, async () => {
  const V = await lib("lib/setupView.js"), r = rig();
  try {
    r.scan.setConsent(true, "you"); await r.scan.scan();
    const [m] = await r.post.memory([{ account: "work", slug: r.slug }]);
    assert.equal(m.ok, true); assert.equal(m.copied, 1);
    const hubNote = path.join(r.mem, m.hub, "invoice-numbers.md");
    fs.appendFileSync(hubNote, "\nedited after the merge\n");
    const u = await r.undo.memory(m.op);
    assert.deepEqual(u.undone.kept, ["invoice-numbers.md"], "the route answers what was kept under undone"); assert.equal(u.kept, undefined);
    assert.deepEqual(V.keptOf(u), ["invoice-numbers.md"], "and the page reads it from there");
    assert.ok(fs.existsSync(hubNote), "the edited note was not removed");
    const v = await r.views(), h = V.mergeHistory(v.adopt.history, v.mcp.history, v.memory.history);
    assert.deepEqual(h.map((o) => [o.src, o.status, o.why]), [["memory", "undone", "1 note was kept"]]);
    assert.deepEqual(V.keptOf({ ok: true, undone: "op1", problems: [{ item: "skill:x", error: "the link was changed since" }], kept: ["a.md"] }), ["the link was changed since", "a.md"], "the adopt route's shape still reads");
    assert.deepEqual(V.keptOf(null), []); assert.deepEqual(V.keptOf({ undone: { kept: [] } }), []);
  } finally { r.done(); }
});

// ---------------------------------------------------------------- 3. source guards

test("the map's sources: no em or en dash, text goes in as text, nothing kept that could hold a secret, and only the setup routes are called", () => {
  const ui = src("ui/setupMap.js"), view = src("lib/setupView.js"), css = src("setup.css"), fx = fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "setup-map-fixture.js"), "utf8");
  for (const [n, t] of [["ui/setupMap.js", ui], ["lib/setupView.js", view], ["setup.css", css], ["the fixture", fx]]) assert.doesNotMatch(t, /\u2014|\u2013/, n + ": no em or en dashes");
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(ui + view), "text goes in as text");
  assert.ok(!/import .* from "\.\.\/ui|document\.|localStorage|fetch\(/.test(view), "lib/setupView.js is pure: no DOM, no storage, no network");
  assert.deepEqual([...new Set([...ui.matchAll(/(?:getJson|postJson)\(([^,)]+)/g)].map((m) => m[1].trim()))].sort(), ['"/api/v2/claude-memory"', "URL_", 'URL_ + "/adopt"', 'URL_ + "/mcp"', 'URL_ + "/memory"', 'to ? URL_ + "/" + to : URL_'].sort());
  assert.match(ui, /const URL_ = "\/api\/v2\/setup"/);
  assert.ok(!/localStorage/.test(ui), "the map keeps nothing in the browser");
  assert.ok(!/\.(env|headers|hint)\b[^;]*localStorage/.test(ui));
  assert.ok(!/import[^;]*libraryEditor/.test(ui), "the map never imports the editor"); assert.match(ui, /new CustomEvent\("byx:lib-edit", \{ detail: \{ item: it\.id \} \}\)/, "Edit announces itself");
  assert.equal((ui.match(/variant: "primary"/g) || []).length, 2, "one accent-filled action per screen: Scan my setup before a scan, Adopt all that match after");
  assert.match(ui, /consentText = \(\) => byxText\("Byx will look in each account's folder for skills, MCP servers, instructions, commands, agents and memory, and show them as one map\. It does not read logins, and it never stores or shows a secret: only the names of the variables a server needs\. Nothing changes until you press Adopt\."\)/, "the consent text, word for word");
});

test("every class the map uses has a rule, and its stylesheet takes colours, radii and fonts from the tokens only", () => {
  const ui = src("ui/setupMap.js"), css = src("setup.css"), all = fs.readdirSync(WEB).filter((f) => f.endsWith(".css")).map((f) => src(f)).join("\n");
  const used = new Set();
  for (const m of ui.matchAll(/class: ([^,}]+(?:\([^)]*\))?[^,}]*)/g)) for (const s of m[1].matchAll(/"([^"]*)"/g)) for (const c of s[1].split(/\s+/)) if (/^[a-z][\w-]*$/i.test(c)) used.add(c);
  for (const m of ui.matchAll(/(?:cls: |classList\.add\()((?:"[^"]+"(?:, )?)+)/g)) for (const s of m[1].matchAll(/"([^"]+)"/g)) for (const c of s[1].split(/\s+/)) used.add(c);
  assert.ok(used.has("smap") && used.has("sm-row") && used.has("sm-card") && used.size > 25, "the scan of the source found the classes (" + used.size + ")");
  const esc = (c) => c.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");      // every character a pattern reads, the backslash too
  const noRule = [...used].filter((c) => !new RegExp("\\." + esc(c) + "(?![\\w-])").test(all));
  assert.deepEqual(noRule, [], "a class with no rule anywhere");
  for (const c of [...used].filter((x) => x.startsWith("sm-") || x === "smap")) assert.match(css, new RegExp("\\." + esc(c) + "(?![\\w-])"), c + " is styled in setup.css");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i, "no colour literal");
  for (const m of css.matchAll(/var\((--[a-z0-9-]+)/g)) assert.match(src("tokens.css"), new RegExp(m[1] + "\\s*:"), m[1] + " is a token");
  for (const m of css.matchAll(/border-radius:\s*([^;]+);/g)) assert.match(m[1], /^(var\(--r-[a-z]+\)|0)( var\(--r-[a-z]+\)| 0)*$/, "radius from the tokens: " + m[1]);
  assert.doesNotMatch(css, /font-family/, "fonts come from the tokens through .mono and the type tokens");
  assert.match(css, /@media \(max-width: 899px\)[\s\S]*min-height: 44px/, "44 px targets on a phone");
  assert.match(src("main.js"), /import "\.\/library\.css";\nimport "\.\/setup\.css";/);
});

// ---------------------------------------------------------------- 4. the page in the mini DOM

dom.install();
function browser({ scanned = false, wide = false } = {}) {
  const fx = createSetupFixture({ now: NOW, scanned }), store = {}, calls = [];
  const prev = { localStorage: globalThis.localStorage, fetch: globalThis.fetch, location: globalThis.location };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.fetch = async (url, o) => {
    const u = String(url).replace(/^https?:\/\/[^/]+/, ""), method = (o && o.method) || "GET", body = o && o.body ? JSON.parse(o.body) : {};
    if (u.startsWith("/api/v2/setup") || method === "POST") calls.push({ method, url: u, body });
    const a = fx.answer(method, u, body) || { status: 200, body: { ok: true, csrf: "t" } };
    return { ok: a.status < 400, status: a.status, json: async () => JSON.parse(JSON.stringify(a.body)), headers: { get: () => "" } };
  };
  globalThis.location = { hash: "#/library", href: "http://localhost/v2/#/library", origin: "http://localhost", pathname: "/v2/" };
  return { fx, store, calls, wide, posts: () => calls.filter((c) => c.method === "POST" && c.url.startsWith("/api/v2/setup")).map((c) => [c.url.replace("/api/v2/setup", "") || "/", c.body]),
    restore() { for (const n of document.body.querySelectorAll(".scrim")) n.remove(); for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } } };
}
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 5)); };
const click = (n) => n.dispatchEvent(dom.makeEvent("click"));
const btn = (root, text) => root.querySelectorAll("button").find((b) => b.textContent === text);
const rowOf = (el, name) => el.querySelectorAll(".sm-row").find((r) => r.querySelector(".sm-name") && r.querySelector(".sm-name").textContent === name);
async function map(opts) {
  const b = browser(opts), folds = {};
  const { createSetupMap } = await lib("ui/setupMap.js");
  const m = createSetupMap({ folds: () => folds, setFold: (k, shut) => { folds[k] = shut; m.show(""); m.load(true); }, wide: () => !!b.wide, now: () => NOW });
  document.body.append(m.el, m.detail);
  m.show(""); await settle();
  return { m, b, el: m.el, done() { m.el.remove(); m.detail.remove(); b.restore(); } };
}

test("the page before a scan: only the consent callout; Scan my setup turns the consent on, scans, and draws the map", async () => {
  const p = await map();
  try {
    assert.equal(p.el.querySelectorAll(".callout").length, 1); assert.equal(p.el.querySelector(".callout b").textContent, "Scan my setup");
    assert.match(p.el.querySelector(".callout-t").textContent, /It does not read logins, and it never stores or shows a secret/);
    assert.equal(p.el.querySelector(".callout .byx").textContent, "Byx", "the name is set in the brand font");
    assert.equal(p.el.querySelectorAll(".sm-row").length, 0, "nothing else is on the tab"); assert.equal(p.el.querySelectorAll(".btn--primary").length, 1);
    assert.deepEqual(p.b.posts(), [], "nothing was asked of the account folders by opening the tab");
    assert.equal(p.m.count(), null);
    click(btn(p.el, "Scan my setup")); await settle();
    assert.deepEqual(p.b.posts(), [["/", { op: "consent", granted: true }], ["/", { op: "scan" }]]);
    assert.equal(p.el.querySelector(".sm-sumline").textContent, "8 skills, 5 MCP servers, 6 instructions, commands and agents, 3 memory folders and 3 project folders. Scanned 2 minutes ago.");
    assert.deepEqual(p.el.querySelectorAll(".sm-ghead .lb-gt").map((n) => n.textContent), ["Skills", "MCP servers", "Instructions, commands and agents", "Memory", "Project folders"]);
    assert.equal(p.el.querySelectorAll(".btn--primary").length, 1, "one accent-filled action"); assert.equal(p.el.querySelector(".btn--primary").textContent, "Adopt all that match (12)");
    assert.equal(p.m.count(), 23);
    assert.equal(p.el.querySelector(".sm-msg").textContent, "Scan finished.", "the result line does not say the summary again");
    assert.equal(p.el.textContent.split("8 skills, 5 MCP servers").length - 1, 1, "what was found is said once");
    assert.equal(p.el.querySelector(".sm-storeline").textContent, "Adopted items are kept in Byx's own folder, ~/.byx/shared."); assert.equal(p.el.querySelector(".sm-storeline .byx").textContent, "Byx"); assert.equal(p.el.querySelector(".sm-storeline .mono").textContent, "~/.byx/shared");
    assert.ok(!p.el.querySelector(".banner"), "no banner on a fresh map: the app's own folder is the store");
    const r = rowOf(p.el, "release-notes");
    assert.deepEqual(r.querySelectorAll(".acct .tag-l").map((n) => n.textContent), ["Work", "Home"]); assert.equal(r.querySelector(".tag.pick").textContent, "Differs");
    assert.equal(rowOf(p.el, "ui-check").querySelector(".pill.p-run").textContent, "Adopted"); assert.equal(rowOf(p.el, "pdf-tools").querySelector(".tag").textContent, "From plugin");
    assert.equal(rowOf(p.el, "site-audit").querySelector(".ptag .tag-l").textContent, "web-shop"); assert.ok(!rowOf(p.el, "pdf-tools").querySelector(".sm-acts"), "a plugin skill has no action");
    assert.equal(rowOf(p.el, "web-shop").querySelector(".sm-sub").textContent.includes("8 notes: 5 new, 2 the same, 1 differs") || rowOf(p.el, "web-shop").querySelector(".sm-sub").textContent === "~/projects/web-shop", true);
    assert.ok(btn(p.el.querySelector(".sm-links"), "Use a folder you already share instead"), "a shared folder as the store is a small link under the summary");
    assert.deepEqual(p.el.querySelectorAll(".sm-links button").map((b) => b.textContent), ["Use a folder you already share instead", "Turn off scanning"]);
    assert.ok(!p.el.textContent.includes("\u2014"));
  } finally { p.done(); }
});

test("Adopt on a row, the result with Undo in the status line, and Undo: each is one request with what the route takes", async () => {
  const p = await map({ scanned: true });
  try {
    click(btn(rowOf(p.el, "deploy"), "Adopt")); await settle();
    assert.deepEqual(p.b.posts().slice(0, 2), [["/adopt", { op: "adopt", item: "skill:deploy", account: "work" }], ["/", { op: "scan" }]], "the adopt, then a new scan (the map shows the scan's answer)");
    assert.equal(p.el.querySelector(".sm-msg span").textContent, "Adopted deploy from Work.");
    assert.equal(rowOf(p.el, "deploy").querySelector(".pill.p-run").textContent, "Adopted"); assert.ok(!btn(rowOf(p.el, "deploy"), "Adopt")); assert.ok(btn(rowOf(p.el, "deploy"), "Undo")); assert.ok(btn(rowOf(p.el, "deploy"), "Edit"));
    const n = p.b.posts().length;
    click(btn(p.el.querySelector(".sm-msg"), "Undo")); await settle();
    assert.deepEqual(p.b.posts()[n], ["/adopt", { op: "undo", id: "op001" }]);
    assert.match(p.el.querySelector(".sm-msg").textContent, /^Undone\./); assert.ok(btn(rowOf(p.el, "deploy"), "Adopt"), "it can be adopted again");
    // the same copy in two accounts goes as one change; an MCP server says what it still needs and that the setting came on
    click(btn(rowOf(p.el, "grilling"), "Adopt")); await settle();
    assert.deepEqual(p.b.posts().find((x) => x[1].op === "adopt-all"), ["/adopt", { op: "adopt-all", entries: [{ item: "skill:grilling", account: "work" }, { item: "skill:grilling", account: "home" }] }]);
    click(btn(rowOf(p.el, "tracker"), "Adopt")); await settle();
    assert.deepEqual(p.b.posts().filter((x) => x[0] === "/mcp")[0], ["/mcp", { op: "adopt-all", entries: [{ account: "work", name: "tracker", scope: "user" }, { account: "home", name: "tracker", scope: "user" }] }]);
    assert.match(p.el.querySelector(".sm-msg").textContent, /It needs TRACKER_TOKEN: add it under Credentials/); assert.match(p.el.querySelector(".sm-msg").textContent, /Use only Byx's MCP servers is now on\./);
    assert.equal(p.el.querySelector(".sm-only .switch").getAttribute("aria-checked"), "true");
    // Edit only announces itself
    let asked = null; const on = (e) => { asked = e.detail; }; document.addEventListener("byx:lib-edit", on);
    click(btn(rowOf(p.el, "ui-check"), "Edit")); document.removeEventListener("byx:lib-edit", on);
    assert.deepEqual(asked, { item: "skill:ui-check" });
  } finally { p.done(); }
});

test("differing copies: a menu with each account and Keep both; Keep both adopts them one by one, and the detail then offers the copy to use everywhere", async () => {
  const p = await map({ scanned: true, wide: true });
  try {
    const b = rowOf(p.el, "release-notes").querySelector(".sm-acts button");
    assert.equal(b.getAttribute("aria-haspopup"), "menu"); click(b);
    const items = document.body.querySelectorAll(".menu [role=menuitem]");
    assert.deepEqual(items.map((n) => n.querySelector(".menu-l").textContent), ["Adopt from Work", "Adopt from Home", "Keep both"]);
    click(items[2]); await settle(10);
    assert.deepEqual(p.b.posts().filter((x) => x[0] === "/adopt").map((x) => x[1]), [{ op: "adopt", item: "skill:release-notes", account: "work" }, { op: "adopt", item: "skill:release-notes", account: "home" }]);
    assert.match(p.el.querySelector(".sm-msg").textContent, /Adopted release-notes from Work\. Kept release-notes from Home beside the other copy/);
    click(rowOf(p.el, "release-notes").querySelector(".sm-name")); await settle();
    const d = p.m.detail;
    assert.equal(d.querySelector(".tk-spill").textContent, "Skill"); assert.equal(d.querySelector(".tk-dtitle").textContent, "release-notes");
    assert.deepEqual(d.querySelectorAll(".tk-dsec").map((n) => n.textContent), ["Where it was found", "Use this copy everywhere"]);
    assert.deepEqual(d.querySelectorAll(".sm-src").map((s) => s.querySelector("dd").textContent), ["A link into the store", "A link into the store", "In the store"]);
    assert.equal(btn(d, "Save").disabled, true, "nothing to save until a copy is chosen");
    // the fixture answers as the engine does: variants holds only the side-by-side copy, so the item's own name is added in front
    assert.deepEqual(p.b.fx.answer("GET", "/api/v2/setup/adopt").body.items.find((x) => x.id === "skill:release-notes").variants, ["release-notes-home"]);
    const choose = async (label) => { click(p.m.detail.querySelector(".sm-pick .pkb")); const o = document.body.querySelectorAll('.pkm [role="option"]'); const hit = o.find((n) => n.textContent.includes(label)); assert.ok(hit, label + " is offered (" + o.map((n) => n.textContent).join(" | ") + ")"); click(hit); await settle(2); };
    assert.equal(d.querySelector(".sm-pick .pkb").getAttribute("aria-label"), "Use this copy everywhere: Choose a copy", "the accounts are split: no copy is preselected");
    click(d.querySelector(".sm-pick .pkb"));
    assert.deepEqual(document.body.querySelectorAll('.pkm [role="option"]').map((n) => n.textContent), ["release-notes, used by Work", "release-notes-home, used by Home"], "both copies, the item's own included");
    click(document.body.querySelectorAll('.pkm [role="option"]')[0]); await settle(2);
    assert.equal(btn(p.m.detail, "Save").disabled, false); click(btn(p.m.detail, "Save")); await settle(10);
    assert.deepEqual(p.b.posts().filter((x) => x[1].op === "pick").map((x) => x[1]), [{ op: "pick", item: "skill:release-notes", variant: "release-notes" }], "the main copy is picked by the item's own name");
    assert.match(p.el.querySelector(".sm-msg").textContent, /Every account that adopted release-notes now uses release-notes\./);
    assert.equal(p.m.detail.querySelector(".sm-pick .pkb").getAttribute("aria-label"), "Use this copy everywhere: release-notes, used by Work and Home", "the copy in use is shown");
    assert.equal(btn(p.m.detail, "Save").disabled, true, "nothing to save while the choice is the copy in use");
    await choose("release-notes-home"); click(btn(p.m.detail, "Save")); await settle(10);
    assert.deepEqual(p.b.posts().filter((x) => x[1].op === "pick").map((x) => x[1].variant), ["release-notes", "release-notes-home"], "and back the other way");
    assert.equal(p.m.detail.querySelector(".sm-pick .pkb").getAttribute("aria-label"), "Use this copy everywhere: release-notes-home, used by Work and Home");
  } finally { p.done(); }
});

test("a memory Undo that kept a note says which, in the status line and under Recent changes; Undo on a row of a many-item change asks first", async () => {
  const p = await map({ scanned: true, wide: true });
  try {
    const memRow = p.el.querySelectorAll(".sm-row").find((r) => btn(r, "Merge"));
    assert.ok(memRow, "a memory folder that can be merged"); click(btn(memRow, "Merge")); await settle(10);
    assert.match(p.el.querySelector(".sm-msg").textContent, /^Merged \d+ notes?/);
    p.b.fx.state.keepOnUndo = ["deploy-steps.md"];
    click(btn(p.el.querySelector(".sm-msg"), "Undo")); await settle(10);
    assert.equal(p.el.querySelector(".sm-msg span").textContent, "Undone, but not all of it: 1 thing was kept.");
    assert.match(p.el.querySelector(".sm-banner .bt").textContent, /deploy-steps\.md was kept: it was edited since, or it is the only copy left\./);
    const rec = p.el.querySelectorAll(".sm-card").pop().querySelectorAll(".sm-row").find((r) => /^Merged/.test(r.querySelector("b").textContent));
    assert.match(rec.textContent, /1 note was kept\./, "Recent changes says what the undone merge left"); assert.match(rec.textContent, /Undone/);
    assert.doesNotMatch(rec.querySelector("b").textContent, /from (work|home|cx)\b/, "the account goes by its name, as on the rows"); assert.match(rec.querySelector("b").textContent, / from (Work|Home|Codex)$/);
    // one change that holds several items: Undo on a row says so before anything is sent
    click(btn(p.el, p.el.querySelectorAll("button").find((x) => /^Adopt all that match/.test(x.textContent)).textContent)); await settle(2);
    click(document.body.querySelectorAll(".ndlg button").find((x) => /^Adopt \d+$/.test(x.textContent))); await settle(12);
    const n = p.b.posts().length;
    click(btn(rowOf(p.el, "deploy"), "Undo")); await settle(2);
    const dlg = document.body.querySelectorAll(".ndlg").pop();
    assert.equal(dlg.querySelector(".ndt-t").textContent, "Undo the whole change?"); assert.match(dlg.textContent, /This item was adopted in one change with \d+ others\. Undo takes all \d+ back\./);
    assert.equal(p.b.posts().length, n, "nothing is sent before the answer");
    click(dlg.querySelectorAll("button").find((x) => /^Undo all \d+$/.test(x.textContent))); await settle(10);
    assert.equal(p.b.posts()[n][1].op, "undo"); assert.ok(btn(rowOf(p.el, "deploy"), "Adopt"), "the whole change was taken back");
  } finally { p.done(); }
});

test("Adopt all that match asks first with the count per kind, then sends one request per route; a secret-holding server shows only names", async () => {
  const p = await map({ scanned: true, wide: true });
  try {
    click(btn(p.el, "Adopt all that match (12)")); await settle(2);
    const dlg = document.body.querySelector(".ndlg");
    assert.equal(dlg.querySelector(".ndt-t").textContent, "Adopt all that match");
    assert.deepEqual(dlg.querySelectorAll(".sm-clist li").map((n) => n.textContent), ["5 skills", "2 MCP servers", "4 instructions, commands and agents", "1 memory folder"]);
    assert.match(dlg.textContent, /The first MCP server you adopt turns on Use only Byx's MCP servers\. You can turn it off again\./, "said before, not only after");
    assert.match(dlg.textContent, /Each original is backed up first\. You can undo it\./);
    assert.deepEqual(p.b.posts(), [], "nothing is sent before the answer");
    click(btn(dlg, "Adopt 12")); await settle(12);
    const sent = p.b.posts().filter((x) => x[1].op === "adopt-all");
    assert.deepEqual(sent.map((x) => [x[0], x[1].entries.length]), [["/adopt", 9], ["/mcp", 2], ["/memory", 1]]);
    assert.match(p.el.querySelector(".sm-msg").textContent, /^Adopted 12 of 12\. Undo any of it under Recent changes\./);
    assert.ok(!p.el.querySelectorAll("button").some((x) => /^Adopt all/.test(x.textContent)), "nothing is left that matches"); assert.equal(p.el.querySelectorAll(".btn--primary").length, 0);
    assert.ok(rowOf(p.el, "release-notes").querySelector(".tag.pick"), "what differs still waits");
    click(rowOf(p.el, "tracker").querySelector(".sm-name")); await settle();
    const d = p.m.detail;
    assert.equal(d.querySelector(".tk-dsec").textContent, "Variables it needs"); assert.deepEqual(d.querySelectorAll("dl.kv")[0].textContent, "TRACKER_TOKENNot set on this machine");
    assert.ok(!/secret|token-value/i.test(d.querySelectorAll(".sm-src dd .mono").map((n) => n.textContent).join(" ")));
  } finally { p.done(); }
});

test("the MCP switch, a project's own server, a shared folder as the store (a small link, no banner), Recent changes, and Turn off scanning", async () => {
  const p = await map({ scanned: true });
  try {
    const only = p.el.querySelector(".sm-only");
    assert.equal(only.querySelector("b").textContent, "Use only Byx's MCP servers"); assert.equal(only.querySelector("b .byx").textContent, "Byx");
    assert.match(only.querySelector(".tk-hint").textContent, /Chats started elsewhere are not changed\. Running chats change at their next start\./);
    assert.equal(only.querySelector(".switch").getAttribute("aria-checked"), "false"); assert.equal(only.querySelector(".switch").getAttribute("aria-label"), "Use only Byx's MCP servers");
    click(only.querySelector(".switch")); await settle();
    assert.deepEqual(p.b.posts()[0], ["/mcp", { op: "only", on: true }]); assert.equal(p.el.querySelector(".sm-only .switch").getAttribute("aria-checked"), "true");
    const proj = p.el.querySelector(".sm-proj");
    assert.deepEqual(proj.querySelectorAll(".sm-row b").map((n) => n.textContent), ["db", "browser"]);
    assert.equal(proj.querySelectorAll(".sm-row")[1].querySelector(".tag.pick").textContent, "Changed since you allowed it");
    assert.equal(proj.querySelectorAll(".sm-row")[1].querySelector(".switch").getAttribute("aria-checked"), "false", "a changed server is not used until it is allowed again");
    click(proj.querySelectorAll(".sm-row")[0].querySelector(".switch")); await settle();
    assert.deepEqual(p.b.posts().find((x) => x[1].op === "approve"), ["/mcp", { op: "approve", project: "web-shop", name: "db", on: true, hash: "P1" }], "the approval is pinned to the definition that was shown");
    // the store is the app's own folder; a folder the accounts already share is a small link, confirmed first, and asks the adopt module by key
    assert.ok(!p.el.querySelector(".banner.i"), "no banner offers another store");
    const share = btn(p.el.querySelector(".sm-links"), "Use a folder you already share instead"); assert.ok(share.classList.contains("linkbtn"));
    click(share); await settle();
    let dlg = document.body.querySelector(".scrim");
    assert.match(dlg.textContent, /Use this folder as the store\?/); assert.match(dlg.textContent, /Work and Home already link to ~\/dotfiles\/claude\./); assert.match(dlg.textContent, /Nothing is moved\. You can undo it\./);
    assert.equal(p.b.posts().find((x) => x[1].op === "use-store"), undefined, "nothing changes before the yes");
    click(btn(dlg, "Use this folder")); await settle();
    assert.deepEqual(p.b.posts().find((x) => x[1].op === "use-store"), ["/adopt", { op: "use-store", key: "9f2c41aa07be" }]);
    assert.ok(!btn(p.el, "Use a folder you already share instead"), "the link is gone once taken");
    assert.equal(p.el.querySelector(".sm-storeline").textContent, "Adopted items are kept in a folder you already share, ~/dotfiles/claude.");
    // recent changes: the one adopt of the fixture, with Undo
    const recent = p.el.querySelectorAll(".sm-card").pop();
    assert.ok(recent.querySelectorAll(".sm-row").some((r) => r.querySelector("b").textContent === "Adopt skill ui-check from home" && btn(r, "Undo")));
    assert.equal(btn(p.el, "Stop scanning"), undefined);
    click(btn(p.el, "Turn off scanning")); await settle();
    assert.deepEqual(p.b.posts().find((x) => x[1].op === "consent"), ["/", { op: "consent", granted: false }]);
    assert.equal(p.el.querySelector(".callout b").textContent, "Scan my setup", "back to the consent callout");
    assert.match(p.el.querySelector(".sm-msg").textContent, /Scanning is off\. Nothing was undone/);
    assert.ok(p.el.querySelector(".sm-only"), "the MCP switch stays reachable"); assert.ok(p.el.querySelectorAll(".sm-row").length > 0, "and so does Undo, under Recent changes");
    assert.equal(p.el.querySelectorAll(".sm-row .sm-name").length, 0, "but no item of the accounts is listed");
  } finally { p.done(); }
});

test("a refusal is said as a sentence, a Read only device gets counts only, and a narrow screen opens the detail as a sheet", async () => {
  const p = await map({ scanned: true });
  try {
    p.b.fx.state.consent = { granted: false, at: 0, who: "" };      // the consent was taken back on another device
    click(btn(rowOf(p.el, "deploy"), "Adopt")); await settle();
    assert.match(p.el.querySelector(".sm-banner .bt").textContent, /Not done Scanning is off, so the account folders cannot be read\./);
  } finally { p.done(); }
  const q = await map({ scanned: true });
  try {
    click(rowOf(q.el, "tickets").querySelector(".sm-name")); await settle();
    const sh = document.body.querySelector(".sheet.sm-sheet");
    assert.ok(sh, "below 1100 px the detail is a sheet"); assert.equal(sh.querySelector("h2").textContent, "tickets");
    assert.match(sh.textContent, /Its command line has a value that could be a password or a key\. Add this one by hand/); assert.equal(sh.querySelectorAll(".tk-dtitle").length, 0, "the sheet's own title is the name");
    assert.equal(sh.querySelectorAll(".sm-src dd .mono")[0].textContent, "npx tickets-mcp --key \u2022\u2022\u2022", "the hint as the scan redacted it");
  } finally { q.done(); }
  const b = browser(), { createSetupMap } = await lib("ui/setupMap.js");
  try {
    b.fx.answer = () => null;
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, device: true, access: "read", consent: { granted: true }, scannedAt: 1, counts: { skill: 4, mcp: 2 } }), headers: { get: () => "" } });
    const m = createSetupMap({ wide: () => true, now: () => NOW }); m.show(""); await settle();
    assert.equal(m.el.querySelector(".sm-sumline").textContent, "4 skills and 2 MCP servers."); assert.match(m.el.textContent, /This device can only read/);
    assert.equal(m.el.querySelectorAll("button").length, 0, "no action at all");
  } finally { b.restore(); }
});

test("in the Library: My setup is the first tab and the one a new browser opens on; #/library/map selects it; the other tabs work as before", async () => {
  const b = browser({ scanned: true });
  try {
    const { createLibrary } = await lib("ui/library.js"), G = await lib("lib/group.js");
    let cur = { route: { dest: "library" }, mode: "server", features: [], gate: { features: [], mode: "server", linked: false, switchOn: false }, sidebar: {}, attach: {}, projects: [], v2terms: [] };
    const L = createLibrary({ getState: () => cur, setState: (x) => { cur = { ...cur, ...x }; L.update(cur); }, refreshAttach() {}, setLayout() {} });
    const sync = () => { const r = G.parseRoute(globalThis.location.hash); cur = { ...cur, route: r }; L.update(cur); };
    L.update(cur); await settle(10);
    const tabs = () => L.el.querySelectorAll(".lb-tabs [role=tab]"), on = () => tabs().find((t) => t.getAttribute("aria-selected") === "true").firstChild.textContent;
    assert.deepEqual(tabs().map((t) => t.firstChild.textContent).slice(0, 3), ["My setup", "Overview", "Skills"]); assert.equal(on(), "My setup");
    assert.equal(tabs()[0].querySelector(".tab-n").textContent, "23", "the tab counts what the scan found");
    assert.ok(L.el.querySelector(".lb-listcard .smap .sm-row"), "the map is in the list card"); assert.ok(L.el.querySelector(".lb-detail .sm-detail"), "its detail is in the Library's pane");
    assert.ok(L.el.classList.contains("library--map") && !L.el.classList.contains("library--sel"));
    const mapEl = L.el.querySelector(".smap"); L.update({ ...cur, attach: { everywhere: [] } }); assert.equal(L.el.querySelector(".smap"), mapEl, "a redraw of the page leaves the map in place");
    click(tabs()[1]); await settle();
    assert.equal(on(), "Overview"); assert.equal(b.store["byx.v2.lib.tab"], "all"); assert.ok(!L.el.querySelector(".smap"), "another tab shows the Library's own list"); assert.ok(!L.el.classList.contains("library--map"));
    globalThis.location.hash = "#/library/map"; sync(); await settle();
    assert.equal(on(), "My setup", "#/library/map selects it"); assert.equal(b.store["byx.v2.lib.tab"], "map"); assert.ok(!L.el.classList.contains("library--sel"), "it is a tab, not a picked item");
    click(tabs()[1]); sync(); await settle();
    assert.equal(globalThis.location.hash, "#/library", "leaving the tab leaves its address"); assert.equal(on(), "Overview");
    const s = src("ui/library.js");
    assert.match(s, /const saved = ls\.get\(TAB_KEY, "map"\);/); assert.match(s, /\{ value: "map", label: "My setup", n: mapCount \}, \.\.\.pageTabs\(sections\)/);
  } finally { b.restore(); }
});

// ---------------------------------------------------------------- 5. what the design and end-to-end gates found

test("a copy kept side by side is folded into its item: one row, one skill in the count, and a chip that says how many copies there are", async () => {
  const V = await lib("lib/setupView.js");
  const src = (hash) => ({ where: "account", account: "work", state: "linked", hash, adoptable: false, why: "linked" }), st = (hash) => ({ where: "store", state: "store", hash });
  const inv = { counts: { skill: 3, mcp: 0 }, items: [
    { id: "skill:ui-check", kind: "skill", name: "ui-check", title: "ui-check", sources: [src("A"), { ...src("B"), account: "home" }, st("A")], flags: { inStore: true, differs: true } },
    { id: "skill:ui-check-work", kind: "skill", name: "ui-check-work", title: "ui-check", sources: [st("B")], flags: { inStore: true } },
    { id: "skill:notes", kind: "skill", name: "notes", title: "notes", sources: [st("C")], flags: { inStore: true } }] };
  const adopt = { items: [{ id: "skill:ui-check", kind: "skill", name: "ui-check", variants: ["ui-check-work"] }, { id: "skill:notes", kind: "skill", name: "notes", variants: [] }] };
  const out = V.foldCopies(inv, adopt);
  assert.deepEqual(out.items.map((i) => i.id), ["skill:ui-check", "skill:notes"]); assert.equal(out.counts.skill, 2); assert.equal(inv.items.length, 3, "the scan's own answer is not changed");
  assert.equal(out.items[0].copies, 2); assert.deepEqual(V.rowTags(out.items[0], out).map((t) => t.text), ["Adopted", "2 copies in the store", "Differs"]);
  assert.equal(V.groupsOf(out)[0].n, 2);
  assert.equal(V.foldCopies(inv, { items: [] }), inv, "nothing kept side by side: the inventory as it is"); assert.equal(V.foldCopies(null, adopt), null);
  const mine = { ...inv, items: [inv.items[0], { ...inv.items[1], sources: [st("B"), { where: "account", account: "home", state: "own", hash: "Z", adoptable: true }] }] };
  assert.equal(V.foldCopies(mine, adopt).items.length, 2, "an account's own skill of that very name is somebody's item: it keeps its row");
  assert.equal(V.foldCopies({ ...inv, items: inv.items.slice(1) }, adopt).items.length, 2, "without its item in the scan a copy keeps its row");
});

test("Keep both on the page: still one release-notes row and eight skills, with the copies named in the detail's picker", async () => {
  const p = await map({ scanned: true, wide: true });
  try {
    const rows = () => p.el.querySelectorAll(".sm-row").filter((r) => r.querySelector(".sm-name") && r.querySelector(".sm-name").textContent === "release-notes");
    click(rowOf(p.el, "release-notes").querySelector(".sm-acts button")); click(document.body.querySelectorAll(".menu [role=menuitem]")[2]); await settle(10);
    assert.ok(p.b.fx.state.inv.items.some((x) => x.id === "skill:release-notes-home" && x.title === "release-notes"), "the fixture answers as the scan does: the second folder is a skill of the same title");
    assert.equal(rows().length, 1, "one row named release-notes");
    assert.deepEqual(rows()[0].querySelectorAll(".sm-tags .pill, .sm-tags .tag").map((n) => n.textContent).filter((t) => /Adopted|copies|Differs/.test(t)), ["Adopted", "2 copies in the store", "Differs"]);
    assert.equal(p.el.querySelector(".sm-ghead .tk-gn").textContent, "8", "the Skills group still counts eight");
    assert.match(p.el.querySelector(".sm-sumline").textContent, /^8 skills,/); assert.equal(p.m.count(), 23);
    click(btn(rows()[0], "Undo")); await settle(10);
    assert.equal(rows().length, 1); assert.ok(!p.b.fx.state.inv.items.some((x) => x.id === "skill:release-notes-home"));
  } finally { p.done(); }
});

test("with no memory store, no memory folder is counted or offered: Adopt all leaves them out and the rows have no Merge", async () => {
  const V = await lib("lib/setupView.js"), inv = inventory(NOW), all = V.matchEntries(inv), none = V.matchEntries(inv, { memoryStore: false });
  assert.equal(all.memory.length, 1); assert.deepEqual(none.memory, []); assert.equal(none.total, all.total - 1); assert.ok(!none.byKind.some((k) => k.key === "memory"));
  assert.deepEqual({ adopt: none.adopt, mcp: none.mcp }, { adopt: all.adopt, mcp: all.mcp }, "everything else is as before");
  for (const it of inv.items.filter((x) => x.kind === "memory")) assert.deepEqual(V.rowActions(it, [], inv, { memoryStore: false }).adopt, [], it.id);
  assert.equal(V.rowActions(get(inv, "memory:-home-you-projects-docs-site"), [], inv).adopt.length, 1, "with a store it can be merged");
  const p = await map({ scanned: true, wide: true });
  try {
    assert.ok(p.el.querySelectorAll(".sm-row").some((r) => btn(r, "Merge")), "the rig: with a memory store a folder can be merged");
    assert.ok(btn(p.el, "Adopt all that match (" + all.total + ")"));
    p.b.fx.state.memoryAvailable = false; await p.m.load(true); await settle();
    assert.ok(btn(p.el, "Adopt all that match (" + none.total + ")"), "the button counts what can really be adopted");
    assert.deepEqual(p.el.querySelectorAll(".sm-row").filter((r) => btn(r, "Merge")), [], "no Merge that could only fail");
    assert.ok(p.el.querySelectorAll(".sm-banner").some((b) => /There is no memory store yet\./.test(b.textContent) && b.querySelector('a[href="#/memory"]')), "the banner says what to do");
    click(btn(p.el, "Adopt all that match (" + none.total + ")")); await settle();
    const dlg = document.body.querySelector(".scrim"); assert.ok(dlg); assert.ok(!/memory folder/.test(dlg.textContent), "the dialog promises no memory folder: " + dlg.textContent.slice(0, 200));
    click(btn(dlg, "Adopt " + none.total)); await settle(14);
    assert.deepEqual(p.b.posts().filter((x) => x[0] === "/memory"), [], "nothing is sent to the memory route");
    assert.match(p.el.querySelector(".sm-msg").textContent, new RegExp("^Adopted " + none.total + " of " + none.total + "\\."));
    assert.ok(!p.el.querySelectorAll(".sm-banner").some((b) => /Not done/.test(b.textContent)), "and nothing failed");
    assert.equal(btn(p.el, "Adopt all that match (1)"), undefined, "the primary button does not stay there for a memory folder");
    click(p.el.querySelectorAll(".sm-row").find((r) => r.querySelector(".sm-sub") && /^3 notes: 3 new/.test(r.querySelector(".sm-sub").textContent)).querySelector(".sm-name")); await settle();
    assert.match(p.m.detail.textContent, /Why notThere is no memory store yet\. Create it on the Memory page first\./);
  } finally { p.done(); }
});

test("memory rows: the index is not a note; a folder is done when nothing is new, nothing differs and its index has nothing to add", async () => {
  const V = await lib("lib/setupView.js");
  const s = (o) => ({ where: "account", account: "work", state: "own", adoptable: true, slug: "s", hub: "h", notes: 2, new: 0, same: 2, differ: 0, index: 0, ...o }), it = (o) => ({ id: "memory:h", kind: "memory", flags: { match: true }, sources: [s(o)] });
  assert.equal(V.entryOf(it({}), s({})), null); assert.deepEqual(V.entryOf(it({ index: 2 }), s({ index: 2 })), { to: "memory", entry: { account: "work", slug: "s" } }, "index lines to add are something to merge");
  assert.equal(V.memoryLine(it({})), "2 notes: 2 the same"); assert.equal(V.memoryLine(it({ index: 1 })), "2 notes: 2 the same, 1 index line to add");
  assert.equal(V.memoryLine(it({ notes: 0, same: 0, index: 3 })), "No notes: 3 index lines to add"); assert.equal(V.memoryLine(it({ notes: 0, same: 0 })), "No notes");
});

test("a long name wraps in its row, and a project server that needs a variable says so", async () => {
  const css = src("setup.css"), rule = /\.sm-name \{([^}]*)\}/.exec(css);
  assert.ok(rule, "the name's rule"); assert.match(rule[1], /white-space: normal/, "a button is one line unless told otherwise, so overflow-wrap alone did nothing"); assert.match(rule[1], /overflow-wrap: anywhere/);
  assert.ok(LONG_NAME.length > 100 && LONG_NAME.length <= 120 && !/\s/.test(LONG_NAME), "the fixture has a name as long as the scan allows, with no space to break at");
  assert.ok(inventory(NOW).items.some((i) => i.name === LONG_NAME), "so the 390 px layout check of scripts/shots/setup-map.js draws it");
  assert.match(fs.readFileSync(path.join(__dirname, "..", "scripts", "shots", "setup-map.js"), "utf8"), /a name wider than its row/, "and that check measures every name against its row");
  const p = await map({ scanned: true, wide: true });
  try {
    assert.ok(rowOf(p.el, LONG_NAME), "the long name is on the page, whole");
    const db = p.el.querySelectorAll(".sm-proj .sm-row").find((r) => r.querySelector("b").textContent === "db");
    assert.ok(db.querySelectorAll(".tag").some((t) => t.textContent === "Needs DB_URL"), "a project server's missing variable is on its row");
  } finally { p.done(); }
});
