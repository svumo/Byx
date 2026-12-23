// A message typed while the one before is still on its way (the server answers a send only once the tool has taken it, a second or more later) is never lost: at
// every moment around a permission card's arrival it ends up sent, queued, or still in the box. The real chat view (ui/termView.js) in mini-dom, with a server that is stepped by hand.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path"), { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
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
  const { createTermView } = await imp("ui/termView.js"), { createBus } = await imp("lib/bus.js"), { createOutbox } = await imp("lib/outbox.js");
  const s = { route: { id: "t1" }, sent: [], waiting: [], now: 1000 };
  const one = (id, status, needs = null) => ({ id, name: "Chat " + id, title: "", status, needs, cwd: "/home/demo/app", project: "", account: "", createdAt: 1, lastActiveAt: 1 });
  s.list = [one("t1", "idle"), one("t2", "idle")];
  const call = (m) => (m.type !== "v2_term_send" ? Promise.resolve({ type: "v2_term_ack", ok: true }) : new Promise((r) => { s.sent.push(m); s.waiting.push(() => r(reply(m))); }));
  const st = () => ({ route: s.route, v2terms: s.list, termsLoaded: true, conn: "open", termAccounts: [], termModes: [] });
  s.box = createOutbox({ call, terms: () => s.list, now: () => s.now, setTimer: () => 1, clearTimer: () => {} });
  s.view = createTermView({ ws: { send: () => true, call }, bus: createBus(), getState: st, compact: true, outbox: () => s.box });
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
test("a stored draft of another chat loses only the sent text", async (t) => {
  const s = await chat(t); s.type(FIRST); await s.enter(); s.append("\n" + NEXT); s.show("t2"); await s.ack(); s.show("t1"); assert.equal(s.text(), NEXT);
});
test("a follow-up queued behind a send that then fails: the first is still in the box; behind a busy one: it is queued ahead", async (t) => {
  const f = await chat(t, { reply: () => ({ type: "v2_term_error", code: "failed", error: "no" }) }); f.type(FIRST); await f.enter(); f.append(" " + NEXT); await f.enter();
  assert.deepEqual([f.text(), f.queued()], [FIRST, [NEXT]]); await f.ack(); assert.equal(f.text(), FIRST);
  const b = await chat(t, { reply: () => ({ type: "v2_term_error", code: "busy", error: "busy" }) }); b.type(FIRST); await b.enter(); b.append(" " + NEXT); await b.enter(); await b.ack();
  assert.deepEqual(b.queued(), [FIRST, NEXT]); assert.equal(b.text(), "");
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
