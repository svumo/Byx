"use strict";
// What happens to a message the person sends (web/src/lib/sendMessage.js), without a view: every state a chat can be in when Enter is pressed, every answer the server can give, and
// the order things happen in. The real outbox (lib/outbox.js) and queue are used; the engine is stepped by hand. The chat view's own tests: v2-lost-message.test.js, v2-outbox.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path"), { pathToFileURL } = require("url");
const { fakeSession } = require("./helpers/fake-session.js");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);
const ACK = { type: "v2_term_ack", ok: true }, BUSY = { type: "v2_term_error", code: "busy", error: "busy" }, FAILED = { type: "v2_term_error", code: "failed", error: "no" };
const HELD = { type: "v2_term_error", code: "busy", hold: true, error: "There is unsent text in the Terminal tab." };
const BEHIND = "Queued. It is sent after the message before it, while this window is open.", FINISHES = "Queued. It is sent when Claude finishes, while this window is open.";
const MOMENT = "The terminal is busy for a moment (a restart or a question). Queued: it is sent as soon as that is over, while this window is open.";
const FIRST_FAILED = "the message before it did not go through.", PIC = (d) => ({ data: d, mimeType: "image/png" });

/** A sender with a real outbox. send(text, { chat, images, files }) -> { out (what was shown so far), done }; answer(r): the oldest call gets its answer. */
async function setup() {
  const { createSendMessage } = await imp("lib/sendMessage.js"), { createOutbox } = await imp("lib/outbox.js");
  const waiting = [], log = [];
  const eng = fakeSession({ terms: [{ id: "t1", status: "idle", createdAt: 1 }, { id: "t2", status: "idle", createdAt: 1 }], call: (m) => { log.push("call"); return new Promise((ok, no) => waiting.push({ m, ok, no })); } });
  const s = { eng, log, waiting, now: 1000, timers: 0 };
  const make = () => createOutbox({ session: eng.session, now: () => s.now, setTimer: () => ++s.timers, clearTimer: () => {} });
  s.box = make(); s.other = make(); s.use = s.box;
  const sendMessage = createSendMessage({ session: eng.session, outbox: () => s.use });
  s.send = (text, { chat = {}, images = [], files = [] } = {}) => {
    const out = []; const done = sendMessage({ text, images, files }, { id: "t1", status: "idle", who: "Claude", tool: "claude", readOnly: "", feedback: null, ...chat }, (o) => { log.push(o.kind); out.push(o); });
    return { out, done };
  };
  s.edited = (id, text) => sendMessage.edited(id, text); s.stopped = (id) => sendMessage.stopped(id); s.forget = (id) => sendMessage.forget(id);
  s.answer = async (r) => { waiting.shift().ok(r); await new Promise((f) => setImmediate(f)); };
  s.queued = (id = "t1") => s.box.queue.list(id).map((i) => i.text);
  s.add = (text, error = "") => { const q = s.box.queue, it = q.add("t1", { text }).item; if (error) { q.begin("t1", it.qid); q.fail("t1", it.qid, error); } return it; };
  return s;
}
const kindOf = (r) => (r.out.length ? r.out[0].kind : "asked");

// ---- the table: every status, queue, message on its way and kind of text. What is expected is worked out here from the rules in words, one line each.
const STATUS = ["idle", "failed", "starting", "running", "needs_you", "stopped"];
const QUEUE = { empty: () => {}, waiting: (s) => s.add("earlier"), paused: (s) => { s.add("earlier"); s.box.queue.pause("t1"); }, "first failed": (s) => s.add("earlier", FIRST_FAILED), "other error": (s) => s.add("earlier", "no room") };
const TEXTS = { message: "hello", btw: "/btw which files?", refused: "/logout" };
function expected({ readOnly, status, queue, way, text, feedback }) {
  if (readOnly || text === "refused") return "refused";
  if (status === "needs_you") return feedback ? "asked" : "refused";      // the plan card takes it, else the question is answered first
  if (status === "stopped") return "refused";
  if (text === "btw") return "asked";                                     // goes in at once, whatever runs, waits or is on its way
  if (way) return "behind";                                               // one at a time
  if (status === "running") return "queued";
  return queue === "waiting" || queue === "other error" ? "queued" : "asked";      // what was queued goes first, unless the person pressed Stop or the first of them failed
}
test("the table: what happens to a message in every state of the chat, decided before the call returns", async () => {
  let n = 0;
  for (const readOnly of ["", "Read only here."]) for (const status of STATUS) for (const queue of Object.keys(QUEUE)) for (const way of [false, true]) for (const text of Object.keys(TEXTS)) for (const feedback of status === "needs_you" ? [null, 3] : [null]) {
    const s = await setup(), at = JSON.stringify({ readOnly, status, queue, way, text, feedback }), want = expected({ readOnly, status, queue, way, text, feedback });
    if (way) s.send("before");
    QUEUE[queue](s);
    const had = s.queued(), calls = s.waiting.length, r = s.send(TEXTS[text], { chat: { readOnly, status, feedback } });
    assert.equal(kindOf(r), want, at); assert.ok(r.out.length <= 1, at + ": said once");
    assert.equal(s.waiting.length - calls, want === "asked" ? 1 : 0, at + ": asks the server only when it goes out");
    assert.deepEqual(s.queued(), want === "queued" || want === "behind" ? [...had, TEXTS[text]] : had, at + ": queued last, or not at all");
    if (want === "asked") assert.equal(s.waiting.at(-1).m.type, status === "needs_you" ? "v2_term_answer" : "v2_term_send", at);
    else { const o = r.out[0]; assert.equal(o.ok, want !== "refused", at); assert.ok(o.why, at); assert.equal(!!o.gone, want !== "refused", at + ": a refused message stays in the box"); assert.equal(o.id, "t1"); }
    n++;
  }
  assert.equal(n, 2 * (5 + 2) * 5 * 2 * 3);
});

