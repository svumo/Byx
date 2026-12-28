// Sub-agents in the chat view (ui/termView.js, in mini-dom): the row above the message box, opening one, its lines, going back.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path"), { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const { fakeSession } = require("./helpers/fake-session.js");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);

test("open a sub-agent from the row, read it, and go back: the message box is off while it is open and the main chat stays", async (t) => {
  const restore = dom.install(), had = Object.getOwnPropertyDescriptor(globalThis, "window");
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  const proto = Object.getPrototypeOf(document.createElement("div"));
  if (!("isConnected" in proto)) Object.defineProperty(proto, "isConnected", { configurable: true, get() { for (let n = this; n; n = n.parentNode) if (n === document.body) return true; return false; } });
  const realTimeout = globalThis.setTimeout, realInterval = globalThis.setInterval;
  globalThis.setTimeout = (f, ms, ...a) => { const x = realTimeout(f, ms, ...a); if (ms > 100) x.unref(); return x; };
  globalThis.setInterval = (f, ms, ...a) => { const x = realInterval(f, ms, ...a); x.unref(); return x; };
  t.after(() => { globalThis.setTimeout = realTimeout; globalThis.setInterval = realInterval; restore(); if (had) Object.defineProperty(globalThis, "window", had); else delete globalThis.window; });
  const { createTermView } = await imp("ui/termView.js");

  const work = [{ id: "a1", use: "u1", kind: "agent", name: "Search the cart code", state: "running", startedAt: 1, canOpen: true }, { id: "b1", use: "u2", kind: "job", name: "npm run watch", state: "running", startedAt: 2, canOpen: false }];
  const list = [{ id: "t1", name: "Chat", title: "", status: "running", cwd: "/home/demo/app", project: "", account: "", createdAt: 1, lastActiveAt: 1, work }];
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
