// Sub-agents in the chat view (ui/termView.js, in mini-dom): the strip on the message box, opening one, its lines, going back.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path"), { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const { fakeSession, deadNet } = require("./helpers/fake-session.js");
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
  assert.match(q(".agrow").textContent, /^Main chat1 sub-agent · 1 job▾$/);

  route.agent = "a1"; update();
  const open = eng.sent.find((m) => m.type === "v2_term_agent_open");
  assert.deepEqual([open.id, open.agent], ["t1", "a1"]);
  eng.emit({ type: "v2_term_agent_snapshot", id: "t1", agent: "a1", items: [{ type: "message", id: "m1", role: "assistant", at: 1, blocks: [{ type: "text", text: "LINE-FROM-THE-AGENT" }] }], truncatedBefore: 0, partial: true, task: "THE-TASK", info: { name: "Search the cart code", state: "running", startedAt: 1 } });
  const agent = q(".agview");
  assert.equal(agent.hidden, false);
  for (const re of [/Sub-agent: Search the cart code/, /Back to main chat/, /THE-TASK/, /LINE-FROM-THE-AGENT/, /Only the newest part is shown/]) assert.match(agent.textContent, re);
  assert.equal(q(".agoff").hidden, false);
  const cut = (more) => { eng.emit({ type: "v2_term_agent_snapshot", id: "t1", agent: "a1", items: [], truncatedBefore: 0, partial: false, task: "", info: null, ...more }); return q(".agview").querySelectorAll(".agnote").some((x) => !x.hidden && /Only the newest part/.test(x.textContent)); };
  assert.equal(cut({}), false); assert.equal(cut({ truncatedBefore: 12 }), true, "cut by its number of lines");

  route.agent = ""; update();
  assert.equal(agent.hidden, true);
  assert.equal(q(".agoff").hidden, true);
  assert.ok(eng.sent.some((m) => m.type === "v2_term_agent_close" && m.agent === "a1"));
  view.hide();
});

test("a sub-agent named before its file is there is asked for again once it can be opened", async (t) => {
  page(t);
  const { createTermView } = await imp("ui/termView.js");
  let work = [{ ...WORK[0], canOpen: false, step: "" }];
  const asked = [], net = { ...deadNet(), getJson: async (u) => { if (/\/agents$/.test(u)) { asked.push(u); return { ok: true, agents: work }; } return null; } };
  const eng = fakeSession({ terms: () => [chat({ work })] }), route = { id: "t1", agent: "" };
  const view = createTermView({ session: eng.session, getState: () => ({ route }), compact: true, net });
  document.body.append(view.el); view.update({ route });
  eng.emit({ type: "v2_term_snapshot", id: "t1", items: [], truncatedBefore: 0 }); await new Promise((r) => setImmediate(r));
  const status = async () => { eng.emit({ type: "v2_term_status", id: "t1" }); await new Promise((r) => setImmediate(r)); };
  await status(); assert.equal(asked.length, 1, "the same work is asked for once");
  work = [{ ...work[0], canOpen: true }]; await status(); assert.equal(asked.length, 2, "its file is there");
  work = [{ ...work[0], step: "toolu_1" }]; await status(); assert.equal(asked.length, 3, "its step is known");
  view.hide();
});

test("an older answer that arrives last does not take the 'Open sub-agent' link away", async (t) => {
  page(t);
  const { createTermView } = await imp("ui/termView.js");
  let work = [{ ...WORK[0], canOpen: false }];
  const held = [], net = { ...deadNet(), getJson: (u) => (/\/agents$/.test(u) ? new Promise((done) => held.push(done)) : Promise.resolve(null)) };
  const eng = fakeSession({ terms: () => [chat({ work })] }), route = { id: "t1", agent: "" };
  const view = createTermView({ session: eng.session, getState: () => ({ route }), compact: true, net });
  document.body.append(view.el); view.update({ route });
  const turn = () => new Promise((r) => setImmediate(r)), link = () => /Open sub-agent/.test(view.el.textContent);
  eng.emit({ type: "v2_term_snapshot", id: "t1", items: [{ type: "message", id: "m1", role: "assistant", at: 1, blocks: [{ type: "tool_use", id: "toolu_1", name: "Agent", input: { description: "Search the cart code" }, label: "", status: "done", result: { text: "ok", isError: false } }] }], truncatedBefore: 0 }); await turn();
  const old = { ok: true, agents: work };
  work = [{ ...work[0], canOpen: true, step: "toolu_1" }]; eng.emit({ type: "v2_term_status", id: "t1" }); await turn();
  assert.equal(held.length, 2);
  held[1]({ ok: true, agents: work }); await turn(); assert.equal(link(), true, "the newer answer brings the link");
  held[0](old); await turn(); assert.equal(link(), true, "the older one, arriving last, changes nothing");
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

test("the strip has two buttons: what runs in few words, or the open sub-agent's name; they stay the same elements", async (t) => {
  page(t);
  const { createAgentRow } = await imp("ui/agentRow.js");
  let listed = 0, back = 0;
  const row = createAgentRow({ onBack: () => back++, list: () => listed++ }), buttons = () => [...row.el.querySelectorAll("button")], words = () => buttons().map((b) => b.textContent);
  row.draw([], "", null); assert.equal(row.el.hidden, true); assert.equal(row.focus(), false);
  const agent = (i) => ({ ...WORK[0], id: "a" + i, name: "Explore" });
  row.draw([agent(1), agent(2), agent(3), WORK[1]], "", null);
  assert.deepEqual(words(), ["Main chat", "3 sub-agents · 1 job▾"]);
  const [main, work] = buttons();
  main.click(); assert.equal(back, 0, "already on the main chat"); work.click(); assert.equal(listed, 1);
  row.draw([agent(1)], "a1", null);
  assert.deepEqual(words(), ["Main chat", "Explore▾"]); assert.equal(work.classList.contains("on"), true); assert.equal(main.classList.contains("on"), false);
  main.click(); assert.equal(back, 1);
  row.draw([], "a1", { name: "Explore", state: "failed" });
  assert.match(work.getAttribute("aria-label"), /Explore, Failed/); assert.equal(row.el.hidden, false, "a finished one that is open keeps its way back");
  assert.deepEqual(buttons(), [main, work]);
});

test("jobWord: a background command in a few words; a name written for people stays", async () => {
  const { jobWord } = await import(require("url").pathToFileURL(require("path").join(__dirname, "..", "web", "src", "lib", "agents.js")).href);
  for (const [name, want] of [["cd /home/me/app && nice -n 10 node scripts/run-tests.js --all", "node run-tests.js"], ["python3 -u '/home/me/dev/watch-runs.py' r_1", "python3 watch-runs.py"], ["gh run watch 52252926399 -R a/b --exit-status", "gh run watch"],
    ["bash '/home/me/clone'/real/look.sh look", "bash look.sh"], ["CI=1 timeout 90 npm run build 2>&1 | tail -5", "npm run build"], ["npm run watch", "npm run watch"], ["Run A/B tests; then report", "Run A/B tests; then report"], ["Background job", "Background job"], ["", ""]]) assert.equal(jobWord(name), want, name);
});
