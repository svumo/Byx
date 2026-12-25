// A message typed while the one before is still on its way (the server answers a send only once the tool has taken it, a second or more later) is never lost: at
// every moment around a permission card's arrival it ends up sent, queued, or still in the box. The real chat view (ui/termView.js) in mini-dom, with a server that is stepped by hand.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path"), { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const { fakeSession } = require("./helpers/fake-session.js");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);
const tick = () => new Promise((r) => setTimeout(r, 0));
const FIRST = "run the tests", NEXT = "and then the linter";

async function chat(t, { reply = () => ({ type: "v2_term_ack", ok: true }) } = {}) {
  const restore = dom.install(), had = Object.getOwnPropertyDescriptor(globalThis, "window");
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  const realTimeout = globalThis.setTimeout, realInterval = globalThis.setInterval;
  globalThis.setTimeout = (f, ms, ...a) => { const x = realTimeout(f, ms, ...a); if (ms > 100) x.unref(); return x; };
  globalThis.setInterval = (f, ms, ...a) => { const x = realInterval(f, ms, ...a); x.unref(); return x; };
  t.after(() => { globalThis.setTimeout = realTimeout; globalThis.setInterval = realInterval; restore(); if (had) Object.defineProperty(globalThis, "window", had); else delete globalThis.window; });
  const { createTermView } = await imp("ui/termView.js"), { createOutbox } = await imp("lib/outbox.js");
  const s = { route: { id: "t1" }, sent: [], waiting: [], now: 1000 };
  const one = (id, status, needs = null) => ({ id, name: "Chat " + id, title: "", status, needs, cwd: "/home/demo/app", project: "", account: "", createdAt: 1, lastActiveAt: 1 });
  s.list = [one("t1", "idle"), one("t2", "idle")];
  const call = (m) => (m.type !== "v2_term_send" ? Promise.resolve({ type: "v2_term_ack", ok: true }) : new Promise((r) => { s.sent.push(m); s.waiting.push(() => r(reply(m))); }));
  const st = () => ({ route: s.route }), eng = fakeSession({ terms: () => s.list, call }), { session } = eng; s.eng = eng; s.told = [];
  s.box = createOutbox({ session, onFail: (...x) => s.told.push(x), now: () => s.now, setTimer: () => 1, clearTimer: () => {} });
  s.view = createTermView({ session, getState: st, compact: true, outbox: () => s.box });
  document.body.append(s.view.el);
  const ta = s.view.el.querySelector("textarea");
  s.show = (id = s.route.id) => { s.route = { id }; s.view.update(st()); };
  s.status = (status, needs) => { s.list = [one("t1", status, needs), s.list[1]]; s.show(); };
  s.type = (text) => { ta.value = text; ta.dispatchEvent(dom.makeEvent("input")); };
  s.append = (text) => s.type(ta.value + text);      // what a person does: the sent text is still in the box
  s.ta = ta;
  s.enter = async () => { dom.key(ta, "Enter"); await tick(); };
  s.ack = async () => { while (s.waiting.length) { s.waiting.shift()(); await tick(); } };
  s.text = () => ta.value; s.queued = () => s.box.queue.list("t1").map((i) => i.text); s.texts = () => s.sent.map((m) => m.text);
  s.show();
  return s;
}
const CARD = { kind: "permission", at: 5, message: "Claude needs your permission", question: "Do you want to proceed?", options: [{ n: 1, label: "Yes", choice: "allow_once" }, { n: 2, label: "No", choice: "deny" }] };
// what happens around the card, in order: the first message goes out, the tool takes it, the card comes, the server answers the send. The answer may also come before the card.
const LATE = [(s) => { s.type(FIRST); return s.enter(); }, (s) => s.status("running"), (s) => s.status("needs_you", CARD), (s) => s.ack()];
const SOON = [LATE[0], LATE[1], LATE[3], LATE[2]];