test("the words of each refusal, and which comes first", async () => {
  const s = await setup(), why = (text, chat, x) => { const r = s.send(text, { chat, ...x }); assert.deepEqual([r.out[0].kind, r.out[0].redraw, r.out[0].gone], ["refused", "", undefined]); return r.out[0].why; };
  assert.equal(why("/logout", { readOnly: "Read only.", status: "stopped" }), "Read only.");
  assert.notEqual(why("/logout", { status: "stopped" }), "This terminal is stopped. Resume it first.", "the command's own reason first");
  assert.match(why("/compact", {}, { images: [PIC("A")] }), /cannot carry pictures/); assert.match(why("/compact", {}, { files: ["F1"] }), /cannot carry files/);
  assert.equal(why("hi", { status: "needs_you", who: "Codex" }), "Codex is waiting for your answer above. Answer it first.");
  assert.equal(why("hi", { status: "stopped" }), "This terminal is stopped. Resume it first.");
  assert.equal(why("  ", { status: "needs_you", feedback: 3 }), "Type what Claude should change first.");
  assert.equal(s.waiting.length, 0);
});

test("the plan card's feedback: the text is the answer on that line; it leaves the box only when the server took it", async () => {
  for (const [r, kind, why] of [[ACK, "answered", ""], [FAILED, "failed", "no"], [{ ok: false, error: "not connected" }, "failed", "not connected"], [null, "failed", "the server did not answer"], [{ type: "v2_term_ack", ok: false }, "failed", "the server did not answer"], [{ type: "v2_term_error" }, "failed", "the request failed"]]) {
    const s = await setup(); let ms = 0; const call = s.eng.session.call; s.eng.session.call = (m, t) => { ms = t; return call(m, t); };
    const x = s.send(" use tabs ", { chat: { status: "needs_you", feedback: 3 }, files: ["F1"] });
    assert.deepEqual(s.waiting[0].m, { type: "v2_term_answer", id: "t1", choice: "option", n: 3, note: "use tabs" }); assert.equal(ms, 30000);
    assert.deepEqual(x.out, [], "nothing is shown until then"); await s.answer(r);
    assert.deepEqual([x.out[0].kind, x.out[0].why, x.out[0].ok, x.out[0].redraw], [kind, why, kind === "answered", kind === "answered" ? "chat" : ""]);
    assert.deepEqual(x.out[0].gone, kind === "answered" ? { text: "use tabs", images: [], files: ["F1"] } : undefined);
  }
});

// ---- the server's answer to a send
test("each answer to a send: sent, queued ahead with the reason, or failed and kept in the box", async () => {
  for (const [r, kind, why, note] of [[ACK, "sent", ""], [{ type: "v2_term_ack" }, "sent", ""], [BUSY, "queued", MOMENT, ""], [HELD, "queued", HELD.error + " Queued: it is sent by itself after that, while this window is open.", HELD.error],
    [FAILED, "failed", "no"], [{ type: "v2_term_ack", ok: false, error: "nope" }, "failed", "nope"], [{ ok: false, error: "not connected" }, "failed", "not connected"], [{ code: "busy", error: "x" }, "failed", "x"], [null, "failed", "the server did not answer"]]) {
    const s = await setup(), x = s.send("hello", { images: [PIC("A")], files: ["F1"] }), sent = s.waiting[0].m;
    assert.deepEqual(x.out, [], "nothing is shown until the answer"); await s.answer(r); await x.done;
    assert.equal(x.out.length, 1); const o = x.out[0], at = JSON.stringify(r);
    assert.deepEqual([o.kind, o.why, o.ok, o.redraw], [kind, why, kind !== "failed", kind === "queued" ? "queue" : ""], at);
    assert.deepEqual(o.gone, kind === "failed" ? undefined : { text: "hello", images: [PIC("A")], files: ["F1"] }, at);
    const q = s.box.queue.list("t1"); assert.equal(q.length, kind === "queued" ? 1 : 0, at);
    if (q.length) { assert.deepEqual([q[0].text, q[0].images, q[0].files, q[0].note, q[0].mid], ["hello", [PIC("A")], ["F1"], note, sent.mid], "the same message, with its id"); assert.equal(s.timers, 1, "the outbox is started"); }
  }
});
test("the message as it goes out: its own id, and files only when there are some", async () => {
  const s = await setup(); s.send("a"); s.send("b", { chat: { id: "t2" }, images: [PIC("A")], files: ["F1"] });
  const [a, b] = s.waiting.map((w) => w.m), mid = a.mid;
  assert.deepEqual(a, { type: "v2_term_send", id: "t1", mid, text: "a", images: [] });
  assert.deepEqual(b, { type: "v2_term_send", id: "t2", mid: b.mid, text: "b", images: [PIC("A")], files: ["F1"] }); assert.ok(mid && b.mid && mid !== b.mid);
});
test("a full queue refuses the message, which stays in the box: while Claude works, behind one on its way, and when the server hands it back", async () => {
  const fill = (s) => { for (let i = 0; i < 10; i++) s.add("q" + i); }, FULL = /^The queue is full/;
  const a = await setup(); fill(a); const x = a.send("one more", { chat: { status: "running" } }); assert.equal(x.out[0].kind, "refused"); assert.match(x.out[0].why, FULL); assert.equal(x.out[0].gone, undefined);
  const b = await setup(); b.send("first"); fill(b); const y = b.send("second"); assert.equal(y.out[0].kind, "refused"); assert.match(y.out[0].why, FULL);
  const c = await setup(), z = c.send("first"); fill(c); await c.answer(BUSY); assert.equal(z.out[0].kind, "refused"); assert.match(z.out[0].why, FULL); assert.equal(c.queued().length, 10);
});

