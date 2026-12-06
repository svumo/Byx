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
  let cur = st;
  const lib_ = createLibrary({ getState: () => cur, setState: (p) => { cur = { ...cur, ...p }; lib_.update(cur); }, refreshAttach() {}, setLayout() {} });
  lib_.update(cur); await settle();
  return { lib: lib_, bits, get st() { return cur; } };
}

test("the page: header with Add, the tabs with counts, each section's rows with name, where it applies and the source", async () => {
  const p = await page(state());
  try {
    const el = p.lib.el;
    assert.match(el.querySelector(".hd h2").textContent, /^Library$/); assert.match(el.querySelector(".hd .sub").textContent, /closest level wins/);
    assert.ok(el.querySelectorAll(".hd .acts button").some((b) => b.textContent === "Add"));
    assert.deepEqual(el.querySelectorAll(".lib-tabs [role=tab]").map((b) => b.textContent), ["All", "Skills · 3", "MCP servers · 2", "Credentials · 0", "Agents · 1", "Prompts and instructions · 2"]);
    assert.deepEqual(el.querySelectorAll(".lsh h3").map((n) => n.textContent), ["Skills", "MCP servers", "Credentials", "Agents", "Prompts and instructions"]);
    const row = (name) => el.querySelectorAll(".lrow").find((r) => r.querySelector(".lmain b").textContent === name);
    assert.equal(row("grilling").querySelector(".lscope").textContent, "Everywhere");
    assert.deepEqual(row("ui-check").querySelectorAll(".lscope .ptag .tag-l").map((n) => n.textContent), ["docs-site", "web-shop"]);
    assert.equal(row("release-notes").querySelector(".lscope").textContent, "1 chat");
    assert.equal(row("ui-check").querySelector(".lsrc").textContent, "work");
    assert.equal(row("tickets").querySelector(".lscope .tag.pick").textContent, "Missing TICKETS_TOKEN");
    click(el.querySelectorAll(".lib-tabs [role=tab]").find((b) => /^MCP/.test(b.textContent)));
    assert.deepEqual(el.querySelectorAll(".lsh h3").map((n) => n.textContent), ["MCP servers"], "a tab shows its section only");
    assert.equal(p.bits.store["byx.v2.lib.tab"], "mcp");
    assert.match(el.querySelector(".lib-side .det-h b").textContent, /^files$/, "the right column follows the tab: the first MCP server");
    const r = await gate.render(() => p.lib.el, gate.CTX.publicServer);
    await gate.assertNoTrace(r, "Library, public");
  } finally { p.bits.restore(); }
});

test("the tick tree: Space ticks the focused row, arrows move, nothing is sent until Save; Live now lists each live chat", async () => {
  const p = await page(state());
  try {
    const el = p.lib.el;
    click(el.querySelectorAll(".lrow").find((r) => r.querySelector(".lmain b").textContent === "ui-check"));
    const card = el.querySelector(".lib-side .det");
    assert.match(card.querySelector("b").textContent, /^Where “ui-check” applies$/);
    let items = el.querySelectorAll(".ltree [role=treeitem]");
    assert.deepEqual(items.map((i) => i.getAttribute("tabindex")), items.map((_, i) => (i === 0 ? "0" : "-1")), "one row in the tab order");
    assert.match(items[0].textContent, /Everywhere/);
    key(items[0], "ArrowDown");
    items = el.querySelectorAll(".ltree [role=treeitem]");
    assert.equal(items[1].getAttribute("tabindex"), "0"); assert.equal(items[0].getAttribute("tabindex"), "-1");
    assert.match(items[1].textContent, /web-shop/); assert.equal(items[1].getAttribute("aria-checked"), "true");
    const e = key(items[1], " ");
    assert.ok(e.defaultPrevented !== false, "Space is taken by the tree");
    items = el.querySelectorAll(".ltree [role=treeitem]");
    assert.equal(items[1].getAttribute("aria-checked"), "false", "Space unticks web-shop");
    assert.equal(p.bits.posts.length, 0, "nothing is sent before Save");
    const save = el.querySelectorAll(".lib-side button").find((b) => b.textContent === "Save");
    assert.ok(save && !save.disabled);
    click(save); await settle();
    assert.deepEqual(p.bits.posts.map((x) => x.body), [{ scope: "project:web-shop", type: "skill", id: "ui-check", mode: null }]);
    const live = el.querySelector(".live-now");
    assert.match(live.textContent, /Live now/); assert.match(live.textContent, /t1/); assert.match(live.textContent, /1 change waits for its next pause/, "the working chat in web-shop gets it at its next pause");
  } finally { p.bits.restore(); }
});

