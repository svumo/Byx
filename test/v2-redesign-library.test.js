// R15 (spec 6.7, concept #library): the rewritten Library. The pure shaping (lib/libraryView.js: sections, tab counts, where each applies, Live now;
// lib/ticks.js: scope tags, the tick tree's keys, which chats a change reaches) and the page itself in the mini DOM (test/helpers/mini-dom.js): tab counts,
// scope rendering, the tick tree keyboard (Space ticks, arrows move, Save sends), the empty Library's words, the Add sheet, and a kind a build adds, gated.
// Neutral fixture data only.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const lib = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);

const SKILLS = [
  { id: "grilling", name: "grilling", description: "Interviews you about a plan.", sources: [{ kind: "user", root: ".claude" }, { kind: "user", root: ".claude-work" }] },
  { id: "ui-check", name: "ui-check", description: "Checks a UI change at the project's widths.", sources: [{ kind: "user", root: ".claude-work" }] },
  { id: "release-notes", name: "release-notes", description: "Writes the release notes.", sources: [{ kind: "project", root: "docs-site" }] },
];
const MCP = [{ name: "files", transport: "command", hint: "node files.js", valid: true, needsEnv: [], missingEnv: [] }, { name: "tickets", transport: "http", hint: "https://example.test/mcp", valid: true, needsEnv: ["TICKETS_TOKEN"], missingEnv: ["TICKETS_TOKEN"] }];
const LIBRARY = { ok: true, exists: true, counts: { agent: 1, command: 1 }, items: [
  { type: "agent", id: "explore.md", name: "explore", description: "Read-only search.", sources: ["work"] },
  { type: "command", id: "review.md", name: "review", description: "Review the diff.", sources: ["work"] },
] };
const PROMPTS = [{ id: "p1", title: "Summarise", body: "Summarise this chat in three lines." }];
const ATTACH = { everywhere: [{ type: "skill", id: "grilling", mode: "on" }], "project:web-shop": [{ type: "skill", id: "ui-check", mode: "on" }], "project:docs-site": [{ type: "skill", id: "ui-check", mode: "on" }], "chat:t2": [{ type: "skill", id: "release-notes", mode: "on" }] };
const PROJECTS = [{ name: "web-shop", path: "/w/web-shop" }, { name: "docs-site", path: "/w/docs-site" }];
const TERMS = [{ id: "t1", title: "Checkout copy", cwd: "/w/web-shop", status: "running", pid: 11 }, { id: "t2", title: "Fix links", cwd: "/w/docs-site", status: "idle", pid: 12 }];

test("sections and tab counts come from the lists: All first, then Skills, MCP servers, Agents, Prompts and instructions with their counts", async () => {
  const V = await lib("lib/libraryView.js");
  const s = V.librarySections({ skills: SKILLS, mcp: MCP, library: LIBRARY, prompts: PROMPTS, attach: ATTACH });
  assert.deepEqual(s.map((x) => [x.key, x.title, x.rows.length]), [["skills", "Skills", 3], ["mcp", "MCP servers", 2], ["credentials", "Credentials", 0], ["agents", "Agents", 1], ["prompts", "Prompts and instructions", 2]]);
  assert.deepEqual(V.libraryTabs(s).map((t) => t.label), ["All", "Skills · 3", "MCP servers · 2", "Credentials · 0", "Agents · 1", "Prompts and instructions · 2"]);
  const arch = V.librarySections({ skills: SKILLS, archived: ["ui-check"] });
  assert.equal(arch[0].rows.length, 2, "an archived skill leaves the list"); assert.equal(arch[0].archivedCount, 1);
  assert.deepEqual(V.librarySections({ skills: SKILLS, archived: ["ui-check"], showArchived: true })[0].rows.map((r) => r.id), ["ui-check"]);
  assert.deepEqual(V.librarySections({ skills: SKILLS, library: { items: [{ type: "skill", id: "grilling" }, { type: "skill", id: "extra", sources: ["work"] }, { type: "plugin", id: "a::p", name: "p", sources: ["work"] }] } })[0].rows.map((r) => r.id), ["grilling", "ui-check", "release-notes", "extra", "a::p"], "library skills not found here and plugins join Skills, once");
  assert.deepEqual(V.filterRows(s[0].rows, "ui widths").map((r) => r.id), ["ui-check"]);
});

