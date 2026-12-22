// The permission card (ui/termNeeds.js, lib/permView.js): one plain question, the exact action once, one row of answers. Invented names and paths only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const mini = require("./helpers/mini-dom.js"), gate = require("./helpers/private-gate.js");
const { createScreenNeeds } = require("../v2/screen-needs");

const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);
const tick = () => new Promise((r) => setImmediate(r));
const YES = { n: 1, label: "Yes", choice: "allow_once" };
const NO = { n: 2, label: "No", choice: "deny" };
const HAND = { n: 3, label: "Answer in the terminal instead", choice: null };
const held = (extra) => ({ at: 5, kind: "permission", via: "hook", message: "Allow Bash: npm test?", question: "Allow Bash: npm test?", tool: "Bash", options: [YES, NO, HAND], ...extra });
const screen = (extra) => ({ at: 5, kind: "permission", message: "Claude needs your permission", question: "Do you want to proceed?", options: [YES, NO], ...extra });
const call = (name, input, extra) => ({ type: "tool_use", id: "tu-" + name + Math.random(), name, input, status: "running", ...extra });
const msg = (...blocks) => ({ type: "message", id: "a1", role: "assistant", blocks });

async function card(t, needs, o = {}) {
  const restore = mini.install(); t.after(restore);
  const timers = [], realSet = globalThis.setTimeout; globalThis.setTimeout = (f, ms) => { timers.push({ f, ms }); return 0; }; t.after(() => { globalThis.setTimeout = realSet; });
  const mod = await imp("ui/termNeeds.js");
  const host = document.createElement("div"), sent = [], tabs = [], queued = [], cancelled = [];
  let s = { id: "t1", status: "needs_you", account: "work", cwd: "/home/you/chat", needs }, items = o.items || [], id = "t1", n;
  const v = { id: () => id, who: () => o.who || "Claude", summary: () => s, doc: () => ({ items }), setTab: (x) => tabs.push(x), flash() {}, lastErr: () => "no_prompt", drawQueue() {},
    queue: { add: (i, m) => { queued.push(m.text); return { ok: true, item: { qid: "q1" } }; }, cancel: (i, q) => cancelled.push(q) },
    call: async (m) => { sent.push(m); return o.call ? o.call(m) : { type: "v2_term_ack" }; }, redraw: () => n.draw(s) };
  n = mod.createTermNeeds(v, { needsHost: host }); n.draw(s);
  const all = () => host.querySelectorAll("button");
  const numbered = () => all().filter((b) => b.querySelector(".nkey"));
  const name = (b) => gate.visibleText(b).replace(/ \d$/, "");
  return { host, sent, tabs, queued, cancelled, timers, needs: n, all, numbered,
    names: () => numbered().map(name), text: () => gate.visibleText(host), title: () => gate.visibleText(host.querySelector(".tneeds-h b")),
    links: () => all().filter((b) => gate.visibleText(b) === "Answer in the terminal"),
    note: () => host.querySelector(".tneeds-note"),
    type(text) { const i = host.querySelector(".tneeds-note"); i.value = text; i.dispatchEvent(mini.makeEvent("input")); return i; },
    set(next, extra = {}) { s = { ...s, status: next ? "needs_you" : "running", needs: next, ...extra }; n.draw(s); },
    items(x) { items = x; n.draw(s); }, chat(x) { id = x; s = { ...s, id: x }; n.reset(); n.draw(s); } };
}
const count = (s, sub) => s.split(sub).length - 1;

test("a held Bash prompt: one plain question, the command once after $, the folder, two numbered buttons and one link", async (t) => {
  const c = await card(t, held({ input: { command: "npm test" }, cwd: "/home/you/app" }));
  assert.equal(c.title(), "Run this command?");
  assert.equal(count(c.text(), "npm test"), 1, c.text()); assert.ok(c.text().includes("$ npm test")); assert.ok(c.text().includes("in /home/you/app"));
  assert.ok(!c.text().includes("{") && !c.text().includes("Allow Bash"), c.text());
  assert.deepEqual(c.names(), ["Allow once", "Deny"]); assert.equal(c.links().length, 1);
  assert.equal(c.host.querySelector(".perm-wait").getAttribute("aria-label"), "Claude is waiting");
});

