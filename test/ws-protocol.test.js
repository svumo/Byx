// The WebSocket protocol (src/protocol.ts) against the code that speaks it: the list of client types is the list the server handles, gate.js's
// read-only list is exactly the protocol's (and the same five types as before: SG-3 is not loosened), the validator, and what the server answers now that it applies it.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { pathToFileURL } = require("url");
const P = require("../src/protocol.ts");
const { createGate } = require("../server/gate");
const { b32encode } = require("../server/stepup");
const { createTermWs } = require("../v2/term-ws");
const { startServer, wsConnect } = require("./helpers/server");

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

test("SG-3 against the protocol: every client type either only reads (gate.js WS_READ_ONLY) or needs the CSRF token, and the read-only set is the same six types as before (plus the protocol hello and reading a model list)", (t) => {
  assert.deepEqual([...P.WS_READ_ONLY_TYPES].sort(), ["hello", "v2_models", "v2_server_usage_sub", "v2_sync", "v2_term_close", "v2_term_list", "v2_term_open", "v2_web_sub"], "nothing moved into the read-only list (v2_server_usage_sub only subscribes to Server usage; hello only says the client's level)");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-wsp-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const totpFile = path.join(dir, "totp"); fs.writeFileSync(totpFile, b32encode(Buffer.from("ws-proto-secret-0123456")) + "\n");
  const gate = createGate({ logins: ["me@example.com"], devices: [], whois: () => ({ login: "me@example.com", device: "pc" }), tokenFile: path.join(dir, "token"), totpFile, passkeysFile: path.join(dir, "pk.json"), log: () => {}, now: () => Date.now() });
  const req = (cookie = "") => ({ method: "GET", url: "/ws", socket: { remoteAddress: "127.0.0.1" }, headers: { host: "127.0.0.1:8601", "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.1.1.1", cookie } });
  const cookie = /byx_step=[^;]+/.exec(gate.step.issue(req(), false))[0], r = req(cookie), tok = gate.csrfToken(r);
  const readOnly = new Set(P.WS_READ_ONLY_TYPES);
  for (const type of P.WS_CLIENT_TYPES) {
    const free = gate.wsAllowed(r, { type, id: "t1" }, "ws");
    assert.equal(free, readOnly.has(type), type + (readOnly.has(type) ? " only reads: no token needed" : " changes something: it needs the token"));
    assert.equal(gate.wsAllowed(r, { type, id: "t1", csrf: tok }, "ws"), true, type + " with the token");
  }
  const src = read("server/gate.js"), lit = /const WS_READ_ONLY = new Set\(\[([^\]]*)\]\)/.exec(src);
  assert.ok(lit, "gate.js keeps its own literal list");
  assert.deepEqual(JSON.parse("[" + lit[1] + "]").sort(), [...P.WS_READ_ONLY_TYPES].sort(), "gate.js's list is the protocol's");
  assert.equal(gate.wsAllowed(r, { type: "v2_anything_new" }, "ws"), false, "a v2_ type nobody knows yet needs the token too");
  assert.equal(gate.wsAllowed(r, { type: "in", data: "x" }, "term-ws"), false); assert.equal(gate.wsAllowed(r, { type: "resize", cols: 80, rows: 24 }, "term-ws"), true);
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
