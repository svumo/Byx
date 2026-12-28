"use strict";
// Everything /ws and /term-ws send a Read only paired device: by themselves while things happen, and on every message it may send, on the server of helpers/read-only-walk.js. A push that holds
// a word from a protected place fails here without being named. A new read-only /ws message needs a line in SAY, a new push a look at PUSHES.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { wsConnect, waitFor } = require("./helpers/server");
const { WS_READ_ONLY_TYPES } = require("../src/protocol.ts");
const { walkRig, HUB, MACHINE, J, APP, R, ROOT } = require("./helpers/read-only-walk");

// what a Read only device may send on /ws -> the messages to try
const SAY = { v2_sync: () => [{}], v2_term_list: () => [{}], v2_models: () => [{ account: "plain" }, { account: "nobody" }], v2_term_open: (ids) => [...ids, "t99"].map((id) => ({ id })), v2_term_close: () => [{ id: "t9" }], v2_term_agent_open: (ids) => [...ids, "t99"].map((id) => ({ id, agent: "a1" })), v2_term_agent_close: () => [{ id: "t9", agent: "a1" }], v2_web_sub: () => [{ id: "t1" }],
  v2_server_usage_sub: () => [{ on: true }], hello: () => [{ level: 1 }] };
// the pushes and answers of /ws that are not seen in this walk, and why that is all right
const PUSHES = { v2_term_created: "answers a message a Read only device may not send", v2_term_ack: "the same", v2_term_mode_note: "a chat's mode, by name", v2_web_error: "the live browser: an error sentence", v2_web_frame: "the live browser's picture", v2_web_log: "its log",
  v2_flow_changed: "a run's id and state", v2_term_items: "a chat's transcript", v2_term_agent_snapshot: "a sub-agent's transcript: the same kind of content as the chat's", v2_term_agent_items: "the same", v2_notify: "Byx Desktop's own window only" };

const USAGE = process.platform === "linux" ? ["v2_server_usage"] : []; if (!USAGE.length) PUSHES.v2_server_usage = "this machine's load; only a Server on Linux measures it";

test("the sockets keep to the short view for a Read only device; Full control gets the whole", { timeout: 170000 }, async (t) => {
  const { s, live, chats, as, auth, post, note, check } = await walkRig(t, { live: true });
  const open = async (k, p) => {
    const ticket = (await as(k)("POST", R.wsTicket, { ...auth[k], ...J }, "{}")).json.ticket, got = [];
    const ws = await new Promise((ok, no) => { const w = wsConnect(s.port, p + (p.includes("?") ? "&" : "?") + "ticket=" + ticket, { origin: APP, cookie: "", headers: MACHINE[k] }); w.on("message", (d) => got.push(String(d))); w.on("open", () => ok(w)); w.on("error", no); });
    await waitFor(() => got.some((m) => m.includes('"csrf"'))); t.after(() => ws.terminate()); return { ws, got, csrf: JSON.parse(got.find((m) => JSON.parse(m).type === "csrf")).token };
  };
  const type = (m) => JSON.parse(m).type, has = (sock, name) => waitFor(() => sock.got.some((m) => type(m) === name), 15000);
  const socks = { read: await open("read", "/ws"), full: await open("full", "/ws") }, terms = { read: await open("read", "/term-ws?id=" + live), full: await open("full", "/term-ws?id=" + live) };
  const say = () => { for (const sock of Object.values(socks)) for (const name of WS_READ_ONLY_TYPES) { assert.ok(SAY[name], "add " + name + " to SAY"); for (const m of SAY[name](chats)) sock.ws.send(JSON.stringify({ ...m, type: name, rid: 1, csrf: sock.csrf })); } };
  say(); for (const sock of Object.values(socks)) for (const name of ["v2_term_list", "v2_term_snapshot", "v2_models", "attach_pending", "v2_settings", "v2_term_error", ...USAGE]) assert.ok(await has(sock, name), name);
  socks.read.ws.send(JSON.stringify({ type: "v2_term_stop", id: live, rid: 2, csrf: socks.read.csrf })); assert.ok(await has(socks.read, "v2_denied"));
  await post("/api/v2/attachments", { scope: "project:proj", type: "memory", id: HUB + "-two", mode: "on" });      // t1 has had turns, so it is told
  for (const sock of Object.values(socks)) assert.ok(await has(sock, "attach_note"));
  say();      // now attach_pending has something in it
  for (const sock of Object.values(socks)) assert.ok(await waitFor(() => sock.got.some((m) => type(m) === "attach_pending" && JSON.parse(m).pending.length), 15000));
  await post("/api/v2/settings", { sidebar: { archived: ["t:t1"] } }); await post("/api/v2/logins", { op: "rename", id: "plain", label: "Renamed" }); await post("/api/v2/shared", { op: "recheck" });
  await post("/api/terminals/kill", { id: live });
  for (const sock of Object.values(socks)) for (const name of ["v2_accounts_changed", "v2_sidebar_archived", "v2_term_state", "v2_term_status"]) assert.ok(await has(sock, name), name);
  for (const sock of Object.values(terms)) assert.ok(await waitFor(() => sock.got.some((m) => ["exit", "state"].includes(type(m))), 15000));
  for (const [k, sock] of Object.entries(socks)) for (const m of sock.got) note(k, "/ws " + type(m), m);
  for (const [k, sock] of Object.entries(terms)) for (const m of sock.got) note(k, "/term-ws " + type(m), m);
  const laid = (k) => JSON.parse(socks[k].got.find((m) => type(m) === "v2_settings")).settings.sidebar; assert.deepEqual([laid("read").order.length, laid("full").order.length], [1, 4]);
  check("on a socket", ["zqunder", "zqlonely", "zqhub", "zqtitle", "ZQREFERENCE"]);
  // a loaded credential's value is in the chat's name: what goes to every socket has its label instead, for both
  for (const [k, sock] of Object.entries(socks)) { const named = sock.got.filter((m) => m.includes("[credential ready]")).map(type); assert.ok(named.includes("v2_term_state") || named.includes("v2_term_status"), k + ": a broadcast with the name in it, got " + [...new Set(named)]); assert.ok(!sock.got.some((m) => m.includes("zqloadedvalue")), k); }
  const notes = socks.read.got.map((m) => JSON.parse(m)).flatMap((m) => (m.summary ? [m.summary] : m.terminals || [])).filter((x) => x.id === live).flatMap((x) => x.credentialNotes || []);
  assert.deepEqual([...new Set(notes)], ["A credential was not loaded."], "a general note stays");

  const union = /export type WsServerMessage =([\s\S]*?);\r?\nexport type/.exec(fs.readFileSync(path.join(ROOT, "src", "protocol.ts"), "utf8"))[1], came = new Set(socks.read.got.map(type));
  const known = [...new Set([...union.matchAll(/\btype: "(\w+)"/g)].map((m) => m[1])), "v2_term_created", "v2_term_ack", "v2_term_mode_note"]; assert.ok(known.length > 20);
  assert.deepEqual(known.filter((x) => !came.has(x) && !PUSHES[x]), [], "a push this walk does not see: make it happen above, or say in PUSHES why it holds nothing");
});
