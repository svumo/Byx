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
  assert.equal(s.waiting[0].m.text, "earlier", "and what waited goes"); await s.answer(ACK);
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
