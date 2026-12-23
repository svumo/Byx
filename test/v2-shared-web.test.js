// Settings > Accounts > Share my setup, the web side: the words and helpers (web/src/lib/sharedData.js). The card itself was driven in a real browser (see CHANGELOG).
const test = require("node:test");
const assert = require("node:assert/strict");

test("every state the server can report has plain words, and unknown ones pass through", async () => {
  const { stateWord } = await import("../web/src/lib/sharedData.js");
  for (const s of ["shared", "missing", "own", "linked-other", "broken", "no-source"]) assert.ok(stateWord(s)[0].length > 3, s);
  assert.deepEqual(stateWord("shared"), ["Shared", "ok"]); assert.match(stateWord("own")[0], /kept/); assert.equal(stateWord("odd")[0], "odd");
});

test("the summary line says what is on, kept and not linked", async () => {
  const { summaryLine, resultLine } = await import("../web/src/lib/sharedData.js");
  assert.match(summaryLine({ enabled: false }), /^Off/);
  const v = { enabled: true, accounts: [{ rows: [{ state: "shared" }, { state: "shared" }, { state: "own" }] }, { rows: [{ state: "missing" }] }] };
  assert.equal(summaryLine(v), "On. 2 linked, 1 kept as they were, 1 could not be linked.");
  assert.equal(resultLine({ linked: 8, kept: 0, problems: [] }), "Linked 8 items.");
  assert.match(resultLine({ removed: 1, linked: 0, kept: 0, problems: [] }), /Removed 1 link \(your files were left alone\)/);
  assert.match(resultLine({ linked: 0, kept: 2, problems: [{ error: "no" }] }), /2 already there.*1 could not be linked: no/);
  assert.equal(resultLine({ linked: 0, kept: 0, problems: [] }), "Nothing to change.");
});

test("MCP lines name the tools that get a server; importing is offered only for an account with its own file and no shared one", async () => {
  const { mcpTools, importable } = await import("../web/src/lib/sharedData.js");
  assert.equal(mcpTools({ claude: true, copilot: false, codex: false }), "Claude"); assert.equal(mcpTools({ claude: false, copilot: false, codex: false }), "none");
  const acc = [{ id: "a", rows: [{ item: "instructions", state: "own" }] }, { id: "b", rows: [{ item: "instructions", state: "shared" }] }];
  assert.deepEqual(importable({ enabled: true, sources: { instructions: false }, accounts: acc }).map((a) => a.id), ["a"]);
  assert.deepEqual(importable({ enabled: true, sources: { instructions: true }, accounts: acc }), []);
  assert.deepEqual(importable({ enabled: false, sources: {}, accounts: acc }), []);
});

test("while off, Shared setup leads with why to turn it on and one Turn on button (recommended); on, it says what it does", async () => {
  const path = require("path"), { pathToFileURL } = require("url"), dom = require("./helpers/mini-dom.js");
  const restore = dom.install(), prevFetch = globalThis.fetch, posted = [];
  let view = { ok: true, enabled: false, accounts: [], sources: {}, mcp: { servers: [], file: "mcp.json" }, items: {}, dir: "/tmp/shared" };
  globalThis.fetch = async (url, o = {}) => {
    if (o.method === "POST") { if (String(url).includes("csrf")) return { ok: true, status: 200, json: async () => ({ token: "t" }) }; posted.push(JSON.parse(o.body)); view = { ...view, enabled: true }; return { ok: true, status: 200, json: async () => view }; }
    return { ok: true, status: 200, json: async () => (String(url).includes("csrf") ? { token: "t" } : view) };
  };
  try {
    const { createSharedSetup } = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "ui", "sharedSetup.js")).href);
    const s = createSharedSetup(); s.update();
    for (let i = 0; i < 20 && !s.el.querySelector(".sh-pitch"); i++) await new Promise((r) => setTimeout(r, 5));
    const pitch = s.el.querySelector(".sh-pitch");
    assert.ok(pitch, "the pitch shows while off");
    assert.match(pitch.textContent, /Recommended/);
    assert.match(pitch.textContent, /never touches a login/, "the safety words stay, as a reason to try it");
    const on = pitch.querySelector(".btn--primary, .btn.pri");
    assert.ok(on, "one primary button"); assert.equal(on.textContent, "Turn on shared setup");
    on.dispatchEvent(dom.makeEvent("click"));
    for (let i = 0; i < 40 && !posted.length; i++) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(posted.find((b) => b.op === "set"), { op: "set", enabled: true });
    for (let i = 0; i < 40 && s.el.querySelector(".sh-pitch"); i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(s.el.querySelector(".sh-pitch"), null, "on: the pitch is gone");
  } finally { globalThis.fetch = prevFetch; restore(); }
});

