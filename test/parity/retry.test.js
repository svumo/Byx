"use strict";
// A message sent again because its answer was lost, through the real server and the fake agent: the page's own engine session, outbox and send rules (web/src/lib/engineSession.js,
// outbox.js, sendMessage.js) over a real /ws that is cut while the message is on its way. The Engine knows the message by its id (src/terminals/input.ts submit), so it
// goes to the agent once; the same words sent on purpose after that go again.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), { pathToFileURL } = require("url");
const P = require("./helpers");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "..", "web", "src", "lib", f)).href);

/** The page's send rules over a real /ws to a real server, with one chat. enter(text): Enter in its box; cut(), connect(): the connection; given(): what the agent was given.
 *  enter(text, { lost: true }): the Engine's answer to it never reaches the page, however fast it comes (taken: it came, and was dropped), so only cut() ends that send. */
async function page(t) {
  const { createEngineSession } = await imp("engineSession.js"), { createOutbox } = await imp("outbox.js"), { createSendMessage } = await imp("sendMessage.js");
  const s = await P.boot(t, { prefix: "byx-par-retry-" });
  let c = null, last = null; const lost = new Map();      // rid -> called when the answer that is dropped comes
  const { session, link } = createEngineSession({ open: () => !!c && c.ws.readyState === 1, rid: (n) => "p" + n, post: (m) => { if (!c || c.ws.readyState !== 1) return false; last = m; c.ws.send(JSON.stringify({ ...m, csrf: s.csrf })); return true; },
    setTimer: () => 0, clearTimer: () => {} });      // a call ends with its answer or with the connection, not by the clock of a busy machine
  const connect = async () => { const x = c = await P.console(s); t.after(() => x.close()); x.ws.on("message", (d) => { const m = JSON.parse(String(d)), drop = lost.get(m.rid); if (drop) return drop(m); if (!link.reply(m)) { link.read(m); link.tell(m); } }); };
  const cut = () => { c.ws.terminate(); link.lost({ ok: false, error: "Lost the connection to that Server before it answered." }); };
  await connect();
  const made = await c.ask({ type: "v2_term_create", project: "~", account: "default", name: "retry" }, "v2_term_created"), id = made.terminal.id;
  const info = await P.termWhere(s, id, (x) => x.live && x.status === "idle", 30000, "the agent");
  // what the agent was given, in order (its own transcript)
  const given = () => { try { return fs.readFileSync(path.join(info.cwd || s.home, ".parity", info.sid + ".jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => x.type === "user").map((x) => x.message.content); } catch { return []; } };
  const arrives = (n) => P.until(() => given().length >= n, 20000, n + " messages at the agent");
  const box = createOutbox({ session, setTimer: () => 1, clearTimer: () => {} }), send = createSendMessage({ session, outbox: () => box });
  const enter = (text, { lost: unheard = false } = {}) => { let out; const done = send({ text }, { id, status: "idle", who: "Claude", tool: "claude", readOnly: "", feedback: null }, (o) => { out = o; }).then(() => out); const { rid, mid } = last; return { done, mid, taken: unheard ? new Promise((r) => lost.set(rid, r)) : null }; };

  // the Engine may still be typing the first try: it answers "busy" and the page's outbox sends the message again, with its id, a moment later
  const gone = async () => { session.send({ type: "v2_term_list" }); await P.until(() => { box.pump(); return !box.queue.size(id); }, 30000, "the outbox to be empty"); };

  return { s, id, box, enter, cut, connect, given, arrives, gone, ask: (m, type = "v2_term_ack") => c.ask({ id, ...m }, type), idle: () => P.termWhere(s, id, (x) => x.live && x.status === "idle", 30000, "the agent at rest") };
}

test("a connection cut mid-send: the message sent again unchanged reaches the agent once; an edited one, and the same words on purpose, are new", { timeout: 150000 }, async (t) => {
  const { enter, cut, connect, given, arrives, gone } = await page(t);
  // cut as soon as it has left the page (the Engine still has to type it), and cut once the agent has it
  let n = 0;
  for (const [text, wait] of [["cut at once", () => P.sleep(60)], ["cut once it is there", () => arrives(n + 1)]]) {
    const a = enter(text, { lost: true }); await wait(); cut(); const o = await a.done;
    assert.equal(o.kind, "failed", text); assert.match(o.why, /Lost the connection/); assert.equal(o.gone, undefined, "the text stays in the box");
    await connect(); const b = enter(text); assert.equal(b.mid, a.mid, "the same id"); assert.match((await b.done).kind, /^(sent|queued)$/); await gone();
    await arrives(++n); await P.sleep(1500); assert.equal(given().filter((x) => x === text).length, 1, text + ": " + JSON.stringify(given())); assert.equal(given().length, n);
  }
  const again = enter("cut at once"); assert.equal((await again.done).kind, "sent"); await arrives(++n);
  assert.equal(given().filter((x) => x === "cut at once").length, 2, "on purpose, after a confirmed send");
  // changed before it was sent again: another message
  const e = enter("one more", { lost: true }); await arrives(++n); await e.taken; cut(); assert.equal((await e.done).kind, "failed"); await connect(); assert.equal((await enter("one more thing").done).kind, "sent"); await arrives(++n);
  assert.deepEqual(given(), ["cut at once", "cut once it is there", "cut at once", "one more", "one more thing"]);
});

// The stand-in agent works on "busy" until Esc. The page that sends again was not the one that stopped it, so it still sends the id the Engine knows: the Engine must not take the message for done.
for (const [how, stop] of [
  ["Stop from another page or device", async (p) => { assert.equal((await p.ask({ type: "v2_term_interrupt" })).op, "interrupt"); }],
  ["Stop pressed twice", async (p) => { await p.ask({ type: "v2_term_interrupt" }); await p.ask({ type: "v2_term_interrupt" }); }],
  ["Esc in the Terminal tab", async (p, t) => { const tw = await P.termWs(p.s, p.id); t.after(() => tw.close()); tw.type("\x1b"); }],
  ["the chat stopped and resumed", async (p) => { assert.equal((await p.ask({ type: "v2_term_stop" })).op, "stop"); await P.termWhere(p.s, p.id, (x) => !x.live, 20000, "the chat to stop"); assert.equal((await p.ask({ type: "v2_term_resume" })).op, "resume"); }],
]) test("a message that was taken, its answer lost, and then cut off (" + how + "): sent again unchanged it reaches the agent", { timeout: 120000 }, async (t) => {
  const p = await page(t), a = p.enter("busy", { lost: true }); await p.arrives(1); assert.equal((await a.taken).type, "v2_term_ack", "the Engine has it"); p.cut(); assert.equal((await a.done).kind, "failed"); await p.connect();
  await stop(p, t); await p.idle(); await P.sleep(300);
  const b = p.enter("busy"); assert.equal(b.mid, a.mid, "this page did not see it"); assert.match((await b.done).kind, /^(sent|queued)$/); await p.gone(); await p.arrives(2); assert.deepEqual(p.given(), ["busy", "busy"]);
});
