"use strict";
// web/src/lib/engineSession.js: one Engine as a chat view, an outbox and the pickers read it. The rules it holds once, through its interface: the terminal list with its
// accounts and modes, "a state for a terminal this list does not have asks for the whole list", and request/reply by rid (not connected, no answer, a lost socket).
// Then sessionVia (a session that follows another), this computer's adapter (lib/socket.js createSocket) on a stand-in WebSocket, and the tests' stand-in session.
// The Linked Server adapter is covered in test/linked-servers.test.js and, against a real Server, test/desktop-remote-chat.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const { fakeSession } = require("./helpers/fake-session.js");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T1 = { id: "t1", name: "One", status: "idle", createdAt: 1 };

/** A session on a wire played by hand: posted holds what went out, up says whether anything can go, timers are run by fire(). */
async function wired(o = {}) {
  const { createEngineSession } = await lib("engineSession.js");
  const w = { posted: [], up: true, timers: new Map(), n: 0 };
  const e = createEngineSession({ post: (m) => { if (!w.up) return false; w.posted.push(m); return true; }, open: () => w.up,
    setTimer: (fn, ms) => { w.timers.set(++w.n, { fn, ms }); return w.n; }, clearTimer: (t) => { w.timers.delete(t); }, ...o });
  w.fire = () => { for (const [k, t] of [...w.timers]) { w.timers.delete(k); t.fn(); } };
  return { ...e, w };
}

test("the list: v2_term_list brings the terminals, accounts and modes; later messages patch it; nothing is listed before it", async () => {
  const { session, link } = await wired();
  assert.deepEqual([session.listed(), session.terms(), session.accounts(), session.modes()], [false, [], [], []]);
  link.read({ type: "v2_term_list", terminals: [T1], accounts: [{ name: "work" }], modes: ["default", "plan"] });
  assert.deepEqual([session.listed(), session.terms(), session.accounts(), session.modes()], [true, [T1], [{ name: "work" }], ["default", "plan"]]);
  link.read({ type: "v2_term_state", id: "t1", status: "running" }); assert.equal(session.terms()[0].status, "running");
  link.read({ type: "v2_term_created", terminal: { id: "t2", status: "starting" } }); assert.deepEqual(session.terms().map((t) => t.id), ["t1", "t2"]);
  const before = session.terms();
  link.read({ type: "v2_term_items", id: "t1", upserts: [] }); link.read({ type: "v2_models" }); link.read(null); link.read("x");
  assert.strictEqual(session.terms(), before, "a message that is not about the list leaves the same array");
  link.read({ type: "v2_term_list", terminals: [], accounts: "no", modes: null });
  assert.deepEqual([session.terms(), session.accounts(), session.modes()], [[], [], []], "a list without accounts or modes offers none");
  link.read({ type: "v2_term_list", terminals: [T1] }); link.reset();
  assert.deepEqual([session.listed(), session.terms(), session.accounts(), session.modes()], [false, [], [], []], "reset: nothing of that Engine is kept");
});

test("a v2_term_state for a terminal the list does not have asks for the whole list; one it has does not", async () => {
  const { session, link, w } = await wired();
  link.read({ type: "v2_term_list", terminals: [T1] });
  link.read({ type: "v2_term_state", id: "t1", status: "running" }); assert.deepEqual(w.posted, []);
  link.read({ type: "v2_term_state", id: "t7", status: "running" }); assert.deepEqual(w.posted, [{ type: "v2_term_list" }]);
  assert.ok(session.terms().some((t) => t.id === "t7"), "and the state is kept meanwhile");
  w.up = false; w.posted.length = 0;
  link.read({ type: "v2_term_state", id: "t8", status: "idle" }); assert.deepEqual(w.posted, [], "not connected: nothing is asked, and nothing is sent later");
});