// ---- a paused queue, and one that waits for a first message that failed
test("a message sent after Stop ends the pause once it is in: taken, or queued ahead; a failed one leaves the pause", async () => {
  for (const hold of ["paused", "first failed"]) for (const [r, kind, still, redraw, q] of [[ACK, "sent", false, "chat", ["earlier"]], [BUSY, "queued", false, "queue", ["new", "earlier"]], [FAILED, "failed", true, "", ["earlier"]]]) {
    const s = await setup(); QUEUE[hold](s); const x = s.send("new"), held = () => s.box.queue.isPaused("t1") || !!(s.box.queue.list("t1").find((i) => i.text === "earlier") || {}).error;
    assert.equal(held(), true, "still held while it is on its way"); await s.answer(r);
    assert.deepEqual([x.out[0].kind, held(), x.out[0].redraw, s.queued()], [kind, still, redraw, q], hold + " " + kind); assert.equal(s.timers, still ? 0 : 1, "the outbox runs again");
  }
});
test("only what waited for this message is let go: another error still waits for the person's Retry", async () => {
  for (const r of [ACK, BUSY]) { const s = await setup(), q = s.box.queue; s.add("maybe delivered", "the server did not answer"); q.pause("t1"); s.send("new"); await s.answer(r); assert.equal(q.isPaused("t1"), false); assert.equal(q.list("t1").find((i) => i.text === "maybe delivered").error, "the server did not answer"); }
});
test("whether the queue was paused is what it was when the person sent, not when the answer comes", async () => {
  const s = await setup(), x = s.send("first"); s.send("second"); s.box.queue.pause("t1"); await s.answer(ACK);      // Stop pressed meanwhile
  assert.equal(x.out[0].redraw, ""); assert.equal(s.box.queue.isPaused("t1"), true, "that Stop still holds");
});

// ---- behind the one on its way
test("Enter while a message is on its way means only what is new, and says what stays in the box", async () => {
  const A = PIC("A"), B = PIC("B");
  for (const [text, images, files, kind, more, box] of [
    ["first", [A], ["F1"], "repeat"], ["", [A], [], "repeat"],
    ["first and then", [A], ["F1"], "behind", { text: "and then", images: [], files: [] }, "first"],
    ["other words", [A], ["F1"], "behind", { text: "other words", images: [], files: [] }, ""],
    ["firstly", [], [], "behind", { text: "firstly", images: [], files: [] }, ""],
    ["first", [A, B], ["F1", "F2"], "behind", { text: "", images: [B], files: ["F2"] }, "first"]]) {
    const s = await setup(); s.send("first", { images: [A], files: ["F1"] }); const x = s.send(text, { images, files }), o = x.out[0];
    assert.equal(o.kind, kind, text); assert.equal(s.waiting.length, 1, "nothing more goes out");
    assert.equal(x.out.length, 1);
    if (kind === "repeat") { assert.deepEqual([o.why, o.redraw, o.gone, s.queued()], ["", "", undefined, []]); continue; }
    assert.deepEqual([o.gone, o.box, o.why, o.redraw], [more, box, BEHIND, "queue"], text);
    const q = s.box.queue.list("t1")[0]; assert.deepEqual([q.text, q.images, q.files], [more.text, more.images, more.files]); assert.equal(s.timers, 1); assert.notEqual(q.mid, s.waiting[0].m.mid);
  }
});
test("a message on its way holds the outbox until its answer, and another chat is not held", async () => {
  for (const r of [ACK, FAILED]) {
    const s = await setup(), q = s.box.queue; s.send("first"); s.send("second"); q.add("t2", { text: "elsewhere" }); s.box.arm(); s.box.pump();
    const sent = () => s.eng.calls.filter((m) => m.type === "v2_term_send").map((m) => m.text);
    assert.deepEqual(sent(), ["first", "elsewhere"]); await s.answer(r); s.now += 5000; s.box.pump();
    assert.deepEqual(sent(), r === ACK ? ["first", "elsewhere", "second"] : ["first", "elsewhere"], "after a failure it waits");
  }
});
test("it stops being on its way before its answer is shown, also when the call breaks", async () => {
  const s = await setup(), { createSendMessage } = await imp("lib/sendMessage.js"); let held = null; s.box.hold = (f) => { held = f; };
  const send = createSendMessage({ session: s.eng.session, outbox: () => s.box }), chat = { id: "t1", status: "idle", who: "Claude", tool: "claude", readOnly: "", feedback: null }, seen = [];
  const p = send({ text: "a" }, chat, () => seen.push(held("t1"))); assert.equal(held("t1"), true); assert.equal(held("t2"), false); await s.answer(ACK); await p; assert.deepEqual(seen, [false]);
  const broken = send({ text: "b" }, chat, () => seen.push("shown")); s.waiting.shift().no(new Error("gone")); await assert.rejects(broken, /gone/); assert.equal(held("t1"), false); assert.deepEqual(seen, [false]);
});
test("a first message that fails keeps back what was queued behind it; /btw, and one sent past a pause, do not", async () => {
  const s = await setup(), x = s.send("first"); s.send("second"); await s.answer(FAILED); assert.equal(s.box.queue.list("t1")[0].error, FIRST_FAILED); assert.deepEqual([x.out[0].kind, x.out[0].redraw, x.out[0].why], ["failed", "queue", "no"]);
  const b = await setup(); b.add("waiting"); const y = b.send("/btw q"); await b.answer(FAILED); assert.equal(b.box.queue.list("t1")[0].error, ""); assert.equal(y.out[0].redraw, "");
  const c = await setup(); c.add("waiting"); c.box.queue.pause("t1"); const z = c.send("new"); await c.answer(FAILED); assert.equal(c.box.queue.list("t1")[0].error, ""); assert.equal(z.out[0].redraw, "");
});
test("/btw while a message is on its way goes out too, and its answer does not end the other's hold; on its own it is on its way like any other", async () => {
  const s = await setup(); s.send("first"); s.send("/btw q"); assert.equal(s.waiting.length, 2);
  s.waiting.pop().ok(ACK); await new Promise((f) => setImmediate(f)); assert.equal(kindOf(s.send("second")), "behind", "the first is still on its way");
  const b = await setup(); b.send("/btw q"); assert.equal(kindOf(b.send("next")), "behind");
});

