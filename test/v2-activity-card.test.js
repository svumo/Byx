// The activity card in the chat (web/src/ui/termChat.js createTermLog): updated row by row, keeping what the person opened.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);

const use = (id, name, input, extra = {}) => ({ type: "tool_use", id, name, input, label: "", status: "done", result: { text: "ok", isError: false }, ...extra });
const running = (id, name, input, extra) => use(id, name, input, { status: "running", result: null, ...extra });
const entry = (...steps) => ({ kind: "tools", key: "tools:" + steps[0].id, steps, src: steps });

async function setup(t) {
  const restore = dom.install(); t.after(restore);
  const { createTermLog } = await imp("ui/termChat.js");
  const log = createTermLog({ media: () => {} });
  log.el.isConnected = true; document.body.append(log.el);
  const rows = () => log.el.querySelectorAll("details.tact-row");
  return { log, rows, row: (k) => log.el.querySelector('[data-key="' + k + '"]') };
}
const toggle = (d, open) => { if (open) d.setAttribute("open", ""); else d.removeAttribute("open"); d.open = open; d.dispatchEvent(dom.makeEvent("toggle")); };

test("a new step leaves the other row nodes as they are, and open rows and items stay open", async (t) => {
  const { log, row } = await setup(t);
  const a = use("1", "Read", { file_path: "/w/a.js" }), b = use("2", "Edit", { file_path: "/w/b.js", old_string: "x", new_string: "y" });
  log.sync([entry(a, b)], null);
  const card = log.el.querySelector(".tact"), read = row("read"), edit = row("edit");
  assert.equal(read.querySelectorAll(".tstep").length, 0, "items are built when a row is first opened");
  toggle(read, true); const item = read.querySelector(".tstep"); item.setAttribute("open", "");
  log.sync([entry(a, b, use("3", "Bash", { command: "ls" }))], null);
  assert.equal(log.el.querySelector(".tact"), card); assert.equal(row("read"), read); assert.equal(row("edit"), edit);
  assert.equal(read.querySelector(".tstep"), item); assert.ok(item.hasAttribute("open")); assert.equal(read.open, true);
  log.sync([entry(a, b, use("4", "Read", { file_path: "/w/c.js" }))], null);
  assert.equal(row("read"), read); assert.equal(read.querySelector(".tstep"), item); assert.equal(read.querySelectorAll(".tstep").length, 2);
});

test("a failure that arrives while the chat is on screen opens its row once, and it stays closed after the person closes it", async (t) => {
  const { log, row } = await setup(t);
  const ok = use("0", "Bash", { command: "ls" }), bad = use("1", "Bash", { command: "npm test" }, { status: "error", result: { text: "boom", isError: true } });
  log.sync([entry(ok)], null, { live: true });
  assert.equal(row("run").open, undefined, "nothing failed: closed");
  log.sync([entry(ok, bad)], null, { live: true });
  const run = row("run"); assert.equal(run.open, true, "the failure arrived on screen"); assert.equal(run.querySelectorAll(".tstep").length, 2);
  toggle(run, false);
  log.sync([entry(ok, bad, use("2", "Bash", { command: "ls" }))], null, { live: true });
  assert.equal(row("run"), run); assert.equal(run.open, false);
  // a new card that arrives with its failure, in the turn the chat is working on
  const later = { kind: "tools", key: "tools:9", steps: [use("9", "Read", { file_path: "/w/gone.js" }, { status: "error", result: { text: "no such file", isError: true } })] };
  log.sync([entry(ok, bad), { kind: "text", key: "x1", text: "hm" }, later], null, { live: true });
  assert.equal(log.el.querySelectorAll(".tact")[1].querySelector('[data-key="read"]').open, true);
});