test("call: sent with a request id, resolved by the answer that echoes it; the answer reaches no listener, and any other message does", async () => {
  const { session, link, w } = await wired(), heard = [];
  session.on((m) => heard.push(m));
  const p = session.call({ type: "v2_term_send", id: "t1", text: "hi" });
  assert.deepEqual(w.posted, [{ type: "v2_term_send", id: "t1", text: "hi", rid: 1 }]); assert.deepEqual([...w.timers.values()].map((t) => t.ms), [15000]);
  assert.equal(link.reply({ type: "v2_term_status", rid: 99 }), false, "another rid is not an answer"); assert.equal(link.reply({ type: "csrf" }), false); assert.equal(link.reply(null), false);
  assert.equal(link.reply({ type: "v2_term_ack", rid: 1, ok: true }), true);
  assert.deepEqual(await p, { type: "v2_term_ack", rid: 1, ok: true }); assert.equal(w.timers.size, 0, "its timer is cleared");
  assert.equal(link.reply({ type: "v2_term_ack", rid: 1, ok: true }), false, "answered once");
  link.tell({ type: "v2_term_status", id: "t1" }); assert.deepEqual(heard, [{ type: "v2_term_status", id: "t1" }]);
  const b = await wired({ rid: (n) => "rs" + n });
  const q = b.session.call({ type: "v2_term_stop", id: "t1" }, 500); assert.equal(b.w.posted[0].rid, "rs1"); assert.equal([...b.w.timers.values()][0].ms, 500);
  b.link.reply({ rid: "rs1", type: "v2_term_ack" }); assert.equal((await q).type, "v2_term_ack");
});

test("call: not connected fails at once and is never sent later; no answer gives up after its time; a lost socket tells the calls still waiting", async () => {
  const { session, link, w } = await wired({ noAnswer: () => "Studio did not answer" });
  w.up = false;
  assert.deepEqual(await session.call({ type: "v2_term_send", id: "t1" }), { ok: false, error: "not connected" }); assert.equal(session.send({ type: "v2_term_open", id: "t1" }), false);
  w.up = true; assert.deepEqual(w.posted, [], "nothing was kept to send behind your back"); assert.equal(w.timers.size, 0);
  const late = session.call({ type: "v2_term_send", id: "t1" }); w.fire();
  assert.deepEqual(await late, { ok: false, error: "Studio did not answer", timeout: true });
  assert.equal(link.reply({ type: "v2_term_ack", rid: w.posted[0].rid }), false, "an answer after that is nobody's");
  const a = session.call({ type: "v2_term_send", id: "t1" }), b = session.call({ type: "v2_term_stop", id: "t1" });
  link.lost({ ok: false, error: "Lost the connection." });
  assert.deepEqual([await a, await b], [{ ok: false, error: "Lost the connection." }, { ok: false, error: "Lost the connection." }]);
  const plain = await wired(); const p = plain.session.call({ type: "v2_term_list" }); plain.w.fire();
  assert.deepEqual(await p, { ok: false, error: "the server did not answer", timeout: true });
  const bad = await wired({ post: () => { throw new Error("closing"); } });
  assert.equal(bad.session.send({ type: "v2_term_list" }), false, "a socket that throws counts as not sent");
});

test("listeners: each hears every message until it stops; one that throws does not stop the others", async (t) => {
  const { session, link } = await wired(), a = [], b = [];
  t.mock.method(console, "error", () => {});
  session.on(() => { throw new Error("a view broke"); }); const offA = session.on((m) => a.push(m.type)); session.on((m) => b.push(m.type));
  link.tell({ type: "v2_term_items" }); offA(); link.tell({ type: "v2_term_status" }); link.tell(null);
  assert.deepEqual([a, b], [["v2_term_items"], ["v2_term_items", "v2_term_status"]]); assert.equal(console.error.mock.callCount(), 2, "and the error is not swallowed silently");
});

