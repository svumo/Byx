// Pure logic of the v2 console (web/src/lib): accent engine, markdown parser and sidebar grouping.
// The modules are ES modules and DOM-free, so they are loaded with a dynamic import() from this CommonJS test.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

// ---- accent
test("tok: every preset (and awkward colours) gives text at least 4.5:1 on the accent (white, or ink on a bright colour), and the derived tints exist", async () => {
  const { tok, PRESETS, DEFAULT_ACCENT } = await lib("accent.js");
  for (const hex of [...PRESETS.map((p) => p.hex), "#ffff00", "#ffffff", "#00ff88", "#000000"]) {
    const t = tok(hex);
    assert.ok(t.contrast >= 4.5, hex + " -> " + t.contrast);
    assert.ok(t.onAcc === "#ffffff" || t.onAcc === "#0a0a0a", hex + " onAcc " + t.onAcc);
    for (const k of ["acc", "accl", "accbg", "run"]) assert.match(t[k], /^#[0-9a-f]{6}$/, hex + " " + k);
  }
  assert.equal(tok("not a colour").acc, tok(DEFAULT_ACCENT).acc, "bad input falls back to the default accent");
});

test("tok: a colour that already passes is left alone; a bright colour keeps its colour and gets ink text; a mid colour is darkened for white text", async () => {
  const { tok } = await lib("accent.js");
  assert.equal(tok("#0f7a70").acc, "#0f7a70");
  const y = tok("#ffff00"); assert.equal(y.acc, "#ffff00"); assert.equal(y.onAcc, "#0a0a0a");
  const m = tok("#b4690e"); assert.notEqual(m.acc, "#b4690e"); assert.equal(m.onAcc, "#ffffff");
});

test("accent storage tolerates a missing or throwing localStorage", async () => {
  const { loadAccent, saveAccent, DEFAULT_ACCENT } = await lib("accent.js");
  const boom = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.equal(loadAccent(boom), DEFAULT_ACCENT); saveAccent(boom, "#4a62e0");
  const mem = new Map(), ls = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  saveAccent(ls, "#4a62e0"); assert.equal(loadAccent(ls), "#4a62e0");
  mem.set("byx.v2.accent", "javascript:alert(1)"); assert.equal(loadAccent(ls), DEFAULT_ACCENT, "garbage in storage is ignored");
});

// ---- markdown
test("parseMarkdown: paragraphs, inline code and bold, fences (language line dropped) and tables", async () => {
  const { parseMarkdown } = await lib("markdown.js");
  const b = parseMarkdown("Hello **world** and `x`\n\nSecond\n\n```js\nconst a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n");
  assert.equal(b[0].type, "p"); assert.deepEqual(b[0].inlines.map((i) => i.t), ["text", "b", "text", "code"]);
  assert.equal(b[1].type, "p");
  assert.deepEqual(b[2], { type: "code", text: "const a = 1;", lang: "js" });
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

test("parseMarkdown: headings, lists (nested, numbered, tasks), quotes, rules, links (only http(s) and mailto), italic and strike", async () => {
  const { parseMarkdown, parseInline } = await lib("markdown.js");
  const b = parseMarkdown("## Plan\nIntro:\n- one\n  - deeper\n- [x] done\n\n3. c\n4. d\n\n> said **it**\n\n---\nend");
  assert.deepEqual(b.map((x) => x.type), ["h", "p", "ul", "ol", "quote", "hr", "p"]);
  assert.equal(b[0].level, 2); assert.deepEqual(b[2].items.map((i) => [i.depth, i.task]), [[0, null], [1, null], [0, true]]); assert.equal(b[3].start, 3);
  assert.equal(b[4].blocks[0].inlines[1].t, "b");
  assert.deepEqual(parseInline("see [docs](https://x.y/z) or https://a.b/c.").map((x) => x.t), ["text", "a", "text", "a", "text"]);
  assert.deepEqual(parseInline("[bad](javascript:alert)").map((x) => x.t), ["text"], "a script link is plain text");
  assert.deepEqual(parseInline("*it* ~~gone~~ snake_case_name 2*3*4").map((x) => x.t), ["i", "text", "s", "text"]);
});

// A bare-bones element tree: renderMarkdown takes the DOM helper as an argument, so the rendering can be checked here without a browser.
function fakeH() {
  return (tag, props, ...kids) => {
    const el = { tag, props: props || {}, kids: [], listeners: {}, textContent: "", addEventListener(e, f) { this.listeners[e] = f; }, append(...k) { this.kids.push(...k.flat(Infinity).filter((x) => x != null && x !== false)); } };
    el.append(...kids); return el;
  };
}
const walk = (el, out = []) => { if (el && typeof el === "object") { out.push(el); (el.kids || []).forEach((k) => walk(k, out)); } return out; };
const textOf = (el) => (typeof el === "string" ? el : (el.kids || []).map(textOf).join(""));

test("renderMarkdown: task list boxes, a quote, and a fenced block with a Copy button that copies exactly the code", async () => {
  const { renderMarkdown } = await lib("markdown.js"), h = fakeH(), box = h("div");
  renderMarkdown(h, box, "- [x] done\n- [ ] todo\n\n> quoted\n\n```js\nconst a = 1;\nconst b = 2;\n```\n\nSee [docs](https://example.com) and *this*.");
  const all = walk(box), cls = (c) => all.filter((e) => String(e.props.class || "").split(" ").includes(c));
  assert.deepEqual(cls("md-box").map((e) => !!String(e.props.class).includes(" on")), [true, false], "one ticked box, one empty");
  assert.equal(all.filter((e) => e.tag === "li" && String(e.props.class || "").includes("md-task")).length, 2);
  assert.equal(all.filter((e) => e.tag === "blockquote").length, 1); assert.equal(textOf(all.find((e) => e.tag === "blockquote")), "quoted");
  const code = cls("md-code")[0]; assert.ok(code, "a code block"); assert.equal(textOf(cls("md-code-h")[0]).startsWith("js"), true, "the language is named");
  const copy = all.find((e) => e.tag === "button" && e.props.class === "md-copy"); assert.ok(copy, "a copy button");
  let copied = null; Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async (t) => { copied = t; } } }, configurable: true });
  copy.listeners.click(); await new Promise((r) => setTimeout(r, 5));
  assert.equal(copied, "const a = 1;\nconst b = 2;"); assert.equal(copy.textContent, "Copied");
  const link = all.find((e) => e.tag === "a"); assert.equal(link.props.href, "https://example.com"); assert.equal(link.props.rel, "noopener noreferrer");
  assert.ok(all.some((e) => e.tag === "em" && textOf(e) === "this"));
});