test("the four options of a captured Bash screen get four different names; only Allow once is primary; each sends its own number", async (t) => {
  const rows = fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", "permission-bash-footer.txt"), "utf8").split(/\r?\n/);
  const term = { id: "t1", p: { pid: 1 }, needsInput: { type: "permission_prompt", message: "Claude needs your permission", at: 5 } };
  const sn = createScreenNeeds({ terms: { screenLines: () => rows, flagNeeds: () => false, clearNeeds: () => false, write: () => true }, now: () => 1000, formHoldMs: 0, sleep: async () => {} });
  const w = { id: "t1", scr: sn.newState(), norm: null }; sn.scan(w, term); sn.scan(w, term);
  const needs = sn.needsOf(w, term);
  for (let i = 0; i < 4; i++) {
    const c = await card(t, needs);
    const names = c.names(); assert.equal(names.length, 4); assert.equal(new Set(names).size, 4, names.join(" | "));
    assert.equal(names[0], "Allow once"); assert.equal(names[3], "Deny"); assert.match(names[1], /ask again for: node \*/); assert.match(names[2], /switch to auto mode/);
    assert.deepEqual(c.numbered().map((b) => b.classList.contains("btn--primary")), [true, false, false, false]);
    c.numbered()[i].click(); await tick(); assert.equal(c.sent[0].n, i + 1);
  }
});

test("edit, MCP and write bodies", async (t) => {
  const e = await card(t, held({ tool: "Edit", input: { file_path: "src/app.js", old_string: "a\nb\n", new_string: "a\nc\nd\n" } }));
  assert.equal(e.title(), "Edit this file?"); assert.ok(e.text().includes("src/app.js")); assert.ok(e.text().includes("+2") && e.text().includes("-1"), e.text());
  const m = await card(t, held({ tool: "mcp__github__create_issue", input: { title: "Sample", labels: ["bug"] } }));
  assert.equal(m.title(), "Use GitHub: create_issue?"); assert.equal(m.host.querySelectorAll(".perm-row").length, 2);
  const w = await card(t, held({ tool: "Write", input: { file_path: "notes.txt", content: "x".repeat(100) }, inputCut: true }));
  assert.equal(w.title(), "Write this file?"); assert.ok(w.text().includes("Shortened. The full request is in the terminal.")); assert.equal(w.host.querySelector(".perm-counts"), null);
});

test("lib/permView.js: Codex and Copilot names, argv commands and patches", async () => {
  const { permView } = await imp("lib/permView.js");
  const v = (tool, input) => permView({ needs: held({ tool, input }), items: [] });
  assert.equal(v("shell", { command: ["bash", "-lc", "ls -la"] }).body.command, "ls -la");
  assert.equal(v("exec_command", { cmd: "ls" }).title, "Run this command?");
  assert.equal(v("powershell", { command: "dir" }).body.command, "dir");
  const patch = "*** Begin Patch\n*** Update File: a.js\n@@\n-one\n+two\n*** Add File: b.js\n+three\n*** End Patch";
  const p = v("apply_patch", { input: patch });
  assert.equal(p.title, "Edit these files?"); assert.equal(p.body.added, 2); assert.equal(p.body.removed, 1);
  assert.equal(v("shell", { command: ["apply_patch", patch] }).title, "Edit these files?");
  assert.equal(v("edit", { path: "a.js", old_str: "1", new_str: "2" }).body.added, 1);
  assert.equal(v("create", { path: "a.js", file_text: "x" }).title, "Write this file?");
  assert.equal(v("view", { path: "a.js" }).title, "Read this file?");
  assert.equal(v("web_fetch", { url: "https://example.com" }).title, "Open this web page?");
  assert.equal(v("Mystery", { a: 1 }).title, "Use Mystery?");
});

test("where the action comes from: request, preview, the only matching call; never a guess", async () => {
  const { permView } = await imp("lib/permView.js");
  const at = (needs, ...blocks) => permView({ needs, items: blocks.length ? [msg(...blocks)] : [] });
  assert.equal(at(held({ preview: '{"command":"from preview"}' })).body.command, "from preview");
  assert.equal(at(held({ preview: '{"command":"cut' }), call("Bash", { command: "from chat" })).body.command, "from chat");
  const raw = at(held({ preview: '{"command":"cut' })); assert.equal(raw.body.text, '{"command":"cut'); assert.equal(raw.cut, true);
  for (const blocks of [[call("Bash", { command: "one" }), call("Bash", { command: "two" })], [call("Read", { file_path: "x" })]])
    assert.equal(at(held({ preview: '{"command":"cut' }), ...blocks).body.text, '{"command":"cut');
  assert.equal(at(screen(), call("Bash", { command: "only" })).body.command, "only");
  for (const blocks of [[], [call("Bash", { command: "a" }), call("Read", { file_path: "x" })], [call("Task", { prompt: "go" })], [call("Agent", { prompt: "go" })]]) {
    const v = at(screen(), ...blocks); assert.equal(v.body, null); assert.equal(v.title, "Do you want to proceed?");
  }
});