for (const [name, steps] of [["the card before the send is answered", LATE], ["the card after it", SOON]]) {
  for (let typed = 1; typed <= steps.length; typed++) for (let entered = typed; entered <= steps.length + 1; entered++) {
    test("a follow-up is not lost (" + name + "): typed after step " + typed + (entered > steps.length ? ", not entered" : ", entered after step " + entered), async (t) => {
      const s = await chat(t);
      for (let i = 1; i <= steps.length; i++) { await steps[i - 1](s); if (i === typed) s.type(NEXT); if (i === entered) await s.enter(); }
      const onCard = s.sent.length > 1;      // it went to a terminal that was about to show, or showed, a question: it could be typed into the question
      await s.ack();
      const places = [s.queued().includes(NEXT), s.text() === NEXT].filter(Boolean).length;
      assert.equal(onCard, false, "not sent into the terminal behind the first one: " + JSON.stringify(s.texts()));
      assert.equal(places, 1, JSON.stringify({ sent: s.texts(), queued: s.queued(), box: s.text() }));
      assert.deepEqual(s.texts(), [FIRST]);
    });
  }
}

for (const [name, steps] of [["the card before the send is answered", LATE], ["the card after it", SOON]]) {
  for (let typed = 1; typed <= steps.length; typed++) for (let entered = typed; entered <= steps.length + 1; entered++) {
    test("a follow-up added behind the sent text (" + name + "): typed after step " + typed + (entered > steps.length ? ", not entered" : ", entered after step " + entered), async (t) => {
      const s = await chat(t);
      for (let i = 1; i <= steps.length; i++) { await steps[i - 1](s); if (i === typed) s.append(" " + NEXT); if (i === entered) await s.enter(); }
      await s.ack();
      assert.deepEqual(s.texts(), [FIRST], "the first message goes once");
      assert.equal([s.queued().includes(NEXT), s.text().trim() === NEXT].filter(Boolean).length, 1, JSON.stringify({ queued: s.queued(), box: s.text() }));
      assert.ok(![...s.queued(), s.text()].some((x) => x.includes(FIRST)), JSON.stringify({ queued: s.queued(), box: s.text() }));
    });
  }
}
test("the answer to a send keeps the caret in place, and leaves a box whose sent part was edited", async (t) => {
  const s = await chat(t); s.type(FIRST); await s.enter(); s.append("\nand then lint"); s.ta.focus();
  s.ta.selectionStart = FIRST.length + 5; s.ta.selectionEnd = FIRST.length + 9; await s.ack();
  assert.deepEqual([s.text(), s.ta.selectionStart, s.ta.selectionEnd], ["and then lint", 4, 8]);
  for (const edited of ["run the unit tests", FIRST + "uite", "please " + FIRST]) { const e = await chat(t); e.type(FIRST); await e.enter(); e.type(edited); await e.ack(); assert.equal(e.text(), edited); }
});
test("a follow-up behind a first message that failed waits for Retry, or for the first to go", async (t) => {
  let ok = false; const reply = () => (ok ? { type: "v2_term_ack", ok: true } : { type: "v2_term_error", code: "failed", error: "no" }), pump = async (s) => { s.now += 5000; s.box.pump(); await tick(); };
  const start = async () => { ok = false; const s = await chat(t, { reply }); s.type(FIRST); await s.enter(); s.append(" " + NEXT); await s.enter(); await s.ack(); await pump(s); return s; };
  const a = await start(); assert.deepEqual([a.texts(), a.queued(), a.text()], [[FIRST], [NEXT], FIRST], "nothing goes ahead of the first");
  ok = true; const retry = a.view.el.querySelectorAll("button").find((b) => b.textContent === "Retry"); assert.ok(retry, "with a Retry"); retry.click(); await pump(a); assert.deepEqual(a.texts(), [FIRST, NEXT]);
  const b = await start(); ok = true; await b.enter(); assert.deepEqual(b.texts(), [FIRST, FIRST], "the first can be sent again, ahead of it"); await b.ack(); b.status("running"); b.box.pump(); b.status("idle"); await pump(b); assert.deepEqual(b.texts(), [FIRST, FIRST, NEXT]);
  const c = await start(); await c.enter(); await c.ack(); await pump(c); assert.deepEqual([c.texts(), c.queued()], [[FIRST, FIRST], [NEXT]], "failed again: still waiting");
});
test("a first message that failed is sent again and the server is busy: it is queued ahead, and both go out in order without Retry", async (t) => {
  let answer = { type: "v2_term_error", code: "failed", error: "no" };
  const s = await chat(t, { reply: () => answer }), pump = async () => { s.now += 5000; s.box.pump(); await tick(); await s.ack(); };
  s.type(FIRST); await s.enter(); s.append(" " + NEXT); await s.enter(); await s.ack(); assert.deepEqual(s.queued(), [NEXT]);
  answer = { type: "v2_term_error", code: "busy", error: "busy" }; await s.enter(); await s.ack();
  assert.deepEqual([s.queued(), s.text()], [[FIRST, NEXT], ""]);
  answer = { type: "v2_term_ack", ok: true }; await pump(); await pump();
  assert.deepEqual(s.texts(), [FIRST, FIRST, FIRST, NEXT]); assert.deepEqual(s.queued(), []);
});
test("a message whose delivery is not known waits for the person's Retry, also when a new one is handed back as busy in front of it", async (t) => {
  const s = await chat(t, { reply: () => ({ type: "v2_term_error", code: "busy", error: "busy" }) }), q = s.box.queue, a = q.add("t1", { text: "maybe delivered" }).item;
  q.begin("t1", a.qid); q.fail("t1", a.qid, "the server did not answer"); q.pause("t1");
  s.type("new"); await s.enter(); await s.ack(); assert.deepEqual(s.queued(), ["new", "maybe delivered"]); assert.equal(q.isPaused("t1"), false); assert.equal(q.list("t1")[1].error, "the server did not answer");
});
test("unsent text in the Terminal box: the message waits in the queue with the reason in plain words, and goes by itself", async (t) => {
  const WHY = "There is unsent text in the input box in the Terminal tab: send it or delete it there."; let ok = false;
  const s = await chat(t, { reply: () => (ok ? { type: "v2_term_ack", ok: true } : { type: "v2_term_error", code: "busy", hold: true, error: WHY }) }), pump = async () => { s.now += 5000; s.box.pump(); await tick(); await s.ack(); };
  s.type(FIRST); await s.enter(); await s.ack(); const hint = () => s.view.el.querySelector(".tqueue-t").textContent;
  assert.deepEqual(s.queued(), [FIRST]); assert.equal(hint(), WHY + " This message is sent by itself after that."); await pump(); assert.equal(hint(), WHY + " This message is sent by itself after that.", "still, after another try");
  ok = true; await pump(); assert.deepEqual(s.queued(), []); assert.deepEqual(s.texts(), [FIRST, FIRST, FIRST]);
});
test("a message keeps its id when it is sent again after busy; the same words written again have another", async (t) => {
  let ok = false; const s = await chat(t, { reply: () => (ok ? { type: "v2_term_ack", ok: true } : { type: "v2_term_error", code: "busy", error: "busy" }) });
  s.type("continue"); await s.enter(); await s.ack(); ok = true; s.now += 5000; s.box.pump(); await tick(); await s.ack(); assert.deepEqual(s.queued(), []);
  s.type("continue"); await s.enter(); await s.ack(); const m = s.sent.map((x) => x.mid); assert.equal(m.length, 3); assert.ok(m[0] && m[0] === m[1], JSON.stringify(m)); assert.notEqual(m[2], m[0]);
});
test("a stored draft of another chat loses only the sent text", async (t) => {
  const s = await chat(t); s.type(FIRST); await s.enter(); s.append("\n" + NEXT); s.show("t2"); await s.ack(); s.show("t1"); assert.equal(s.text(), NEXT);
});
test("a follow-up queued behind a send that then fails: the first is still in the box; behind a busy one: it is queued ahead", async (t) => {
  const f = await chat(t, { reply: () => ({ type: "v2_term_error", code: "failed", error: "no" }) }); f.type(FIRST); await f.enter(); f.append(" " + NEXT); await f.enter();
  assert.deepEqual([f.text(), f.queued()], [FIRST, [NEXT]]); await f.ack(); assert.equal(f.text(), FIRST);
  const b = await chat(t, { reply: () => ({ type: "v2_term_error", code: "busy", error: "busy" }) }); b.type(FIRST); await b.enter(); b.append(" " + NEXT); await b.enter(); await b.ack();
  assert.deepEqual(b.queued(), [FIRST, NEXT]); assert.equal(b.text(), "");
});
// Pictures go with the message they were added for, once. The shrink needs a browser: a stand-in gives each picture its own data.
async function withPicture(t, o) {
  const s = await chat(t, o), { composerFiles } = await imp("ui/composer.js"), make = document.createElement, was = globalThis.createImageBitmap; let n = 0;
  document.createElement = (tag) => { const e = make.call(document, tag); if (tag === "canvas") { const data = "PIC" + ++n; e.getContext = () => ({ drawImage() {} }); e.toDataURL = () => "data:image/jpeg;base64," + data; } return e; };
  globalThis.createImageBitmap = async () => ({ width: 10, height: 10 });
  t.after(() => { globalThis.createImageBitmap = was; });
  s.picture = () => composerFiles.get(s.view.el.querySelector(".composer"))([{ name: "a.png", type: "image/png", size: 10 }]);
  s.pics = () => s.view.el.querySelectorAll(".pv").length; s.sentPics = () => s.sent.map((m) => (m.images || []).map((p) => p.data)); s.queuedAll = () => s.box.queue.list("t1").map((i) => [i.text, i.images.map((p) => p.data)]);
  return s;
}
test("a message with only a picture is sent once, also when Enter is pressed again before the answer", async (t) => {
  const s = await withPicture(t); await s.picture(); await s.enter(); await s.enter(); assert.deepEqual(s.sentPics(), [["PIC1"]]); assert.deepEqual(s.queuedAll(), []);
  await s.ack(); assert.equal(s.pics(), 0); assert.deepEqual(s.sentPics(), [["PIC1"]]);
});
test("a caption typed behind a picture that is on its way is a message of its own, without that picture", async (t) => {
  const s = await withPicture(t); await s.picture(); await s.enter(); s.type("the caption"); await s.enter();
  assert.deepEqual(s.queuedAll(), [["the caption", []]]); assert.equal(s.text(), ""); assert.equal(s.pics(), 1, "the first is still on its way");
  await s.ack(); assert.equal(s.pics(), 0); assert.deepEqual(s.queuedAll(), [["the caption", []]]);
  const k = await withPicture(t); await k.picture(); await k.enter(); k.type("not entered yet"); await k.ack(); assert.deepEqual([k.text(), k.pics()], ["not entered yet", 0]);
});
test("a new text and a new picture behind a message with a picture: only the new ones are queued", async (t) => {
  for (const second of [FIRST + " " + NEXT, NEXT]) {
    const s = await withPicture(t); s.type(FIRST); await s.picture(); await s.enter(); s.type(second); await s.picture(); await s.enter();
    assert.deepEqual(s.queuedAll(), [[NEXT, ["PIC2"]]]); await s.ack(); assert.deepEqual(s.sentPics(), [["PIC1"]]); assert.deepEqual([s.text(), s.pics()], ["", 0]);
  }
});
test("a queued follow-up waits for the send before it, then goes once", async (t) => {
  const s = await chat(t); s.type(FIRST); await s.enter(); s.type(NEXT); await s.enter();
  assert.deepEqual(s.queued(), [NEXT]); s.box.pump(); await tick(); assert.deepEqual(s.texts(), [FIRST], "the first is still on its way");
  s.status("running"); await s.ack(); s.status("idle"); await tick(); assert.deepEqual(s.texts(), [FIRST, NEXT]); await s.ack(); assert.deepEqual(s.queued(), []);
});

