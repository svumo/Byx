"use strict";
// web/src/lib/socket.js: a read asked before the socket is open (a page refresh) waits for it instead of failing at once; a write never waits.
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

test("socket call: a read made before the socket opens is sent when it opens and gets its real answer", async () => {
  const made = fakeWebSocket(), { createSocket } = await load();
  const s = createSocket({ onMessage() {}, onState() {} });
  const p = s.call({ type: "wf_run_get", runId: "r_1" }); await sleep(20);
  made[0].open(); await sleep(10);
  const sent = made[0].sent.find((m) => m.type === "wf_run_get"); assert.ok(sent, "sent once the socket opened");
  made[0].reply({ type: "wf_run_get", rid: sent.rid, ok: true, run: { id: "r_1" } });
  assert.deepEqual(await p, { type: "wf_run_get", rid: sent.rid, ok: true, run: { id: "r_1" } }); s.close();
});

test("socket call: a write made while not connected fails at once and is never sent later", async () => {
  const made = fakeWebSocket(), { createSocket } = await load();
  const s = createSocket({ onMessage() {}, onState() {} });
  const r = await s.call({ type: "wf_run", id: "w" }); assert.equal(r.ok, false); assert.equal(r.error, "not connected");
  made[0].open(); await sleep(10); assert.ok(!made[0].sent.some((m) => m.type === "wf_run"), "the run was not started behind your back"); s.close();
});

test("socket call: a read that never gets a socket gives up with 'not connected' after its time", async () => {
  fakeWebSocket(); const { createSocket } = await load(), s = createSocket({ onMessage() {}, onState() {} });
  const r = await s.call({ type: "wf_get", id: "w" }, 60); assert.equal(r.ok, false); assert.equal(r.error, "not connected"); s.close();
});