test("an item's own view: your prompt has Edit and a two-step Delete, a command has Copy to my prompts; Add opens the sheet", async () => {
  const p = await page(state());
  try {
    const el = p.lib.el;
    click(el.querySelectorAll(".lrow").find((r) => r.querySelector(".lmain b").textContent === "Summarise"));
    const view = el.querySelectorAll(".lib-side .det").at(-1);
    assert.match(view.textContent, /Your prompt/); assert.match(view.querySelector(".editor").textContent, /three lines/);
    assert.deepEqual(view.querySelectorAll(".chipsrow button").map((b) => b.textContent), ["Edit", "Delete"]);
    click(el.querySelectorAll(".lrow").find((r) => r.querySelector(".lmain b").textContent === "review")); await settle();
    assert.ok(el.querySelectorAll(".lib-side button").some((b) => b.textContent === "Copy to my prompts"));
    assert.match(el.querySelectorAll(".lib-side .det").at(-1).querySelector(".editor").textContent, /The text/);
    click(el.querySelectorAll(".hd .acts button").find((b) => b.textContent === "Add"));
    const sh = document.body.querySelector(".sheet");
    assert.ok(sh, "Add opens a sheet"); assert.match(sh.textContent, /Add to the Library/);
    assert.deepEqual(sh.querySelectorAll(".seg button").map((b) => b.textContent), ["Skill", "MCP server", "Credential", "Agent", "Prompt"]);
    assert.match(sh.textContent, /\.claude\/skills/, "from All it opens on Skill: where the folder goes");
    click(sh.querySelectorAll(".seg button").find((b) => b.textContent === "Prompt"));
    assert.ok(sh.querySelector('input[name="title"]'), "Prompt: the name and text form");
    sh.querySelector(".sheet-x").dispatchEvent(dom.makeEvent("click"));
  } finally { p.bits.restore(); }
});

test("the empty Library says so in today's words", async () => {
  const p = await page(state({ attach: {} }), { "/api/v2/skills": { ok: true, skills: [] }, "/api/v2/mcp": { ok: true, file: "/home/u/mcp.json", servers: [] }, "/api/library": { ok: true, exists: false, items: [], counts: {} }, "/api/v2/prompts": { ok: true, prompts: [] } });
  try {
    const t = p.lib.el.textContent;
    assert.match(t, /No skills found on this machine\./); assert.match(t, /The prompt library is empty or not installed\./);
    assert.match(t, /No MCP servers are listed\. The list is read from \/home\/u\/mcp\.json\./);
    assert.deepEqual(p.lib.el.querySelectorAll(".lib-tabs [role=tab]").map((b) => b.textContent), ["All", "Skills · 0", "MCP servers · 0", "Credentials · 0", "Agents · 0", "Prompts and instructions · 0"]);
  } finally { p.bits.restore(); }
});

test("the tab of a kind a build adds shows only when featureOn allows it", async () => {
  (await lib("lib/ticks.js")).addKind({ type: "widget", gate: "workflows", section: "widgets", label: "Widgets" });
  const attach = { ...ATTACH, "project:web-shop": [...ATTACH["project:web-shop"], { type: "widget", id: "pr-review", mode: "on" }] };
  for (const [name, ctx] of Object.entries(gate.CTX)) {
    const { featureOn } = await gate.features();
    const p = await page(state({ attach, features: ctx.features, mode: ctx.mode, gate: ctx }));
    try {
      const tabs = p.lib.el.querySelectorAll(".lib-tabs [role=tab]").map((b) => b.textContent);
      const on = featureOn("workflows", ctx);
      assert.equal(tabs.some((t) => /^Widgets · 1$/.test(t)), on, name + ": tab " + (on ? "shown" : "hidden"));
      if (!on) assert.doesNotMatch(p.lib.el.textContent, /Widgets|pr-review/, name + ": nothing of the added kind");
      const r = await gate.render(() => p.lib.el, ctx);
      await gate.assertNoTrace(r, "Library " + name, ctx);
    } finally { p.bits.restore(); }
  }
});

