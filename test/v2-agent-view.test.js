// Sub-agents in the chat view (ui/termView.js, in mini-dom): the row above the message box, opening one, its lines, going back.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path"), { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const { fakeSession } = require("./helpers/fake-session.js");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);

/** A document and window for one test, gone after it. */
function page(t) {
  const restore = dom.install(), had = Object.getOwnPropertyDescriptor(globalThis, "window");
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  const proto = Object.getPrototypeOf(document.createElement("div"));
  if (!("isConnected" in proto)) Object.defineProperty(proto, "isConnected", { configurable: true, get() { for (let n = this; n; n = n.parentNode) if (n === document.body) return true; return false; } });
  const realTimeout = globalThis.setTimeout, realInterval = globalThis.setInterval;
  globalThis.setTimeout = (f, ms, ...a) => { const x = realTimeout(f, ms, ...a); if (ms > 100) x.unref(); return x; };
  globalThis.setInterval = (f, ms, ...a) => { const x = realInterval(f, ms, ...a); x.unref(); return x; };
  t.after(() => { globalThis.setTimeout = realTimeout; globalThis.setInterval = realInterval; restore(); if (had) Object.defineProperty(globalThis, "window", had); else delete globalThis.window; });
}

const WORK = [{ id: "a1", use: "u1", kind: "agent", name: "Search the cart code", state: "running", startedAt: 1, canOpen: true }, { id: "b1", use: "u2", kind: "job", name: "npm run watch", state: "running", startedAt: 2, canOpen: false }];
const chat = (more = {}) => ({ id: "t1", name: "Chat", title: "", status: "running", cwd: "/home/demo/app", project: "", account: "", createdAt: 1, lastActiveAt: 1, work: WORK, ...more });

test("open a sub-agent from the row, read it, and go back: the message box is off while it is open and the main chat stays", async (t) => {
  page(t);
  const { createTermView } = await imp("ui/termView.js");

  const list = [chat()];
  const eng = fakeSession({ terms: () => list });
  const route = { id: "t1", agent: "" };
  const view = createTermView({ session: eng.session, getState: () => ({ route }), compact: true });
  document.body.append(view.el);
  const update = () => view.update({ route });
  update();
  const q = (s) => view.el.querySelector(s);
  assert.match(q(".agrow").textContent, /Main chat.*Search the cart code.*1 background job/);

  route.agent = "a1"; update();
  const open = eng.sent.find((m) => m.type === "v2_term_agent_open");
  assert.deepEqual([open.id, open.agent], ["t1", "a1"]);
  eng.emit({ type: "v2_term_agent_snapshot", id: "t1", agent: "a1", items: [{ type: "message", id: "m1", role: "assistant", at: 1, blocks: [{ type: "text", text: "LINE-FROM-THE-AGENT" }] }], truncatedBefore: 0, partial: true, task: "THE-TASK", info: { name: "Search the cart code", state: "running", startedAt: 1 } });
  const agent = q(".agview");
  assert.equal(agent.hidden, false);
  for (const re of [/Sub-agent: Search the cart code/, /Back to main chat/, /THE-TASK/, /LINE-FROM-THE-AGENT/, /Only the newest part is shown/]) assert.match(agent.textContent, re);
  assert.equal(q(".agoff").hidden, false);

  route.agent = ""; update();
  assert.equal(agent.hidden, true);
  assert.equal(q(".agoff").hidden, true);
  assert.ok(eng.sent.some((m) => m.type === "v2_term_agent_close" && m.agent === "a1"));
  view.hide();
});

test("a queued message's card stays away while a sub-agent is open, also when the chat's status changes", async (t) => {
  page(t);
  const { createTermView } = await imp("ui/termView.js"), { createOutbox } = await imp("lib/outbox.js");
  let status = "running";
  const eng = fakeSession({ terms: () => [chat({ status })] }), box = createOutbox({ session: eng.session, setTimer: () => 0 });
  const route = { id: "t1", agent: "" };
  const view = createTermView({ session: eng.session, getState: () => ({ route }), compact: true, outbox: () => box });
  document.body.append(view.el);
  const update = () => view.update({ route });
  update();
  box.queue.add("t1", { text: "QUEUED-WORDS" }); update();
  const card = view.el.querySelector(".tqueue-host");
  assert.equal(card.hidden, false);
  assert.match(card.textContent, /QUEUED-WORDS/);
  route.agent = "a1"; update();
  assert.equal(card.hidden, true);
  status = "needs_you"; eng.emit({ type: "v2_term_status", id: "t1" });      // the card's hint and its "Send now" state change
  assert.equal(card.hidden, true);
  status = "idle"; box.queue.pause("t1"); eng.emit({ type: "v2_term_status", id: "t1" });
  assert.equal(card.hidden, true);
  route.agent = ""; update();
  assert.equal(card.hidden, false);
  view.hide();
});

test("Esc held in a sub-agent's view only goes back, also where a repeated key is not marked as one", async (t) => {
  page(t);
  document.querySelector = (sel) => document.body.querySelector(sel);      // the Stop listener asks the page for an open drawer
  const { createTermView } = await imp("ui/termView.js");
  const eng = fakeSession({ terms: () => [chat()] });
  const route = { id: "t1", agent: "" };
  let view = null;
  view = createTermView({ session: eng.session, getState: () => ({ route }), nav: (hash) => { route.agent = hash.includes("agent=") ? "a1" : ""; view.update({ route }); } });
  document.body.append(view.el);
  view.update({ route });
  const interrupts = () => [...eng.sent, ...eng.calls].filter((m) => m.type === "v2_term_interrupt").length;
  const down = () => dom.key(document, "Escape", { repeat: false }), up = () => document.dispatchEvent(dom.makeEvent("keyup", { key: "Escape" }));
  const open = () => { route.agent = "a1"; view.update({ route }); };

  open(); down();
  assert.equal(route.agent, "");
  down(); down();
  assert.equal(interrupts(), 0, "the held key does not stop Claude");
  up(); down();      // a release right before a repeated press: the same hold
  assert.equal(interrupts(), 0);
  up(); await new Promise((r) => setTimeout(r, 80)); down();
  assert.equal(interrupts(), 1, "pressed again after it was let go, Esc stops the turn as before");
  up(); view.hide();
});

test("the one row: agent chips fold first, then the monitor and the job; the open chip stays", async () => {
  const { fitChips } = await imp("lib/agents.js");
  const widths = [190, 90, 90], extras = [135, 90], MAIN = 90 + 6, MORE = 85;
  const fit = (screen, keep) => fitChips(widths, screen - 24 - MAIN, MORE, keep, extras);
  assert.deepEqual(fitChips(widths, 2000, MORE, -1, extras), { shown: [0, 1, 2], extras: 2 });
  assert.deepEqual(fit(700, -1), { shown: [0], extras: 2 }, "agents fold first");
  assert.deepEqual(fit(390, 0), { shown: [0], extras: 0 }, "390 px: the open agent stays, the job and the monitor go into +N more");
  assert.deepEqual(fit(280, 0), { shown: [0], extras: 0 }, "280 px: the same, and the open chip shrinks");
  assert.deepEqual(fit(520, 0), { shown: [0, 1], extras: 0 }, "room the folded chips leave is used by agents");
  assert.deepEqual(fitChips(widths, 390 - 24 - MAIN, MORE, -1, extras), { shown: [], extras: 1 }, "no agent open: the job chip stays when it fits");
});