test("history: a failed row of a chat that is opened again stays closed (red, with its count), also one the person had closed, and older cards paged in", async (t) => {
  const { log, row } = await setup(t);
  const bad = use("1", "Bash", { command: "npm test" }, { status: "error", result: { text: "boom", isError: true } }), ok = use("2", "Bash", { command: "ls" });
  const again = () => { log.reset(); log.sync([entry(bad, ok)], null); return row("run"); };
  for (const live of [false, true]) {
    log.reset(); log.sync([entry(bad, ok)], null, { live });
    const run = row("run");
    assert.notEqual(run.open, true, "closed when the chat opens (live " + live + ")"); assert.equal(run.querySelectorAll(".tstep").length, 0);
    assert.ok(run.classList.contains("bad"), "still red"); assert.equal(run.querySelector(".tact-count").textContent, "1 of 2");
    assert.notEqual(again().open, true, "and every time it is opened again");
  }
  // an older card loaded later (paging back) is history too
  const old = { kind: "tools", key: "tools:old", steps: [use("o1", "Read", { file_path: "/w/gone.js" }, { status: "error", result: { text: "no", isError: true } })] };
  log.sync([old, { kind: "user", key: "u1", text: "next" }, entry(bad, ok)], null, { live: true });
  assert.notEqual(log.el.querySelectorAll(".tact")[0].querySelector('[data-key="read"]').open, true, "an earlier turn's card");
  // a failure that arrives in a history card after it was drawn still opens
  const run = row("run"); log.sync([old, { kind: "user", key: "u1", text: "next" }, entry(bad, ok, use("3", "Read", { file_path: "/w/x.js" }, { status: "error", result: { text: "no", isError: true } }))], null, { live: true });
  assert.equal(row("read") && log.el.querySelectorAll(".tact")[1].querySelector('[data-key="read"]').open, true, "a new failure on screen opens its own row"); assert.notEqual(run.open, true, "the old one stays as it was");
});

test("a new failure opens a row that already had an older one; without a new one it stays as the person left it", async (t) => {
  const { log, row } = await setup(t);
  const bad = (id) => use(id, "Bash", { command: "npm test " + id }, { status: "error", result: { text: "boom", isError: true } }), ok = (id) => use(id, "Bash", { command: "ls" });
  const show = (...steps) => log.sync([entry(...steps)], null, { live: true });
  show(ok("0")); show(ok("0"), bad("1")); const run = row("run"); assert.equal(run.open, true);
  toggle(run, false); show(ok("0"), bad("1"), ok("2")); assert.equal(run.open, false, "closed for the failure it had");
  show(ok("0"), bad("1"), ok("2"), bad("3")); assert.equal(run.open, true, "a new failure"); assert.equal(run.querySelectorAll(".tstep").length, 4);
  toggle(run, false); show(ok("0"), bad("1"), ok("2"), bad("3"), ok("4")); assert.equal(run.open, false, "closed again for both");
  // history: closed for the failures it was drawn with, open for the next one
  log.reset(); show(bad("1"), ok("2")); const again = row("run"); assert.notEqual(again.open, true);
  show(bad("1"), ok("2"), ok("3")); assert.notEqual(again.open, true);
  show(bad("1"), ok("2"), ok("3"), bad("4")); assert.equal(again.open, true);
});

test("an opened Searched row shows on each search the number of results its output states", async (t) => {
  const { log, row } = await setup(t);
  const grep = (id, pattern, text) => use(id, "Grep", { pattern }, { result: { text, isError: false } });
  log.sync([entry(grep("1", "hidden items", "Found 6 matches\na.js:1"), grep("2", "totalCount", "Found 2 files\na.js"), grep("3", "nothing", "No matches found"))], null);
  const find = row("find"); toggle(find, true);
  const items = find.querySelectorAll(".tstep");
  assert.deepEqual(items.map((d) => { const n = d.querySelector("summary .tact-note"); return n ? n.textContent : null; }), ["6 matches", "2 files", null], "the count the output states, and nothing made up");
  assert.match((await require("fs").promises.readFile(path.join(__dirname, "..", "web", "src", "chat.css"), "utf8")), /\.tact-note \{/);
});

test("live times run on one timer that stops when the work ends or the log leaves the page", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const { log, row } = await setup(t);
  let set = 0, cleared = 0; const s = globalThis.setInterval, c = globalThis.clearInterval;
  globalThis.setInterval = (...a) => { set++; return s(...a); }; globalThis.clearInterval = (id) => { cleared++; return c(id); };
  t.after(() => { globalThis.setInterval = s; globalThis.clearInterval = c; });
  const r = running("1", "Bash", { command: "npm test" }, { startedAt: 990_000 });
  log.sync([entry(r)], null, { live: true });
  const count = row("run").querySelector(".tact-count");
  assert.equal(count.textContent, "10s"); assert.equal(set, 1);
  t.mock.timers.tick(2000); assert.equal(count.textContent, "12s");
  log.el.isConnected = false; t.mock.timers.tick(1000); assert.equal(cleared, 1);
  log.el.isConnected = true; log.sync([entry(r)], null, { live: true }); assert.equal(set, 2);
  log.sync([entry(r)], null, { live: false });
  assert.equal(cleared, 2, "the chat stopped"); assert.equal(row("run").querySelector(".tact-word").textContent, "No result");
});

