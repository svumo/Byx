// The WebSocket protocol (src/protocol.ts) against the code that speaks it: the list of client types is the list the server handles, what the access gate lets each
// caller send (SG-3 and the Read only scope), the validator, and what the server answers now that it applies it.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { pathToFileURL } = require("url");
const P = require("../src/protocol.ts");
const { createGate } = require("../server/gate");
const { b32encode } = require("../server/stepup");
const { createPairing } = require("../server/devices");
const { createLocalAuth } = require("../server/local-auth");
const { createTermWs } = require("../v2/term-ws");
const { startServer, wsConnect } = require("./helpers/server");
const { newDevice } = require("./helpers/device-client");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("the client types are the ones the server handles: the bridge's handler map, the live browser's ops and v2_sync", () => {
  const term = P.WS_CLIENT_TYPES.filter((t) => t.startsWith("v2_term_")), web = P.WS_CLIENT_TYPES.filter((t) => t.startsWith("v2_web_"));
  const { HANDLERS } = createTermWs({ W: new Map(), terms: { get: () => null }, log: () => {} });
  assert.deepEqual(Object.keys(HANDLERS).sort(), term.sort(), "one handler per v2_term_* type, and no other");
  const ops = [...new Set([...read("v2/livebrowser.js").matchAll(/op === "([a-z_]+)"/g)].map((x) => "v2_web_" + x[1]))].sort();
  assert.deepEqual(ops, web.sort(), "the live browser reads exactly the v2_web_* types of the protocol");
  assert.match(read("v2/index.js"), /m\.type !== "v2_sync"/);
  assert.deepEqual(P.WS_CLIENT_TYPES.filter((t) => !t.startsWith("v2_term_") && !t.startsWith("v2_web_")), ["v2_sync", "v2_models", "v2_models_refresh", "v2_server_usage_sub", "hello"]);      // v2_server_usage_sub: v2/server-usage.js (Server usage); hello: server.js (the protocol level, src/protocol.ts)
  assert.match(read("server/server.js"), /m\.type === "hello"/);
  assert.deepEqual([...P.TERM_WS_CLIENT_TYPES].sort(), ["in", "resize"]);
  assert.equal(P.WS_MAX_PAYLOAD, 12 << 20); assert.equal(P.TERM_WS_MAX_PAYLOAD, 128 << 10);      // the caps did not move
  const srv = read("server/server.js"); assert.match(srv, /const wss = new WebSocketServer\(\{ noServer: true, maxPayload: 12 << 20 \}\)/); assert.match(srv, /const tws = new WebSocketServer\(\{ noServer: true, maxPayload: 128 << 10 \}\)/);
});

// SG-3: the /ws types approved to go without the CSRF token, and from a Read only device. The gate reads its list from src/protocol.ts, so this one is written out on purpose:
// a type marked readOnly there fails the tests below until somebody adds it here too. Add one only when it changes nothing on the Server.
const APPROVED = ["hello", "v2_models", "v2_server_usage_sub", "v2_sync", "v2_term_agent_close", "v2_term_agent_open", "v2_term_close", "v2_term_list", "v2_term_open", "v2_web_sub"];
const EVERY = [...P.WS_CLIENT_TYPES, "v2_anything_new"];      // and a v2_ type nobody knows yet

// A Server's gate with an unlocked browser's /ws and one paired device's sockets, and Byx Desktop's gate.
function gates(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-wsp-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const totpFile = path.join(dir, "totp"); fs.writeFileSync(totpFile, b32encode(Buffer.from("ws-proto-secret-0123456")) + "\n");
  const paired = createPairing({ file: path.join(dir, "devices.json"), log: () => {} }), events = [];
  const gate = createGate({ logins: ["me@example.com"], devices: [], whois: () => ({ login: "me@example.com", device: "pc" }), totpFile, passkeysFile: path.join(dir, "pk.json"), log: () => {}, paired });
  gate.audit.attach((e) => events.push(e));
  const req = (url = "/ws", headers = {}) => ({ method: "GET", url, socket: { remoteAddress: "127.0.0.1" }, headers: { host: "127.0.0.1:8601", "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.1.1.1", ...headers } });
  const browser = req("/ws", { cookie: /byx_step=[^;]+/.exec(gate.step.issue(req(), false))[0] });
  const device = (scope, kind) => {
    const s = paired.start({ name: scope, os: "linux", publicKey: newDevice().publicKey }, { login: "me@example.com", device: "pc" }), id = paired.approve(s.requestId, "me", { scope }).device.id;
    const r = req("/" + kind + "?id=t1&ticket=" + paired.issueTicket(id, paired.issue(id).expiresAt).ticket, { origin: "tauri://localhost" });
    assert.equal(gate.checkUpgrade(r).type, "allow"); return r;
  };
  const local = createGate({ local: createLocalAuth({ secret: "ab".repeat(32), port: () => 47123, origins: ["tauri://localhost"] }) });
  return { gate, browser, device, local, events };
}