// ---- the live working line (ui/termChat.js createRunTail)
test("createRunTail: a pulsing dot, Working while a tool runs (the card above names it) or a changing word, and the elapsed time; it stops its timer once it leaves the page", async (t) => {
  const mkNode = (tag) => ({ tag, nodeType: 1, className: "", style: {}, dataset: {}, kids: [], textContent: "", isConnected: true, offsetWidth: 0, attrs: {},
    classList: { add() {}, remove() {} }, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {}, append(...k) { this.kids.push(...k); } });
  globalThis.document = { createElement: mkNode, createTextNode: (s) => ({ nodeType: 3, textContent: String(s) }) };
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const { createRunTail } = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "ui", "termChat.js")).href);
  const tail = createRunTail(), [dot, word, time] = tail.el.kids;
  assert.match(dot.className, /trun-dot/); assert.equal(tail.el.attrs.role, "status");
  tail.set({ since: 1_000_000 - 65_000, step: { name: "Bash", status: "running", input: { command: "npm test" } } });
  assert.equal(word.textContent, "Working…", "the card above says what runs: not said twice"); assert.equal(time.textContent, "1m 05s");
  t.mock.timers.tick(3000);
  assert.equal(time.textContent, "1m 08s", "the time keeps counting"); assert.equal(word.textContent, "Working…", "while a tool runs, the word stays");
  tail.set({ since: 1_000_000 - 65_000, step: { name: "Poll", status: "running" } });                      // plumbing counts as thinking
  assert.match(word.textContent, /^(Thinking|Working|Pondering|Tinkering|Mulling it over|Piecing it together|Cooking|Figuring it out)…$/);
  tail.el.isConnected = false; t.mock.timers.tick(1000); const frozen = time.textContent; t.mock.timers.tick(5000);
  assert.equal(time.textContent, frozen, "off the page, the timer has stopped");
  delete globalThis.document;
});