test("a call an earlier turn left without a result does not start ticking again when the chat works on", async (t) => {
  const { log, row } = await setup(t);
  const lost = running("1", "Bash", { command: "npm test" }, { startedAt: Date.now() - 9000 });
  log.sync([entry(lost), { kind: "user", key: "u", text: "go on", src: [] }], null, { live: true });
  assert.equal(row("run").querySelector(".tact-word").textContent, "No result"); assert.equal(log.el.querySelector(".tact").getAttribute("data-state"), "done");
});

test("clocks: whole seconds, never 60 of them, and not read out by a screen reader", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const { log, row } = await setup(t);
  log.sync([entry(running("1", "Bash", { command: "npm test" }, { startedAt: 1_000_000 - 119_700 }))], null, { live: true });
  assert.equal(row("run").querySelector(".tact-count").textContent, "1m 59s"); assert.equal(row("run").querySelector(".tact-count").getAttribute("aria-live"), "off");
  assert.equal(log.el.querySelector(".tact-top .tact-t").getAttribute("aria-live"), "off");
  log.sync([entry(use("1", "Bash", { command: "npm test" }, { startedAt: 1, endedAt: 119_701 }))], null, { live: true });
  row("run").setAttribute("open", ""); toggle(row("run"), true);
  assert.equal(row("run").querySelector(".tstep .tact-t").textContent, "2m 00s");
  log.sync([], null);
});

test("Agents: the hidden subagent messages are counted on the Agents row, or on the top line without one", async (t) => {
  const { log, row } = await setup(t);
  const task = use("1", "Task", { description: "look around" }), read = use("2", "Read", { file_path: "/w/a.js" });
  log.sync([{ ...entry(task, read), side: 3 }, { ...entry(use("9", "Read", { file_path: "/w/b.js" })), side: 2 }], null);
  assert.equal(row("agent").querySelector(".tact-count").textContent, "1 agent · +3 subagent");
  const tops = log.el.querySelectorAll(".tact-side").map((x) => x.textContent); assert.deepEqual(tops, ["", "+2 subagent"]);
});

test("questions, plans, denied tags, input and output can all be reached from their row; items without the new fields draw", async (t) => {
  const { log, row } = await setup(t);
  const plan = use("1", "ExitPlanMode", { plan: "Step one" }), no = use("2", "Bash", { command: "rm x" }, { status: "error", result: { text: "refused", isError: true, decision: "denied" } });
  const ask = use("3", "AskUserQuestion", { questions: [{ question: "Which one?", header: "Pick", options: [{ label: "A" }, { label: "B" }] }] }), old = use("4", "mcp__docs__find", { q: "x" });
  log.sync([entry(plan, no, ask, old)], null);
  for (const k of ["other", "run", "mcp:docs"]) { row(k).setAttribute("open", ""); toggle(row(k), true); }
  assert.match(row("other").textContent, /Step one/); assert.match(row("other").textContent, /Which one\?/);
  assert.equal(row("run").querySelector(".tdec--no").textContent, "denied"); assert.match(row("run").textContent, /rm x[\s\S]*refused/);
  assert.equal(row("mcp:docs").querySelector(".tact-word").textContent, "docs"); assert.equal(row("mcp:docs").querySelector(".tstep .tact-t").textContent, "", "no time: none shown");
});

test("a script in an earlier card is what the chat is doing while the last card only polls", async (t) => {
  const { log } = await setup(t); t.after(() => log.reset());      // its clock would keep the test process alive
  const s = use("1", "REPL", { code: "x" }, { script: { state: "running" }, startedAt: Date.now() - 3000 });
  log.sync([entry(s), { kind: "text", key: "t", text: "Waiting for it", src: [] }, entry(running("2", "Poll", {}))], null, { live: true });
  assert.deepEqual(log.el.querySelectorAll(".tact-head").map((x) => x.textContent), ["Running a script", "Running a script"]);
});