// ---- sent again after a failure: the Engine knows a message by its id (test/parity/retry.test.js)
const LOST = { ok: false, error: "the server did not answer", timeout: true };
test("a message that failed keeps its id when it is sent again unchanged, however often; a changed one is a new message", async () => {
  const s = await setup(), A = PIC("A"), go = async (text, x, r) => { s.send(text, x); const m = s.waiting[0].m; await s.answer(r); return m.mid; };
  const first = await go("hello", { images: [A], files: ["F1"] }, LOST);
  assert.equal(await go("hello", { images: [A], files: ["F1"] }, LOST), first, "unchanged"); assert.equal(await go("hello", { images: [A], files: ["F1"] }, FAILED), first, "a third time");
  for (const [text, x] of [["hello there", { images: [A], files: ["F1"] }], ["hello", { images: [], files: ["F1"] }], ["hello", { images: [PIC("B")], files: ["F1"] }], ["hello", { images: [A], files: [] }]]) {
    const b = await setup(); b.send("hello", { images: [A], files: ["F1"] }); const was = b.waiting[0].m.mid; await b.answer(LOST); b.send(text, x); assert.notEqual(b.waiting[0].m.mid, was, text + JSON.stringify(x));
  }
});
test("the same words after a confirmed send, in another chat, on another Server, after another message or in an emptied box are a new message", async () => {
  const s = await setup(); s.send("continue"); const one = s.waiting[0].m.mid; await s.answer(LOST);
  s.send("continue", { chat: { id: "t2" } }); assert.notEqual(s.waiting[0].m.mid, one, "another chat"); await s.answer(ACK);
  s.use = s.other; s.send("continue"); assert.notEqual(s.waiting[0].m.mid, one, "another Server"); await s.answer(ACK); s.use = s.box;
  s.send("continue"); assert.equal(s.waiting[0].m.mid, one); await s.answer(ACK);
  s.send("continue"); const two = s.waiting[0].m.mid; assert.notEqual(two, one, "sent again on purpose"); await s.answer(LOST);
  s.send("something else"); await s.answer(ACK); s.send("continue"); const three = s.waiting[0].m.mid; assert.notEqual(three, two, "after another message"); await s.answer(LOST);
  s.edited("t1", "contin"); s.edited("t2", ""); s.send("continue"); assert.equal(s.waiting[0].m.mid, three, "typed back"); await s.answer(LOST);
  s.edited("t1", " "); s.send("continue"); assert.notEqual(s.waiting[0].m.mid, three, "written anew");
});
test("a failed message sent again while Claude works, or that the server hands back, waits in the queue with its id", async () => {
  const s = await setup(); s.send("hello"); const mid = s.waiting[0].m.mid; await s.answer(LOST);
  s.send("hello", { chat: { status: "running" } }); assert.equal(s.box.queue.list("t1")[0].mid, mid, "its turn may be the one that runs");
  s.box.queue.clear("t1"); s.send("hello"); assert.notEqual(s.waiting[0].m.mid, mid, "taken out of the queue and written again");
  await s.answer(LOST); s.send("hello"); const m2 = s.waiting[0].m.mid; await s.answer(BUSY); assert.equal(s.box.queue.list("t1")[0].mid, m2);
});

// ---- what was queued does not go right behind a message sent from the box
test("after Stop, a new message goes and what was queued waits until Claude was seen working, or the settle time", async () => {
  const go = async () => { const s = await setup(); QUEUE.paused(s); s.send("new"); s.now += 4000; await s.answer(ACK); s.pump = (status) => { s.eng.set({ terms: [{ id: "t1", status, createdAt: 1 }] }); s.box.pump(); return s.waiting.map((w) => w.m.text); }; return s; };
  const a = await go(); assert.deepEqual(a.pump("idle"), [], "still reads idle: not yet"); a.now += 2900; assert.deepEqual(a.pump("idle"), []); a.now += 200; assert.deepEqual(a.pump("idle"), ["earlier"], "Claude was never seen working");
  const b = await go(); assert.deepEqual(b.pump("running"), []); assert.deepEqual(b.pump("idle"), ["earlier"], "the turn is over");
});
test("what was added behind a message waits in the same way; a turn seen while the message was on its way counts", async () => {
  const s = await setup(); s.send("first"); s.send("second"); await s.answer(ACK); s.box.pump(); assert.deepEqual(s.waiting, []); s.now += 3100; s.box.pump(); assert.equal(s.waiting[0].m.text, "second");
  const b = await setup(); b.send("first"); b.send("second"); b.eng.set({ terms: [{ id: "t1", status: "running", createdAt: 1 }] }); b.box.pump(); b.eng.set({ terms: [{ id: "t1", status: "idle", createdAt: 1 }] }); await b.answer(ACK); b.box.pump(); assert.equal(b.waiting[0].m.text, "second");
});