test("SG-3: without the CSRF token exactly the approved types go through, on a Server (a browser, a paired device) and on Byx Desktop; with it, every type does", (t) => {
  const g = gates(t);
  assert.deepEqual([...P.WS_READ_ONLY_TYPES].sort(), APPROVED);
  for (const [who, gate, r] of [["browser", g.gate, g.browser], ["device", g.gate, g.device("full", "ws")], ["Byx Desktop", g.local, g.browser]]) {
    assert.deepEqual(EVERY.filter((type) => gate.wsAllowed(r, { type, id: "t1" }, "ws")).sort(), APPROVED, who);
    const csrf = gate.csrfToken(r); assert.ok(csrf, who);
    for (const type of EVERY) assert.equal(gate.wsAllowed(r, { type, id: "t1", csrf }, "ws"), true, who + ": " + type + " with the token");
    assert.equal(gate.wsAllowed(r, { type: "in", data: "x" }, "term-ws"), false, who); assert.equal(gate.wsAllowed(r, { type: "in", data: "x", csrf }, "term-ws"), true, who);
    assert.equal(gate.wsAllowed(r, { type: "resize", cols: 80, rows: 24 }, "term-ws"), true, who + ": a resize needs no token");
  }
});

test("a Read only device: exactly the approved types go through, and nothing on /term-ws (a resize needs no token, but it changes the terminal); Full control sends every type, and each change is audited", (t) => {
  const g = gates(t), refused = (r, type, kind) => { const d = g.gate.deviceWs(r, { type, id: "t1" }, kind); if (d) assert.equal(d.code, "read_only"); return !!d; };
  const read = g.device("read", "ws"), readTerm = g.device("read", "term-ws");
  assert.deepEqual(EVERY.filter((type) => !refused(read, type, "ws")).sort(), APPROVED);
  assert.deepEqual(P.TERM_WS_CLIENT_TYPES.filter((type) => !refused(readTerm, type, "term-ws")), []);
  const full = g.device("full", "ws"), fullTerm = g.device("full", "term-ws");
  g.events.length = 0;
  assert.deepEqual(EVERY.filter((type) => refused(full, type, "ws")), []);
  assert.deepEqual(g.events.map((e) => e.what), EVERY.filter((type) => !APPROVED.includes(type)).map((type) => type + " t1"), "one line for each change, none for a read");
  assert.deepEqual(P.TERM_WS_CLIENT_TYPES.filter((type) => refused(fullTerm, type, "term-ws")), []);
  assert.equal(g.gate.deviceWs(g.browser, { type: "v2_term_send", id: "t1" }, "ws"), null, "a browser is not a device");
});

test("the validator: an object with a string type, the fields a known type reads in their right kinds; absent and null fields pass; unknown types are reported", () => {
  for (const m of [null, 5, "x", [], [{ type: "v2_sync" }]]) assert.equal(P.checkClient(m, "ws").why, "not_object", JSON.stringify(m));
  for (const m of [{}, { type: 3 }, { type: null }]) assert.equal(P.checkClient(m, "ws").why, "no_type");
  assert.deepEqual(P.checkClient({ type: "v2_term_bogus" }, "ws"), { ok: false, known: false, type: "v2_term_bogus", why: "unknown_type" });
  assert.equal(P.checkClient({ type: "toString" }, "ws").why, "unknown_type", "no prototype keys");
  assert.equal(P.checkClient({ type: "in", data: "x" }, "ws").why, "unknown_type", "the raw stream's types are not /ws types");
  assert.equal(P.checkClient({ type: "v2_sync" }, "term-ws").why, "unknown_type");
  assert.equal(P.checkClient({ type: "v2_term_send", id: "t1" }, "ws").ok, true);
  assert.equal(P.checkClient({ type: "v2_term_send" }, "ws").ok, true, "required fields are the handler's business (it answers as before)");
  assert.equal(P.checkClient({ type: "v2_term_create", model: null, rid: "r1" }, "ws").ok, true);
  assert.equal(P.checkClient({ type: "v2_term_answer", id: "t1", rid2: 1, choice: "allow" }, "ws").ok, true, "fields it does not know are left alone");
  const bad = [[{ type: "v2_term_send", id: 5 }, "id"], [{ type: "v2_term_send", id: "t1", images: "x" }, "images"], [{ type: "v2_term_send", id: "t1", force: "yes" }, "force"], [{ type: "v2_term_open", id: "t1", limit: "9" }, "limit"], [{ type: "v2_term_answer", id: "t1", choice: "option", n: 1, label: 5 }, "label"], [{ type: "v2_term_answer", id: "t1", choice: "option", n: 1, label: "Yes", sig: 5 }, "sig"],
    [{ type: "v2_term_list", rid: {} }, "rid"], [{ type: "v2_web_input", id: "t1", ev: [] }, "ev"], [{ type: "v2_web_view", id: "t1", width: "800" }, "width"]];
  for (const [m, f] of bad) { const c = P.checkClient(m, "ws"); assert.equal(c.why, "bad_field", JSON.stringify(m)); assert.equal(c.field, f); }
  assert.equal(P.checkClient({ type: "in", data: 5 }, "term-ws").why, "bad_field"); assert.equal(P.checkClient({ type: "resize", cols: 80, rows: 24 }, "term-ws").ok, true);
  // the refusals speak each family's own error message, with the rid
  assert.deepEqual(P.refusal({ type: "v2_term_send", id: 5, rid: 7 }, P.checkClient({ type: "v2_term_send", id: 5 }, "ws")), { type: "v2_term_error", id: undefined, op: "send", error: "bad message: id must be a string", code: "bad_request", rid: 7 });
  assert.deepEqual(P.refusal({ type: "v2_web_view", id: "t1", width: "x" }, P.checkClient({ type: "v2_web_view", id: "t1", width: "x" }, "ws")), { type: "v2_web_error", id: "t1", error: "bad message: width must be a number" });
  assert.equal(P.refusal(null, P.checkClient(null, "ws")), null); assert.equal(P.refusal({ type: "v2_x" }, P.checkClient({ type: "v2_x" }, "ws")), null);
});