test("Project memory: one line per account in counts, the merge and off results in plain words", async () => {
  const { ITEMS, memoryWords, mergeable, mergeLine, memoryOffLine } = await import("../web/src/lib/sharedData.js");
  const item = ITEMS.find((i) => i.key === "memory");
  assert.equal(item.label, "Project memory"); assert.equal(item.hint, "What Claude has learned about each project, the same on every Claude account. Kept in your memory store.");
  const words = (m) => memoryWords(m).map((w) => w[0]);
  assert.deepEqual(words({ store: false, shared: 0, own: 2, other: 0, missing: 0 }), ["No memory store yet. Create it on the Memory page."]);
  assert.deepEqual(memoryWords({ store: true, shared: 12, own: 0, other: 0, missing: 0 }), [["Shared (12 projects)", "ok"]]);
  assert.deepEqual(words({ store: true, shared: 1, own: 3, other: 0, missing: 0 }), ["Shared (1 project)", "3 projects have their own notes, kept"]);
  assert.deepEqual(words({ store: true, shared: 0, own: 1, other: 2, missing: 1 }), ["1 project has its own notes, kept", "2 projects with your own link, kept", "1 project not linked yet"]);
  assert.deepEqual(words({ store: true, shared: 0, own: 0, other: 0, missing: 0 }), ["Linked when a chat starts in a project"]);
  assert.deepEqual(words({ store: true, shared: 1, own: 0, files: 1, other: 0, missing: 0 }), ["Shared (1 project)", "1 project has other files, kept"]);
  assert.deepEqual(words({ store: true, shared: 0, own: 1, files: 2, other: 0, missing: 0 }), ["1 project has its own notes, kept", "2 projects have other files, kept"]);
  assert.equal(mergeable({ store: true, own: 0, files: 3 }), false, "other files are nothing to merge");
  assert.equal(mergeLine({ merged: 0, both: 0, problems: [{ error: "the memory folder of myapp holds a folder, so none of its notes were moved" }] }), "Merged 0 notes. 1 could not be merged: the memory folder of myapp holds a folder, so none of its notes were moved.");
  assert.equal(memoryOffLine({ memoryRemoved: 3, problems: [{ item: "memory", error: "the memory link of myapp could not be removed: Byx is not allowed to write there" }, { item: "skills", error: "x" }] }), "Removed 3 links. The notes stay in your memory store. 1 could not be removed: the memory link of myapp could not be removed: Byx is not allowed to write there.");
  assert.deepEqual(memoryWords(undefined), []);
  assert.equal(mergeable({ store: true, own: 1 }), true); assert.equal(mergeable({ store: true, own: 0 }), false); assert.equal(mergeable({ store: false, own: 1 }), false); assert.equal(mergeable(undefined), false);
  assert.equal(mergeLine({ merged: 5, both: 1, problems: [] }), "Merged 5 notes. 1 kept under both names.");
  assert.equal(mergeLine({ merged: 1, both: 0, problems: [] }), "Merged 1 note.");
  assert.match(mergeLine({ merged: 0, both: 0, problems: [{ error: "left where it is" }] }), /^Merged 0 notes\. 1 could not be merged: left where it is\.$/);
  assert.equal(memoryOffLine({ memoryRemoved: 12 }), "Removed 12 links. The notes stay in your memory store."); assert.equal(memoryOffLine({ memoryRemoved: 1 }), "Removed 1 link. The notes stay in your memory store.");
  for (const t of [item.hint, ...words({ store: true, shared: 2, own: 2, files: 2, other: 2, missing: 2 }), mergeLine({ merged: 2, both: 2 }), memoryOffLine({})]) assert.doesNotMatch(t, /\u2014/);
});

test("Project memory in the card: counts per Claude account, and Merge into shared sends only the account id", async () => {
  const path = require("path"), { pathToFileURL } = require("url"), dom = require("./helpers/mini-dom.js");
  const restore = dom.install(), prevFetch = globalThis.fetch, posted = [];
  const acc = (memory) => [{ id: "work", label: "Work", kind: "claude", folder: "/x/.claude-work", rows: [], memory }, { id: "home", label: "Home", kind: "claude", folder: "/x/.claude", rows: [], memory: { store: true, shared: 4, own: 0, other: 0, missing: 0 } }, { id: "cx", label: "Codex", kind: "codex", folder: "/x/.codex", rows: [] }];
  let view = { ok: true, enabled: true, accounts: acc({ store: true, shared: 2, own: 3, other: 0, missing: 0 }), sources: {}, mcp: { servers: [], file: "mcp.json" }, items: { memory: true }, dir: "/tmp/shared", instructions: "" };
  globalThis.fetch = async (url, o = {}) => {
    if (String(url).includes("csrf")) return { ok: true, status: 200, json: async () => ({ token: "t" }) };
    if (o.method === "POST") { posted.push(JSON.parse(o.body)); view = { ...view, accounts: acc({ store: true, shared: 5, own: 0, other: 0, missing: 0 }) }; return { ok: true, status: 200, json: async () => ({ ok: true, merged: 5, both: 1, linked: 3, problems: [], view }) }; }
    return { ok: true, status: 200, json: async () => view };
  };
  const buttons = (el) => [...el.querySelectorAll("button")].filter((b) => b.textContent === "Merge into shared");
  try {
    const { createSharedSetup } = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "ui", "sharedSetup.js")).href);
    const s = createSharedSetup(); s.update();
    for (let i = 0; i < 40 && !s.el.querySelector(".sh-grid"); i++) await new Promise((r) => setTimeout(r, 5));
    const text = s.el.querySelector(".sh-grid").textContent;
    assert.match(text, /Project memory/); assert.match(text, /Shared \(2 projects\)/); assert.match(text, /3 projects have their own notes, kept/); assert.match(text, /Shared \(4 projects\)/);
    assert.equal(buttons(s.el).length, 1, "only the account with notes of its own gets the button");
    buttons(s.el)[0].dispatchEvent(dom.makeEvent("click"));
    for (let i = 0; i < 40 && !posted.length; i++) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(posted, [{ op: "merge", account: "work" }]);
    for (let i = 0; i < 40 && buttons(s.el).length; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(buttons(s.el).length, 0); assert.match(s.el.textContent, /Merged 5 notes\. 1 kept under both names\./); assert.match(s.el.textContent, /Shared \(5 projects\)/);
  } finally { globalThis.fetch = prevFetch; restore(); }
});