test("sessionVia: no session behind it is a dropped connection; with one, every read and call goes there; follow() moves its listeners", async () => {
  const { sessionVia } = await lib("engineSession.js");
  const one = fakeSession({ terms: [T1], accounts: [{ name: "a" }], modes: ["plan"] }), two = fakeSession({ terms: [], listed: false });
  let cur = null; const via = sessionVia(() => cur), heard = []; via.session.on((m) => heard.push(m.type));
  assert.deepEqual([via.session.open(), via.session.listed(), via.session.terms(), via.session.accounts(), via.session.modes(), via.session.send({ type: "x" })], [false, false, [], [], [], false]);
  assert.deepEqual(await via.session.call({ type: "v2_term_send" }), { ok: false, error: "not connected" });
  cur = one.session; via.follow(); via.follow();
  assert.deepEqual([via.session.open(), via.session.listed(), via.session.terms(), via.session.accounts(), via.session.modes()], [true, true, [T1], [{ name: "a" }], ["plan"]]);
  assert.equal(via.session.send({ type: "v2_term_open", id: "t1" }), true); assert.equal((await via.session.call({ type: "v2_term_send", id: "t1" }, 9)).type, "v2_term_ack");
  assert.deepEqual([one.sent, one.calls], [[{ type: "v2_term_open", id: "t1" }], [{ type: "v2_term_send", id: "t1" }]]);
  one.emit({ type: "v2_term_status" }); assert.deepEqual(heard, ["v2_term_status"], "heard once, however often follow() ran");
  cur = two.session; via.follow(); one.emit({ type: "v2_term_items" }); two.emit({ type: "v2_term_snapshot" });
  assert.deepEqual(heard, ["v2_term_status", "v2_term_snapshot"], "the Server it left is no longer heard"); assert.equal(via.session.listed(), false);
  cur = null; via.follow(); two.emit({ type: "v2_term_items" }); assert.equal(heard.length, 2);
});

test("storeCopy: the page's copy of the list: a change is copied, a message that left the list alone is not, and a list that says what the store has does not redraw", async () => {
  const { storeCopy } = await lib("engineSession.js"), { session, link } = await wired(), patchFor = storeCopy(session);
  let st = { v2terms: [], termAccounts: [], termModes: [], termMax: 0, termsLoaded: false };
  const take = (m) => { link.read(m); const p = patchFor(m, st); if (p) st = { ...st, ...p }; return p; };
  const LIST = { type: "v2_term_list", terminals: [T1], accounts: [{ name: "work" }], modes: ["default"], capacity: { max: 8 } };
  assert.equal(take({ type: "v2_term_items", id: "t1", upserts: [] }), null, "before any list, a message that is not about it copies nothing");
  assert.deepEqual(take(LIST), { v2terms: [T1], termsLoaded: true, termAccounts: [{ name: "work" }], termModes: ["default"], termMax: 8 });
  assert.equal(take(JSON.parse(JSON.stringify(LIST))), null, "the list poll answering what the store already has: no redraw");
  assert.deepEqual(take({ type: "v2_term_state", id: "t1", status: "running" }), { v2terms: [{ ...T1, status: "running", needs: null, failure: null, activity: null }] }, "a change that is not a list is copied, the list fields left alone");
  assert.strictEqual(st.v2terms, session.terms(), "the store holds the session's own array");
  assert.equal(take({ type: "v2_term_items", id: "t1", upserts: [] }), null); assert.equal(take({ type: "v2_term_error", id: "t1" }), null);
  assert.equal(take({ type: "v2_term_list", terminals: [{ ...T1, status: "running", needs: null, failure: null, activity: null }], accounts: [{ name: "work" }], modes: ["default"], capacity: { max: 8 } }), null, "the same again, said by a list");
  assert.deepEqual(take({ ...LIST, capacity: { max: 9 } }).termMax, 9, "a list that differs in anything is copied whole");
  assert.deepEqual(Object.keys(take({ type: "v2_term_list", terminals: [] })).sort(), ["termAccounts", "termMax", "termModes", "termsLoaded", "v2terms"]); assert.deepEqual([st.v2terms, st.termMax], [[], 0]);
  // a list that came while nothing was loaded yet is copied even when it is empty (the page stops saying "Loading")
  const fresh = await wired(), p2 = storeCopy(fresh.session); fresh.link.read({ type: "v2_term_list", terminals: [] });
  assert.equal(p2({ type: "v2_term_list", terminals: [] }, { v2terms: [], termAccounts: [], termModes: [], termMax: 0, termsLoaded: false }).termsLoaded, true);
});