test("a killed script's opened item says Stopped", async (t) => {
  const { log, row } = await setup(t);
  log.sync([entry(use("1", "REPL", { code: "x" }, { script: { state: "running" }, startedAt: 1 }))], null, { live: false });
  row("run").setAttribute("open", ""); toggle(row("run"), true);
  assert.equal(row("run").querySelector(".tstep .tact-t").textContent, "Stopped"); assert.equal(row("run").querySelector(".tglyph").textContent, "–");
});

test("an Edited row with a failed and a finished edit shows how many failed and the +/- counts", async (t) => {
  const { log, row } = await setup(t);
  const ok = use("1", "Edit", { file_path: "/w/a.js" }, { lines: { add: 12, del: 4 } }), bad = use("2", "Edit", { file_path: "/w/b.js" }, { status: "error", result: { text: "no match", isError: true } });
  log.sync([entry(ok, bad)], null);
  assert.equal(row("edit").querySelector(".tact-count").textContent, "1 of 2 failed · +12 −4");
  log.sync([entry(ok)], null);
  assert.equal(row("edit").querySelector(".tact-count").textContent, "+12 −4");
});

test("a card with only finished Poll calls and hidden subagent messages does not say Finished while the chat works", async (t) => {
  const { log } = await setup(t);
  const e = { ...entry(use("1", "Poll", {}), use("2", "ToolSearch", {})), side: 2 }, card = () => log.el.querySelector(".tact"), head = () => log.el.querySelector(".tact-head").textContent;
  log.sync([e], null, { live: true });
  assert.equal(head(), "Working"); assert.equal(card().getAttribute("data-state"), "working");
  log.sync([e], null, { live: false });
  assert.equal(head(), "Finished"); assert.equal(card().getAttribute("data-state"), "done");
});

test("the headline folds its rows: a finished card is folded by itself and says what it did, a tap or Enter opens it, and the person's choice stays", async (t) => {
  const { log, rows } = await setup(t);
  const a = use("1", "Read", { file_path: "/w/a.js" }), b = use("2", "Grep", { pattern: "x" });
  log.sync([entry(a, b)], null);
  const card = log.el.querySelector(".tact"), top = card.querySelector(".tact-top"), sub = card.querySelector(".tact-sub");
  assert.equal(card.getAttribute("data-state"), "done"); assert.ok(card.classList.contains("tact--shut"), "finished: folded");
  assert.equal(top.getAttribute("role"), "button"); assert.equal(top.getAttribute("tabindex"), "0"); assert.equal(top.getAttribute("aria-expanded"), "false");
  assert.equal(sub.textContent, rows().map((r) => r.querySelector(".tact-word").textContent).join(", "), "folded, the headline names the kinds of work"); assert.match(sub.textContent, /^\S+, \S+$/);
  assert.equal(rows().length, 2, "the rows are still there, only hidden");
  top.click();
  assert.ok(!card.classList.contains("tact--shut")); assert.equal(top.getAttribute("aria-expanded"), "true"); assert.equal(sub.textContent, "", "open: the rows say it");
  log.sync([entry(a, b, use("3", "Bash", { command: "ls" }))], null);
  assert.ok(!card.classList.contains("tact--shut"), "the person opened it: it stays open when the card is drawn again");
  const enter = dom.makeEvent("keydown", { key: "Enter" }); top.dispatchEvent(enter);
  assert.ok(card.classList.contains("tact--shut")); assert.equal(enter.defaultPrevented, true); assert.equal(top.getAttribute("aria-expanded"), "false");
  top.dispatchEvent(dom.makeEvent("keydown", { key: " " })); assert.ok(!card.classList.contains("tact--shut"), "Space too");
  top.dispatchEvent(dom.makeEvent("keydown", { key: "a" })); assert.ok(!card.classList.contains("tact--shut"), "another key does nothing");
});