// ---- plan feedback goes once
test("Enter twice on plan feedback answers once; other words meanwhile stay in the box; after the answer the next plan can be answered", async () => {
  const PLAN = { chat: { status: "needs_you", feedback: 3 } };
  for (const r of [ACK, FAILED]) {
    const s = await setup(), x = s.send("use tabs", PLAN); assert.equal(kindOf(s.send("use tabs ", PLAN)), "repeat"); assert.equal(kindOf(s.send("use tabs", { chat: { status: "running" } })), "repeat", "the card has gone, the text is still in the box");
    const o = s.send("use tabs, please", PLAN).out[0]; assert.deepEqual([o.kind, o.why, o.gone], ["refused", "Your answer is still on its way. Wait a moment.", undefined]);
    assert.equal(s.waiting.length, 1, "one answer"); assert.equal(kindOf(s.send("use tabs", { chat: { ...PLAN.chat, id: "t2" } })), "asked", "another chat's plan"); assert.deepEqual(s.queued(), []);
    await s.answer(r); assert.equal(x.out[0].kind, r === ACK ? "answered" : "failed"); assert.equal(kindOf(s.send("use tabs", PLAN)), "asked");
  }
});

// ---- two views of one chat share its Engine's outbox
test("a message sent from another view of the chat is on its way here too: this one goes behind it, all of it, also with the same words", async () => {
  const { createSendMessage } = await imp("lib/sendMessage.js"), A = PIC("A");
  for (const text of ["first", "first and more", "other"]) {
    const s = await setup(), out = []; s.send("first", { images: [A], files: ["F1"] });
    const there = createSendMessage({ session: s.eng.session, outbox: () => s.use }), chat = { id: "t1", status: "idle", who: "Claude", tool: "claude", readOnly: "", feedback: null };
    there({ text, images: [A], files: ["F1"] }, chat, (o) => out.push(o));
    assert.equal(s.waiting.length, 1, "nothing goes beside it"); assert.deepEqual([out[0].kind, out[0].gone, out[0].box], ["behind", { text, images: [A], files: ["F1"] }, ""]); assert.deepEqual(s.queued(), [text]);
    there({ text: "t2's", images: [] }, { ...chat, id: "t2" }, () => {}); assert.equal(s.waiting.length, 2, "another chat's");
  }
  const s = await setup(), there = createSendMessage({ session: s.eng.session, outbox: () => s.use }), out = [], plan = { id: "t1", status: "needs_you", who: "Claude", tool: "claude", readOnly: "", feedback: 3 };
  s.send("use tabs", { chat: plan }); there({ text: "use spaces" }, plan, (o) => out.push(o.kind)); assert.deepEqual([out, s.waiting.length], [["refused"], 1], "and a plan's feedback");
});

// ---- which outbox, which queue, which message of it
const armed = (s) => { const n = { box: 0, other: 0 }; for (const k of ["box", "other"]) { const arm = s[k].arm; s[k].arm = () => { n[k]++; arm(); }; } return n; };
test("a message whose answer comes once another Server's chat is on screen: its failure holds what was queued on its own Server, and only that; a taken or queued one starts its own outbox", async () => {
  const s = await setup(); s.send("first"); s.send("second"); s.other.queue.add("t1", { text: "there" }); s.use = s.other; await s.answer(FAILED);
  assert.deepEqual([s.box.queue.list("t1")[0].error, s.other.queue.list("t1")[0].error], [FIRST_FAILED, ""]);
  for (const [r, paused] of [[ACK, true], [BUSY, false]]) { const b = await setup(); if (paused) QUEUE.paused(b); b.send("new"); const n = armed(b); b.use = b.other; await b.answer(r); assert.deepEqual(n, { box: 1, other: 0 }); }
  const q = await setup(), n = armed(q); q.send("x", { chat: { status: "running" } }); assert.deepEqual(n, { box: 1, other: 0 });
});
test("an ordinary send waits as long as any call does (lib/engineSession.js: 15 s)", async () => {
  const s = await setup(), call = s.eng.session.call; let args = []; s.eng.session.call = (...a) => { args = a; return call(...a); }; s.send("hello"); assert.equal(args[1], undefined);
});
test("after Stop, a message that has to be queued because the chat works does not end the pause", async () => {
  const s = await setup(); QUEUE.paused(s); assert.equal(kindOf(s.send("new", { chat: { status: "running" } })), "queued"); assert.deepEqual([s.box.queue.isPaused("t1"), s.queued()], [true, ["earlier", "new"]]);
});
test("a failure marks the first queued message, and only a first one that is marked lets a new message past; another chat's queue does not count", async () => {
  const s = await setup(); s.send("first"); s.send("second"); s.send("third"); s.box.queue.add("t2", { text: "elsewhere" }); await s.answer(FAILED);
  assert.deepEqual(s.box.queue.list("t1").map((i) => i.error), [FIRST_FAILED, ""]); assert.equal(s.box.queue.list("t2")[0].error, "");
  const b = await setup(); b.add("one"); b.add("two", FIRST_FAILED); assert.equal(kindOf(b.send("new")), "queued", "the first waits for its turn, not for the person");
  for (const make of [() => {}, (q) => q.pause("t2"), (q) => { const it = q.list("t2")[0]; q.begin("t2", it.qid); q.fail("t2", it.qid, FIRST_FAILED); }]) {
    const c = await setup(); c.box.queue.add("t2", { text: "elsewhere" }); make(c.box.queue); const was = [c.box.queue.isPaused("t2"), c.box.queue.list("t2")[0].error];
    assert.equal(kindOf(c.send("hello")), "asked"); await c.answer(ACK); assert.deepEqual([c.box.queue.isPaused("t2"), c.box.queue.list("t2")[0].error], was);
  }
});
test("Enter again with only a new picture, or only a new file, is no repeat: that goes behind", async () => {
  const A = PIC("A"), B = PIC("B");
  for (const [images, files, more] of [[[A, B], ["F1"], { text: "", images: [B], files: [] }], [[A], ["F1", "F2"], { text: "", images: [], files: ["F2"] }]]) {
    const s = await setup(); s.send("first", { images: [A], files: ["F1"] }); const o = s.send("first", { images, files }).out[0]; assert.deepEqual([o.kind, o.gone], ["behind", more]);
  }
});

