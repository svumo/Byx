// http-kit.js: the one way to read a request body and to answer an error.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { EventEmitter } = require("events");
const { readBody, sendJson, replyError, statusOf } = require("../http-kit");

// A request double: emits the given chunks then "end" on the next tick.
const fakeReq = (chunks, headers = {}) => { const r = new EventEmitter(); r.headers = headers; r.resume = () => {}; process.nextTick(() => { for (const c of chunks) r.emit("data", c); r.emit("end"); }); return r; };
const code = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

test("json: an object, {} for an empty body or JSON that is not an object, bad_json (message 'bad json') for the rest", async () => {
  assert.deepEqual(await readBody(fakeReq([Buffer.from('{"a":1}')]), { limit: 100 }), { a: 1 });
  assert.deepEqual(await readBody(fakeReq([]), { limit: 100 }), {});
  assert.deepEqual(await readBody(fakeReq(['[1,2]']), { limit: 100 }), {}, "an array is not a body object");
  assert.deepEqual(await readBody(fakeReq(["null"]), { limit: 100 }), {});
  assert.deepEqual(await readBody(fakeReq(['{"a"', ':2}']), { limit: 100 }), { a: 2 }, "chunks (and strings) are joined");
  await assert.rejects(readBody(fakeReq(["{not json"]), { limit: 100 }), (e) => e.code === "bad_json" && e.message === "bad json");
});

test("limits count bytes, not characters; exactly the limit is fine", async () => {
  assert.equal(await code(readBody(fakeReq(["é".repeat(60)]), { limit: 100 })), "too_large", "60 characters but 120 bytes");
  assert.deepEqual(await readBody(fakeReq(['{"k":"' + "x".repeat(10) + '"}']), { limit: 18 }), { k: "x".repeat(10) }, "18 bytes with a limit of 18");
  assert.equal(await code(readBody(fakeReq(['{"k":"' + "x".repeat(11) + '"}']), { limit: 18 })), "too_large");
  assert.equal(await code(readBody(fakeReq([Buffer.alloc(60), Buffer.alloc(60)]), { limit: 100, as: "raw" })), "too_large", "over the limit across chunks");
});

test("a declared Content-Length over the limit is refused without reading, and the rest of the upload is drained", async () => {
  let resumed = false;
  const r = new EventEmitter(); r.headers = { "content-length": "5000" }; r.resume = () => { resumed = true; };
  assert.equal(await code(readBody(r, { limit: 100 })), "too_large"); assert.equal(resumed, true);
});

test("form, raw and json-or-text", async () => {
  const f = await readBody(fakeReq(["code=123456&x=%20y"]), { limit: 100, as: "form" });
  assert.equal(f.get("code"), "123456"); assert.equal(f.get("x"), " y");
  const raw = await readBody(fakeReq([Buffer.from([1, 2]), Buffer.from([3])]), { limit: 100, as: "raw" }); assert.ok(Buffer.isBuffer(raw)); assert.deepEqual([...raw], [1, 2, 3]);
  assert.deepEqual(await readBody(fakeReq(['{"a":1}']), { limit: 100, as: "json-or-text" }), { a: 1 });
  assert.deepEqual(await readBody(fakeReq(["disk is full"]), { limit: 100, as: "json-or-text" }), { text: "disk is full" }, "plain text is kept (the /hook webhook)");
  assert.deepEqual(await readBody(fakeReq(["[1]"]), { limit: 100, as: "json-or-text" }), [1], "an array body is passed on as it is (a batch webhook), not wrapped in {text}");
  assert.deepEqual(await readBody(fakeReq(['[{"event":"a"},{"event":"b"}]']), { limit: 100, as: "json-or-text" }), [{ event: "a" }, { event: "b" }]);
  assert.equal(await readBody(fakeReq(["123"]), { limit: 100, as: "json-or-text" }), 123, "a scalar too");
  assert.equal(await readBody(fakeReq(['"str"']), { limit: 100, as: "json-or-text" }), "str");
  assert.equal(await readBody(fakeReq(["null"]), { limit: 100, as: "json-or-text" }), null);
  assert.deepEqual(await readBody(fakeReq([]), { limit: 100, as: "json-or-text" }), {}, "an empty body is {}");
  assert.equal((await readBody(fakeReq(["[" + "1,".repeat(15000) + "1]"]), { limit: 40000, as: "json-or-text" })).length, 15001, "a long array is not cut at 20000 characters");
  assert.equal((await readBody(fakeReq(["y".repeat(30000)]), { limit: 40000, as: "json-or-text" })).text.length, 20000, "text is cut at 20000 characters");
  assert.equal(await code(readBody(fakeReq(["z".repeat(200)]), { limit: 100, as: "json-or-text" })), "too_large", "the limit still applies");
});

test("a request error rejects, and so does a client that goes away before the end", async () => {
  const r = new EventEmitter(); r.headers = {}; process.nextTick(() => r.emit("error", new Error("boom")));
  await assert.rejects(readBody(r, { limit: 100 }), /boom/);
  const gone = new EventEmitter(); gone.headers = {}; process.nextTick(() => { gone.emit("data", "{"); gone.emit("close"); });
  assert.equal(await code(readBody(gone, { limit: 100 })), "aborted");
  const fine = fakeReq(["{}"]); const p = readBody(fine, { limit: 100 }); process.nextTick(() => fine.emit("close")); assert.deepEqual(await p, {}, "a close after the end changes nothing");
});