test("where each applies: Everywhere, project tags, single chats, Not attached; sources as account names", async () => {
  const T = await lib("lib/ticks.js"), V = await lib("lib/libraryView.js");
  assert.deepEqual(T.scopeTags(ATTACH, "skill", "grilling"), [{ kind: "every" }]);
  assert.deepEqual(T.scopeTags(ATTACH, "skill", "ui-check"), [{ kind: "proj", name: "docs-site" }, { kind: "proj", name: "web-shop" }]);
  assert.deepEqual(T.scopeTags(ATTACH, "skill", "release-notes"), [{ kind: "chats", n: 1 }]);
  assert.deepEqual(T.scopeTags(ATTACH, "skill", "nope"), [{ kind: "none" }]);
  assert.deepEqual(T.scopeTags({ everywhere: [{ type: "skill", id: "x", mode: "off" }] }, "skill", "x"), [{ kind: "none" }], "an exclusion is not a place it applies");
  assert.equal(V.rootLabel(".claude"), "default"); assert.equal(V.rootLabel(".claude-work"), "work");
  assert.deepEqual(SKILLS.map(V.skillSource), ["2 accounts", "work", "project"]);
  const s = V.librarySections({ mcp: MCP, prompts: PROMPTS, library: LIBRARY });
  assert.deepEqual(s[1].rows.map((r) => r.scope[0]), [{ kind: "every" }, { kind: "warn", text: "Missing TICKETS_TOKEN" }], "an MCP server that cannot start says why");
  assert.deepEqual(s.find((x) => x.key === "prompts").rows.map((r) => [r.name, r.source, r.scope[0].kind]), [["Summarise", "yours", "every"], ["review", "work", "lib"]]);
});

test("the tick tree's keys and which chats a change reaches; Live now says what each has and what waits", async () => {
  const T = await lib("lib/ticks.js"), V = await lib("lib/libraryView.js"), G = await lib("lib/group.js"), D = await lib("lib/termData.js");
  assert.equal(T.treeMove("ArrowDown", 0, 3), 1); assert.equal(T.treeMove("ArrowDown", 2, 3), 2); assert.equal(T.treeMove("ArrowUp", 0, 3), 0);
  assert.equal(T.treeMove("Home", 2, 3), 0); assert.equal(T.treeMove("End", 0, 3), 2); assert.equal(T.treeMove("x", 1, 3), -1); assert.equal(T.treeMove("ArrowDown", 0, 0), -1);
  const sessions = D.termRows(TERMS);
  const after = T.withMode(ATTACH, "project:web-shop", "skill", "ui-check", null);
  assert.deepEqual(T.changedChats(ATTACH, after, "skill", "ui-check", sessions, PROJECTS, G.projectOf), ["t1"]);
  const rows = V.liveNow({ data: ATTACH, sessions, projects: PROJECTS, projectOf: G.projectOf, waiting: new Map([["t1", 1], ["t2", 2]]) });
  assert.deepEqual(rows.map((r) => [r.id, r.project, V.liveText(r)]), [["t1", "web-shop", "grilling, ui-check · 1 change waits for its next pause"], ["t2", "docs-site", "grilling, release-notes, ui-check"]], "only a working chat has something waiting");
});