// ---- idle timers (B14: a window left open must not wake every second for nothing)
const fakeDom = () => {
  const mkNode = (tag) => ({ tag, nodeType: 1, className: "", style: {}, dataset: {}, kids: [], _t: "", isConnected: true, attrs: {}, content: {},
    get textContent() { return this._t; }, set textContent(s) { this._t = s; if (s === "") this.kids = []; },      // clear() empties the node
    classList: { add() {}, remove() {}, toggle() {} }, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {}, append(...k) { this.kids.push(...k); } });
  globalThis.document = { hidden: false, createElement: (tag) => { const n = mkNode(tag); if (tag === "template") Object.defineProperty(n, "innerHTML", { set() { n.content.firstChild = mkNode("svg"); } }); return n; }, createTextNode: (s) => ({ nodeType: 3, textContent: String(s) }) };
};
const countTimers = (t) => {
  const c = { set: 0, cleared: 0 }, set = globalThis.setInterval, clr = globalThis.clearInterval;
  globalThis.setInterval = (...a) => { c.set++; return set(...a); }; globalThis.clearInterval = (id) => { c.cleared++; return clr(id); };
  t.after(() => { globalThis.setInterval = set; globalThis.clearInterval = clr; delete globalThis.document; });      // also when an assertion fails
  return c;
};
const find = (n, pred) => { if (!n || !n.kids) return null; for (const k of n.kids) { if (pred(k)) return k; const f = find(k, pred); if (f) return f; } return null; };

test("createTermHead: the running clock has a timer only while a turn runs, and an unchanged status is not written again", async (t) => {
  fakeDom(); t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 }); const c = countTimers(t);
  const { createTermHead } = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "ui", "termHead.js")).href);
  let sum = { id: "t1", status: "idle", cwd: "/tmp" };
  const v = { doc: () => ({ stats: null, items: [] }), changed: () => true, narrow: { matches: false }, summary: () => sum, who: () => "Claude", id: () => "t1", key: () => "t1", queue: { size: () => 0 }, zoomLevel: () => 1, zoomTab: () => "chat" };
  const head = document.createElement("div"), hd = createTermHead(v, { head, tabs: null, onTogglePanel() {}, compact: false });
  hd.draw(sum);
  assert.equal(c.set, 0, "an idle chat starts no timer");
  sum = { ...sum, status: "running" }; hd.draw(sum);
  assert.equal(c.set, 1, "a running turn starts the clock");
  const pill = find(head, (k) => /^pill /.test(k.className)), text = pill.kids[1];
  assert.equal(text.textContent, "Running · 0m 00s");
  t.mock.timers.tick(5000); assert.equal(text.textContent, "Running · 0m 05s", "it counts");
  hd.draw(sum); assert.equal(c.set, 1, "drawing again does not start a second timer");
  const text2 = find(head, (k) => /^pill /.test(k.className)).kids[1];
  document.hidden = true; t.mock.timers.tick(3000); assert.equal(text2.textContent, "Running · 0m 05s", "a hidden page is not written to"); document.hidden = false;
  t.mock.timers.tick(1000); assert.equal(text2.textContent, "Running · 0m 09s", "and catches up when it shows again");
  sum = { ...sum, status: "idle" }; t.mock.timers.tick(1000);
  assert.equal(c.cleared, 1, "the turn is over: the timer stops");
  let writes = 0; const txt = find(head, (k) => /^pill /.test(k.className)).kids[1]; let val = txt.textContent;
  Object.defineProperty(txt, "textContent", { get: () => val, set: (x) => { writes++; val = x; } });
  t.mock.timers.tick(10_000); assert.equal(writes, 0, "nothing ticks afterwards");
});

