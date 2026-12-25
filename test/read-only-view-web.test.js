"use strict";
// The console on a Read only device (web/src/lib/readOnlyView.js): each page that reads a reduced answer says in one plain line what it does not show, offers nothing to press that the
// Server would refuse, and is neither an error nor "nothing here". The answers below are the ones test/read-only-view.test.js gets from the real server.
const test = require("node:test"), assert = require("node:assert/strict");
const path = require("path"), { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
dom.install();
const load = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);
const settle = () => new Promise((r) => setTimeout(r, 30));

const R = { ok: true, device: true, access: "read" };
const MEMORY = { ...R, available: true, counts: { hubs: 2, notes: 7 } };
const ANSWERS = {
  "/api/v2/logins": { ...R, accounts: [{ id: "default", kind: "claude", label: "Claude", color: "#111", default: true, installed: true, signedIn: true }, { id: "pilot", kind: "copilot", label: "Pilot", color: "#222", default: false, installed: false, signedIn: null }], tools: { claude: { found: true }, copilot: { found: false }, codex: { found: false } }, os: "unix", counts: { found: 2 } },
  "/api/v2/mcp": { ...R, servers: [], counts: { servers: 3 } },
  "/api/v2/shared": { ...R, enabled: true, items: { instructions: true, skills: true, commands: true, agents: false, mcp: true, memory: false }, counts: { accounts: 2, skills: 4, commands: 1, agents: 0, servers: 3 }, sources: {}, accounts: [], mcp: { servers: [] } },
  "/api/v2/claude-memory": MEMORY, "/api/v2/claude-memory/notes": MEMORY, "/api/v2/claude-memory/note": MEMORY, "/api/v2/claude-memory/history": MEMORY, "/api/v2/claude-memory/search": MEMORY,
  "/api/library": { ...R, exists: true, installed: false, counts: { skill: 3, plugin: 1, agent: 1, command: 2, mcp: 2 }, items: [] },
  "/api/v2/clis": { ok: true, os: "linux", clis: [] },
};
function answers(t, over = {}) {
  const was = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, location: globalThis.location }, store = { "byx.v2.lib.tab": "mcp" }, all = { ...ANSWERS, ...over };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.location = { hash: "#/library", href: "http://localhost/v2/#/library", origin: "http://localhost", pathname: "/v2/" };
  globalThis.fetch = async (url) => { const p = String(url).replace(/^https?:\/\/[^/]+/, "").split("?")[0]; return { ok: true, status: 200, json: async () => all[p] || { ok: true }, headers: { get: () => "" } }; };
  t.after(() => Object.assign(globalThis, was));
}
const buttons = (el) => el.querySelectorAll("button, input").map((b) => b.textContent || b.getAttribute("aria-label") || b.tagName);

test("Settings, Accounts: the names, the tool and signed in or not; how many folders were found; no button", async (t) => {
  answers(t); const { createLogins } = await load("ui/logins.js"); const p = createLogins(); if (p.update) p.update(); await settle();
  const text = p.el.textContent; assert.match(text, /This device is Read only, so login folders and emails are not shown\./);
  assert.match(text, /Claude.*Signed in.*Pilot.*Not installed/); assert.match(text, /2 more login folders are on this Server\. This device is Read only, so they are not shown\./); assert.doesNotMatch(text, /Chrome/); assert.deepEqual(buttons(p.el), []);
  assert.doesNotMatch(text, /shows the email/);
  const rows = [{ id: "a", kind: "claude", label: "Glm", color: "#111", installed: true, signedIn: true, sameAs: [], route: { provider: "Z.ai GLM", models: ["glm-5"], keySet: true } }, { id: "b", kind: "claude", label: "Twin", color: "#222", installed: true, signedIn: true, sameAs: [{ id: "", label: "another account here" }] }];
  answers(t, { "/api/v2/logins": { ...ANSWERS["/api/v2/logins"], accounts: rows } }); const q = createLogins(); if (q.update) q.update(); await settle();
  assert.match(q.el.textContent, /GlmZ\.ai GLM \(through Claude Code\) · API key set in this folderTwinClaude · Signed in · Same login as another account here/);
  const { signInResult } = await load("lib/loginsData.js"); assert.match(signInResult(rows[1], "Twin").title, /^This is the same login as another account here\./);
});