test("the tick tree folds each project's chats: folded at first, open when a chat has its own tick; chevron, Left/Right, counts; a folded project still ticks its chats", async () => {
  const terms = [...TERMS, { id: "t3", title: "Cart totals", cwd: "/w/web-shop", status: "idle", pid: 13 }, { id: "t4", title: "Search box", cwd: "/w/web-shop", status: "idle", pid: 14 }];
  const p = await page(state({ v2terms: terms }));
  try {
    const el = p.lib.el;
    const items = () => el.querySelectorAll(".ltree [role=treeitem]");
    const proj = (name) => items().find((i) => i.classList.contains("lt-p") && i.querySelector(".tag-l").textContent === name);
    const chatsShown = () => items().filter((i) => i.classList.contains("lt-c")).map((i) => i.querySelector(".lt-l").textContent);
    click(el.querySelectorAll(".lrow").find((r) => r.querySelector(".lmain b").textContent === "release-notes"));
    assert.deepEqual(chatsShown(), ["This chat: Fix links"], "docs-site has a ticked chat so it starts open; web-shop starts folded");
    assert.equal(proj("web-shop").getAttribute("aria-expanded"), "false"); assert.equal(proj("docs-site").getAttribute("aria-expanded"), "true");
    assert.equal(proj("web-shop").querySelector(".lt-n").textContent, "3", "the count of its chats");
    assert.equal(proj("docs-site").querySelector(".lt-n").textContent, "1/1", "how many are ticked when some are");
    assert.equal(proj("docs-site").querySelector(".lt-n").getAttribute("aria-label"), "1 of 1 chats ticked");
    // the chevron folds and unfolds without ticking
    const chev = proj("web-shop").querySelector(".lt-fold");
    assert.equal(chev.getAttribute("aria-expanded"), "false");
    click(chev);
    assert.deepEqual(chatsShown(), ["This chat: Checkout copy", "This chat: Cart totals", "This chat: Search box", "This chat: Fix links"]);
    assert.equal(proj("web-shop").getAttribute("aria-checked"), "false", "the chevron does not tick the project");
    assert.ok(el.querySelectorAll(".lib-side button").some((b) => b.textContent === "Saved"), "nothing changed");
    click(proj("web-shop").querySelector(".lt-fold"));
    assert.deepEqual(chatsShown(), ["This chat: Fix links"]);
    // keyboard: Right unfolds, Left folds, on the focused project row; the focus stays on it
    key(items()[0], "ArrowDown");
    let ws = proj("web-shop");
    assert.equal(document.activeElement, ws, "arrows still move to the next row");
    key(ws, "ArrowRight");
    ws = proj("web-shop");
    assert.equal(ws.getAttribute("aria-expanded"), "true"); assert.equal(chatsShown().length, 4);
    assert.equal(document.activeElement, ws, "the focus stays on the project row");
    assert.equal(ws.getAttribute("tabindex"), "0");
    key(ws, "ArrowLeft");
    ws = proj("web-shop");
    assert.equal(ws.getAttribute("aria-expanded"), "false"); assert.equal(chatsShown().length, 1);
    assert.equal(document.activeElement, ws);
    // Space on the folded project ticks it, and its chats with it
    key(ws, " ");
    ws = proj("web-shop");
    assert.equal(ws.getAttribute("aria-checked"), "true"); assert.equal(ws.getAttribute("aria-expanded"), "false", "ticking does not unfold");
    click(ws.querySelector(".lt-fold"));
    const shop = items().filter((i) => i.classList.contains("lt-c") && /Checkout copy|Cart totals|Search box/.test(i.textContent));
    assert.equal(shop.length, 3); assert.ok(shop.every((i) => i.getAttribute("aria-checked") === "true"), "its chats are ticked through the project");
    click(el.querySelectorAll(".lib-side button").find((b) => b.textContent === "Save")); await settle();
    assert.deepEqual(p.bits.posts.map((x) => x.body), [{ scope: "project:web-shop", type: "skill", id: "release-notes", mode: "on" }]);
  } finally { p.bits.restore(); }
});