test("statusOf and replyError: 413 for too_large, 400 for bad input, 500 otherwise", () => {
  const E = (c, m) => Object.assign(new Error(m || c), { code: c });
  assert.deepEqual(["too_large", "bad_json", "bad_request", "bad_image", "aborted", "weird", undefined].map((c) => statusOf(c ? E(c) : new Error("x"))), [413, 400, 400, 400, 400, 500, 500]);
  const out = (e, extra = {}) => { const res = { headers: {}, headersSent: false, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; this.ended = true; }, ...extra }; replyError(res, e); return res; };
  let r = out(E("too_large", "too large")); assert.equal(r.statusCode, 413); assert.deepEqual(JSON.parse(r.body), { ok: false, error: "too large", code: "too_large" });
  r = out(E("bad_json", "bad json")); assert.equal(r.statusCode, 400); assert.equal(JSON.parse(r.body).error, "bad json");
  assert.equal(r.headers.Connection, undefined, "only a 413 asks the client to close");
  r = out(E("too_large")); assert.equal(r.headers.Connection, "close", "a 413 closes the connection");
  r = out(E("too_large"), { headersSent: true }); assert.equal(r.ended, true); assert.equal(r.statusCode, undefined, "headers already sent: it only ends the response");
});

test("replyError: an unknown error is a 500 that says only 'internal error' (no local path) and is logged on the server", () => {
  const logged = []; const orig = console.error; console.error = (...a) => logged.push(a.join(" "));
  try {
    const out = (e) => { const res = { headers: {}, headersSent: false, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } }; replyError(res, e); return res; };
    let r = out(Object.assign(new Error("ENOENT: no such file or directory, open 'C:\\Users\\someone\\secret.json'"), { code: "ENOENT" }));
    assert.equal(r.statusCode, 500); assert.deepEqual(JSON.parse(r.body), { ok: false, error: "internal error" }, "no message, no code field");
    assert.ok(!/someone|secret/.test(r.body));
    assert.ok(logged.some((l) => /ENOENT/.test(l) && /someone/.test(l)), "the real error is logged server-side");
    r = out("just a string"); assert.equal(r.statusCode, 500); assert.equal(JSON.parse(r.body).error, "internal error");
    r = out(new Error("disk on fire")); assert.equal(JSON.parse(r.body).error, "internal error");
    r = out(Object.assign(new Error("not an image"), { code: "bad_image" })); assert.equal(r.statusCode, 400); assert.equal(JSON.parse(r.body).error, "not an image", "a known code still shows its message");
  } finally { console.error = orig; }
});

test("an oversize upload is drained only up to limit + 1 MB, then the connection is destroyed", async () => {
  let destroyed = 0, resumed = false;
  const r = new EventEmitter(); r.headers = {}; r.resume = () => { resumed = true; }; r.destroy = () => { destroyed++; };
  const p = readBody(r, { limit: 100 });
  r.emit("data", Buffer.alloc(150));                          // over the limit: the 413 is on its way, the rest is thrown away
  assert.equal(await code(p), "too_large"); assert.equal(resumed, true);
  r.emit("data", Buffer.alloc(512 * 1024)); assert.equal(destroyed, 0, "still inside the drain allowance");
  r.emit("data", Buffer.alloc(512 * 1024)); assert.equal(destroyed, 1, "past limit + 1 MB: the socket is destroyed");
  const q = new EventEmitter(); q.headers = { "content-length": "99999999" }; q.resume = () => {}; q.destroy = () => { destroyed++; };   // a declared oversize upload is drained the same way
  assert.equal(await code(readBody(q, { limit: 100 })), "too_large");
  q.emit("data", Buffer.alloc(2 * 1024 * 1024)); assert.equal(destroyed, 2);
});

test("sendJson sets the usual headers", () => {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
  sendJson(res, 201, { ok: true });
  assert.equal(res.statusCode, 201); assert.equal(res.body, '{"ok":true}');
  assert.deepEqual(res.headers, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
});

test("over a real socket: an oversize upload gets a 413 answer (not a dropped connection) and the server keeps working", async (t) => {
  const server = http.createServer((req, res) => readBody(req, { limit: 1000 }).then((b) => sendJson(res, 200, { n: Object.keys(b).length }), (e) => replyError(res, e)));
  await new Promise((r) => server.listen(0, "127.0.0.1", r)); t.after(() => server.close());
  const port = server.address().port;
  const post = (body) => new Promise((resolve, reject) => { const r = http.request({ host: "127.0.0.1", port, method: "POST", path: "/", agent: false, headers: { "content-type": "application/json" } }, (res) => { let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => resolve({ status: res.statusCode, body: d, connection: res.headers.connection })); }); r.on("error", reject); r.end(body); });
  const big = await post(JSON.stringify({ pad: "x".repeat(200000) })); assert.equal(big.status, 413); assert.equal(JSON.parse(big.body).code, "too_large"); assert.equal(big.connection, "close", "the 413 closes the connection");
  const bad = await post("{nope"); assert.equal(bad.status, 400); assert.equal(JSON.parse(bad.body).error, "bad json");
  const ok = await post('{"a":1}'); assert.equal(ok.status, 200); assert.equal(JSON.parse(ok.body).n, 1);
});