test("Settings, Other providers: names and models, no address, no button", async (t) => {
  answers(t, { "/api/v2/custom-providers": { ...R, presets: [], providers: [{ id: "a", label: "Added", baseUrl: "", modelsUrl: "", hasKey: true, models: { sonnet: "big-model" } }] } });
  const { createProviders } = await load("ui/providers.js"); const p = createProviders(); p.update(); await settle();
  assert.match(p.el.textContent, /This device is Read only, so the providers' addresses are not shown\.Addedkey saved · big-model$/); assert.deepEqual(buttons(p.el), []);
});

test("Settings, Share my setup: what is on, with counts; no switch", async (t) => {
  answers(t); const { createSharedSetup } = await load("ui/sharedSetup.js"); const p = createSharedSetup(); p.update(); await settle();
  assert.match(p.el.textContent, /On for 2 accounts\. This device is Read only, so the shared folder, the instructions and the servers are not shown\./); assert.match(p.el.textContent, /Skills4 sharedOn/); assert.deepEqual(buttons(p.el), []);
  answers(t, { "/api/v2/shared": { ...ANSWERS["/api/v2/shared"], enabled: false } }); const off = createSharedSetup(); off.update(); await settle(); assert.match(off.el.textContent, /Off\. This device is Read only/); assert.deepEqual(buttons(off.el), []);
});

test("Memory: how many notes there are, not 'No memory yet' and not an error; no search", async (t) => {
  answers(t); const { createClaudeMemory } = await load("ui/claudeMemory.js"); const p = createClaudeMemory(); p.update({ route: { dest: "memory" } }); await settle();
  assert.match(p.el.textContent, /7 notes in 2 folders\. This device is Read only, so the notes are not shown\./); assert.doesNotMatch(p.el.textContent, /No memory yet|Could not/); assert.ok(p.el.querySelector(".mm-q") === null);
});

test("Library: the MCP servers are counted on the tab and in the list, not called none", async (t) => {
  answers(t); const { createLibrary } = await load("ui/library.js");
  const st = { route: { dest: "library" }, mode: "server", features: [], gate: { features: [], mode: "server", linked: false, switchOn: false }, sidebar: {}, attach: {}, projects: [], v2terms: [] };
  const p = createLibrary({ getState: () => st, setState() {}, refreshAttach() {}, setLayout() {} }); p.update(st); await settle();
  assert.match(p.el.textContent, /5 MCP servers are on this Server\. This device is Read only, so they are not shown\./); assert.doesNotMatch(p.el.textContent, /No MCP servers|BYX_MCP/);
  const tab = p.el.querySelectorAll(".lb-tabs [role=tab]").find((b) => /^MCP servers/.test(b.textContent)); assert.match(tab.textContent, /5$/);
  p.el.querySelectorAll(".lb-tabs [role=tab]").find((b) => b.textContent.startsWith("Overview")).click(); await settle(); assert.match(p.el.textContent, /5 MCP servers are on this Server\. This device is Read only, so they are not shown\./, "the Overview says it too");
  for (const [name, said] of [["Skills", /4 library items are on this Server\. This device is Read only, so they are not shown\./], ["Agents", /1 agent is on this Server\. This device is Read only, so it is not shown\./], ["Prompts", /2 prompts are on this Server\. This device is Read only/]]) {
    p.el.querySelectorAll(".lb-tabs [role=tab]").find((b) => b.textContent.startsWith(name)).click(); await settle(); assert.match(p.el.textContent, said); assert.doesNotMatch(p.el.textContent, /not installed|No agents/);
  }
});

test("a skill in a login folder is an account's, without the folder's name", async () => {
  const { skillSource } = await load("lib/libraryView.js");
  assert.equal(skillSource({ sources: [{ kind: "user", root: "" }] }), "account"); assert.equal(skillSource({ sources: [{ kind: "user", root: "" }, { kind: "project", root: "web" }] }), "account · project");
});

test("Attach: the Memory row says why it lists nothing", async (t) => {
  answers(t); const { openAttachPicker } = await load("ui/attachPicker.js");
  const st = { attach: {}, projects: [], v2terms: [], gate: { features: [], mode: "server" } }, p = openAttachPicker({ ws: null, getState: () => st, session: { id: "t1", name: "A chat", cwd: "/w/x", term: true } }); await settle();
  const row = document.body.querySelectorAll(".att-type").find((b) => /^Memory/.test(b.textContent)); assert.match(row.textContent, /This device is Read only, so the memory folders are not shown\.$/); row.click(); assert.equal(document.body.textContent.split("so the memory folders are not shown").length, 2, "said once, also after a press on it"); p.close();
});

test("Library, a credential: its name and manager; not that loading is off, which is not known here, and no Edit or Delete", async (t) => {
  const { createLibrary } = await load("ui/library.js"), entry = { name: "deploy", manager: "env" };
  const card = async (reply) => {
    answers(t, { "/api/v2/credentials": reply, "/api/v2/credentials/status": { ok: true, status: {} } }); const st = { route: { dest: "library", id: encodeURIComponent("cred:deploy") }, mode: "server", features: [], gate: { features: [], mode: "server", linked: false, switchOn: false }, sidebar: {}, attach: {}, projects: [], v2terms: [] };
    const p = createLibrary({ getState: () => st, setState() {}, refreshAttach() {}, setLayout() {} }); p.update(st); await settle(); return p.el.querySelector(".lb-cred");
  };
  const mine = await card({ ...R, entries: [entry], managers: [] }); assert.match(mine.textContent, /Environment variable/); assert.match(mine.textContent, /This device is Read only, so the reference and the settings are not shown\.$/); assert.doesNotMatch(mine.textContent, /Load into|Off/); assert.deepEqual(buttons(mine), []);
  for (const more of [{}, { device: true, access: "full" }]) { const whole = await card({ ok: true, ...more, entries: [{ ...entry, ref: "A", load: true }], managers: [] }); assert.match(whole.textContent, /Load into the chat's environmentOn/); assert.deepEqual(buttons(whole), ["Edit", "Delete"]); }
});

test("a whole answer is never taken for a reduced one", async () => {
  const { isReduced } = await load("lib/readOnlyView.js");
  for (const r of [null, undefined, {}, { ok: true }, { ok: true, device: true }, { ok: true, access: "read" }]) assert.equal(isReduced(r), false); assert.equal(isReduced(R), true);
});
