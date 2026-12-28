// The chat view (ui/termView.js, in mini-dom): a waiting message at the end of the chat, and returned messages coming back into the box (claim, put in, confirm).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path"), { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const { fakeSession } = require("./helpers/fake-session.js");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);
const tick = () => new Promise((r) => setTimeout(r, 0));

// A chat view in mini-dom, on a fake engine that hands out `returned` for a claim and answers a confirm with done().
async function setup(t, { returned = () => [{ key: "q1", text: "came back", images: [], files: [], note: "" }], done = () => ({ type: "v2_term_ack", ok: true }), readOnly = () => "" } = {}) {
  const restore = dom.install(), had = Object.getOwnPropertyDescriptor(globalThis, "window");
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  const proto = Object.getPrototypeOf(document.createElement("div"));
  if (!("isConnected" in proto)) Object.defineProperty(proto, "isConnected", { configurable: true, get() { for (let n = this; n; n = n.parentNode) if (n === document.body) return true; return false; } });
  const realTimeout = globalThis.setTimeout, realInterval = globalThis.setInterval;
  globalThis.setTimeout = (f, ms, ...a) => { const x = realTimeout(f, ms, ...a); if (ms > 100) x.unref(); return x; };
  globalThis.setInterval = (f, ms, ...a) => { const x = realInterval(f, ms, ...a); x.unref(); return x; };
  t.after(() => { globalThis.setTimeout = realTimeout; globalThis.setInterval = realInterval; restore(); if (had) Object.defineProperty(globalThis, "window", had); else delete globalThis.window; });
  const { createTermView } = await imp("ui/termView.js"), { createOutbox } = await imp("lib/outbox.js");
  const list = [{ id: "t1", name: "Chat", title: "", status: "running", directSend: true, cwd: "/home/demo/app", project: "", account: "", createdAt: 1, lastActiveAt: 1 }];
  const eng = fakeSession({ terms: () => list, call: (m) => (m.type !== "v2_term_returned" ? { type: "v2_term_ack", ok: true } : m.done ? done(m) : { type: "v2_term_ack", ok: true, returned: returned(m) }) });
  const box = createOutbox({ session: eng.session, setTimer: () => 1, clearTimer: () => {} });
  const view = createTermView({ session: eng.session, getState: () => ({ route: { id: "t1" } }), compact: true, outbox: () => box, readOnly });
  document.body.append(view.el); view.update({ route: { id: "t1" } });
  const snapshot = (queue) => eng.emit({ type: "v2_term_snapshot", id: "t1", items: [], truncatedBefore: 0, stats: null, queue });
  const claims = () => eng.calls.filter((m) => m.type === "v2_term_returned");
  return { view, eng, ta: view.el.querySelector("textarea"), snapshot, claims, settle: async () => { for (let i = 0; i < 4; i++) await tick(); } };
}

test("a waiting message shows as the person's own; a returned one is put in front of the box's text and confirmed, and nothing is sent", async (t) => {
  const { view, eng, ta, snapshot, claims, settle } = await setup(t);
  ta.value = "already here";
  snapshot({ waiting: [{ key: "q2", text: "still waiting", images: 0, files: 0 }], returned: 0 });
  assert.match(view.el.querySelector(".tlog").textContent, /still waiting.*Waiting in Claude's queue/);
  assert.match(ta.placeholder, /goes into its queue/);
  eng.emit({ type: "v2_term_items", id: "t1", upserts: [], stats: null, queue: { waiting: [], returned: 1 } });
  await settle();
  assert.doesNotMatch(view.el.querySelector(".tlog").textContent, /still waiting/);
  assert.equal(ta.value, "came back\n\nalready here");
  assert.deepEqual(claims().map((m) => m.done || null), [null, ["q1"]]);
  assert.deepEqual(eng.calls.filter((m) => m.type === "v2_term_send"), []);
  assert.match(view.el.querySelector(".tflash").textContent, /back in the message box\. Nothing was sent\./);
});

test("a confirm that got lost: the message is offered again, and the page only confirms it, it is not put in twice", async (t) => {
  let lost = true;
  const s = await setup(t, { done: () => (lost ? { type: "v2_term_error", error: "not connected" } : { type: "v2_term_ack", ok: true }) });
  s.snapshot({ waiting: [], returned: 1 }); await s.settle();
  assert.equal(s.ta.value, "came back");
  lost = false; s.snapshot({ waiting: [], returned: 1 }); await s.settle();      // connected again
  assert.equal(s.ta.value, "came back");
  assert.deepEqual(s.claims().map((m) => m.done || null), [null, ["q1"], null, ["q1"]]);
});

test("a read-only view and a view that is not on screen claim nothing; once it is shown the message comes", async (t) => {
  let ro = "Read only here.";
  const s = await setup(t, { readOnly: () => ro });
  s.snapshot({ waiting: [], returned: 1 }); await s.settle();
  assert.deepEqual(s.claims(), []); assert.equal(s.ta.value, "");
  ro = ""; const pane = document.createElement("div"); pane.setAttribute("hidden", ""); pane.hidden = true; document.body.append(pane); pane.append(s.view.el);
  s.snapshot({ waiting: [], returned: 1 }); await s.settle();
  assert.deepEqual(s.claims(), []);
  document.body.append(s.view.el);
  s.snapshot({ waiting: [], returned: 1 }); await s.settle();
  assert.equal(s.ta.value, "came back");
});

test("a view that gets nothing (another one took it) leaves the box alone and confirms nothing; pictures and files come back, and the room left is told", async (t) => {
  let give = [];
  const s = await setup(t, { returned: () => give });
  s.ta.value = "mine"; s.snapshot({ waiting: [], returned: 1 }); await s.settle();
  assert.equal(s.ta.value, "mine"); assert.deepEqual(s.claims().map((m) => m.done || null), [null]);
  assert.deepEqual(s.claims()[0].room, { images: 4, files: 10 });
  give = [{ key: "q1", text: "one", images: [{ data: "AAAA", mimeType: "image/png" }], files: [], note: "" }, { key: "q2", text: "two", images: [], files: [{ id: "f-1", name: "notes.txt", size: 5 }], note: "Byx cannot tell." }];
  s.snapshot({ waiting: [], returned: 2 }); await s.settle();
  assert.equal(s.ta.value, "one\n\ntwo\n\nmine");
  assert.match(s.view.el.textContent, /notes\.txt/);
  const words = s.view.el.querySelector(".tflash").textContent; assert.match(words, /Byx cannot tell/); assert.doesNotMatch(words, /Nothing was sent/);
  give = []; s.snapshot({ waiting: [], returned: 1 }); await s.settle();
  assert.deepEqual(s.claims().at(-1).room, { images: 3, files: 9 });
});