// ---- the order, and another chat or Server by the time the answer comes
test("what needs no server is shown before the call returns; a send is on its way before the server is asked", async () => {
  const s = await setup(); s.send("x", { chat: { status: "running" } }); assert.deepEqual(s.log, ["queued"]);
  const o = await setup(); let kind = ""; const call = o.eng.session.call; o.eng.session.call = (m) => { if (!kind) { kind = "asking"; kind = kindOf(o.send("second")); } return call(m); };
  o.send("first"); assert.equal(kind, "behind");
});
test("a view that moved to another Server: the answer still acts on the outbox the message was sent from", async () => {
  const s = await setup(), x = s.send("hello"); s.use = s.other; const y = s.send("there"); assert.equal(s.waiting.length, 2, "another Server's chat with the same id is another chat");
  await s.answer(BUSY); assert.deepEqual([x.out[0].id, s.box.queue.size("t1"), s.other.queue.size("t1")], ["t1", 1, 0]); await s.answer(ACK); assert.equal(y.out[0].kind, "sent");
});

// ---- the chat view applies the outcome (ui/termView.js in mini-dom): the plan card's feedback, a read-only chat, and the draw after a pause ended
test("the chat view: what it says about the chat, and what it does with each outcome", async (t) => {
  const dom = require("./helpers/mini-dom.js"), restore = dom.install(), had = Object.getOwnPropertyDescriptor(globalThis, "window"), realTimeout = globalThis.setTimeout, realInterval = globalThis.setInterval;
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  for (const [k, real] of [["setTimeout", realTimeout], ["setInterval", realInterval]]) globalThis[k] = (f, ms, ...a) => { const x = real(f, ms, ...a); if (ms > 100) x.unref(); return x; };
  t.after(() => { globalThis.setTimeout = realTimeout; globalThis.setInterval = realInterval; restore(); if (had) Object.defineProperty(globalThis, "window", had); else delete globalThis.window; });
  const s = await setup(), { createTermView } = await imp("ui/termView.js"), one = (id, status, needs = null) => ({ id, name: id, title: "", status, needs, cwd: "/home/demo/app", project: "", account: "", createdAt: 1, lastActiveAt: 1 });
  let ro = "", cur = "t1", list = [one("t1", "idle"), one("t2", "idle")]; s.eng.set({ terms: () => list });
  const view = createTermView({ session: s.eng.session, getState: () => ({ route: { id: cur } }), compact: true, outbox: () => s.box, readOnly: () => ro }); document.body.append(view.el);
  const show = (id = cur) => { cur = id; view.update({ route: { id } }); }, ta = view.el.querySelector("textarea"), flash = () => { const f = view.el.querySelector(".tflash"); return [f.textContent, f.classList.contains("err")]; };
  const enter = async (text) => { ta.value = text; ta.dispatchEvent(dom.makeEvent("input")); dom.key(ta, "Enter"); await new Promise((f) => setImmediate(f)); }, queue = () => view.el.querySelector(".tqueue-host").textContent;
  show(); ro = "Read only here."; await enter("hello"); assert.deepEqual([flash(), ta.value, s.waiting.length], [["Read only here.", true], "hello", 0]); ro = "";
  // a paused queue: once the new message is taken the pause is off the screen too
  s.add("earlier"); s.box.queue.pause("t1"); show(); assert.match(queue(), /Paused because you stopped Claude/); await enter("new"); await s.answer(ACK); assert.doesNotMatch(queue(), /Paused/); assert.equal(ta.value, "");
  assert.equal(s.waiting.length, 0, "what waited does not go right behind it"); s.now += 5000; show(); assert.equal(s.waiting[0].m.text, "earlier", "it goes after that"); await s.answer(ACK);
  // a message handed back after another chat was opened: this chat's box is left alone, and that chat's draft has let it go
  await enter("for t1"); show("t2"); ta.value = "for t1"; await s.answer(BUSY); assert.equal(ta.value, "for t1", "t2's own text"); show("t1"); assert.equal(ta.value, ""); assert.deepEqual(s.queued(), ["for t1"]); s.box.queue.clear("t1");
  // queued while Claude works: the queue box shows it at once, and it is no error
  list = [one("t1", "running"), list[1]]; show(); ta.value = "later"; ta.dispatchEvent(dom.makeEvent("input")); dom.key(ta, "Enter");
  assert.match(queue(), /Queued \(1\).*later/); assert.deepEqual([flash(), ta.value], [[FINISHES, false], ""], "in the same moment as Enter"); s.box.queue.clear("t1");
  // the plan card: its feedback line, the text in the box, Send; the card's buttons are back once it is taken
  const plan = { kind: "plan", at: 7, plan: "# Do it", options: [{ n: 1, label: "Yes, and manually approve edits" }, { n: 2, label: "Tell Claude what to change" }] };
  list = [one("t1", "needs_you", plan), list[1]]; show(); await enter("too early"); assert.deepEqual(flash(), ["Claude is waiting for your answer above. Answer it first.", true]);
  const back = () => view.el.querySelectorAll("button").find((b) => b.textContent === "Back to the choices"), change = view.el.querySelectorAll("button").find((b) => b.getAttribute("title") === "Tell Claude what to change"); assert.ok(change, "the plan's feedback line"); change.click(); assert.ok(back());
  await enter("use tabs"); assert.equal(s.waiting[0].m.note, "use tabs"); await s.answer(FAILED); assert.deepEqual([flash(), ta.value, !!back()], [["no", true], "use tabs", true], "not taken: all as it was");
  await enter("use tabs"); assert.equal(ta.value, "use tabs", "in the box until it is taken"); await s.answer(ACK); assert.deepEqual([ta.value, !!back()], ["", false]);
});