test("what the page sends passes the validator (the message builders of web/src)", async () => {
  const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", "lib", f)).href);
  const [nc, tc, td, lg] = await Promise.all([imp("newChatModels.js"), imp("termControls.js"), imp("termData.js"), imp("loginsData.js")]);
  const msgs = [nc.newChatMessage({ text: "hi", account: "default", kind: "claude", project: "~", rid: 1 }), tc.carryOnMessage("t1", "work", 2), tc.modelMessage("t1", "opus"), tc.modeMessage("t1", "plan"),
    td.answerMessage("t1", 2, "no"), td.answerMessage("t1", 2, "", { label: "No", sig: "abc" }), td.formMessage("t1", [{ picks: [1] }], true)];
  msgs.push(lg.signInMessage({ id: "work", kind: "claude", label: "Work", rid: 3 }));
  for (const m of msgs) assert.equal(P.checkClient(m, "ws").ok, true, JSON.stringify(m));
});

test("the server applies it: a wrong kind of field is answered in the family's error, an unknown type as before, a message that is not an object breaks nothing", async (t) => {
  const s = await startServer(t, { prefix: "byx-wsp-" });
  const ws = wsConnect(s.port, "/ws"), got = []; ws.on("message", (d) => got.push(JSON.parse(String(d)))); t.after(() => ws.close());
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  const until = async (fn) => { for (let i = 0; i < 100; i++) { const h = got.find(fn); if (h) return h; await sleep(30); } return null; };
  let rid = 0; const ask = async (m) => { const r = ++rid; ws.send(JSON.stringify({ ...m, rid: r })); return until((x) => x.rid === r); };
  ws.send("null"); ws.send("[1,2]"); ws.send(JSON.stringify({ type: 5 }));
  const e1 = await ask({ type: "v2_term_send", id: 5, text: "x", csrf: s.csrf });
  assert.equal(e1.type, "v2_term_error"); assert.equal(e1.code, "bad_request"); assert.equal(e1.op, "send"); assert.match(e1.error, /id must be a string/);
  const e4 = await ask({ type: "v2_term_answer", id: "t1", choice: "option", n: 1, label: "Yes", sig: 5, csrf: s.csrf }); assert.equal(e4.code, "bad_request"); assert.match(e4.error, /sig must be a string/);
  const e2 = await ask({ type: "v2_term_bogus", csrf: s.csrf });
  assert.equal(e2.type, "v2_term_error"); assert.equal(e2.error, "unknown message v2_term_bogus", "an unknown type reaches the bridge as it always did");
  assert.equal((await ask({ type: "v2_term_bogus" })).type, "v2_denied", "and without the token it is refused first (SG-3)");
  assert.equal((await ask({ type: "v2_term_send", id: 5 })).type, "v2_denied", "the token is asked before the shape is looked at");
  const e3 = await ask({ type: "v2_web_view", id: "t1", width: "wide", csrf: s.csrf }); assert.equal(e3.type, "v2_web_error"); assert.match(e3.error, /width must be a number/);
  assert.equal((await ask({ type: "v2_term_list" })).type, "v2_term_list", "the socket still works");
});
