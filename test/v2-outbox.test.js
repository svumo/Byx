// The outbox (web/src/lib/outbox.js): queued follow-ups go out for every chat of an engine when its turn is over, whichever chat is on screen, once and in order.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path"), { pathToFileURL } = require("url");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);
const tickAll = () => new Promise((r) => setTimeout(r, 0));
const { fakeSession } = require("./helpers/fake-session.js");
// the Engine of an outbox under test: its terminals are list() (null: not connected), and every call goes to call
const engine = (list, call) => fakeSession({ open: () => !!list(), terms: list, call }).session;

async function make(o = {}) {
  const { createOutbox } = await imp("lib/outbox.js");
  const s = { t: 1000, list: [{ id: "t1", status: "running" }, { id: "t2", status: "idle" }], sent: [], failed: [], fn: null, reply: () => ({ type: "v2_term_ack" }) };
  s.box = createOutbox({ now: () => s.t, session: engine(() => s.list, (m) => { s.sent.push([m.id, m.text]); return s.reply(m); }), onFail: (id, why) => s.failed.push([id, why]), setTimer: (fn) => { s.fn = fn; return 1; }, clearTimer: () => { s.fn = null; }, ...o });
  s.tick = async () => { if (s.fn) s.fn(); await tickAll(); };
  return s;
}

test("outbox: a message queued in a chat that is no longer on screen is sent when its turn is over, in order, and the timer stops after", async () => {
  const s = await make();
  s.box.watch((id) => id === "t2");      // the person is looking at t2
  s.box.queue.add("t1", { text: "first" }); s.box.queue.add("t1", { text: "second" }); s.box.arm();
  await s.tick(); assert.deepEqual(s.sent, [], "t1 still works");
  s.list[0].status = "idle"; await s.tick(); assert.deepEqual(s.sent, [["t1", "first"]]);
  await s.tick(); assert.equal(s.sent.length, 1, "the status still reads idle right after a send: wait");
  s.list[0].status = "running"; await s.tick(); s.list[0].status = "idle"; await s.tick();
  assert.deepEqual(s.sent, [["t1", "first"], ["t1", "second"]]);
  await s.tick(); assert.equal(s.fn, null, "nothing queued: no timer");
});

test("outbox: nothing goes out while paused, held, waiting for an answer or not connected", async () => {
  const s = await make(); let hold = true;
  s.box.hold((id) => id === "t1" && hold); s.list[0].status = "idle";
  s.box.queue.add("t1", { text: "a" }); s.box.arm();
  await s.tick(); assert.equal(s.sent.length, 0, "held");
  hold = false; const l = s.list; s.list = null; await s.tick(); assert.equal(s.sent.length, 0, "not connected"); assert.equal(s.box.queue.size("t1"), 1, "and kept");
  s.list = l; l[0].status = "needs_you"; await s.tick(); assert.equal(s.sent.length, 0);
  l[0].status = "idle"; s.box.queue.pause("t1"); await s.tick(); assert.equal(s.sent.length, 0); assert.equal(s.fn, null, "paused by Stop: no timer");
  s.box.queue.resume("t1"); s.box.arm(); await s.tick(); assert.deepEqual(s.sent, [["t1", "a"]]);
});

test("outbox: a failure is told by the view that shows the chat, else by onFail; it is kept and not tried again by itself; busy is tried again", async () => {
  const s = await make(); s.list[0].status = "idle"; let seen = "t2"; const told = [];
  s.box.watch((id, e) => { if (id !== seen) return false; told.push([id, e.type]); return true; });
  s.reply = () => ({ type: "v2_term_error", error: "no" });
  s.box.queue.add("t1", { text: "a" }); s.box.arm(); await s.tick();
  assert.deepEqual(s.failed, [["t1", "no"]]); assert.equal(s.box.queue.list("t1")[0].error, "no");
  await s.tick(); assert.equal(s.sent.length, 1, "no retry loop");
  seen = "t1"; s.t += 5000; s.box.queue.resume("t1"); s.box.arm(); await s.tick(); assert.equal(s.failed.length, 1, "the view said it"); assert.deepEqual(told.at(-1), ["t1", "failed"]);
  s.reply = () => ({ type: "v2_term_error", code: "busy", error: "busy" }); s.box.queue.resume("t1"); s.box.arm(); await s.tick();
  assert.equal(s.box.queue.list("t1")[0].error, ""); s.reply = () => ({ type: "v2_term_ack" }); s.t += 5000; await s.tick(); assert.equal(s.box.queue.size("t1"), 0);
});