// ---- the page in the mini DOM
dom.install();
function browserBits(over = {}) {
  const store = {}, posts = [];
  const prev = { localStorage: globalThis.localStorage, fetch: globalThis.fetch, location: globalThis.location };
  const answers = { "/api/v2/skills": { ok: true, skills: SKILLS }, "/api/v2/mcp": { ok: true, file: "/home/u/mcp.json", servers: MCP }, "/api/library": LIBRARY, "/api/v2/prompts": { ok: true, prompts: PROMPTS }, ...over };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.fetch = async (url, o) => {
    const u = String(url).replace(/^https?:\/\/[^/]+/, ""), p = u.split("?")[0];
    if (o && o.method === "POST") posts.push({ url: p, body: JSON.parse(o.body || "{}") });
    const j = p in answers ? answers[p] : p === "/api/library/item" ? { ok: true, text: "---\nname: x\n---\nThe text." } : { ok: true };
    return { ok: true, status: 200, json: async () => j, headers: { get: () => "" } };
  };
  globalThis.location = { hash: "#/library", href: "http://localhost/v2/#/library", origin: "http://localhost", pathname: "/v2/" };
  return { store, posts, restore() { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } } };
}
const settle = () => new Promise((r) => setTimeout(r, 30));
const click = (n) => n.dispatchEvent(dom.makeEvent("click"));
const key = (n, k) => { const e = dom.makeEvent("keydown"); e.key = k; n.dispatchEvent(e); return e; };
const state = (o = {}) => ({ route: { dest: "library" }, mode: "server", features: [], gate: { features: [], mode: "server", linked: false, switchOn: false }, sidebar: {}, attach: ATTACH, projects: PROJECTS, v2terms: TERMS, ...o });
async function page(st, over) {
  const bits = browserBits(over);
  const { createLibrary } = await lib("ui/library.js");
  const G = await lib("lib/group.js");
  let cur = st;
  const lib_ = createLibrary({ getState: () => cur, setState: (p) => { cur = { ...cur, ...p }; lib_.update(cur); }, refreshAttach() {}, setLayout() {} });
  lib_.update(cur); await settle();
  // the app's hashchange: an item's address (#/library/<key>) reaches the page as its route
  const sync = () => { const r = G.parseRoute(globalThis.location.hash); if (r.dest === "library" && (r.id || null) !== ((cur.route && cur.route.id) || null)) { cur = { ...cur, route: r }; lib_.update(cur); } };
  return { lib: lib_, bits, sync, get st() { return cur; } };
}

const tabBtn = (el, label) => el.querySelectorAll(".lb-tabs [role=tab]").find((b) => b.firstChild && String(b.firstChild.textContent) === label);
const tabsOf = (el) => el.querySelectorAll(".lb-tabs [role=tab]").map((b) => [b.firstChild.textContent, b.querySelector(".tab-n").textContent]);
const rowOf = (el, name) => el.querySelectorAll(".lb-row").find((r) => r.querySelector(".lb-name").textContent === name);
const pick = (p, name) => { click(rowOf(p.lib.el, name)); p.sync(); };
const btn = (root, text) => root.querySelectorAll("button").find((b) => b.textContent === text);

test("the page: header with search and Add, tabs with counts, the Overview shows only what is in use with where it applies and how many live chats have it", async () => {
  const p = await page(state());
  try {
    const el = p.lib.el;
    assert.match(el.querySelector(".hd h2").textContent, /^Library$/); assert.match(el.querySelector(".hd .sub").textContent, /where each one applies/);
    assert.ok(el.querySelector(".hd .acts .lb-q"), "the search box sits in the header on a wide screen");
    assert.ok(el.querySelector(".hd .acts .lb-add"), "+ Add");
    assert.deepEqual(tabsOf(el), [["Overview", "8"], ["Skills", "3"], ["MCP servers", "2"], ["Credentials", "0"], ["Agents", "1"], ["Prompts", "2"]]);
    assert.deepEqual(el.querySelectorAll(".lb-ghead .lb-gt").map((n) => n.textContent), ["Skills", "MCP servers", "Credentials", "Agents", "Prompts"]);
    assert.equal(rowOf(el, "grilling").querySelector(".lb-tags").textContent, "Everywhere");
    assert.deepEqual(rowOf(el, "ui-check").querySelectorAll(".lb-tags .ptag .tag-l").map((n) => n.textContent), ["docs-site", "web-shop"]);
    assert.equal(rowOf(el, "release-notes").querySelector(".lb-tags").textContent, "1 chat");
    assert.equal(rowOf(el, "grilling").querySelector(".lb-live").textContent, "2 live", "both live chats have it");
    assert.equal(rowOf(el, "release-notes").querySelector(".lb-live").textContent, "1 live");
    assert.ok(!rowOf(el, "tickets"), "an MCP server that cannot start is not in use: not on the Overview");
    assert.deepEqual(el.querySelectorAll(".lb-more").map((b) => b.textContent), ["See all 2 MCP servers", "See all 1 agents", "See all 2 prompts"]);
    assert.ok(!el.textContent.includes("3 accounts") && !el.querySelector(".lsrc"), "the source is in the detail, not on the rows");
    click(el.querySelectorAll(".lb-more")[0]);
    assert.equal(p.bits.store["byx.v2.lib.tab"], "mcp", "See all switches to that tab");
    assert.ok(rowOf(el, "tickets"), "the kind's tab lists it");
    assert.match(el.querySelector(".lb-detail .tk-dtitle").textContent, /^files$/, "beside the list: the first item in use of the tab");
    const r = await gate.render(() => p.lib.el, gate.CTX.publicServer);
    await gate.assertNoTrace(r, "Library, public");
  } finally { p.bits.restore(); }
});

