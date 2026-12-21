// The Library page's shaping (lib/libraryView.js): the Overview's capping ("See all N", only items in use), the in use / Not attached split, the Skills
// tab's families inferred from names and sources, the single chats line, the chat picker's filtering, the detail's switches and the live count.
// Neutral fixture data only.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..");
const lib = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const PROJECTS = [{ name: "web-shop", path: "/w/web-shop" }, { name: "docs-site", path: "/w/docs-site" }, { name: "api", path: "/w/api" }];
const chats = (n, project, from = 1) => Array.from({ length: n }, (_, i) => ({ id: "t" + (from + i), name: project + " chat " + i, cwd: "/w/" + project, alive: i === 0, running: i === 0 }));
const SESSIONS = [...chats(130, "web-shop", 1), ...chats(110, "docs-site", 200), ...chats(105, "api", 400)];
const skill = (id, extra = {}) => ({ id, name: id, description: "About " + id, sources: [{ kind: "user", root: ".claude" }], ...extra });

test("Overview: per kind only the items in use, at most 3, then See all N (M not attached); an empty kind is its heading alone; a search keeps only kinds that match", async () => {
  const V = await lib("lib/libraryView.js");
  const attach = { everywhere: [{ type: "skill", id: "a1", mode: "on" }, { type: "skill", id: "a2", mode: "on" }], "project:api": [{ type: "skill", id: "a3", mode: "on" }, { type: "skill", id: "a4", mode: "on" }] };
  const skills = ["a1", "a2", "a3", "a4", ...Array.from({ length: 45 }, (_, i) => "aws-" + i)].map((id) => skill(id));
  const s = V.librarySections({ skills, attach, library: { items: [{ type: "agent", id: "x.md", name: "explore", sources: ["work"] }] } });
  const g = V.overviewGroups(s);
  assert.deepEqual(g.map((x) => [x.key, x.n, x.rows.length]), [["skills", 49, 3], ["mcp", 0, 0], ["credentials", 0, 0], ["agents", 1, 0], ["prompts", 0, 0]]);
  assert.deepEqual(g[0].rows.map((r) => r.id), ["a1", "a2", "a3"]);
  assert.equal(g[0].more.text, "See all 49 skills (45 not attached)");
  assert.equal(g[3].more.text, "See all 1 agents", "an agent cannot be attached: no not-attached count");
  assert.equal(g[1].more, null, "an empty kind: no link");
  assert.deepEqual(V.overviewGroups(s, { q: "explore" }).map((x) => x.key), ["agents"]);
  assert.deepEqual(V.pageTabs(s).map((t) => [t.label, t.n]), [["Overview", 50], ["Skills", 49], ["MCP servers", 0], ["Credentials", 0], ["Agents", 1], ["Prompts", 0]]);
});

test("in use / Not attached: Everywhere, a project or a single chat is in use; an exclusion, a library copy or an MCP server that cannot start is not", async () => {
  const V = await lib("lib/libraryView.js");
  const rows = [{ key: "a", scope: [{ kind: "every" }] }, { key: "b", scope: [{ kind: "proj", name: "api" }] }, { key: "c", scope: [{ kind: "chats", n: 2 }] }, { key: "d", scope: [{ kind: "none" }] }, { key: "e", scope: [{ kind: "lib", text: "x" }] }, { key: "f", scope: [{ kind: "warn", text: "Missing X" }] }];
  const { used, rest } = V.splitAttached(rows);
  assert.deepEqual(used.map((r) => r.key), ["a", "b", "c"]); assert.deepEqual(rest.map((r) => r.key), ["d", "e", "f"]);
});

test("families: a project's own skills (held by it, or named after it), a word that starts 3+ names (a vendor's other name counts), then Other; one family alone gives no chips", async () => {
  const V = await lib("lib/libraryView.js");
  const rows = [
    ...["aws-cdk", "aws-iam", "aws-auth", "amazon-bedrock", "signing-in-to-aws"].map((id) => skill(id)),
    skill("api-contract-check"), skill("release-notes", { sources: [{ kind: "project", root: "docs-site" }] }),
    skill("tdd"), skill("grill-me"), skill("grilling"),
  ].map((s) => ({ key: "skill:" + s.id, name: s.name, sources: s.sources }));
  const f = V.skillFamilies(rows, PROJECTS);
  assert.deepEqual(f.chips.map((c) => [c.label, c.n]), [["AWS", 5], ["api", 1], ["docs-site", 1], ["Other", 3]]);
  assert.equal(f.of.get("skill:signing-in-to-aws"), "t:aws", "the family word anywhere in the name");
  assert.equal(f.of.get("skill:api-contract-check"), "p:api", "named after a project");
  assert.equal(f.of.get("skill:release-notes"), "p:docs-site", "held by a project");
  assert.equal(f.of.get("skill:grill-me"), "other", "two names sharing a word are not a family");
  assert.deepEqual(V.skillFamilies(rows.slice(0, 3), PROJECTS).chips, [], "one family: no chips");
});