test("Enter twice on the same text sends it once; a sent message leaves the box, also from another chat", async (t) => {
  const s = await chat(t); s.type(FIRST); await s.enter(); await s.enter(); assert.deepEqual(s.texts(), [FIRST]); assert.deepEqual(s.queued(), []);
  s.show("t2"); s.type("for the other chat"); await s.ack(); assert.equal(s.text(), "for the other chat", "another chat's draft stays");
  s.show("t1"); assert.equal(s.text(), "");
});

test("a send that is refused keeps both: busy queues the first and leaves what was typed since; another failure lets the next one go", async (t) => {
  const s = await chat(t, { reply: () => ({ type: "v2_term_error", code: "busy", error: "busy" }) }); s.type(FIRST); await s.enter(); s.type(NEXT); await s.ack();
  assert.deepEqual(s.queued(), [FIRST]); assert.equal(s.text(), NEXT);
  const f = await chat(t, { reply: () => ({ type: "v2_term_error", code: "failed", error: "no" }) }); f.type(FIRST); await f.enter(); await f.ack();
  assert.equal(f.text(), FIRST); await f.enter(); assert.deepEqual(f.texts(), [FIRST, FIRST], "it can be sent again");
});

// ---- each chat keeps its own: what is written, attached and said there
const FAIL = { type: "v2_term_error", code: "failed", error: "no room" };
test("a send that fails is said in the chat it came from, and by the app at once; not in the chat on screen", async (t) => {
  const s = await chat(t, { reply: () => FAIL }), flash = () => { const f = s.view.el.querySelector(".tflash"); return f.hidden ? "" : f.textContent; };
  s.type(FIRST); await s.enter(); s.show("t2"); await s.ack();
  assert.equal(flash(), "", "t2 says nothing about t1"); assert.deepEqual(s.told, [["t1", "no room", false]]);
  s.show("t1"); assert.deepEqual([flash(), s.text()], ["A message was not sent: no room", FIRST], "t1 says it, with the text still there"); s.show("t2"); s.show("t1"); assert.equal(flash(), "", "once");
  await s.enter(); s.view.hide(); await s.ack(); s.show("t1"); assert.equal(flash(), "A message was not sent: no room", "also when no chat was on screen");
});
test("a message queued because the terminal was busy is not announced in another chat, nor as a failure", async (t) => {
  const s = await chat(t, { reply: () => ({ type: "v2_term_error", code: "busy", error: "busy" }) }), told = []; s.box.unsent = (...a) => told.push(a);
  s.type(FIRST); await s.enter(); s.show("t2"); await s.ack(); assert.equal(s.view.el.querySelector(".tflash").hidden, true); assert.deepEqual([told, s.queued()], [[], [FIRST]]);
});
test("pictures stay with the chat they were added in, and a sent one leaves that chat's draft", async (t) => {
  const s = await withPicture(t); s.type("look"); await s.picture(); s.show("t2"); assert.deepEqual([s.text(), s.pics()], ["", 0], "not in the next chat");
  await s.picture(); s.show("t1"); assert.deepEqual([s.text(), s.pics()], ["look", 1]);
  await s.enter(); s.show("t2"); assert.equal(s.pics(), 1); await s.ack(); assert.equal(s.pics(), 1, "t2's own"); s.show("t1"); assert.deepEqual([s.text(), s.pics()], ["", 0]); assert.deepEqual(s.sentPics(), [["PIC1"]]);
});
test("a chat left for another page and opened again has its text and picture; another chat opened after that page does not", async (t) => {
  const s = await withPicture(t); s.type("look"); await s.picture(); s.view.hide(); s.show("t1"); assert.deepEqual([s.text(), s.pics()], ["look", 1]);
  s.view.hide(); s.show("t2"); assert.deepEqual([s.text(), s.pics()], ["", 0]); s.view.hide(); s.show("t1"); assert.deepEqual([s.text(), s.pics()], ["look", 1]);
});
test("a file uploaded for a chat does not go to another one opened after another page; its own chat still has it", async (t) => {
  const s = await chat(t), { composerFiles } = await imp("ui/composer.js"), had = globalThis.XMLHttpRequest, wasFetch = globalThis.fetch; globalThis.fetch = async () => ({ ok: true, status: 200, headers: { get: () => "" }, json: async () => ({ ok: true }) });
  globalThis.XMLHttpRequest = class { constructor() { this.upload = {}; } open() {} setRequestHeader() {} getResponseHeader() { return ""; } abort() {} send() {} }; t.after(() => { globalThis.XMLHttpRequest = had; globalThis.fetch = wasFetch; });
  const chips = () => s.view.el.querySelectorAll(".fchip").length;
  await composerFiles.get(s.view.el.querySelector(".composer"))([{ name: "a.txt", type: "text/plain", size: 10 }]); assert.equal(chips(), 1);
  s.view.hide(); s.show("t1"); assert.equal(chips(), 1); s.view.hide(); s.show("t2"); assert.equal(chips(), 0);
});
test("a send whose answer was lost, sent again unchanged from the box, has the same id; after the box was emptied it is a new message", async (t) => {
  const s = await chat(t, { reply: () => ({ ok: false, error: "the server did not answer", timeout: true }) }), mids = () => s.sent.map((m) => m.mid);
  s.type("continue"); await s.enter(); await s.ack(); s.show("t2"); s.show("t1"); await s.enter(); await s.ack(); assert.equal(mids()[1], mids()[0], "also after a look at another chat");
  s.type(""); s.type("continue"); await s.enter(); assert.notEqual(mids()[2], mids()[0]);
});