test("a card that works is open and folds by itself when the work is over; one that failed stays open; one the person folded stays folded while it works", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });      // (a working card ticks: no real timer is left behind)
  const { log } = await setup(t);
  const a = use("1", "Read", { file_path: "/w/a.js" }), run = running("2", "Bash", { command: "npm test" }), card = () => log.el.querySelector(".tact"), shut = () => card().classList.contains("tact--shut");
  log.sync([entry(a, run)], null, { live: true });
  assert.equal(card().getAttribute("data-state"), "working"); assert.equal(shut(), false, "working: open"); assert.equal(card().querySelector(".tact-top").getAttribute("aria-expanded"), "true");
  log.sync([entry(a, use("2", "Bash", { command: "npm test" }))], null, { live: false });
  assert.equal(card().getAttribute("data-state"), "done"); assert.equal(shut(), true, "over: folded");

  const F = await setup(t), bad = use("1", "Bash", { command: "npm test" }, { status: "error", result: { text: "boom", isError: true } }), fc = () => F.log.el.querySelector(".tact");
  F.log.sync([entry(bad)], null, { live: false });
  assert.equal(fc().getAttribute("data-state"), "failed"); assert.equal(fc().classList.contains("tact--shut"), false, "failed: open"); assert.match(fc().querySelector(".tact-sub").textContent, /failed/);
  F.log.sync([entry(use("0", "Edit", { file_path: "/w/b.js", old_string: "x", new_string: "y" }))], null, { live: false });
  assert.equal(fc().classList.contains("tact--shut"), true); assert.equal(fc().querySelector(".tact-sub").textContent, "1 file changed", "the card's own line comes before the kinds of work");

  const P = await setup(t), pc = () => P.log.el.querySelector(".tact");
  P.log.sync([entry(a, run)], null, { live: true }); pc().querySelector(".tact-top").click();
  P.log.sync([entry(a, run, running("3", "Read", { file_path: "/w/c.js" }))], null, { live: true });
  assert.equal(pc().getAttribute("data-state"), "working"); assert.equal(pc().classList.contains("tact--shut"), true, "the person folded it");
});

test("a card without rows has nothing to fold: no chevron, never folded", async (t) => {
  const { log } = await setup(t);
  log.sync([{ ...entry(use("1", "Poll", {}), use("2", "ToolSearch", {})), side: 2 }], null, { live: false });
  const card = log.el.querySelector(".tact"), top = card.querySelector(".tact-top");
  assert.equal(card.getAttribute("data-state"), "done"); assert.equal(card.querySelectorAll("details.tact-row").length, 0);
  assert.ok(top.classList.contains("tact-top--none")); assert.ok(!card.classList.contains("tact--shut")); assert.ok(top.querySelector(".tact-chev"));
  for (const a of ["role", "tabindex", "aria-expanded"]) assert.equal(top.hasAttribute(a), false, "not a button: no " + a);
  top.click(); dom.key(top, "Enter"); assert.ok(!card.classList.contains("tact--shut"), "a tap or a key does nothing");
  log.sync([{ ...entry(use("1", "Poll", {}), use("2", "ToolSearch", {}), use("3", "Read", { file_path: "/w/a.js" })), side: 2 }], null, { live: false });
  assert.equal(top.getAttribute("role"), "button", "rows arrived: a button again"); assert.equal(top.getAttribute("tabindex"), "0"); assert.equal(top.getAttribute("aria-expanded"), "false"); assert.ok(!top.classList.contains("tact-top--none"));
  top.click(); assert.equal(top.getAttribute("aria-expanded"), "true");
  log.sync([{ ...entry(use("1", "Poll", {}), use("2", "ToolSearch", {})), side: 2 }], null, { live: false });
  for (const a of ["role", "tabindex", "aria-expanded"]) assert.equal(top.hasAttribute(a), false, "the rows went: no " + a);
  assert.equal(card.querySelector(".tact-sub").getAttribute("aria-live"), "off", "the line a fold writes is not read out");
});

test("a card the person opened never folds by itself: not when it is drawn again, not when its work ends, not when more work comes and ends", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const a = use("1", "Read", { file_path: "/w/a.js" }), run = running("2", "Bash", { command: "npm test" }), ran = use("2", "Bash", { command: "npm test" });
  const { log } = await setup(t), card = () => log.el.querySelector(".tact"), shut = () => card().classList.contains("tact--shut"), top = () => card().querySelector(".tact-top");
  log.sync([entry(a, run)], null, { live: true }); top().click(); assert.equal(shut(), true); top().click(); assert.equal(shut(), false, "folded, then opened again by the person");
  log.sync([entry(a, ran)], null, { live: false });
  assert.equal(card().getAttribute("data-state"), "done"); assert.equal(shut(), false, "the work ended: it stays open");
  log.sync([entry(a, ran, running("3", "Read", { file_path: "/w/c.js" }))], null, { live: true }); assert.equal(shut(), false);
  log.sync([entry(a, ran, use("3", "Read", { file_path: "/w/c.js" }))], null, { live: false }); assert.equal(shut(), false, "more work came and ended: still open");
  assert.equal(top().getAttribute("aria-expanded"), "true");

  const D = await setup(t), dc = () => D.log.el.querySelector(".tact");
  D.log.sync([entry(a, ran)], null); assert.ok(dc().classList.contains("tact--shut")); dc().querySelector(".tact-top").click();
  D.log.sync([entry(a, ran, run)], null, { live: true }); D.log.sync([entry(a, ran, ran)], null, { live: false });
  assert.ok(!dc().classList.contains("tact--shut"), "a finished card the person opened stays open through working and done");
});