test("the tests' stand-in session has the methods of a real one", async () => {
  const { session } = await wired();
  assert.deepEqual(Object.keys(fakeSession().session).sort(), Object.keys(session).sort());
});

// ---- this computer's adapter: lib/socket.js createSocket on a stand-in WebSocket
function fakeWebSocket() {
  const made = [];
  class WS { constructor() { this.readyState = 0; this.sent = []; made.push(this); } send(s) { this.sent.push(JSON.parse(s)); } close() { this.readyState = 3; } open() { this.readyState = 1; this.onopen && this.onopen(); } reply(m) { this.onmessage({ data: JSON.stringify(m) }); } }
  global.WebSocket = WS; global.location = { protocol: "https:", host: "x" }; global.fetch = () => Promise.resolve({ json: () => ({}) });
  return made;
}

test("this computer's /ws as a session: the list rules run before onMessage, an answer to a call reaches neither onMessage nor a listener, and send carries the CSRF token", async () => {
  const made = fakeWebSocket(), S = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "socket.js")).href + "?t=" + Math.random());
  const got = [], heard = [], order = [], sock = S.createSocket({ onMessage: (m) => { got.push([m.type, sock.session.terms().length]); order.push("app"); }, onState() {} }), { session } = sock;
  session.on((m) => { heard.push(m.type); order.push("view"); });
  assert.equal(session.open(), false); assert.equal((await session.call({ type: "v2_term_send" })).error, "not connected");
  made[0].open(); await sleep(5); assert.equal(session.open(), true); assert.strictEqual(sock.send, session.send); assert.strictEqual(sock.call, session.call);
  made[0].reply({ type: "csrf", token: "c1" });
  made[0].reply({ type: "v2_term_list", terminals: [T1], accounts: [{ name: "work" }], modes: ["default"] });
  assert.deepEqual(got, [["v2_term_list", 1]], "the session has read the message when onMessage sees it"); assert.deepEqual(heard, ["v2_term_list"]);
  assert.deepEqual(order, ["app", "view"], "onMessage (the page's store) first, then the session's listeners (the chat views)");
  assert.deepEqual([session.listed(), session.accounts(), session.modes()], [true, [{ name: "work" }], ["default"]]);
  made[0].sent.length = 0;
  made[0].reply({ type: "v2_term_state", id: "t9", status: "running" });
  assert.deepEqual(made[0].sent, [{ type: "v2_term_list", csrf: "c1" }], "a terminal it has not heard of: the whole list is asked for");
  const p = session.call({ type: "v2_term_send", id: "t1", text: "hi" }), rid = made[0].sent.at(-1).rid;
  made[0].reply({ type: "v2_term_created", rid, terminal: { id: "t5" } });
  assert.equal((await p).type, "v2_term_created"); assert.deepEqual([got.length, heard.length], [2, 2], "the answer went to the call only");
  assert.ok(!session.terms().some((t) => t.id === "t5"), "and is not read into the list (the Engine's own broadcast brings it)");
  made[0].close(); assert.equal(session.open(), false); assert.equal(session.listed(), true, "the last list stays while it reconnects");
  sock.close();
});

test("the named work of a chat goes when a message leaves it out, as the counts do", async () => {
  const { session, link } = await wired(), work = [{ id: "a1", kind: "agent", name: "One" }];
  link.read({ type: "v2_term_list", terminals: [{ ...T1, work }] });
  link.read({ type: "v2_term_state", id: "t1", status: "idle", work: [] }); assert.deepEqual(session.terms()[0].work, []);
  link.read({ type: "v2_term_status", id: "t1", summary: { ...T1, work } }); assert.deepEqual(session.terms()[0].work, work);
  link.read({ type: "v2_term_state", id: "t1", status: "idle" }); assert.equal("work" in session.terms()[0], false);
});
