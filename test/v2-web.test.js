// Pure logic of the v2 console (web/src/lib): accent engine, markdown parser and sidebar grouping.
// The modules are ES modules and DOM-free, so they are loaded with a dynamic import() from this CommonJS test.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

// ---- accent
test("tok: every preset (and awkward colours) gives white text at least 4.5:1, and the derived tints exist", async () => {
  const { tok, PRESETS, DEFAULT_ACCENT } = await lib("accent.js");
  for (const hex of [...PRESETS.map((p) => p.hex), "#ffff00", "#ffffff", "#00ff88", "#000000"]) {
    const t = tok(hex);
    assert.ok(t.contrast >= 4.5, hex + " -> " + t.contrast);
    for (const k of ["acc", "accl", "accbg", "run"]) assert.match(t[k], /^#[0-9a-f]{6}$/, hex + " " + k);
  }
  assert.equal(tok("not a colour").acc, tok(DEFAULT_ACCENT).acc, "bad input falls back to the default accent");
});

test("tok: a colour that already passes is left alone; a light colour is darkened", async () => {
  const { tok } = await lib("accent.js");
  assert.equal(tok("#0f7a70").acc, "#0f7a70");
  const y = tok("#ffff00"); assert.notEqual(y.acc, "#ffff00");
});

test("accent storage tolerates a missing or throwing localStorage", async () => {
  const { loadAccent, saveAccent, DEFAULT_ACCENT } = await lib("accent.js");
  const boom = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.equal(loadAccent(boom), DEFAULT_ACCENT); saveAccent(boom, "#4a62e0");
  const mem = new Map(), ls = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  saveAccent(ls, "#4a62e0"); assert.equal(loadAccent(ls), "#4a62e0");
  mem.set("pi.v2.accent", "javascript:alert(1)"); assert.equal(loadAccent(ls), DEFAULT_ACCENT, "garbage in storage is ignored");
});

// ---- markdown
test("parseMarkdown: paragraphs, inline code and bold, fences (language line dropped) and tables", async () => {
  const { parseMarkdown } = await lib("markdown.js");
  const b = parseMarkdown("Hello **world** and `x`\n\nSecond\n\n```js\nconst a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n");
  assert.equal(b[0].type, "p"); assert.deepEqual(b[0].inlines.map((i) => i.t), ["text", "b", "text", "code"]);
  assert.equal(b[1].type, "p");
  assert.deepEqual(b[2], { type: "code", text: "const a = 1;" });
  assert.equal(b[3].type, "table"); assert.equal(b[3].head.length, 2); assert.equal(b[3].rows[0][1][0].v, "2");
});

test("parseMarkdown: a table keeps the text around it, and an unclosed fence still renders as code", async () => {
  const { parseMarkdown } = await lib("markdown.js");
  const b = parseMarkdown("before\n| a |\n|---|\n| 1 |\nafter");
  assert.deepEqual(b.map((x) => x.type), ["p", "table", "p"]);
  assert.deepEqual(parseMarkdown("```\nopen").map((x) => x.type), ["code"]);
  assert.deepEqual(parseMarkdown("  \n\n  "), []);
});

test("parseMarkdown never produces markup: html in text stays a plain string for the renderer", async () => {
  const { parseMarkdown } = await lib("markdown.js");
  const b = parseMarkdown("<img src=x onerror=alert(1)> **b**");
  assert.equal(b[0].inlines[0].t, "text"); assert.match(b[0].inlines[0].v, /<img/);
});

// ---- grouping
const projects = [{ name: "pi-web", path: "C:\\Users\\dev\\Documents\\github\\pi-web", branch: "main" }, { name: "pi", path: "C:\\Users\\dev\\Documents\\github\\pi" }, { name: "empty", path: "C:\\Users\\dev\\Documents\\github\\empty" }];

test("projectOf: matches by folder or sub-folder, longest wins, never by a shared name prefix", async () => {
  const { projectOf } = await lib("group.js");
  assert.equal(projectOf("c:/users/dev/documents/github/pi-web/web", projects).name, "pi-web");
  assert.equal(projectOf("C:\\Users\\dev\\Documents\\github\\pi", projects).name, "pi", "pi is not pi-web");
  assert.equal(projectOf("C:\\Users\\dev\\Documents\\github\\pi-webx", projects), null);
  assert.equal(projectOf("", projects), null);
});

test("groupSessions: groups by project, newest first, other folders apart, projects with no chat listed as empty", async () => {
  const { groupSessions, statusOf } = await lib("group.js");
  const s = [
    { id: "1", cwd: "C:\\Users\\dev\\Documents\\github\\pi-web", lastAt: 100, alive: true, running: false },
    { id: "2", cwd: "C:\\Users\\dev\\Documents\\github\\pi-web\\web", lastAt: 300, alive: true, running: true },
    { id: "3", cwd: "D:\\work\\scratch", lastAt: 200, alive: true },
    { id: "4", cwd: "C:\\Users\\dev\\Documents\\github\\pi", lastAt: 50, alive: false },
  ];
  const m = groupSessions(s, projects);
  assert.deepEqual(m.groups.map((g) => g.name), ["pi-web", "pi"]);
  assert.deepEqual(m.groups[0].sessions.map((x) => x.id), ["2", "1"]);
  assert.deepEqual(m.others.map((g) => g.name), ["scratch"]);
  assert.deepEqual(m.empty.map((p) => p.name), ["empty"]);
  assert.equal(statusOf(s[1]), "running"); assert.equal(statusOf(s[0]), "idle"); assert.equal(statusOf(s[3]), "stopped");
});

test("filterGroups keeps a whole group when its project name matches, else only matching chats", async () => {
  const { groupSessions, filterGroups } = await lib("group.js");
  const m = groupSessions([{ id: "1", name: "Fix usage", cwd: projects[0].path, lastAt: 1 }, { id: "2", name: "Other", cwd: projects[0].path, lastAt: 2 }], projects);
  assert.equal(filterGroups(m, "pi-web").groups[0].sessions.length, 2);
  assert.deepEqual(filterGroups(m, "usage").groups[0].sessions.map((x) => x.id), ["1"]);
  assert.equal(filterGroups(m, "zzz").groups.length, 0);
  assert.equal(filterGroups(m, "").groups.length, 1);
});

test("accountUsage maps usage sections to account names and meterLevel stays grey until 75%", async () => {
  const { accountUsage, meterLevel } = await lib("group.js");
  const u = accountUsage([{ id: "claude-spare", meters: [{ label: "5h", percent: 61.6, resetAt: 5 }, { label: "7d", percent: 9 }] }, { id: "claude-work", meters: [] }, { id: "glm", meters: [{ label: "5h", percent: 12 }] }, { id: "github", meters: [{ label: "API", percent: 3 }] }]);
  assert.deepEqual(u, { spare: { pct: 62, resetAt: 5 }, glm: { pct: 12, resetAt: 0 } });
  assert.deepEqual([meterLevel(10), meterLevel(75), meterLevel(89), meterLevel(90)], ["ok", "warn", "warn", "hot"]);
});

test("parseRoute and routeHash round-trip the five destinations, a chat and the new-chat screen", async () => {
  const { parseRoute, routeHash } = await lib("group.js");
  assert.deepEqual(parseRoute(""), { dest: "sessions", id: null, draft: false, project: "" });
  assert.deepEqual(parseRoute("#/sessions/12"), { dest: "sessions", id: "12", draft: false, project: "" });
  assert.equal(parseRoute("#/fleet").dest, "fleet");
  assert.equal(parseRoute("#/nonsense").dest, "sessions", "unknown destinations fall back to Sessions");
  const r = parseRoute("#/new?project=" + encodeURIComponent("C:\\a b")); assert.equal(r.draft, true); assert.equal(r.project, "C:\\a b");
  assert.equal(routeHash({ dest: "sessions", id: "12" }), "#/sessions/12"); assert.equal(parseRoute(routeHash(r)).project, "C:\\a b");
});

test("relTime and duration", async () => {
  const { relTime, duration } = await lib("group.js");
  assert.equal(relTime(0), ""); assert.equal(relTime(1000, 1000 + 30e3), "now"); assert.equal(relTime(0 + 1, 1 + 5 * 60e3), "5m");
  assert.equal(relTime(1, 1 + 3 * 3600e3), "3h"); assert.equal(relTime(1, 1 + 2 * 86400e3), "2d");
  assert.equal(duration(134e3), "2m 14s"); assert.equal(duration(3720e3), "1h 2m");
});

test("usageFromAccounts / usageMap prefer the server's usage_all; accounts without a 5h number are skipped", async () => {
  const { usageFromAccounts, usageMap } = await lib("group.js");
  const accounts = [{ id: "spare", pct5h: 61.6, resetAt: 9, pct7d: 20 }, { id: "work", pct5h: null }, { id: "glm", pct5h: 12, error: "x" }];
  assert.deepEqual(usageFromAccounts(accounts), { spare: { pct: 62, resetAt: 9, pct7d: 20, error: null }, glm: { pct: 12, resetAt: 0, pct7d: null, error: "x" } });
  assert.deepEqual(usageMap({ usageAll: accounts, usageSections: [] }).spare.pct, 62);
  assert.deepEqual(usageMap({ usageAll: [], usageSections: [{ id: "claude-personal", meters: [{ label: "5h", percent: 78 }] }] }), { personal: { pct: 78, resetAt: 0 } }, "falls back to the per-chat sections");
});

test("chatAccount: the account chosen at creation wins over the server's global one; unknown chats say so", async () => {
  const { chatAccount } = await lib("group.js");
  const map = { "C:\s\a.jsonl": "work", "7": "personal" };
  assert.deepEqual(chatAccount(map, { id: "1", file: "C:\s\a.jsonl", acc: "spare" }), { acc: "work", known: true });
  assert.deepEqual(chatAccount(map, { id: "7", acc: "spare" }), { acc: "personal", known: true });
  assert.deepEqual(chatAccount(map, { id: "9", acc: "spare" }), { acc: "spare", known: false });
  assert.deepEqual(chatAccount(map, { id: "1", file: "C:\s\a.jsonl", acc: "personal", accKnown: true }), { acc: "personal", known: true }, "the server's per-chat account beats the browser's saved guess");
  assert.deepEqual(chatAccount(map, { id: "9", acc: "spare", accKnown: false }), { acc: "spare", known: false }, "a global fallback is still marked unknown");
  assert.deepEqual(chatAccount({}, null), { acc: "", known: false });
});

test("workflowProjectId only accepts names the server accepts (no spaces or odd characters)", async () => {
  const { workflowProjectId } = await lib("group.js");
  assert.equal(workflowProjectId("pi-web"), "pi-web"); assert.equal(workflowProjectId("a.b_c-1"), "a.b_c-1");
  assert.equal(workflowProjectId("my project"), null); assert.equal(workflowProjectId("café"), null); assert.equal(workflowProjectId(""), null); assert.equal(workflowProjectId("x".repeat(65)), null);
});