test("single chats: one line, names when one or two, a count beyond that, exclusions counted; never every chat", async () => {
  const V = await lib("lib/libraryView.js");
  const on = (ids, mode = "on") => Object.fromEntries(ids.map((id) => ["chat:" + id, [{ type: "skill", id: "x", mode }]]));
  assert.equal(V.singleChatsLine({}, "skill", "x", SESSIONS).text, "Not on in any single chat");
  assert.equal(V.singleChatsLine(on(["t3"]), "skill", "x", SESSIONS).text, "On in 1 single chat: “web-shop chat 2”");
  assert.equal(V.singleChatsLine(on(["t3", "t201"]), "skill", "x", SESSIONS).text, "On in 2 single chats: “web-shop chat 2”, “docs-site chat 1”");
  assert.equal(V.singleChatsLine({ ...on(["t3", "t4", "t5"]), ...on(["t9"], "off") }, "skill", "x", SESSIONS).text, "On in 3 single chats · off in 1");
  assert.equal(V.singleChatsLine(on(["gone.jsonl"]), "skill", "x", SESSIONS).text, "On in 1 single chat: “a chat not listed here”");
});

test("the chat picker: only chats with their own setting until a search; a search matches name or project, capped; each row knows how it has the item", async () => {
  const V = await lib("lib/libraryView.js"), G = await lib("lib/group.js");
  const data = { "project:api": [{ type: "skill", id: "x", mode: "on" }], "chat:t5": [{ type: "skill", id: "x", mode: "on" }], "chat:t401": [{ type: "skill", id: "x", mode: "off" }] };
  const base = { data, type: "skill", id: "x", sessions: SESSIONS, projects: PROJECTS, projectOf: G.projectOf };
  const none = V.pickerRows(base);
  assert.deepEqual(none.rows.map((r) => [r.name, r.project, r.state, r.own]), [["web-shop chat 4", "web-shop", "ticked", "on"], ["api chat 1", "api", "excluded", "off"]]);
  const found = V.pickerRows({ ...base, q: "api chat 1" });
  assert.equal(found.rows[0].name, "api chat 1");
  assert.ok(found.rows.every((r) => r.project === "api" && r.name.includes("1")), "every word must match");
  assert.equal(V.pickerRows({ ...base, q: "api chat 2" }).rows[0].state, "inherited", "a chat in api has it through its project");
  const byProject = V.pickerRows({ ...base, q: "docs-site", max: 60 });
  assert.equal(byProject.rows.length, 60); assert.equal(byProject.more, 50, "the rest are counted, not drawn");
});

test("the detail's switches: Everywhere, each project with its chat count; dimmed while Everywhere is on; a project's own off shows", async () => {
  const V = await lib("lib/libraryView.js"), G = await lib("lib/group.js");
  const base = { type: "skill", id: "x", sessions: SESSIONS, projects: PROJECTS, groupSessions: G.groupSessions };
  const off = V.scopeSwitches({ ...base, data: { "chat:t2": [{ type: "skill", id: "x", mode: "on" }] } });
  assert.deepEqual(off.map((r) => [r.name, r.sub, r.on, r.dim]), [["Everywhere", "Every project and chat", false, false], ["web-shop", "130 chats · 1 on for themselves", false, false], ["docs-site", "110 chats", false, false], ["api", "105 chats", false, false]]);
  const every = V.scopeSwitches({ ...base, data: { everywhere: [{ type: "skill", id: "x", mode: "on" }], "project:api": [{ type: "skill", id: "x", mode: "off" }] } });
  assert.deepEqual(every.map((r) => [r.name, r.state, r.on, r.dim]), [["Everywhere", "ticked", true, false], ["web-shop", "inherited", true, true], ["docs-site", "inherited", true, true], ["api", "excluded", false, false]]);
  assert.equal(every[3].sub, "105 chats · off here");
  assert.equal(V.liveCount({ everywhere: [{ type: "skill", id: "x", mode: "on" }], "project:api": [{ type: "skill", id: "x", mode: "off" }] }, "skill", "x", SESSIONS, PROJECTS, G.projectOf), 2, "the live chats that have it, closest level wins");
});