test("a card the person opened a row in is being read: it does not fold when its work ends; a row that opened by itself for a failure does not count", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const a = use("1", "Read", { file_path: "/w/a.js" }), run = running("2", "Bash", { command: "npm test" }), ran = use("2", "Bash", { command: "npm test" });
  const { log, row } = await setup(t), card = () => log.el.querySelector(".tact");
  log.sync([entry(a, run)], null, { live: true });
  row("run").querySelector("summary").click(); toggle(row("run"), true);
  log.sync([entry(a, ran)], null, { live: false });
  assert.equal(card().getAttribute("data-state"), "done"); assert.ok(!card().classList.contains("tact--shut"), "the person reads a row: the card stays open"); assert.equal(row("run").open, true);

  const F = await setup(t), bad = use("2", "Bash", { command: "npm test" }, { status: "error", result: { text: "boom", isError: true } }), fc = () => F.log.el.querySelector(".tact");
  F.log.sync([entry(a, run)], null, { live: true }); F.log.sync([entry(a, bad)], null, { live: true });
  assert.equal(F.row("run").open, true, "the failure opened its row by itself");
  F.log.sync([entry(a, ran)], null, { live: false });      // (the same card, now without a failure)
  assert.equal(fc().getAttribute("data-state"), "done"); assert.ok(fc().classList.contains("tact--shut"), "no choice of the person's: it folds");
});

test("a card that folds by itself above what the person reads does not move the view: the scroll moves by how far the card's bottom edge moved, so nothing is added when the browser already kept the place; at the bottom, or below the view, nothing is added", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const a = use("1", "Read", { file_path: "/w/a.js" }), run = running("2", "Bash", { command: "npm test" }), ran = use("2", "Bash", { command: "npm test" });
  const later = { kind: "text", key: "x1", text: "more" };
  // anchoring: the browser keeps the place itself when the card folds (Chrome's scroll anchoring), so the card's bottom edge stays where it was
  const go = async (cardTop, far, anchoring = false) => {
    const { log } = await setup(t), el = log.el;
    log.sync([entry(a, run), later], null, { live: true });
    const card = el.querySelector(".tact"), start = far ? 1000 : 2400; let pos = start;      // far: the person scrolled up; else at the bottom
    Object.defineProperty(el, "scrollTop", { get: () => pos - (anchoring && card.classList.contains("tact--shut") ? 176 : 0), set: (v) => { pos = v + (anchoring && card.classList.contains("tact--shut") ? 176 : 0); } });
    card.getBoundingClientRect = () => { const top = cardTop - (el.scrollTop - start); return { top, bottom: top + (card.classList.contains("tact--shut") ? 44 : 220) }; };
    el.getBoundingClientRect = () => ({ top: 100, bottom: 700 });
    Object.defineProperty(el, "scrollHeight", { get: () => 3000 }); Object.defineProperty(el, "clientHeight", { get: () => 600 });
    el.dispatchEvent(dom.makeEvent("scroll"));
    log.sync([entry(a, ran), later], null, { live: false });
    assert.ok(card.classList.contains("tact--shut"));
    return el.scrollTop;
  };
  assert.equal(await go(-400, true), 1000 - 176, "the card is above the view: the view keeps its place");
  assert.equal(await go(-100, true), 1000 - 176, "the card is partly above the view: the same");
  assert.equal(await go(-400, true, true), 1000 - 176, "the browser kept the place itself: nothing is added a second time");
  assert.equal(await go(300, true), 1000, "the card is in or below the view: the scroll is left alone");
  assert.equal(await go(-400, false), 3000, "at the bottom the log follows the end as before");
});