test("the detail: kind and source, live line, Where it applies as switches; nothing is sent until Save; Undo drops it", async () => {
  const p = await page(state());
  try {
    const el = p.lib.el;
    pick(p, "ui-check");
    assert.equal(p.st.route.id, encodeURIComponent("skill:ui-check"), "the item has its own address");
    const d = () => el.querySelector(".lb-detail");
    assert.equal(d().querySelector(".tk-spill").textContent, "Skill"); assert.equal(d().querySelector(".tk-dkind").textContent, "From work");
    assert.match(d().querySelector(".lb-liveline").textContent, /^Live now in 2 chats/);
    const sw = () => d().querySelectorAll(".lb-swrow").map((b) => [b.querySelector(".lb-swn").textContent, b.querySelector(".lb-sws").textContent, b.getAttribute("aria-checked")]);
    assert.deepEqual(sw(), [["Everywhere", "Every project and chat", "false"], ["web-shop", "1 chat", "true"], ["docs-site", "1 chat", "true"]]);
    click(d().querySelectorAll(".lb-swrow")[1]);
    assert.equal(d().querySelectorAll(".lb-swrow")[1].getAttribute("aria-checked"), "false");
    assert.equal(p.bits.posts.length, 0, "nothing is sent before Save");
    click(btn(d(), "Undo"));
    assert.equal(d().querySelectorAll(".lb-swrow")[1].getAttribute("aria-checked"), "true", "Undo puts it back");
    click(d().querySelectorAll(".lb-swrow")[1]);
    click(btn(d(), "Save")); await settle();
    assert.deepEqual(p.bits.posts.map((x) => x.body), [{ scope: "project:web-shop", type: "skill", id: "ui-check", mode: null }]);
    assert.match(d().textContent, /Saved\. Running chats pick it up at their next pause\./);
    assert.match(d().querySelector(".lb-liveline").textContent, /1 change waits for a chat's next pause/, "the running chat in web-shop gets it at its next pause");
    // Everywhere on: the projects are dimmed (they have it through Everywhere); a tap there turns it off for that project (the closest level wins)
    pick(p, "grilling");
    const rows = d().querySelectorAll(".lb-swrow");
    assert.equal(rows[0].getAttribute("aria-checked"), "true");
    assert.ok(rows.slice(1).every((r) => r.classList.contains("dim") && r.getAttribute("aria-checked") === "true"));
    click(rows[1]); click(btn(d(), "Save")); await settle();
    assert.deepEqual(p.bits.posts.at(-1).body, { scope: "project:web-shop", type: "skill", id: "grilling", mode: "off" });
    assert.match(d().querySelectorAll(".lb-swrow")[1].textContent, /off here/);
  } finally { p.bits.restore(); }
});

test("single chats: one line, never a list of every chat; Pick chats lists only the ticked ones, a search finds the rest, a tick joins the same Save", async () => {
  const many = [...TERMS, ...Array.from({ length: 120 }, (_, i) => ({ id: "t" + (100 + i), title: "Shop chat " + i, cwd: "/w/web-shop", status: "stopped", pid: null }))];
  const p = await page(state({ v2terms: many }));
  try {
    const el = p.lib.el, d = () => el.querySelector(".lb-detail");
    pick(p, "release-notes");
    assert.equal(d().querySelector(".lb-chatst").textContent, "On in 1 single chat: “Fix links”");
    assert.ok(!/Shop chat/.test(d().textContent), "the detail never lists a project's chats");
    assert.match(d().querySelectorAll(".lb-swrow")[1].textContent, /121 chats/, "a project says how many chats it has");
    click(btn(d(), "Pick chats"));
    const sh = document.body.querySelector(".lb-picker");
    assert.ok(sh, "a sheet");
    const names = () => sh.querySelectorAll(".lb-prow .lb-pname").map((n) => n.textContent);
    assert.deepEqual(names(), ["Fix links"], "only the chat with its own setting");
    const q = sh.querySelector("input[name=chat-q]");
    q.value = "shop chat 11"; q.dispatchEvent(dom.makeEvent("input"));
    assert.deepEqual(names(), ["Shop chat 11", ...Array.from({ length: 10 }, (_, i) => "Shop chat " + (110 + i))]);
    click(sh.querySelectorAll(".lb-prow")[0]);
    assert.equal(sh.querySelectorAll(".lb-prow")[0].getAttribute("aria-checked"), "true");
    q.value = ""; q.dispatchEvent(dom.makeEvent("input"));
    assert.deepEqual(names().sort(), ["Fix links", "Shop chat 11"], "the new tick is listed with the old one");
    click(btn(sh, "Done"));
    assert.match(d().querySelector(".lb-chatst").textContent, /^On in 2 single chats: (“Fix links”, “Shop chat 11”|“Shop chat 11”, “Fix links”)$/);
    assert.equal(p.bits.posts.length, 0);
    click(btn(d(), "Save")); await settle();
    assert.deepEqual(p.bits.posts.map((x) => x.body), [{ scope: "chat:t111", type: "skill", id: "release-notes", mode: "on" }]);
  } finally { p.bits.restore(); }
});

test("a kind's tab: in use first, the rest in one folded Not attached group (fold remembered); Skills has family chips that filter it", async () => {
  const fam = ["aws-cdk", "aws-iam", "aws-lambda", "amazon-bedrock", "launch-with-aws", "web-shop-deploy", "tdd", "prototype"].map((id) => ({ id, name: id, description: "About " + id + ".", sources: [{ kind: "user", root: ".claude" }] }));
  const p = await page(state(), { "/api/v2/skills": { ok: true, skills: [...SKILLS, ...fam] } });
  try {
    const el = p.lib.el;
    click(tabBtn(el, "Skills"));
    const names = () => el.querySelectorAll(".lb-row .lb-name").map((n) => n.textContent);
    assert.deepEqual(names(), ["grilling", "ui-check", "release-notes"], "the rest is folded away at first");
    const off = el.querySelectorAll(".lb-ghead").find((b) => /Not attached/.test(b.textContent));
    assert.equal(off.querySelector(".tk-gn").textContent, "8"); assert.equal(off.getAttribute("aria-expanded"), "false");
    click(off);
    assert.equal(JSON.parse(p.bits.store["byx.v2.lib.folds"])["off:skills"], false, "the fold is remembered");
    assert.equal(names().length, 11);
    const chips = el.querySelectorAll(".lb-chips .wf-chip").map((c) => [c.firstChild.textContent, c.querySelector(".wf-chip-n").textContent]);
    assert.deepEqual(chips, [["All", "8"], ["AWS", "5"], ["web-shop", "1"], ["Other", "2"]], "families: a word starting 3+ names (amazon counts as aws), a project's own skills, Other last");
    click(el.querySelectorAll(".lb-chips .wf-chip").find((c) => c.firstChild.textContent === "AWS"));
    assert.deepEqual(names(), ["grilling", "ui-check", "release-notes", "aws-cdk", "aws-iam", "aws-lambda", "amazon-bedrock", "launch-with-aws"], "the chip filters the Not attached group only");
  } finally { p.bits.restore(); }
});

test("an item's own view: your prompt has Edit and a two-step Delete, a command has Copy to my prompts and Open; a skill has Open SKILL.md and Archive (tap again); Add opens the sheet", async () => {
  let layout = null;
  const p = await page(state());
  try {
    const el = p.lib.el, d = () => el.querySelector(".lb-detail");
    click(tabBtn(el, "Prompts"));
    pick(p, "Summarise");
    assert.equal(d().querySelector(".tk-spill").textContent, "Your prompt"); assert.match(d().querySelector(".editor").textContent, /three lines/);
    assert.deepEqual(d().querySelectorAll(".tk-dacts button").map((b) => b.textContent), ["Edit", "Delete"]);
    pick(p, "review"); await settle();
    assert.ok(btn(d(), "Copy to my prompts"));
    click(btn(d(), "Open")); await settle();
    assert.match(d().querySelector(".editor").textContent, /The text/);
    click(tabBtn(el, "Skills")); p.sync(); pick(p, "grilling");
    assert.ok(btn(d(), "Open SKILL.md")); assert.match(d().textContent, /~\/\.claude\/skills\/grilling/);
    const arch = btn(d(), "Archive"); click(arch);
    assert.ok(btn(d(), "Tap again to archive"), "Archive asks for a second tap");
    click(el.querySelector(".hd .acts .lb-add"));
    const sh = document.body.querySelector(".sheet");
    assert.ok(sh, "Add opens a sheet"); assert.match(sh.textContent, /Add to the Library/);
    assert.deepEqual(sh.querySelectorAll(".seg button").map((b) => b.textContent), ["Skill", "MCP server", "Credential", "Agent", "Prompt"]);
    assert.match(sh.textContent, /\.claude\/skills/, "from Skills it opens on Skill: where the folder goes");
    click(sh.querySelectorAll(".seg button").find((b) => b.textContent === "Prompt"));
    assert.ok(sh.querySelector('input[name="title"]'), "Prompt: the name and text form");
    sh.querySelector(".sheet-x").dispatchEvent(dom.makeEvent("click"));
    void layout;
  } finally { p.bits.restore(); }
});

test("the empty Library: each kind is its one-line heading on the Overview; its tab says so in today's words", async () => {
  const p = await page(state({ attach: {} }), { "/api/v2/skills": { ok: true, skills: [] }, "/api/v2/mcp": { ok: true, file: "/home/u/mcp.json", servers: [] }, "/api/library": { ok: true, exists: false, items: [], counts: {} }, "/api/v2/prompts": { ok: true, prompts: [] } });
  try {
    const el = p.lib.el;
    assert.deepEqual(tabsOf(el), [["Overview", "0"], ["Skills", "0"], ["MCP servers", "0"], ["Credentials", "0"], ["Agents", "0"], ["Prompts", "0"]]);
    assert.equal(el.querySelectorAll(".lb-row").length, 0); assert.equal(el.querySelectorAll(".lb-more").length, 0);
    click(tabBtn(el, "Skills")); assert.match(el.textContent, /No skills found on this machine\./);
    click(tabBtn(el, "Prompts")); assert.match(el.textContent, /The prompt library is empty or not installed\./);
    click(tabBtn(el, "MCP servers")); assert.match(el.textContent, /No MCP servers are listed\. The list is read from \/home\/u\/mcp\.json\./);
  } finally { p.bits.restore(); }
});

test("the tab of a kind a build adds shows only when featureOn allows it", async () => {
  (await lib("lib/ticks.js")).addKind({ type: "widget", gate: "workflows", section: "widgets", label: "Widgets" });
  const attach = { ...ATTACH, "project:web-shop": [...ATTACH["project:web-shop"], { type: "widget", id: "widget-a", mode: "on" }] };
  for (const [name, ctx] of Object.entries(gate.CTX)) {
    const { featureOn } = await gate.features();
    const p = await page(state({ attach, features: ctx.features, mode: ctx.mode, gate: ctx }));
    try {
      const tabs = tabsOf(p.lib.el);
      const on = featureOn("workflows", ctx);
      assert.equal(tabs.some(([l, n]) => l === "Widgets" && n === "1"), on, name + ": tab " + (on ? "shown" : "hidden"));
      if (!on) assert.doesNotMatch(p.lib.el.textContent, /Widgets|widget-a/, name + ": nothing of the added kind");
      const r = await gate.render(() => p.lib.el, ctx);
      await gate.assertNoTrace(r, "Library " + name, ctx);
    } finally { p.bits.restore(); }
  }
});

test("Credentials: the tab, an entry's detail (reference, read command, status, the transcript caveat), switches like a skill, Add on its tab opens the credential sheet; a Linked Server's list is a read-only group", async () => {
  const CREDS = { ok: true, entries: [{ name: "gh", manager: "1password", ref: "op://Dev/GitHub/token", envVar: "GH_TOKEN", load: true, read: "op read op://Dev/GitHub/token" }], managers: [] };
  const p = await page(state({ attach: { ...ATTACH, "project:web-shop": [...(ATTACH["project:web-shop"] || []), { type: "credential", id: "gh", mode: "on" }] } }),
    { "/api/v2/credentials": CREDS, "/api/v2/credentials/status": { ok: true, status: { "1password": { state: "signed_in", text: "Signed in" }, doppler: { state: "missing", text: "Not installed" } } } });
  try {
    const el = p.lib.el;
    click(tabBtn(el, "Credentials")); await settle();
    const row = rowOf(el, "gh");
    assert.ok(row, "the entry is a row"); assert.match(row.textContent, /1Password · op:\/\/Dev\/GitHub\/token · loaded as GH_TOKEN/);
    pick(p, "gh"); await settle();
    const side = el.querySelector(".lb-detail").textContent;
    assert.match(side, /Where it applies/); assert.ok(el.querySelectorAll(".lb-detail .lb-swrow").some((b) => /web-shop/.test(b.textContent) && b.getAttribute("aria-checked") === "true"), "switched on like a skill");
    assert.match(side, /op read op:\/\/Dev\/GitHub\/token/); assert.match(side, /Signed in/); assert.match(side, /transcript file on this machine's disk may still hold a value/);
    assert.match(side, /Password managers on this machine/); assert.match(side, /OP_SERVICE_ACCOUNT_TOKEN/);
    click(el.querySelector(".hd .acts .lb-add"));
    const sh = document.body.querySelector(".sheet");
    assert.match(sh.textContent, /Add a credential/);
    assert.deepEqual(sh.querySelectorAll("input").map((i) => i.getAttribute("name")), ["cred-name", "cred-ref", "cred-note", "cred-env", "cred-load"], "no field for a value");
    assert.ok(!sh.querySelector('input[name="cred-load"]').checked, "loading is off by default");
    sh.querySelector(".sheet-x").dispatchEvent(dom.makeEvent("click"));
  } finally { p.bits.restore(); }
  const V = await lib("lib/libraryView.js"), CV = await lib("lib/credentialsView.js");
  const rows = CV.remoteRows({ id: "m1", name: "box" }, { ok: true, access: "read", entries: [{ name: "gh", manager: "1password" }, { name: "Bad Name" }] });
  assert.deepEqual(rows.map((r) => [r.name, r.attachable, r.access, r.source]), [["gh", false, "read", "box"]]);
  const s = V.librarySections({ skills: [], credentials: [], remoteCredentials: [{ id: "m1", name: "box", rows }] });
  const grp = s.find((x) => x.key === "credentials@m1");
  assert.equal(grp.title, "Credentials on box"); assert.equal(grp.group, "credentials");
  assert.ok(!V.pageTabs(s).some((t) => t.value === "credentials@m1"), "no tab of its own: it shows under Credentials");
  assert.equal(V.pageTabs(s).find((t) => t.value === "credentials").n, 1, "and counts there");
  assert.equal(V.inTab(grp, "credentials"), true);
});

test("typing in the Library search keeps the focus and the caret in the box (the header is not drawn again for each key)", async () => {
  const p = await page(state());
  try {
    const q = p.lib.el.querySelector("input.lb-q");
    q.focus(); assert.equal(document.activeElement, q);
    for (const v of ["u", "ui", "ui-"]) {
      q.value = v; q.dispatchEvent(dom.makeEvent("input"));
      assert.equal(document.activeElement, q, "after typing " + JSON.stringify(v) + " the search box still has the focus");
      assert.equal(p.lib.el.querySelector("input.lb-q"), q, "and it is the same box");
    }
    assert.ok(p.lib.el.contains(q), "the box is still on the page");
  } finally { p.bits.restore(); }
});