test("outbox: the chat view uses the shared one, so leaving the chat does not hold its queue", async (t) => {
  t.after(require("./helpers/mini-dom.js").install());
  const src = require("fs").readFileSync(path.join(__dirname, "..", "web", "src", "app.js"), "utf8");
  assert.match(src, /term: createTermView\(\{[^\n]*outbox: \(\) => outbox/); assert.match(src, /mux: createMux\(\{[^\n]*outbox: \(\) => outbox, outboxFor/); assert.match(src, /remote: createRemoteChat\(\{[^\n]*outboxFor/);
});

test("outbox: a chat that was closed, or whose id now names another chat, gets nothing: its queue is dropped with a notice", async () => {
  const s = await make(); s.list = [{ id: "t5", status: "running", createdAt: 111 }];
  s.box.queue.add("t5", { text: "for the old chat" }); s.box.arm();
  const old = s.list; s.list = null; await s.tick();                                   // the link drops
  s.list = [{ id: "t5", status: "idle", createdAt: 222 }]; await s.tick();              // back: t5 is a new chat there
  assert.deepEqual(s.sent, [], "never into the other chat"); assert.equal(s.box.queue.size("t5"), 0); assert.match(s.failed[0][1], /closed before the message could be sent/);
  s.list = old; old[0].status = "idle"; s.box.queue.add("t5", { text: "a" }); s.box.queue.add("t5", { text: "b" }); s.box.arm(); s.box.queue.pause("t5");
  s.list = []; s.box.pump();
  assert.equal(s.box.queue.size("t5"), 0); assert.match(s.failed[1][1], /its 2 messages/, "a removed chat's queue is said, not dropped silently"); assert.equal(s.sent.length, 0);
});

test("outbox: a paused or failed queue (no timer) is dropped with a notice by one pump() once its chat is closed, and app.js pumps when a terminal list changes", async () => {
  for (const how of ["paused", "failed"]) {
    const s = await make(); s.list[0].status = "idle";
    if (how === "failed") { s.reply = () => ({ type: "v2_term_error", error: "no" }); s.box.queue.add("t1", { text: "a" }); s.box.arm(); await s.tick(); s.failed.length = 0; }
    else { s.box.queue.add("t1", { text: "a" }); s.box.arm(); s.box.queue.pause("t1"); }
    await s.tick();      // the pump that finds nothing to send stops the timer
    assert.equal(s.fn, null, how + ": no timer runs"); assert.equal(s.box.queue.size("t1"), 1);
    s.list = [s.list[1]];      // t1 was closed; nothing draws
    s.box.pump();
    assert.equal(s.box.queue.size("t1"), 0, how); assert.equal(s.failed.length, 1, how); assert.match(s.failed[0][1], /closed before the message could be sent/);
    assert.deepEqual(s.box.queue.ids(), [], how + ": nothing left to hold a reload back");
  }
  const src = require("fs").readFileSync(path.join(__dirname, "..", "web", "src", "app.js"), "utf8");
  assert.match(src, /if \(st\.v2terms !== boxTerms\) \{ boxTerms = st\.v2terms; outbox\.pump\(\); \}/, "this engine's list");
  assert.match(src, /for \(const b of outboxes\.all\(\)\) b\.pump\(\);/, "each Linked Server's");
});

test("outboxes: a Server that is unlinked loses its outbox: its queue is dropped and counted, its timer stops, and nothing of it is left waiting", async () => {
  const { createOutbox, createOutboxes, outboxGoneNotice } = await imp("lib/outbox.js");
  const timers = new Set(), sent = [], lists = { home: [{ id: "t1", status: "running" }], lab: [{ id: "t1", status: "running" }] };
  const boxes = createOutboxes((mid) => createOutbox({ session: engine(() => lists[mid], (m) => { sent.push([mid, m.id, m.text]); return { type: "v2_term_ack" }; }), setTimer: (fn) => { timers.add(fn); return fn; }, clearTimer: (x) => { timers.delete(x); } }));
  const any = () => boxes.all().some((b) => b.queue.ids().length > 0);
  const home = boxes.for("home"); assert.equal(boxes.for("home"), home, "one outbox a Server");
  home.queue.add("t1", { text: "a" }); home.queue.add("t1", { text: "b" }); home.arm();
  boxes.for("lab").queue.add("t1", { text: "c" }); boxes.for("lab").arm();
  assert.equal(timers.size, 2); assert.equal(any(), true);
  assert.deepEqual(boxes.keepOnly((id) => id === "lab"), [{ id: "home", dropped: 2 }], "home was unlinked");
  assert.equal(timers.size, 1, "its 1 s timer is gone"); assert.equal(boxes.all().length, 1); assert.equal(home.queue.size("t1"), 0);
  lists.home[0].status = "idle"; home.pump(); await tickAll(); assert.deepEqual(sent, [], "nothing of the dropped queue is sent later");
  assert.deepEqual(boxes.keepOnly(() => false), [{ id: "lab", dropped: 1 }], "Server switching off: every one"); assert.equal(timers.size, 0); assert.equal(any(), false, "a new version may reload the page again");
  assert.deepEqual(boxes.keepOnly(() => false), []);
  assert.notEqual(boxes.for("home"), home, "linked again: a new, empty outbox"); assert.equal(boxes.keepOnly(() => false)[0].dropped, 0, "an empty one goes without a notice");
  // one notice for all of them (the corner keeps two): the total and the names
  assert.equal(outboxGoneNotice([{ name: "home", dropped: 0 }], true), null, "nothing dropped: no notice");
  assert.deepEqual(outboxGoneNotice([{ name: "home", dropped: 1 }, { name: "lab", dropped: 0 }], true), { from: "home", title: "A queued message was not sent", text: "It was dropped: this Server is no longer linked." });
  assert.deepEqual(outboxGoneNotice([{ name: "home", dropped: 2 }, { name: "lab", dropped: 1 }, { name: "nas", dropped: 3 }, { name: "idle", dropped: 0 }], false),
    { from: "3 Servers", title: "6 queued messages were not sent", text: "They were dropped: Server switching was turned off (home, lab, nas)." });
  assert.match(outboxGoneNotice([{ name: "home", dropped: 2 }, { name: "lab", dropped: 1 }], true).text, /these Servers are no longer linked: home, lab\.$/);
  const src = require("fs").readFileSync(path.join(__dirname, "..", "web", "src", "app.js"), "utf8");
  assert.match(src, /outboxes\.keepOnly\(\(mid\) => st\.switching && serverLinked\(machineOf\(list, mid\)\)\)/); assert.match(src, /const note = outboxGoneNotice\(gone, st\.switching\); if \(note\) toasts\.notice\(\{ key: "queue-gone", \.\.\.note \}\)/, "one notice, one key");
});

test("outboxes: a Server that revoked this device is still listed, but its queue is dropped and said; one that is only offline keeps its queue", async () => {
  // the app's own subscriber, run on machine lists as lib/machines.js gives them
  const { createOutbox, createOutboxes, outboxGoneNotice } = await imp("lib/outbox.js"), { machineOf, normalizeMachines } = await imp("lib/machines.js"), { serverLinked } = await imp("lib/features.js");
  const src = require("fs").readFileSync(path.join(__dirname, "..", "web", "src", "app.js"), "utf8").replace(/\r\n/g, "\n");
  const code = /\n {2}let boxTerms = null[\s\S]*?\n {2}\}\);\n/.exec(src); assert.ok(code, "the subscriber in app.js");
  const outboxes = createOutboxes(() => createOutbox({ session: engine(() => null, () => ({ type: "v2_term_ack" })), setTimer: () => 1, clearTimer: () => {} })), notices = []; let run = null;
  new Function("store", "outbox", "outboxes", "machineOf", "serverLinked", "outboxGoneNotice", "toasts", code[0])({ subscribe: (f) => { run = f; } }, { pump() {} }, outboxes, machineOf, serverLinked, outboxGoneNotice, { notice: (n) => notices.push(n) });
  const show = (home, lab) => run({ switching: true, machinesLoaded: true, v2terms: null, machines: normalizeMachines([{ id: "home", name: "Home", status: home }, { id: "lab", name: "Lab", status: lab }]) });
  show("connected", "connected");
  outboxes.for("home").queue.add("t1", { text: "a" }); outboxes.for("home").queue.add("t1", { text: "b" }); outboxes.for("lab").queue.add("t1", { text: "c" });
  show("offline", "reconnecting"); assert.equal(outboxes.all().length, 2, "not connected: kept"); assert.deepEqual(notices, []);
  show("revoked", "offline");
  assert.deepEqual(outboxes.all().map((b) => b.queue.size("t1")), [1], "only the other Server's queue is left");
  assert.deepEqual(notices, [{ key: "queue-gone", from: "Home", title: "2 queued messages were not sent", text: "They were dropped: this Server is no longer linked." }]);
  show("revoked", "offline"); assert.equal(notices.length, 1, "said once");
});

test("outbox: an Engine that is connected but has not listed its chats yet is not known: nothing is dropped or sent until the list is there", async () => {
  const { createOutbox } = await imp("lib/outbox.js");
  const eng = fakeSession({ terms: [], listed: false }), failed = [];
  const box = createOutbox({ session: eng.session, onFail: (id, why) => failed.push([id, why]), setTimer: () => 1, clearTimer: () => {} });
  box.queue.add("t1", { text: "wait for the list" }); box.arm(); box.pump(); await tickAll();
  assert.equal(box.queue.size("t1"), 1, "an empty list that is no list yet closes no chat"); assert.deepEqual([failed, eng.calls], [[], []]);
  eng.set({ terms: [{ id: "t1", status: "idle", createdAt: 1 }], listed: true }); box.pump(); await tickAll();
  assert.deepEqual(eng.calls.map((m) => [m.type, m.id, m.text]), [["v2_term_send", "t1", "wait for the list"]]); assert.equal(box.queue.size("t1"), 0);
});

test("app.js: this computer's outbox, chat view and split view get this computer's engine session, and the store's copy of the list comes from it", () => {
  const src = require("fs").readFileSync(path.join(__dirname, "..", "web", "src", "app.js"), "utf8");
  assert.match(src, /const engine = ws\.session;/); assert.match(src, /const outbox = createOutbox\(\{ session: engine,/);
  assert.match(src, /term: createTermView\(\{ session: engine, /); assert.match(src, /mux: createMux\(\{ session: engine, /);
  assert.match(src, /createOutboxes\(\(mid\) => createOutbox\(\{ session: sessionVia\(\(\) => sessionOf\(mid\)\)\.session,/, "a Linked Server's outbox: that Server's session, asked for each time");
  assert.match(src, /const engineCopy = storeCopy\(engine\);/); assert.match(src, /const patch = engineCopy\(m, store\.get\(\)\); if \(patch\) store\.set\(patch\);/, "lib/engineSession.js storeCopy decides what is copied (test/engine-session.test.js)");
});

// ---- through the real chat view (ui/termView.js) in mini-dom
const term = (id, status, o = {}) => ({ id, name: "Chat " + id, title: "", status, cwd: "/home/demo/projects/demo-app", project: "demo-app", account: "", createdAt: 1, lastActiveAt: 1, ...o });
async function withView(t, o = {}) {
  const dom = require("./helpers/mini-dom.js"), restore = dom.install();
  const had = Object.getOwnPropertyDescriptor(globalThis, "window");
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  const proto = Object.getPrototypeOf(document.createElement("div"));      // mini-dom has no isConnected, and the view asks it to know whether its chat can be seen
  if (!("isConnected" in proto)) Object.defineProperty(proto, "isConnected", { configurable: true, get() { for (let n = this; n; n = n.parentNode) if (n === document.body) return true; return false; } });
  // the view's own timers (a notice hides after 7 s, the header's clock) must not keep the test process open
  const realTimeout = globalThis.setTimeout, realInterval = globalThis.setInterval;
  globalThis.setTimeout = (f, ms, ...a) => { const x = realTimeout(f, ms, ...a); if (ms > 100) x.unref(); return x; };
  globalThis.setInterval = (f, ms, ...a) => { const x = realInterval(f, ms, ...a); x.unref(); return x; };
  t.after(() => { globalThis.setTimeout = realTimeout; globalThis.setInterval = realInterval; restore(); if (had) Object.defineProperty(globalThis, "window", had); else delete globalThis.window; });
  const s = await make(o); s.list = [term("t1", "running"), term("t2", "idle")];
  const { createTermView } = await imp("ui/termView.js");
  s.direct = [];
  s.st = () => ({ route: s.route });
  s.route = { id: "t1" };
  s.eng = fakeSession({ terms: () => s.list, call: (m) => { s.direct.push([m.type, m.id]); return { type: "v2_term_ack", ok: true }; } });
  s.view = createTermView({ session: s.eng.session, getState: s.st, compact: true, outbox: () => s.box });
  document.body.append(s.view.el);
  s.show = (id, tab) => { s.route = tab ? { id, tab } : { id }; s.view.update(s.st()); };
  s.type = async (text) => { const ta = s.view.el.querySelector("textarea"); ta.value = text; ta.dispatchEvent(dom.makeEvent("input")); s.view.el.querySelector(".cbar .sendbtn").click(); await tickAll(); };
  s.flash = () => { const f = s.view.el.querySelector(".tflash"); return f.hidden ? "" : f.textContent; };
  s.show("t1");
  return s;
}

test("chat view + outbox: a message queued in t1 while it works is sent once, to t1, when t1 is idle and the view shows t2", async (t) => {
  const s = await withView(t);
  await s.type("after this");
  assert.deepEqual(s.box.queue.list("t1").map((i) => i.text), ["after this"], "t1 works: the view queued it"); assert.deepEqual(s.sent, []); assert.deepEqual(s.direct.filter((x) => x[0] === "v2_term_send"), []);
  assert.match(s.view.el.querySelector(".tqueue").textContent, /Queued \(1\)/);
  s.show("t2"); await s.tick(); assert.deepEqual(s.sent, [], "t1 still works");
  assert.equal(s.view.el.querySelector(".tqueue"), null, "t2 shows no queue of t1");
  s.list = [term("t1", "idle"), s.list[1]];
  await s.tick();
  assert.deepEqual(s.sent, [["t1", "after this"]], "sent to t1, while t2 is on screen");
  s.show("t2"); await s.tick(); await s.tick(); s.show("t1"); await s.tick(); s.show("t2"); await s.tick();
  assert.deepEqual(s.sent, [["t1", "after this"]], "exactly once, whatever is drawn or pumped after");
  assert.equal(s.box.queue.size("t1"), 0); assert.deepEqual(s.failed, []); assert.equal(s.fn, null, "the timer stopped");
  assert.deepEqual(s.direct.filter((x) => x[0] === "v2_term_send"), [], "and never a second time by the view itself");
});

test("chat view + outbox: a send that fails reaches onFail when the chat is not visible (another chat, or its Terminal tab), and the view says it itself when it is", async (t) => {
  const s = await withView(t); s.list = [term("t1", "idle"), term("t2", "idle")]; s.reply = () => ({ type: "v2_term_error", error: "no room" });
  const again = async () => { s.t += 5000; s.box.queue.resume("t1"); s.box.arm(); await s.tick(); };
  s.show("t2"); s.box.queue.add("t1", { text: "a" }); s.box.arm(); await s.tick();
  assert.deepEqual(s.failed, [["t1", "no room"]], "another chat is on screen: the app is told"); assert.equal(s.flash(), "", "t2's view says nothing about t1");
  assert.equal(s.box.queue.list("t1")[0].error, "no room", "kept for Retry");
  s.show("t1"); await again();
  assert.equal(s.failed.length, 1, "t1 is on screen on its Chat tab: the view says it"); assert.match(s.flash(), /A queued message was not sent: no room/);
  // the Terminal tab loads its viewer from the page: here that never arrives, the tab itself is what matters
  if (!document.querySelector) document.querySelector = () => null; if (!document.head) document.head = { appendChild() {} };
  s.view.el.querySelectorAll("[role=tab]").find((b) => /Terminal/.test(b.textContent + (b.getAttribute("aria-label") || ""))).dispatchEvent(require("./helpers/mini-dom.js").makeEvent("click")); await tickAll();
  assert.equal(s.view.el.querySelector(".tpane--raw").hidden, false, "the Terminal tab shows");
  await again();
  assert.equal(s.failed.length, 2, "on its Terminal tab the chat's notice cannot be seen: the app is told"); assert.deepEqual(s.failed[1], ["t1", "no room"]);
  assert.equal(s.sent.length, 3, "one try each time, no retry loop");
});

test("chat view + outbox: while the server says the chat waits for an answer nothing is sent, and the queue says why, also when the chat shows no card for it", async (t) => {
  // the server takes no message while it reports needs_you (it answers "busy"), so the outbox goes by that status even when the view has dropped a stale card
  const s = await withView(t); s.list = [term("t1", "needs_you", { needs: { kind: "permission", at: 100, via: "hook", tool: "Bash" } }), term("t2", "idle")];
  s.show("t1"); s.box.queue.add("t1", { text: "go on" }); s.box.arm();
  s.eng.emit({ type: "v2_term_snapshot", id: "t1", items: [{ id: "i1", n: 1, type: "message", role: "assistant", at: 150, blocks: [{ type: "text", text: "Done." }] }, { id: "i2", n: 2, type: "turn_end", at: 200 }], truncatedBefore: 0, stats: null });
  await s.tick(); await s.tick();
  assert.equal(s.view.el.querySelector(".tneeds-host").textContent, "", "the transcript has gone past the request: no card");
  assert.deepEqual(s.sent, [], "not sent, and not tried over and over");
  const hint = () => s.view.el.querySelector(".tqueue-t").textContent;
  assert.equal(hint(), "Sent once the open question is answered. Check the Terminal tab."); assert.doesNotMatch(hint(), /finishes/);
  const now = () => s.view.el.querySelector(".tqueue-n").disabled;
  assert.equal(now(), true, "Send now is off while the message must wait");
  s.list = [term("t1", "running"), s.list[1]]; s.show("t1");
  assert.match(hint(), /finishes/); assert.equal(now(), false, "the question is over and Claude works: Send now is back");
  s.list = [term("t1", "idle"), s.list[1]]; s.show("t1"); await s.tick();
  assert.deepEqual(s.sent, [["t1", "go on"]], "the server's question is over: sent");
  // a card that is still open: the usual words
  const u = await withView(t); u.list = [term("t1", "needs_you", { needs: { kind: "permission", at: 300, via: "hook", tool: "Bash" } }), term("t2", "idle")];
  u.show("t1"); u.eng.emit({ type: "v2_term_snapshot", id: "t1", items: [{ id: "i1", n: 1, type: "turn_end", at: 200 }], truncatedBefore: 0, stats: null });
  u.box.queue.add("t1", { text: "wait" }); u.box.arm(); await u.tick(); u.show("t1");
  assert.deepEqual(u.sent, []); assert.equal(u.view.el.querySelector(".tqueue-t").textContent, "Waiting for your answer above.");
  const { queueHint } = await imp("lib/termQueue.js");
  assert.match(queueHint({ status: "running", direct: true, note: "There is unsent text in the input box." }), /^There is unsent text/, "handed back while Claude works: the reason is shown");
  assert.match(queueHint({ status: "idle" }), /Sent when Claude finishes/); assert.match(queueHint({ status: "idle", waits: true, paused: true }), /Paused/, "a pause or an error is said first");
});

test("chat view: after a reconnect the chat is opened again on the Engine, once, with how far back the person had paged", async (t) => {
  const s = await withView(t), opens = () => s.eng.sent.filter((m) => m.type === "v2_term_open").map((m) => [m.id, m.limit]);
  assert.deepEqual(opens(), [["t1", 300]]); s.show("t1"); assert.equal(opens().length, 1, "a redraw does not open it again");
  // the person pages back once: 500 more items than the one the transcript holds
  s.eng.emit({ type: "v2_term_snapshot", id: "t1", items: [{ id: "i1", n: 1, type: "message", role: "assistant", at: 150, blocks: [{ type: "text", text: "Done." }] }], truncatedBefore: 900, stats: null });
  const more = s.view.el.querySelector(".tmore button"); assert.ok(more, "Show earlier items"); more.click(); await tickAll();
  s.eng.set({ open: false }); s.show("t1"); assert.equal(opens().length, 1, "not connected: nothing is sent");
  s.eng.set({ open: true }); s.show("t1"); s.show("t1");
  assert.deepEqual(opens(), [["t1", 300], ["t1", 501]], "the new socket knows nothing of the chat: opened again, once, as far back as the person had paged");
});

test("chat view: a note parked for a chat that is not on screen is dropped only once the Engine's list says the chat is gone, not while there is no list", async (t) => {
  const s = await withView(t), all = s.list;
  s.view.flashFor("t2", "", "Started in t2."); s.view.flashFor("t9", "", "For a chat that is gone.");
  s.eng.set({ listed: false }); s.list = []; s.show("t1");      // a reconnect: the list is not there yet
  s.eng.set({ listed: true }); s.list = all; s.show("t1");      // the list: t1 and t2, no t9
  s.show("t2"); assert.equal(s.flash(), "Started in t2.", "kept through the time without a list");
  s.list = [...all, term("t9", "idle")]; s.show("t9"); assert.equal(s.flash(), "", "the note of a chat the list did not have was dropped");
});

test("outbox: a message held back while Claude works is tried less and less often, and at once when the turn ends", async () => {
  const s = await make();
  s.list[0].directSend = true;
  s.reply = () => ({ type: "v2_term_error", code: "busy", hold: true, message: "there is unsent text" });
  s.box.queue.add("t1", { text: "held" }); s.box.arm();
  for (let i = 0; i < 60; i++) { s.t += 1000; await s.tick(); }
  assert.ok(s.sent.length <= 4, "sends in a minute: " + s.sent.length);
  const n = s.sent.length;
  s.list[0].status = "idle"; for (let i = 0; i < 4; i++) { s.t += 1000; await s.tick(); }
  assert.ok(s.sent.length > n, "the turn ended");
});
