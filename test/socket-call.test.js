"use strict";
// web/src/lib/socket.js: a call made while the socket is not open fails at once and is never sent later; one made while it is open gets its answer by request id.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fakeWebSocket() {
  const made = [];
  class WS { constructor() { this.readyState = 0; this.sent = []; made.push(this); } send(s) { this.sent.push(JSON.parse(s)); } close() {} open() { this.readyState = 1; this.onopen && this.onopen(); } reply(m) { this.onmessage({ data: JSON.stringify(m) }); } }
  global.WebSocket = WS; global.location = { protocol: "https:", host: "x" }; global.fetch = () => Promise.resolve({ json: () => ({}) });
  return made;
}
const load = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "socket.js")).href + "?t=" + Math.random());

test("socket call: an open socket sends the call with a request id and resolves with the answer that carries it", async () => {
  const made = fakeWebSocket(), { createSocket } = await load();
  const s = createSocket({ onMessage() {}, onState() {} });
  made[0].open(); await sleep(10);
  const p = s.call({ type: "v2_term_send", id: "t1", text: "hi" });
  const sent = made[0].sent.find((m) => m.type === "v2_term_send"); assert.ok(sent && sent.rid, "sent with a request id");
  made[0].reply({ type: "v2_term_ack", rid: sent.rid, ok: true });
  assert.deepEqual(await p, { type: "v2_term_ack", rid: sent.rid, ok: true }); s.close();
});

test("socket call: a call made while not connected fails at once and is never sent later", async () => {
  const made = fakeWebSocket(), { createSocket } = await load();
  const s = createSocket({ onMessage() {}, onState() {} });
  const r = await s.call({ type: "v2_term_send", id: "t1", text: "hi" }); assert.equal(r.ok, false); assert.equal(r.error, "not connected");
  made[0].open(); await sleep(10); assert.ok(!made[0].sent.some((m) => m.type === "v2_term_send"), "the message was not sent behind your back"); s.close();
});

test("socket call: an answer that never comes gives up after its time", async () => {
  const made = fakeWebSocket(), { createSocket } = await load(), s = createSocket({ onMessage() {}, onState() {} });
  made[0].open(); await sleep(10);
  const r = await s.call({ type: "v2_term_list" }, 60); assert.equal(r.ok, false); assert.equal(r.timeout, true); s.close();
});