test("outbox: the 1 s pump runs only while a chat has queued messages that can go (not paused, not held by a failed one)", async (t) => {
  fakeDom(); t.mock.timers.enable({ apis: ["setInterval"] }); const c = countTimers(t);
  const { createOutbox } = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "outbox.js")).href);
  let asked = 0;
  const box = createOutbox({ session: require("./helpers/fake-session.js").fakeSession({ call: () => null, terms: () => { asked++; return [{ id: "t1", status: "running", createdAt: 5 }]; } }).session }), q = box.queue;
  box.arm(); t.mock.timers.tick(5000);
  assert.equal(c.set, 0, "an empty queue starts no timer"); assert.equal(asked, 0);
  q.add("t1", { text: "a" }); box.arm(); box.arm(); assert.equal(c.set, 1, "a queued message starts one"); assert.equal(asked, 1, "asked once, for which chat the message is for");
  t.mock.timers.tick(3000); assert.equal(asked, 4, "it pumps every second");
  q.clear("t1"); t.mock.timers.tick(1000); assert.equal(c.cleared, 1, "an empty queue stops it"); t.mock.timers.tick(5000); assert.equal(asked, 5);
  const it = q.add("t1", { text: "b" }).item; box.arm(); assert.equal(c.set, 2, "and the next queued message starts it again");
  q.pause("t1"); t.mock.timers.tick(1000); assert.equal(c.cleared, 2, "Stop pauses the queue: the timer stops"); box.arm(); assert.equal(c.set, 2, "and a redraw does not start it");
  q.resume("t1"); box.arm(); assert.equal(c.set, 3, "resume starts it");
  q.begin("t1", it.qid); q.fail("t1", it.qid, "no"); t.mock.timers.tick(1000); assert.equal(c.cleared, 3, "a failed message holds the queue: the timer stops"); box.arm(); assert.equal(c.set, 3);
  q.resume("t1"); box.arm(); assert.equal(c.set, 4, "Retry starts it");
});

// ---- grouping
const projects = [{ name: "byx", path: "C:\\Users\\you\\projects\\byx", branch: "main" }, { name: "example", path: "C:\\Users\\you\\projects\\example" }, { name: "empty", path: "C:\\Users\\you\\projects\\empty" }];

test("projectOf: matches by folder or sub-folder, longest wins, never by a shared name prefix", async () => {
  const { projectOf } = await lib("group.js");
  assert.equal(projectOf("c:/users/you/projects/byx/web", projects).name, "byx");
  assert.equal(projectOf("C:\\Users\\you\\projects\\example", projects).name, "example", "example is not Byx");
  assert.equal(projectOf("C:\\Users\\you\\projects\\byx-x", projects), null);
  assert.equal(projectOf("", projects), null);
});

test("groupSessions: groups by project, newest first, other folders apart, projects with no chat listed as empty", async () => {
  const { groupSessions, statusOf } = await lib("group.js");
  const s = [
    { id: "1", cwd: "C:\\Users\\you\\projects\\byx", lastAt: 100, alive: true, running: false },
    { id: "2", cwd: "C:\\Users\\you\\projects\\byx\\web", lastAt: 300, alive: true, running: true },
    { id: "3", cwd: "D:\\projects\\scratch", lastAt: 200, alive: true },
    { id: "4", cwd: "C:\\Users\\you\\projects\\example", lastAt: 50, alive: false },
  ];
  const m = groupSessions(s, projects);
  assert.deepEqual(m.groups.map((g) => g.name), ["byx", "example"]);
  assert.deepEqual(m.groups[0].sessions.map((x) => x.id), ["2", "1"]);
  assert.deepEqual(m.others.map((g) => g.name), ["scratch"]);
  assert.deepEqual(m.empty.map((p) => p.name), ["empty"]);
  assert.equal(statusOf(s[1]), "running"); assert.equal(statusOf(s[0]), "idle"); assert.equal(statusOf(s[3]), "stopped");
  assert.equal(statusOf({ id: "tx", cstatus: "idle" }), "idle", "not ready unless the seen tracker says so (test/v2-seen.test.js)");
});

