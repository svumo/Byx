"use strict";
// Parity: the WebSocket flows, the same messages on every OS (test/parity/expected/ws.json): what /ws sends when it opens, the replies to a read, a write
// without the token, an unknown type, bad JSON and a terminal that does not exist; /term-ws for a terminal that does not exist, and for a live one: hello,
// the stream, keystrokes with the token reach the agent and keystrokes without it do not, a resize, and the exit message when it stops.
const test = require("node:test");
const assert = require("node:assert/strict");
const { WebSocket } = require("ws");
const H = require("../helpers/server");
const P = require("./helpers");
const { shape, matchExpected } = require("./observed");
const { expect } = require("./differences");

const strip = (m) => { const { rid, ...rest } = m; return rest; };

test("parity: /ws and /term-ws answer the same way on every OS", { timeout: 90000 }, async (t) => {
  const s = await P.boot(t, { prefix: "byx-par-ws-" });
  const seen = {};
  const c = await P.console(s); t.after(() => c.close());
  await P.sleep(500);
  seen.onOpen = c.got.map((m) => m.type);
  seen.onOpenShapes = Object.fromEntries(c.got.map((m) => [m.type, shape(m)]));
  seen.list = shape(strip(await c.ask({ type: "v2_term_list" }, "v2_term_list")));
  const burst = async (m, ms = 700) => { const at = c.got.length; c.send(m); await P.sleep(ms); return c.got.slice(at).map((x) => x.type).sort(); };
  seen.sync = await burst({ type: "v2_sync" });
  const noToken = await new Promise((res) => { const r = 77; c.ws.send(JSON.stringify({ type: "v2_term_send", id: "t1", text: "x", rid: r })); P.until(() => c.got.find((m) => m.rid === r), 5000, "denied").then(res, () => res(null)); });
  seen.writeWithoutToken = noToken && strip(noToken);
  seen.unknownType = await burst({ type: "v2_nothing_like_this" });
  const before = c.got.length; c.ws.send("{not json"); await P.sleep(400); seen.badJson = { answered: c.got.length > before, open: c.ws.readyState === 1 };
  seen.noSuchTerminal = strip(await c.ask({ type: "v2_term_send", id: "t999", text: "x" }, "v2_term_ack"));

  // /term-ws: an unknown id closes with 4404
  const closeOf = (p) => new Promise((res) => { const ws = new WebSocket("ws://127.0.0.1:" + s.port + p, { headers: { ...H.ID, origin: "http://127.0.0.1:" + s.port, host: "127.0.0.1:" + s.port, cookie: s.cookie } }); ws.on("close", (code) => res(code)); ws.on("error", () => {}); ws.on("unexpected-response", () => res("refused")); });
  seen.termWsUnknown = await closeOf("/term-ws?id=t999");
  seen.termWsMalformed = await closeOf("/term-ws?id=../x");

  // a live terminal
  const made = await c.ask({ type: "v2_term_create", project: "~", account: "default", name: "ws" }, "v2_term_created");
  // the pid in this reply is the one intended difference here (terminals.pidAtCreate): checked against the table, then left out of the shape
  assert.equal(made.terminal.pid === null ? "later" : typeof made.terminal.pid === "number" ? "now" : String(made.terminal.pid), expect("terminals.pidAtCreate"), "terminals.pidAtCreate");
  seen.created = shape(strip({ ...made, terminal: { ...made.terminal, pid: "see terminals.pidAtCreate" } }));
  const id = made.terminal.id; await P.termWhere(s, id, (x) => x.live && x.status === "idle", 30000, "the agent");
  const tw = await P.termWs(s, id); t.after(() => tw.close());
  await P.until(() => /ready/.test(tw.out), 10000, "the banner");
  await P.until(() => tw.msgs.some((m) => m.type === "csrf"), 10000, "the csrf message");      // sent right after the attach, but a frame of its own: it can land after the banner
  seen.termWsFirst = tw.msgs.slice(0, 3).map((m) => m.type);
  seen.hello = shape(tw.msgs.find((m) => m.type === "hello"));
  tw.ws.send(JSON.stringify({ type: "in", data: "nope\r" }));      // no token: not typed
  await P.sleep(800); seen.keysWithoutToken = tw.out.includes("you said: nope") ? "typed" : "refused";
  tw.ws.send(JSON.stringify({ type: "resize", cols: 100, rows: 30 }));
  tw.type("yes please\r");
  await P.until(() => tw.out.includes("you said: yes please"), 15000, "keystrokes with the token reach the agent");
  seen.keysWithToken = "typed";
  await c.ask({ type: "v2_term_stop", id }, "v2_term_ack");
  await P.until(() => tw.msgs.some((m) => m.type === "exit"), 15000, "the exit message");
  seen.exit = shape(tw.msgs.find((m) => m.type === "exit"));
  seen.exitInfo = (({ status, live, pid }) => ({ status, live, pid }))(tw.msgs.find((m) => m.type === "exit").info);
  matchExpected("ws", seen);
  assert.equal(seen.keysWithToken, "typed");
});