test("the tick tree: a project with a partly ticked set of chats starts open; a project with no chats has no chevron", async () => {
  const attach = { "chat:t3": [{ type: "skill", id: "ui-check", mode: "on" }] };
  const terms = [...TERMS, { id: "t3", title: "Cart totals", cwd: "/w/web-shop", status: "idle", pid: 13 }];
  const p = await page(state({ attach, v2terms: terms, projects: [...PROJECTS, { name: "empty-one", path: "/w/empty-one" }] }));
  try {
    const el = p.lib.el;
    click(el.querySelectorAll(".lrow").find((r) => r.querySelector(".lmain b").textContent === "ui-check"));
    const items = el.querySelectorAll(".ltree [role=treeitem]");
    const ws = items.find((i) => i.classList.contains("lt-p") && /web-shop/.test(i.textContent));
    assert.equal(ws.getAttribute("aria-checked"), "mixed"); assert.equal(ws.getAttribute("aria-expanded"), "true");
    assert.equal(ws.querySelector(".lt-n").textContent, "1/2");
    const ds = items.find((i) => i.classList.contains("lt-p") && /docs-site/.test(i.textContent));
    assert.equal(ds.getAttribute("aria-expanded"), "false");
    const next = items[items.indexOf(ds) + 1];
    assert.ok(!next || !next.classList.contains("lt-c"), "docs-site's chat is folded away");
    const none = items.find((i) => i.classList.contains("lt-p") && /empty-one/.test(i.textContent));
    assert.equal(none.getAttribute("aria-expanded"), null); assert.equal(none.querySelector("button.lt-fold"), null);
    assert.equal(none.querySelector(".lt-n").textContent, "0");
    const before = el.querySelector('[data-fk="tree:' + items.indexOf(none) + '"]');
    assert.equal(before, none);
    key(none, "ArrowRight");
    assert.equal(el.querySelector('[data-fk="tree:' + items.indexOf(none) + '"]'), none, "Right on a project with no chats does nothing (no redraw)");
  } finally { p.bits.restore(); }
});

test("Credentials: the section, an entry's card (reference, read command, status, the transcript caveat), Add on its tab opens the credential sheet; a Linked Server's list is a read-only group", async () => {
  const CREDS = { ok: true, entries: [{ name: "gh", manager: "1password", ref: "op://Dev/GitHub/token", envVar: "GH_TOKEN", load: true, read: "op read op://Dev/GitHub/token" }], managers: [] };
  const p = await page(state({ attach: { ...ATTACH, "project:web-shop": [...(ATTACH["project:web-shop"] || []), { type: "credential", id: "gh", mode: "on" }] } }),
    { "/api/v2/credentials": CREDS, "/api/v2/credentials/status": { ok: true, status: { "1password": { state: "signed_in", text: "Signed in" }, doppler: { state: "missing", text: "Not installed" } } } });
  try {
    const el = p.lib.el;
    click(el.querySelectorAll(".lib-tabs [role=tab]").find((b) => /^Credentials/.test(b.textContent))); await settle();
    assert.deepEqual(el.querySelectorAll(".lsh h3").map((n) => n.textContent), ["Credentials"]);
    const row = el.querySelectorAll(".lrow").find((r) => r.querySelector(".lmain b").textContent === "gh");
    assert.ok(row, "the entry is a row"); assert.match(row.textContent, /1Password · op:\/\/Dev\/GitHub\/token · loaded as GH_TOKEN/);
    click(row); await settle();
    const side = el.querySelector(".lib-side").textContent;
    assert.match(side, /Where “gh” applies/, "ticked like a skill");
    assert.match(side, /op read op:\/\/Dev\/GitHub\/token/); assert.match(side, /Signed in/); assert.match(side, /transcript file on this machine's disk may still hold a value/);
    assert.match(side, /Password managers on this machine/); assert.match(side, /OP_SERVICE_ACCOUNT_TOKEN/);
    click(el.querySelectorAll(".hd .acts button").find((b) => b.textContent === "Add"));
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
  assert.ok(!V.libraryTabs(s).some((t) => t.value === "credentials@m1"), "no tab of its own: it shows under Credentials");
  assert.equal(V.inTab(grp, "credentials"), true);
});