/** The chat view with chats t1 and t2 (o: the fields of each), its files uploaded at once. press(label): the button with that title or text. */
async function chatView(t, o = {}) {
  const dom = require("./helpers/mini-dom.js"), restore = dom.install(), had = Object.getOwnPropertyDescriptor(globalThis, "window"), realTimeout = globalThis.setTimeout, realInterval = globalThis.setInterval;
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  for (const [k, real] of [["setTimeout", realTimeout], ["setInterval", realInterval]]) globalThis[k] = (f, ms, ...a) => { const x = real(f, ms, ...a); if (ms > 100) x.unref(); return x; };
  t.after(() => { globalThis.setTimeout = realTimeout; globalThis.setInterval = realInterval; restore(); if (had) Object.defineProperty(globalThis, "window", had); else delete globalThis.window; });
  const s = await setup(), { createTermView } = await imp("ui/termView.js"), { composerFiles } = await imp("ui/composer.js"), tick = () => new Promise((f) => setImmediate(f)); let cur = "t1", n = 0;
  const one = (id, x) => ({ id, name: id, title: "", status: "idle", needs: null, cwd: "/home/demo/app", project: "", account: "", createdAt: 1, lastActiveAt: 1, ...x }); s.list = [one("t1", o.t1), one("t2", o.t2)]; s.eng.set({ terms: () => s.list });
  const { deadNet } = require("./helpers/fake-session.js"), net = { ...deadNet(), getCsrf: () => "c", upload: (_u, f) => ({ done: Promise.resolve({ status: 200, json: { ok: true, file: { id: "F" + ++n, name: f.name, size: 5 } } }), abort() {} }) };
  s.view = createTermView({ session: s.eng.session, getState: () => ({ route: { id: cur } }), compact: true, outbox: () => s.box, net }); document.body.append(s.view.el); s.ta = s.view.el.querySelector("textarea");
  s.show = (id = cur) => { cur = id; s.view.update({ route: { id } }); }; s.flash = () => { const f = s.view.el.querySelector(".tflash"); return f.hidden ? "" : f.textContent; };
  s.enter = async (text) => { s.ta.value = text; s.ta.dispatchEvent(dom.makeEvent("input")); dom.key(s.ta, "Enter"); await tick(); };
  s.file = async (name) => { await composerFiles.get(s.view.el.querySelector(".composer"))([{ name, type: "text/plain", size: 5 }]); await tick(); await tick(); }; s.chips = () => s.view.el.querySelectorAll(".fchip-n").map((x) => x.textContent);
  s.press = (label) => { const b = s.view.el.querySelectorAll("button").find((x) => x.textContent === label || x.getAttribute("title") === label); if (b) b.click(); return !!b; };
  s.has = (label) => s.view.el.querySelectorAll("button").some((x) => x.textContent === label);
  s.show(); return s;
}
const plan = (at) => ({ status: "needs_you", needs: { kind: "plan", at, plan: "# Do it", options: [{ n: 1, label: "Yes, and manually approve edits" }, { n: 2, label: "Tell Claude what to change" }] } }), CHANGE = "Tell Claude what to change", BACK = "Back to the choices";

test("the chat view: a /command is judged by the chat's own tool, and the sentences name that tool", async (t) => {
  const A = await imp("lib/accounts.js"); A.setAccounts([{ id: "work", kind: "claude", default: true }, { id: "cdx", kind: "codex" }]); t.after(() => A.setAccounts([]));
  const s = await chatView(t, { t1: { account: "work" }, t2: { account: "cdx" } });
  await s.enter("/status"); assert.match(s.flash(), /needs an argument/, "Claude Code's"); assert.equal(s.waiting.length, 0);
  s.show("t2"); await s.enter("/status"); assert.equal(s.waiting.length, 1, "Codex's own goes"); await s.answer(ACK);
  s.list = [s.list[0], { ...s.list[1], status: "running" }]; s.show(); await s.enter("later"); assert.equal(s.flash(), "Queued. It is sent when Codex finishes, while this window is open.");
});
test("the chat view: feedback goes only to the plan it was opened on; an answer for one chat leaves another chat's feedback open", async (t) => {
  const s = await chatView(t, { t1: plan(7), t2: plan(9) }); assert.ok(s.press(CHANGE));
  s.list = [{ ...s.list[0], ...plan(8) }, s.list[1]]; await s.enter("use tabs"); assert.equal(s.waiting.length, 0, "another plan has come: not its answer"); assert.match(s.flash(), /waiting for your answer above/);
  s.show(); assert.ok(s.press(CHANGE)); await s.enter("use tabs"); assert.equal(s.waiting[0].m.n, 2);
  s.show("t2"); assert.ok(s.press(CHANGE)); assert.ok(s.has(BACK)); await s.answer(ACK); s.show(); assert.ok(s.has(BACK), "t2's feedback is still open");
});
test("the chat view: a sent file leaves the box of its chat, also when the answer comes while another page is on screen; another chat's file stays", async (t) => {
  const s = await chatView(t); await s.file("a.txt"); await s.enter("look"); assert.deepEqual(s.waiting[0].m.files, ["F1"]);
  s.view.hide(); await s.answer(ACK); s.show(); assert.deepEqual([s.chips(), s.ta.value], [[], ""]);
  await s.file("b.txt"); await s.enter("again"); s.show("t2"); await s.file("c.txt"); await s.answer(ACK); assert.deepEqual(s.chips(), ["c.txt"]); s.show("t1"); assert.deepEqual([s.chips(), s.ta.value], [[], ""]);
});
test("the chat view: a permission card the transcript has gone past does not refuse a message", async (t) => {
  const s = await chatView(t, { t1: { status: "needs_you", needs: { kind: "permission", at: 5, message: "Claude needs your permission", question: "Go on?", options: [{ n: 1, label: "Yes", choice: "allow_once" }] } } });
  await s.enter("hello"); assert.equal(s.waiting.length, 0, "the card is up");
  s.eng.emit({ type: "v2_term_snapshot", id: "t1", items: [{ type: "turn_end", id: "e1", at: 9 }], truncatedBefore: 0 }); await s.enter("hello"); assert.equal(s.waiting.length, 1); assert.equal(s.waiting[0].m.text, "hello");
});