test("a send that fails while the chat's Terminal tab is open is said by the app: the chat's own line is out of sight", async (t) => {
  const s = await chat(t, { reply: () => FAIL }); s.type("hello"); await s.enter(); document.querySelector ||= () => null; document.head ||= { appendChild() {} }; s.view.el.querySelectorAll('[role="tab"]').find((b) => /Terminal/.test(b.textContent)).click(); const n = s.told.length; await s.ack();
  assert.deepEqual(s.told.slice(n), [["t1", "no room", false]]);
});
test("the app is told whether a message that was not sent waits in the queue (sent from there, or its chat was closed) or is still in the box", async (t) => {
  const s = await chat(t, { reply: () => FAIL }); s.type("hello"); await s.enter(); s.show("t2"); await s.ack(); assert.deepEqual(s.told, [["t1", "no room", false]]);
  s.box.queue.add("t1", { text: "queued" }); s.box.queue.resume("t1"); s.now += 9000; s.box.pump(); await s.ack(); assert.deepEqual(s.told[1], ["t1", "no room", true]); s.list = [s.list[1]]; s.box.pump(); assert.equal(s.told[2][2], true);
});
test("two views of one chat: a message queued in the one shows Retry there at once when the other's, which it waited for, is refused", async (t) => {
  const s = await chat(t, { reply: () => FAIL }), { createTermView } = await imp("ui/termView.js"), there = createTermView({ session: s.eng.session, getState: () => ({ route: { id: "t1" } }), compact: true, outbox: () => s.box });
  document.body.append(there.el); there.update({ route: { id: "t1" } }); const ta = there.el.querySelector("textarea"), box = (v) => v.el.querySelector(".tqueue-host").textContent;
  s.type("first"); await s.enter(); ta.value = "second"; ta.dispatchEvent(dom.makeEvent("input")); dom.key(ta, "Enter"); await tick(); assert.match(box(there), /Queued \(1\)/); assert.match(box(s.view), /second/, "the first view shows it too");
  await s.ack(); assert.match(box(there), /Retry/); assert.match(box(there), /did not go through/);
});
test("a message that failed while its chat was off screen: whichever view opens the chat first says so, once, also after a visit to its Terminal tab", async (t) => {
  const s = await chat(t, { reply: () => FAIL }), { createTermView } = await imp("ui/termView.js"), there = createTermView({ session: s.eng.session, getState: () => ({ route: { id: "t1" } }), compact: true, outbox: () => s.box });
  const said = (v) => { const f = v.el.querySelector(".tflash"); return f.hidden ? "" : f.textContent; }, tab = (v, name) => v.el.querySelectorAll("[role=tab]").find((b) => b.textContent === name || b.getAttribute("aria-label") === name).click();
  document.body.append(there.el);
  s.type("hello"); await s.enter(); s.view.hide(); await s.ack(); assert.equal(s.told.length, 1, "the app's notice"); there.update({ route: { id: "t1" } }); assert.match(said(there), new RegExp(FAIL.error), "sent in the one, opened in the other");
  s.show("t1"); assert.equal(said(s.view), "", "said once");
  s.type("again"); await s.enter(); tab(s.view, "Terminal"); await s.ack(); assert.equal(s.told.length, 2); s.show(); there.hide(); there.update({ route: { id: "t1" } }); assert.match(said(there), new RegExp(FAIL.error), "it failed behind the Terminal tab");
  s.type("third"); tab(s.view, "Chat"); await s.enter(); s.view.hide(); await s.ack(); there.hide(); const pane = document.createElement("div"); pane.hidden = true; pane.append(there.el); document.body.append(pane);
  there.update({ route: { id: "t1" } }); assert.equal(said(there), "", "behind a split window's Files tab"); pane.hidden = false; there.update({ route: { id: "t1" } }); assert.match(said(there), new RegExp(FAIL.error), "kept until it can be seen");
  s.show("t1"); s.type("fourth"); await s.enter(); s.view.hide(); await s.ack(); s.list = s.list.map((x) => (x.id === "t1" ? { ...x, createdAt: 2 } : x)); s.show("t1"); assert.equal(said(s.view), "", "another chat has the id now");
  s.type("fifth"); await s.enter(); s.show("t2"); await s.ack(); const all = s.list; s.list = [all[1]]; s.show("t2"); s.list = all; s.show("t1"); assert.equal(said(s.view), "", "the chat was closed");
});
test("the chat view's Stop pauses what is queued, and a failed message sent again unchanged after it is a new one", async (t) => {
  {
    const s = await chat(t, { reply: () => FAIL }); s.type("hello"); await s.enter(); await s.ack(); s.status("running"); s.box.queue.add("t1", { text: "waits" }); s.show();
    s.view.el.querySelectorAll("button").find((b) => b.getAttribute("aria-label") === "Stop").click();
    assert.equal(s.box.queue.isPaused("t1"), true); assert.equal(s.eng.calls.filter((m) => m.type === "v2_term_interrupt").length, 1);
    s.box.queue.clear("t1"); s.status("idle"); s.type("hello"); await s.enter(); assert.equal(s.sent.length, 2); assert.notEqual(s.sent[1].mid, s.sent[0].mid);
  }
});
test("a chat closed for good takes what was kept for it along, so another chat that gets its id starts empty; one that is only offline or not listed yet keeps it", async (t) => {
  const PIC = { data: "AAAA", mimeType: "image/png" }, holds = (s) => [s.text(), s.view.composer.pictures().length], born = (s, id, at) => { s.list = s.list.map((x) => (x.id === id ? { ...x, createdAt: at } : x)); };
  const draft = async (o) => { const s = await chat(t, o); s.show("t2"); s.type("old words"); s.view.composer.setPictures([PIC]); return s; };
  { const s = await draft(); s.show("t1"); const all = s.list; s.list = [all[0]]; s.show(); s.list = all; s.show("t2"); assert.deepEqual(holds(s), ["", 0], "gone from the list"); }
  { const s = await draft(); s.show("t1"); born(s, "t2", 2); s.show("t2"); assert.deepEqual(holds(s), ["", 0], "another chat has the id, seen only now"); }
  { const s = await draft(); s.view.hide(); born(s, "t2", 2); s.show("t2"); assert.deepEqual(holds(s), ["", 0], "closed from another page"); }
  { const s = await draft(); born(s, "t2", 2); s.show(); assert.deepEqual(holds(s), ["", 0], "while it was on screen"); }
  { const s = await draft(); const all = s.list; s.list = [all[0]]; s.show(); s.list = all; s.show(); assert.deepEqual(holds(s), ["old words", 1], "on screen it stays until the chat is left"); }
  for (const away of [{ open: false }, { listed: false }]) { const s = await draft(), all = s.list; s.show("t1"); s.eng.set(away); s.list = []; s.show(); s.eng.set({ open: true, listed: true }); s.list = all; s.show("t2"); assert.deepEqual(holds(s), ["old words", 1], JSON.stringify(away)); }
  { const s = await chat(t); born(s, "t2", 0); s.show("t2"); s.type("old words"); s.show("t1"); born(s, "t2", 5); s.show("t1"); born(s, "t2", 6); s.show("t2"); assert.deepEqual(holds(s), ["", 0], "its creation time came late, then another chat has the id"); }
  {
    const s = await chat(t), { createTermView } = await imp("ui/termView.js"), full = createTermView({ session: s.eng.session, getState: () => ({ route: { id: "t2" } }), outbox: () => s.box }), show = (id) => full.update({ route: { id } }), agent = () => full.el.querySelectorAll("[title]").map((x) => x.getAttribute("title")).find((x) => /^Agent: /.test(x));
    const mode = (permissionMode) => { s.list = s.list.map((x) => (x.id === "t2" ? { ...x, permissionMode } : x)); }; document.body.append(full.el);
    mode("acceptEdits"); show("t2"); mode("plan"); show("t2"); const was = agent(); assert.ok(was); show("t1"); born(s, "t2", 2); show("t2"); assert.notEqual(agent(), was, "and the mode Agent went back to");
  }
  { const s = await chat(t, { reply: () => FAIL }); s.show("t2"); s.type("hello"); await s.enter(); await s.ack(); s.show("t1"); born(s, "t2", 2); s.show("t2"); s.type("hello"); await s.enter(); assert.equal(s.sent.length, 2); assert.notEqual(s.sent[1].mid, s.sent[0].mid, "and the id of its failed message"); }
});
