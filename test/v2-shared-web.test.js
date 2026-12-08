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