test("the id of a failed message: kept over a refusal, behind another view's message and for a picture alone; gone once the chat was stopped (from any view, also while it was on its way) or closed", async () => {
  const { createSendMessage } = await imp("lib/sendMessage.js"), { MAX_QUEUED } = await imp("lib/termQueue.js"), RUN = { chat: { status: "running" } };
  const failed = async (text = "hello", o = {}) => { const s = await setup(); s.send(text, o); const mid = s.waiting[0].m.mid; await s.answer(FAILED); return { s, mid }; };
  const view = (s) => createSendMessage({ session: s.eng.session, outbox: () => s.use }), CHAT = { id: "t1", status: "idle", who: "Claude", tool: "claude", readOnly: "", feedback: null };
  { const { s, mid } = await failed(); for (let i = 0; i < MAX_QUEUED; i++) s.add("m" + i); assert.equal(kindOf(s.send("hello", RUN)), "refused"); assert.equal(kindOf(s.send("hello", { chat: { status: "needs_you" } })), "refused"); s.box.queue.clear("t1"); s.send("hello"); assert.equal(s.waiting[0].m.mid, mid, "after a refusal"); }
  { const { s, mid } = await failed(); view(s)({ text: "from there" }, CHAT, () => {}); assert.equal(kindOf(s.send("hello")), "behind"); assert.equal(s.box.queue.list("t1")[0].mid, mid, "behind another view's"); s.box.queue.clear("t1"); await s.answer(ACK); s.send("hello"); assert.notEqual(s.waiting[0].m.mid, mid, "written once more after that"); }
  { const { s, mid } = await failed("", { images: [PIC("A")] }); s.edited("t1", ""); s.send("", { images: [PIC("A")] }); assert.equal(s.waiting[0].m.mid, mid, "a picture alone: the box has no text to empty"); }
  { const { s, mid } = await failed(); s.stopped("t2"); s.forget("t2"); s.send("hello"); assert.equal(s.waiting[0].m.mid, mid, "another chat's Stop"); }
  { const { s, mid } = await failed(); s.stopped("t1"); s.send("hello"); assert.notEqual(s.waiting[0].m.mid, mid, "stopped"); const second = s.waiting[0].m.mid; await s.answer(FAILED); s.send("hello"); assert.equal(s.waiting[0].m.mid, second, "and its next try is one message again"); }
  { const { s, mid } = await failed(); view(s).stopped("t1"); s.send("hello"); assert.notEqual(s.waiting[0].m.mid, mid, "stopped from another view"); }
  { const s = await setup(); s.send("hello"); const { mid } = s.waiting[0].m; s.stopped("t1"); await s.answer(FAILED); s.send("hello"); assert.notEqual(s.waiting[0].m.mid, mid, "stopped while it was on its way"); }
  { const { s, mid } = await failed(); s.forget("t1"); s.send("hello"); assert.notEqual(s.waiting[0].m.mid, mid, "closed"); }
  { const s = await setup(), bad = s.add("lost", "the server did not answer"), ok = s.add("waits"), was = [bad.mid, ok.mid]; s.box.queue.pause("t1"); const now = s.box.queue.list("t1").map((i) => i.mid); assert.notEqual(now[0], was[0], "a queued one that failed, then Stop: Retry is a new message"); assert.equal(now[1], was[1]); }
});
test("each view of a chat is told when a message changed its queue, and no other chat's", async () => {
  const s = await setup(), told = []; s.box.watch((id, e) => { told.push([id, e.type]); }); s.send("first"); assert.deepEqual(told, []); s.send("second"); assert.deepEqual(told, [["t1", "changed"]]); await s.answer(FAILED); assert.deepEqual(told, [["t1", "changed"], ["t1", "changed"]]);
});

test("the chat view, an older Linked Server's permission card: a note with Deny while the queue is full denies nothing and stays in the box; a denial that fails takes the note back out", async (t) => {
  const s = await chatView(t, { t1: { status: "needs_you", needs: { kind: "permission", at: 5, message: "Claude needs your permission", question: "Go on?", options: [{ n: 1, label: "Yes", choice: "allow_once" }, { n: 2, label: "No", choice: "deny" }] } } });
  for (let i = 0; i < 10; i++) s.add("m" + i); s.show(); await s.enter("not that file"); assert.equal(s.waiting.length, 0, "no denial"); assert.match(s.flash(), /The queue is full/); assert.equal(s.ta.value, "not that file"); assert.equal(s.queued().length, 10);
  s.box.queue.clear("t1"); s.show(); await s.enter("not that file"); assert.equal(s.waiting[0].m.type, "v2_term_answer"); assert.deepEqual(s.queued(), ["not that file"]); await s.answer(FAILED); assert.deepEqual([s.queued(), s.ta.value], [[], "not that file"]);
});
