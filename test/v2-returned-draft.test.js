// The chat view (ui/termView.js, in mini-dom): a waiting message at the end of the chat, and returned messages coming back into the box (claim, put in, confirm).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path"), { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const { fakeSession } = require("./helpers/fake-session.js");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);
const tick = () => new Promise((r) => setTimeout(r, 0));

test("a waiting message shows as the person's own; a returned one is put in front of the box's text and confirmed, and nothing is sent", async (t) => {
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
  const eng = fakeSession({ terms: () => list, call: (m) => (m.type === "v2_term_returned" && !m.done ? { type: "v2_term_ack", ok: true, returned: [{ key: "q1", text: "came back", images: [], files: [], note: "" }] } : { type: "v2_term_ack", ok: true }) });
  const box = createOutbox({ session: eng.session, setTimer: () => 1, clearTimer: () => {} });
  const view = createTermView({ session: eng.session, getState: () => ({ route: { id: "t1" } }), compact: true, outbox: () => box });
  document.body.append(view.el); view.update({ route: { id: "t1" } });
  const ta = view.el.querySelector("textarea"); ta.value = "already here";
  eng.emit({ type: "v2_term_snapshot", id: "t1", items: [], truncatedBefore: 0, stats: null, queue: { waiting: [{ key: "q2", text: "still waiting", images: 0, files: 0 }], returned: 0 } });
  assert.match(view.el.querySelector(".tlog").textContent, /still waiting.*Waiting in Claude's queue/);
  assert.match(ta.placeholder, /goes into its queue/);
  eng.emit({ type: "v2_term_items", id: "t1", upserts: [], stats: null, queue: { waiting: [], returned: 1 } });
  await tick(); await tick();
  assert.doesNotMatch(view.el.querySelector(".tlog").textContent, /still waiting/);
  assert.equal(ta.value, "came back\n\nalready here");
  assert.deepEqual(eng.calls.filter((m) => m.type === "v2_term_returned").map((m) => m.done || null), [null, ["q1"]]);
  assert.deepEqual(eng.calls.filter((m) => m.type === "v2_term_send"), []);
  assert.match(view.el.querySelector(".tflash").textContent, /back in the message box\. Nothing was sent\./);
});