test("foldChats: the newest 3, plus running or waiting chats, anything active in the last 15 minutes, and the open chat; the rest fold", async () => {
  const { foldChats } = await lib("group.js");
  const NOW = 10_000_000, MIN = 60_000;
  const mk = (id, ageMin, extra = {}) => ({ id, lastAt: NOW - ageMin * MIN, alive: true, running: false, ...extra });
  const six = [mk("a", 60), mk("b", 120), mk("c", 180), mk("d", 240), mk("e", 300), mk("f", 360)];      // newest first, all old
  let f = foldChats(six, { now: NOW });
  assert.deepEqual(f.shown.map((s) => s.id), ["a", "b", "c"]); assert.equal(f.hidden, 3);
  f = foldChats([mk("a", 60), mk("b", 120), mk("c", 180), mk("d", 240, { running: true }), mk("e", 300, { cstatus: "needs_you" }), mk("f", 360)], { now: NOW });
  assert.deepEqual(f.shown.map((s) => s.id), ["a", "b", "c", "d", "e"], "running and needs-you chats are never folded"); assert.equal(f.hidden, 1);
  f = foldChats([mk("a", 1), mk("b", 2), mk("c", 3), mk("d", 14), mk("e", 16), mk("f", 400)], { now: NOW });
  assert.deepEqual(f.shown.map((s) => s.id), ["a", "b", "c", "d"], "14 minutes is recent, 16 is not"); assert.equal(f.hidden, 2);
  f = foldChats([mk("a", 60), mk("b", 120), mk("c", 180), mk("d", 240, { alive: false, lastAt: NOW - 5 * MIN })], { now: NOW });
  assert.equal(f.hidden, 0, "a chat that stopped 5 minutes ago is still shown");
  f = foldChats(six, { now: NOW, openId: "e" });
  assert.deepEqual(f.shown.map((s) => s.id), ["a", "b", "c", "e"], "the chat that is open stays visible"); assert.equal(foldChats(six.slice(0, 3), { now: NOW }).hidden, 0);
  f = foldChats(six, { now: NOW, openIds: ["e", "f"] });
  assert.deepEqual(f.shown.map((s) => s.id), ["a", "b", "c", "e", "f"], "every chat open in a split window stays visible");
  assert.equal(foldChats([], { now: NOW }).hidden, 0); assert.deepEqual(foldChats(null).shown, []);
});

test("filterGroups keeps a whole group when its project name matches, else only matching chats", async () => {
  const { groupSessions, filterGroups } = await lib("group.js");
  const m = groupSessions([{ id: "1", name: "Fix usage", cwd: projects[0].path, lastAt: 1 }, { id: "2", name: "Other", cwd: projects[0].path, lastAt: 2 }], projects);
  assert.equal(filterGroups(m, "byx").groups[0].sessions.length, 2);
  assert.deepEqual(filterGroups(m, "usage").groups[0].sessions.map((x) => x.id), ["1"]);
  assert.equal(filterGroups(m, "zzz").groups.length, 0);
  assert.equal(filterGroups(m, "").groups.length, 1);
});

