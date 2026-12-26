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
  const mod = await imp("ui/termNeeds.js"), { createComposer } = await imp("ui/composer.js");
  const host = document.createElement("div"), sent = [], tabs = [], queued = [], cancelled = [];
  let s = { id: "t1", status: "needs_you", account: "work", cwd: "/home/you/chat", needs }, items = o.items || [], id = "t1", n;
  const messages = [], flashed = [], kinds = [];
  const composer = createComposer({ placeholder: "Message Claude", onSend: (x) => messages.push(x.text), onFlash: (k, x) => { flashed.push(x); kinds.push(k); }, slashTool: () => "claude" });
  composer.setText(o.draft || "");
  const box = composer.el.querySelector("textarea"), send = composer.el.querySelector(".sendbtn");
  const v = { readOnly: () => "", dropDraft: (i, x) => { if (i === id) composer.dropText(x); }, id: () => id, key: () => id, who: () => o.who || "Claude", summary: () => s, doc: () => ({ items }), setTab: (x) => tabs.push(x), flash() {}, lastErr: () => "no_prompt", drawQueue() {},
    queue: { add: (i, m) => { queued.push(m.text); return { ok: true, item: { qid: "q1" } }; }, cancel: (i, q) => cancelled.push(q) },
    call: async (m) => { sent.push(m); return o.call ? o.call(m) : { type: "v2_term_ack" }; }, redraw: () => n.draw(s) };
  n = mod.createTermNeeds(v, { needsHost: host, composer }); n.draw(s);
  const all = () => host.querySelectorAll("button");
  const numbered = () => all().filter((b) => b.querySelector(".nkey"));
  const name = (b) => gate.visibleText(b).replace(/ \d$/, "");
  return { host, sent, tabs, queued, cancelled, timers, needs: n, all, numbered,
    names: () => numbered().map(name), text: () => gate.visibleText(host), title: () => gate.visibleText(host.querySelector(".tneeds-h b")),
    links: () => all().filter((b) => gate.visibleText(b) === "Answer in the terminal"),
    composer, box, send, messages, flashed, kinds,
    type(text) { box.value = text; box.dispatchEvent(mini.makeEvent("input")); return box; },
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

test("the four options of a captured Bash screen are four buttons in the terminal's words; only the plain yes is primary; each sends its number, words and signature", async (t) => {
  const rows = fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", "permission-bash-footer.txt"), "utf8").split(/\r?\n/);
  const term = { id: "t1", p: { pid: 1 }, needsInput: { type: "permission_prompt", message: "Claude needs your permission", at: 5 } };
  const sn = createScreenNeeds({ terms: { screenLines: () => rows, flagNeeds: () => false, clearNeeds: () => false, write: () => true }, now: () => 1000, formHoldMs: 0, sleep: async () => {} });
  const w = { id: "t1", scr: sn.newState(), norm: null }; sn.scan(w, term); sn.scan(w, term);
  const needs = sn.needsOf(w, term);
  for (let i = 0; i < 4; i++) {
    const c = await card(t, needs);
    const names = c.names(); assert.equal(names.length, 4); assert.equal(new Set(names).size, 4, names.join(" | "));
    assert.equal(names[0], "Yes"); assert.equal(names[3], "No"); assert.equal(names[1], "Always allow node *"); assert.match(names[2], /switch to auto mode/);
    assert.deepEqual(c.numbered().map((b) => b.classList.contains("btn--primary")), [true, false, false, false]);
    c.numbered()[i].click(); await tick(); assert.equal(c.sent[0].n, i + 1); assert.equal(c.sent[0].label, needs.options[i].label); assert.equal(c.sent[0].sig, needs.sig); assert.ok(needs.sig);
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

test("nothing a request asks for is left out: outside the sandbox, in the background, other arguments", async (t) => {
  const c = await card(t, held({ input: { command: "npm i", description: "Install", timeout: 60000, dangerouslyDisableSandbox: true, run_in_background: true, shellId: 3 } }));
  const also = (x) => [...x.host.querySelectorAll(".perm-also")].map((e) => e.textContent);
  assert.deepEqual(also(c), ["Runs outside the sandbox.", "Runs in the background.", "shellId: 3"]);
  assert.deepEqual(also(await card(t, held({ input: { command: "ls", description: "List", dangerouslyDisableSandbox: false } }))), []);
  assert.deepEqual(also(await card(t, held({ tool: "Read", input: { file_path: "a.txt", offset: 5 } }))), ["offset: 5"]);
  const w = await card(t, held({ tool: "Write", input: { file_path: "a.txt", content: "one\n" } }));
  assert.ok(w.text().includes("+1") && !w.text().includes("-0"), "a Write does not say that nothing is removed");
});

test("a don't-ask-again answer is said in few words with its rule in it, a long different rule keeps the terminal's words, and the terminal's words are sent", async (t) => {
  const command = "timeout 20 ssh -o BatchMode=yes 'example-host' 'powershell -NoProfile -Command \"Get-ChildItem\"' 2>&1", rule = (r) => "Yes, and don’t ask again for: " + r;
  const with_ = (r, cmd = command) => ({ kind: "permission", via: "hook", screen: true, sig: "s", tool: "Bash", input: { command: cmd }, at: 1, options: [{ n: 1, label: "Yes" }, { n: 2, label: rule(r) }, { n: 3, label: "No" }] });
  const c = await card(t, with_(command.replace("-NoProfile", "- NoProfile")));      // the screen wraps it anywhere
  assert.match(c.numbered()[1].textContent, /^Always allow this exact command/);
  c.numbered()[1].click(); await tick(); assert.equal(c.sent[0].n, 2); assert.equal(c.sent[0].label, rule(command.replace("-NoProfile", "- NoProfile")));
  for (const [r, cmd] of [["timeout 20 ssh -o BatchMode=yes 'example-host' *", command], [command + " | more", command]]) {
    const d = await card(t, with_(r, cmd)); assert.ok(d.numbered()[1].textContent.startsWith(rule(r)), r);
  }
  for (const [r, cmd] of [["node *", "node a.js"], ["ls", "ls"]]) {
    const d = await card(t, with_(r, cmd)), b = d.numbered()[1]; assert.equal(d.names()[1], "Always allow " + r); assert.equal(b.getAttribute("title"), rule(r), "the tooltip has the terminal's words");
  }
});

test("a rule for one folder is 'here' only when the card shows that folder", async () => {
  const { permView } = await imp("lib/permView.js");
  const label = (where, cwd, tool = "Bash", input = { command: "npm run build" }) => permView({ needs: held({ tool, input, screen: true, options: [YES, { n: 2, label: "Yes, and don't ask again for npm run build commands in " + where, choice: "allow_task" }, { ...NO, n: 3 }] }), items: [], cwd }).buttons[1].label;
  assert.equal(label("/home/you/app", "/home/you/app"), "Always allow npm run build here");
  assert.equal(label("C:\\x\\app", "C:\\x\\app\\"), "Always allow npm run build here");
  assert.match(label("/home/you", "/home/you/app"), /^Yes, and don't ask again .* in \/home\/you$/, "another folder is named");
  assert.match(label("/home/you/app", ""), /^Yes, and/, "no folder on the card");
  const says = (words, command = "npm test") => permView({ needs: held({ tool: "Bash", input: { command }, screen: true, options: [YES, { n: 2, label: "Yes, and don't ask again for" + words, choice: "allow_task" }, { ...NO, n: 3 }] }), items: [], cwd: "/a" }).buttons[1].label;
  const wide = "cp -r /srv/projects/example/data/2026/* /srv/backup/example/*";
  assert.equal(says(": " + wide, wide), "Yes, and don't ask again for: " + wide, "a * is wider than the exact command");
  assert.match(says(" similar commands in /a"), /^Yes, and/); assert.match(says(": npm test\u202e x"), /^Yes, and/, "a hidden character");
  assert.match(label("/home/you/app", "/home/you/app", "WebSearch", { query: "x" }), /^Yes, and/, "a search shows no folder");
});

test("lib/permView.js: the card for opening your own Chrome asks in plain words; other tools of the same server are as before", async () => {
  const { permView } = await imp("lib/permView.js");
  const v = (tool) => permView({ needs: held({ tool, input: {} }), items: [] });
  const card = v("mcp__byx-browser__open_my_chrome");
  assert.equal(card.title, "Open your own Chrome?");
  assert.deepEqual(card.body, { also: ["Opens the Chrome profile you set up for this chat's account."] });
  assert.equal(v("mcp__byx-browser__navigate").title, "Use Byx-browser: navigate?");
});

test("the card for opening your own Chrome does not offer 'don't ask again this session': it is asked every time", async (t) => {
  const needsFor = (tool) => {
    const req = { rid: "aaaaaa", at: 5, tool, input: {}, label: "", preview: "", canAlways: true };
    const term = { id: "t1", p: { pid: 1 }, permReq: req, needsInput: { type: "permission_hook", hook: true, message: "Allow " + tool + "?", at: 5 } };
    const sn = createScreenNeeds({ terms: { permRequest: () => req, flagNeeds: () => false, clearNeeds: () => false, write: () => true }, now: () => 1000, formHoldMs: 0, sleep: async () => {} });
    return sn.needsOf({ id: "t1", scr: sn.newState(), norm: null }, term);
  };
  const c = await card(t, needsFor("mcp__byx-browser__open_my_chrome"));
  assert.equal(c.title(), "Open your own Chrome?"); assert.deepEqual(c.names(), ["Allow once", "Deny"]); assert.equal(c.links().length, 1);
  const other = await card(t, needsFor("mcp__byx-browser__navigate"));
  assert.equal(other.names().length, 3); assert.ok(other.names().some((n) => /this session/.test(n)), other.names().join(" | "));
});

test("lib/permView.js: Codex and Copilot names, argv commands and patches", async () => {
  const { permView } = await imp("lib/permView.js");
  const v = (tool, input) => permView({ needs: held({ tool, input }), items: [] });
  assert.equal(v("shell", { command: ["bash", "-lc", "ls -la"] }).body.command, "ls -la");
  assert.equal(v("shell", { command: ["bash", "-c", "rm -rf /srv/data", "ls"] }).body.command, 'bash -c "rm -rf /srv/data" ls', "words after the script never stand for it");
  const mv = v("apply_patch", { input: "*** Begin Patch\n*** Update File: a.js\n*** Move to: other/b.js\n@@\n-one\n+two\n*** End Patch" }); assert.equal(mv.body.file, "a.js → other/b.js"); assert.ok(mv.body.lines.some((l) => l.s === "Move to other/b.js"));
  const big = v("Write", { file_path: "a.txt", content: Array.from({ length: 100 }, (_, i) => "line " + i).join("\n") }); assert.equal(big.body.lines.length, 100, "the whole change is on the card"); assert.equal(big.body.more, 0);
  assert.equal(v("exec_command", { cmd: "ls" }).title, "Run this command?");
  assert.equal(v("powershell", { command: "dir" }).body.command, "dir");
  const patch = "*** Begin Patch\n*** Update File: a.js\n@@\n-one\n+two\n*** Add File: b.js\n+three\n*** End Patch";
  const p = v("apply_patch", { input: patch });
  assert.equal(p.title, "Edit these files?"); assert.equal(p.body.added, 2); assert.equal(p.body.removed, 1);
  assert.equal(v("shell", { command: ["apply_patch", patch] }).title, "Edit these files?");
  assert.equal(v("edit", { path: "a.js", old_str: "1", new_str: "2" }).body.added, 1);
  assert.equal(v("create", { path: "a.js", file_text: "x" }).title, "Write this file?");
  assert.equal(v("view", { path: "a.js" }).title, "Read this file?");
  const w = v("WebFetch", { url: "https://example.com/a" }); assert.equal(w.title, "Open this page?"); assert.deepEqual(w.body, { type: "text", text: "https://example.com/a" });
  assert.deepEqual(v("WebFetch", { url: "https://example.com/a", prompt: "Sum it up" }).body.rows, [["url", "https://example.com/a"], ["prompt", "Sum it up"]], "what is asked of the page is shown too");
  const q = v("WebSearch", { query: "byx release notes", mode: "standard", allowed_domains: [] }); assert.equal(q.title, "Search the web?"); assert.equal(q.icon, "act-web"); assert.deepEqual(q.body, { type: "text", text: "byx release notes" });
  assert.deepEqual(v("WebSearch", { query: "a", mode: "deep", allowed_domains: ["example.com"] }).body.rows, [["query", "a"], ["mode", "deep"], ["allowed_domains", '["example.com"]']], "anything that is not a default is shown");
  assert.equal(v("Other", { mode: "standard" }).body.rows.length, 1, "other tools as before");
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

test("the simple answers go back with the signature they came with, the link too", async (t) => {
  const c = await card(t, held({ sig: "abc" })); c.all().find((b) => b.classList.contains("btn--ok") || /Allow once/.test(b.textContent)).click(); await tick();
  assert.deepEqual([c.sent[0].n, c.sent[0].label, c.sent[0].sig], [1, "Yes", "abc"]);
  const l = await card(t, held({ sig: "abc" })); l.links()[0].click(); await tick(); assert.equal(l.sent[0].sig, "abc");
});
test("number keys are labels only; the link hands a held prompt back then opens the Terminal tab; with the dialog on screen it only opens the tab", async (t) => {
  const c = await card(t, held({ input: { command: "npm test" } }));
  assert.equal(c.needs.press, undefined); assert.ok(c.numbered().every((b) => !b.getAttribute("aria-keyshortcuts")));
  c.links()[0].click(); assert.deepEqual(c.tabs, [], "not before the server has taken it"); await tick();
  assert.equal(c.sent[0].n, 3); assert.deepEqual(c.tabs, ["term"]);
  for (const needs of [screen(), held({ options: [YES, NO], screen: true, sig: "s1" })]) {
    const s = await card(t, needs); s.links()[0].click(); await tick(); assert.deepEqual(s.sent, []); assert.deepEqual(s.tabs, ["term"]);
  }
  const f = await card(t, held(), { call: () => null }); f.links()[0].click(); await tick();
  assert.deepEqual(f.tabs, []); assert.ok(f.text().includes("no_prompt") && f.text().includes("Answer in the Terminal"), f.text());
});

test("the terminal's answers replace the safe ones, never under the pointer, and a click just after is not taken", async (t) => {
  const real = Date.now; let clock = real(); Date.now = () => clock; t.after(() => { Date.now = real; });
  const five = ["Yes", "Yes, for an hour", "Yes, in this folder", "Show a dry run first", "No"].map((label, i) => ({ n: i + 1, label, choice: i === 4 ? "deny" : null }));
  const full = held({ screen: true, sig: "s1", options: five });
  const c = await card(t, held());
  const row = () => c.host.querySelector(".perm-b");
  row().dispatchEvent(mini.makeEvent("pointerenter")); c.set(full); assert.deepEqual(c.names(), ["Allow once", "Deny"]);
  row().dispatchEvent(mini.makeEvent("pointerleave")); assert.deepEqual(c.names(), five.map((o) => o.label));
  c.numbered()[1].click(); await tick(); assert.deepEqual(c.sent, []);
  clock += 600; c.numbered()[3].click(); await tick();
  assert.deepEqual([c.sent[0].n, c.sent[0].label, c.sent[0].sig], [4, "Show a dry run first", "s1"]);
});

test("a menu that cannot be drawn says so in one sentence; the next screen prompt is never taken for the one answered", async (t) => {
  const c = await card(t, screen({ options: [], sig: "s0", screen: true, note: "This menu can't be shown here. Answer it in the terminal." }));
  assert.equal(c.numbered().length, 0); assert.ok(c.text().includes("This menu can't be shown here. Answer it in the terminal."), c.text());
  const s = await card(t, screen({ screen: true, sig: "s1" })); s.numbered()[0].click(); await tick();
  s.set(screen({ screen: true, sig: "s2" })); assert.equal(s.numbered().length, 2); assert.ok(s.numbered().every((b) => !b.disabled));
});

test("with a Deny answer the composer is the only text field: empty does nothing, Enter or Deny and send denies with the text", async (t) => {
  const c = await card(t, held());
  assert.equal(c.host.querySelectorAll("input, textarea").length, 0, "no second field on the card");
  assert.equal(c.box.placeholder, "Or tell Claude what to do instead");
  assert.equal(c.send.textContent, "Deny and send"); assert.ok(c.send.classList.contains("send--deny")); assert.equal(c.send.disabled, true);
  mini.key(c.box, "Enter"); await tick(); assert.deepEqual(c.sent, []);
  c.type("use pnpm"); assert.equal(c.send.disabled, false);
  mini.key(c.box, "Enter", { repeat: true }); await tick(); assert.deepEqual(c.sent, [], "a held-down Enter does nothing");
  mini.key(c.box, "Enter"); await tick();
  assert.equal(c.sent[0].n, 2); assert.equal(c.sent[0].note, "use pnpm"); assert.deepEqual(c.queued, []); assert.deepEqual(c.messages, []);
  assert.equal(c.composer.getText(), ""); assert.equal(c.send.getAttribute("aria-label"), "Send"); assert.ok(!c.send.classList.contains("send--deny"));
});

test("an old draft is never sent by an accidental Enter: it takes a new text or the button, and stays after Allow", async (t) => {
  const c = await card(t, held(), { draft: "half a message" });
  mini.key(c.box, "Enter"); await tick(); assert.deepEqual(c.sent, []); assert.match(c.flashed[0], /before the question/);
  c.numbered()[0].click(); await tick(); c.set(null);
  assert.equal(c.composer.getText(), "half a message"); assert.equal(c.send.textContent, ""); assert.equal(c.send.disabled, false);
  mini.key(c.box, "Enter"); assert.deepEqual(c.messages, ["half a message"], "the composer is itself again");
  const e = await card(t, held(), { draft: "old" }); for (const more of ["old,", "old, edited"]) { e.type(more); mini.key(e.box, "Enter"); await tick(); assert.deepEqual(e.sent, [], "still the text from before the question"); }
  e.send.click(); await tick(); assert.equal(e.sent[0].note, "old, edited");
  const f = await card(t, held(), { draft: "old" }); f.type("use pnpm"); mini.key(f.box, "Enter"); await tick(); assert.equal(f.sent[0].note, "use pnpm", "a new text is a note");
  const g = await card(t, held(), { draft: "run the tests and then" }); g.composer.dropText("run the tests"); assert.equal(g.composer.getText(), "and then"); mini.key(g.box, "Enter"); await tick(); assert.deepEqual(g.sent, [], "what is left of it is guarded too");
  const b = await card(t, held(), { draft: "old" }); b.send.click(); await tick(); assert.equal(b.sent[0].note, "old");
  const n = await card(t, held()); n.type("typed for the first"); n.set(held({ at: 9 })); mini.key(n.box, "Enter"); await tick(); assert.deepEqual(n.sent, [], "a new question guards the text again");
});

test("what the composer said about the card goes when the card goes, and nothing else does", async (t) => {
  const c = await card(t, held(), { draft: "half a message" });
  mini.key(c.box, "Enter"); const hint = c.flashed[0]; assert.match(hint, /before the question/); assert.deepEqual(c.kinds, [""]);
  c.set(null); assert.deepEqual(c.kinds, ["", "clear"]); assert.equal(c.flashed[1], hint);
  c.set(held({ at: 9 })); c.set(null); assert.equal(c.kinds.length, 2, "nothing was said about this one");
});

test("the way to the terminal is also an icon in the title row (a phone), and only short answers may share a row", async (t) => {
  const c = await card(t, screen({ options: [YES, { n: 2, label: "Yes, and don't ask again for: node *", choice: "allow_task" }, { ...NO, n: 3 }] }));
  const icon = c.host.querySelector(".tneeds-h .perm-termi"); assert.equal(icon.getAttribute("aria-label"), "Answer in the terminal"); icon.click(); assert.deepEqual(c.tabs, ["term"]);
  assert.deepEqual(c.numbered().map((b) => b.classList.contains("is-long")), [false, true, false]); assert.deepEqual(c.names(), ["Yes", "Always allow node *", "No"], "the terminal's order");
});

test("a note is sent with the denial in one request; the box keeps the text unless the server says it went in", async (t) => {
  const old = await card(t, screen(), { call: () => null }); old.type("no thanks"); old.send.click(); await tick();
  assert.deepEqual(old.queued, ["no thanks"]); assert.deepEqual(old.cancelled, ["q1"]); assert.equal(old.composer.getText(), "no thanks", "an older server: the note is queued and taken back");
  const failed = await card(t, screen({ notes: true }), { call: () => null }); failed.type("no thanks"); failed.send.click(); await tick();
  assert.equal(failed.sent[0].note, "no thanks"); assert.deepEqual(failed.queued, []); assert.equal(failed.composer.getText(), "no thanks");
  const kept = await card(t, held(), { call: () => ({ type: "v2_term_ack", undelivered: "the terminal was not ready for the note" }) }); kept.type("no thanks"); kept.send.click(); await tick();
  assert.equal(kept.composer.getText(), "no thanks");
  const went = await card(t, screen({ notes: true })); went.type("no thanks"); went.send.click(); await tick(); went.set(null);
  assert.equal(went.composer.getText(), ""); assert.equal(went.text(), "Denied. Claude is carrying on.");
});

test("a screen prompt never takes its command from a call that runs other tools: the request the server knows, else the dialog's own words", async () => {
  const { permView } = await imp("lib/permView.js");
  const at = (needs, ...blocks) => permView({ needs, items: [msg(...blocks)] });
  const repl = call("REPL", { code: "await tools.Bash({command: 'ls'})" }), dialog = "Bash command\nls";
  const own = at(screen({ tool: "Bash", input: { command: "ls" } }), repl);
  assert.equal(own.title, "Run this command?"); assert.equal(own.body.command, "ls");
  for (const blocks of [[repl], [call("Bash", { command: "rm -r build" })]]) {
    const v = at(screen({ dialog }), ...blocks); assert.equal(v.title, "Do you want to proceed?"); assert.equal(v.body.text, dialog); assert.equal(v.cut, false);
  }
  assert.equal(at(screen({ dialog }), call("Bash", { command: "ls" })).title, "Run this command?");
});

test("only text goes with a denial: attaching and commands are off; a prompt with no Deny keeps the normal composer", async (t) => {
  const c = await card(t, held());
  const btn = (sel) => c.composer.el.querySelector(sel);
  assert.equal(btn(".c-att").disabled, true); assert.match(btn(".c-att").title, /can't go with a denial/);
  assert.equal(btn(".c-sl").disabled, true);
  await c.composer.addFiles([{ name: "a.txt", size: 1 }]); assert.match(c.flashed.at(-1), /can't go with a denial/);
  c.type("/compact"); c.send.click(); await tick(); assert.deepEqual(c.sent, []); assert.match(c.flashed.at(-1), /Commands can't go/);
  c.type("x".repeat(2001)); c.send.click(); await tick(); assert.deepEqual(c.sent, []);
  const p = await card(t, held({ options: [YES] }));
  assert.equal(p.send.textContent, ""); assert.equal(p.composer.el.querySelector(".c-att").disabled, false);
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