test("number keys send nothing; the link hands a held prompt back then opens the Terminal tab; on a screen prompt it only opens the tab", async (t) => {
  const c = await card(t, held({ input: { command: "npm test" } }));
  for (const k of ["1", "2", "3", "4"]) { mini.key(c.host.querySelector(".tneeds"), k); mini.key(c.note(), k); }
  assert.deepEqual(c.sent, []);
  c.links()[0].click(); assert.deepEqual(c.tabs, [], "not before the server has taken it"); await tick();
  assert.equal(c.sent[0].n, 3); assert.deepEqual(c.tabs, ["term"]);
  const s = await card(t, screen()); s.links()[0].click(); await tick(); assert.deepEqual(s.sent, []); assert.deepEqual(s.tabs, ["term"]);
  const f = await card(t, held(), { call: () => null }); f.links()[0].click(); await tick();
  assert.deepEqual(f.tabs, []); assert.ok(f.text().includes("no_prompt") && f.text().includes("Answer in the Terminal"), f.text());
});

test("the note: Enter or the arrow denies with it; empty does nothing; a screen prompt queues it and takes it back if the denial fails", async (t) => {
  const c = await card(t, held());
  mini.key(c.note(), "Enter"); await tick(); assert.deepEqual(c.sent, []);
  assert.ok(!c.text().includes("Enter denies")); c.type("use pnpm"); assert.ok(c.text().includes("Enter denies the request and sends this note."));
  mini.key(c.note(), "Enter"); await tick(); assert.equal(c.sent[0].n, 2); assert.equal(c.sent[0].note, "use pnpm"); assert.deepEqual(c.queued, []);
  const s = await card(t, screen(), { call: () => null }); s.type("no thanks");
  s.all().find((b) => b.getAttribute("aria-label") === "Deny and send note").click(); await tick();
  assert.deepEqual(s.queued, ["no thanks"]); assert.deepEqual(s.cancelled, ["q1"]); assert.equal(s.note().value, "no thanks");
});

test("a half-typed note keeps its text and focus across redraws, and stays with its prompt and chat", async (t) => {
  const c = await card(t, screen(), { items: [msg(call("Bash", { command: "a" }))] });
  c.type("half").focus();
  c.items([msg(call("Bash", { command: "b" }))]);
  assert.equal(c.note().value, "half"); assert.equal(document.activeElement, c.note());
  c.set(screen({ at: 6 })); assert.equal(c.note().value || "", "");
  c.set(screen()); assert.equal(c.note().value, "half");
  c.chat("t2"); assert.equal(c.note().value || "", "");
});

test("after an accepted answer the card is one line, until new content, a new prompt, a chat change or 8 seconds", async (t) => {
  const answer = async (needs, i) => { const c = await card(t, needs); c.numbered()[i].click(); await tick(); c.set(null); return c; };
  const once = await answer(held(), 0); assert.equal(once.text(), "Allowed once. Claude is carrying on."); assert.equal(once.all().length, 0);
  assert.equal((await answer(held(), 1)).text(), "Denied. Claude is carrying on.");
  assert.equal((await answer(screen(), 1)).text(), "Denied.");
  assert.equal((await answer(screen({ options: [YES, { n: 2, label: "Yes, and don't ask again", choice: "allow_task" }] }), 1)).text(), "Allowed. Claude is carrying on.");
  once.items([msg({ type: "text", text: "done" })]); assert.equal(once.text(), "");
  const late = await answer(held(), 0); late.timers.find((x) => x.ms === 8000).f(); assert.equal(late.text(), "");
  const other = await answer(held(), 0); other.chat("t2"); assert.equal(other.text(), "");
  const next = await answer(held(), 0); next.set(held({ at: 9, input: { command: "ls" } })); assert.equal(next.title(), "Run this command?"); assert.equal(next.numbered().length, 2);
});

test("a failed send or 20 seconds without a reaction shows the reason and the Terminal button, never Allowed", async (t) => {
  const f = await card(t, held(), { call: () => null }); f.numbered()[0].click(); await tick();
  assert.ok(f.text().includes("no_prompt") && f.text().includes("Answer in the Terminal") && !f.text().includes("Allowed"), f.text());
  const s = await card(t, held()); s.numbered()[0].click(); await tick(); s.timers.find((x) => x.ms === 20000).f();
  assert.ok(s.text().includes("has not reacted") && s.text().includes("Answer in the Terminal") && !s.text().includes("Allowed"), s.text());
});