test("meterLevel stays grey until 75% (the spend meter in the Context tab uses it)", async () => {
  const { meterLevel } = await lib("group.js");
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

test("changelog: #/changelog is a route, every entry is well formed, and entries group by date newest first", async () => {
  const { parseRoute } = await lib("group.js");
  assert.equal(parseRoute("#/changelog").dest, "changelog");
  const { CHANGELOG, KIND_LABEL, groupByDate } = await lib("changelog.js");
  assert.ok(CHANGELOG.length > 0);
  for (const e of CHANGELOG) {
    assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/, e.text);
    assert.ok(KIND_LABEL[e.kind], "known kind: " + e.kind);
    assert.ok(e.text && e.text.length > 5);
    if (e.pr !== undefined) assert.ok(Number.isInteger(e.pr) && e.pr > 0);
  }
  const days = groupByDate().map((g) => g.date);
  assert.deepEqual(days, [...new Set(days)], "one group per date");
  assert.deepEqual([...days].sort().reverse(), days, "newest date first");
  assert.equal(groupByDate().reduce((n, g) => n + g.items.length, 0), CHANGELOG.length);
});

// ---- sidebar project order
test("projects: applyOrder, shiftKey and moveBefore keep the saved order and never lose a project", async () => {
  const { applyOrder, shiftKey, moveBefore, projectItems } = await lib("group.js");
  const items = ["a", "b", "c", "d"].map((key) => ({ key }));
  assert.deepEqual(applyOrder(items, []).map((i) => i.key), ["a", "b", "c", "d"], "no saved order: default order");
  assert.deepEqual(applyOrder(items, ["c", "a"]).map((i) => i.key), ["b", "d", "c", "a"], "keys the saved order does not know are new: on top in default order, then the saved ones");
  assert.deepEqual(applyOrder(items, ["gone", "d"]).map((i) => i.key), ["a", "b", "c", "d"], "a saved key that no longer exists is ignored");
  assert.deepEqual(shiftKey(["a", "b", "c"], "b", -1), ["b", "a", "c"]);
  assert.deepEqual(shiftKey(["a", "b", "c"], "b", 1), ["a", "c", "b"]);
  assert.deepEqual(shiftKey(["a", "b", "c"], "a", -1), ["a", "b", "c"], "top stays at the top");
  assert.deepEqual(shiftKey(["a", "b", "c"], "c", 1), ["a", "b", "c"], "bottom stays at the bottom");
  assert.deepEqual(moveBefore(["a", "b", "c", "d"], "d", "b"), ["a", "d", "b", "c"]);
  assert.deepEqual(moveBefore(["a", "b", "c", "d"], "a", null), ["b", "c", "d", "a"], "null drops it last");
  assert.deepEqual(moveBefore(["a", "b"], "a", "a"), ["a", "b"]);
  const model = { groups: [{ key: "c:/x", name: "x", path: "C:/x", project: true, sessions: [1] }], empty: [{ name: "y", path: "C:/Y" }] };
  assert.deepEqual(projectItems(model).map((i) => i.key), ["c:/x", "c:/y"], "chat groups first, then projects with no chat, keyed the same way");
});

test("Desktop idle: the caret stops blinking after a few idle seconds and blinks again on a key, a click or a focus change (B14)", async () => {
  const { pathToFileURL } = require("url");
  const C = await import(pathToFileURL(require("path").join(__dirname, "..", "web", "src", "lib", "caretIdle.js")).href);
  const cls = new Set(), handlers = {};
  const doc = {
    documentElement: { classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) } },
    addEventListener: (ev, fn) => { handlers[ev] = fn; }, removeEventListener: (ev) => { delete handlers[ev]; },
  };
  let now = 0, seq = 0; const timers = new Map();
  const win = { setTimeout: (fn, ms) => { timers.set(++seq, { fn, at: now + ms }); return seq; }, clearTimeout: (id) => timers.delete(id) };
  const advance = (ms) => { now += ms; for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); } };
  const stop = C.caretIdle(doc, win, 5000);
  assert.deepEqual(Object.keys(handlers).sort(), ["focusin", "input", "keydown", "pointerdown"]);
  advance(4999); assert.equal(cls.has("caret-idle"), false);
  advance(1); assert.equal(cls.has("caret-idle"), true, "idle after 5 s");
  handlers.keydown(); assert.equal(cls.has("caret-idle"), false, "a key brings the blink back");
  advance(3000); handlers.pointerdown(); advance(3000); assert.equal(cls.has("caret-idle"), false, "each wake starts the wait again");
  advance(2000); assert.equal(cls.has("caret-idle"), true);
  assert.equal(timers.size, 0, "no timer runs while idle: nothing wakes the window");
  stop(); assert.equal(cls.has("caret-idle"), false); assert.deepEqual(Object.keys(handlers), []);
  const fs = require("fs"), path = require("path");
  assert.match(fs.readFileSync(path.join(__dirname, "..", "web", "src", "shell.css"), "utf8"), /\.caret-idle textarea, \.caret-idle input, \.caret-idle \[contenteditable\] \{ caret-animation: manual; \}/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "web", "src", "main.js"), "utf8"), /if \(transportMode\(\) === "desktop"\) caretIdle\(document, window\);/, "Desktop only");
});
