// Sync end to end (spec 8): the real server.js, a paired Byx Desktop played by the test client (helpers/device-client.js), and the Server's own console.
// Covers: the Sync token (scope "sync") and what it opens (only /api/v2/sync/) and what nothing else opens (an app token, a browser's cookie); Byx-Sync: 1; meta, chunks,
// retries, bad offsets, the secret re-check on arrival, pictures, the quota, the console's "Synced from devices" view and record, a delete on the Server (tombstone, 410)
// and Sync again, Revoke (the token stops at once, the records stay until deleted), and the audit log. The HTTP edges (rate, body size, encoding) are in process below.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path"), os = require("os");
const { Readable } = require("stream");
const { hotp } = require("../server/stepup");
const P = require("../src/protocol.ts");
const { sha256 } = require("../server/sync-redact");
const { createSyncStore, createSyncApi, RATE_BURST } = require("../server/sync-store");
const { readBody, sendJson } = require("../server/http-kit");
const { startServer, request, SECRET, sleep } = require("./helpers/server");
// A started Server never pauses Sync for how full the test machine's real disk is (a store made here gets diskFree: () => null instead).
const ANY_DISK = { BYX_SYNC_DISK_FLOOR_MB: "0", BYX_SYNC_DISK_FLOOR_PCT: "0" };
const { newDevice } = require("./helpers/device-client");
const { routesOf } = require("./helpers/routes");

const R = P.DEVICE_ROUTES, APP = "http://tauri.localhost";
const DESK = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.3.3.3" };
const J = { "content-type": "application/json", "x-byx": "1" };
const SID = "0b0e6c2a-1111-4222-8333-444455556666";
async function freshCode(s) { const step = (s.lastStep || 0) + 1; while (step > Math.floor(Date.now() / 30000) + 1) await sleep(500); s.lastStep = step; return hotp(SECRET, step); }
const chunk = (gen, from, lines) => ({ gen, from, to: from + Buffer.byteLength(lines.join("\n")) + 1, sha256: sha256(lines.join("\n")), lines });
const userLine = (uuid, text) => JSON.stringify({ type: "user", uuid, timestamp: "2026-11-27T10:00:00Z", message: { role: "user", content: text } });
const botLine = (uuid, id, text) => JSON.stringify({ type: "assistant", uuid, timestamp: "2026-11-27T10:00:05Z", message: { id, role: "assistant", model: "claude-test", content: [{ type: "text", text }] } });

async function pair(s, desk) {
  const dev = newDevice();
  const st = await desk("POST", R.pairStart, J, JSON.stringify({ name: "Laptop", os: "windows", publicKey: dev.publicKey })); assert.equal(st.status, 200, st.body);
  const ok = await s.req("POST", "/api/v2/security/devices/approve", J, JSON.stringify({ id: st.json.requestId, code: await freshCode(s) })); assert.equal(ok.status, 200, ok.body);
  const deviceId = (await desk("GET", R.pairStatus + "?id=" + st.json.requestId)).json.deviceId;
  const token = async (scope) => {
    const c = await desk("POST", R.challenge, J, JSON.stringify({ deviceId }));
    const r = await desk("POST", R.token, J, JSON.stringify({ deviceId, challenge: c.json.challenge, signature: dev.sign("token", deviceId, c.json.challenge), ...(scope ? { scope } : {}) }));
    assert.equal(r.status, 200, r.body); return r.json;
  };
  return { deviceId, token };
}

test("Sync end to end: a Sync token appends to its own device's records and opens nothing else; the console reads, deletes and audits; Revoke stops it at once", { timeout: 180000 }, async (t) => {
  const s = await startServer(t, { prefix: "byx-sync-", env: { BYX_SYNC_DEVICE_MB: "0.05", ...ANY_DISK } });
  const desk = (method, p, headers = {}, body) => request(s.port, method, p, { ...DESK, ...headers }, body);
  const { deviceId, token } = await pair(s, desk);
  const app = await token(), sync = await token("sync");
  assert.equal(sync.scope, "sync"); assert.match(sync.token, /^byxs1\./); assert.match(app.token, /^byxd1\./);
  const S = { authorization: "Bearer " + sync.token, "byx-sync": "1" }, A = { authorization: "Bearer " + app.token };
  // like a Desktop, a 429 waits Retry-After and sends again (a busy test run can pass the burst of 20)
  const sync$ = async (method, p, headers = {}, body) => { for (;;) { const r = await desk(method, p, { ...S, ...headers }, body); if (r.status !== 429) return r; await sleep(1000 * (+r.headers["retry-after"] || 1)); } };

  // ---- what opens /api/v2/sync/ and what it opens
  assert.equal((await desk("GET", P.SYNC_ROUTES.state, { authorization: S.authorization })).status, 426, "no Byx-Sync: 1");
  const st0 = await sync$("GET", P.SYNC_ROUTES.state); assert.equal(st0.status, 200, st0.body); assert.deepEqual(st0.json.records, []); assert.equal(st0.json.quota.limit, Math.floor(0.05 * 1048576));
  for (const [label, h] of [["the app's token", A], ["no token", {}], ["a forged Sync token", { authorization: "Bearer byxs1.AAAAAAAA.99999999999999.AAAA." + "A".repeat(43) }]]) {
    const r = await desk("GET", P.SYNC_ROUTES.state, { "byx-sync": "1", ...h }); assert.ok(r.status === 403 || r.status === 401, label + ": " + r.status); assert.ok(["wrong_scope", "token_expired"].includes(r.json && r.json.code), label);
  }
  assert.equal((await s.req("GET", P.SYNC_ROUTES.state, { "byx-sync": "1" })).status, 403, "the console's own unlocked browser cannot use the device routes");
  for (const p of ["/api/servers", "/api/v2/term", "/api/v2/synced"]) { const r = await desk("GET", p, S); assert.equal(r.status, 403, p); assert.equal(r.json.code, p === "/api/v2/synced" ? "console_only" : "wrong_scope", p); }
  assert.equal((await desk("POST", R.wsTicket, { ...S, ...J }, "{}")).json.code, "wrong_scope", "a Sync token gets no socket ticket");
  assert.equal((await desk("GET", "/api/v2/synced", A)).json.code, "console_only", "the app's token cannot read what devices synced");
  assert.equal((await request(s.port, "GET", P.SYNC_ROUTES.state, { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.1.1.1", cookie: "", ...S })).json.code, "wrong_machine", "the token from another tailnet machine");

  // ---- meta and chunks
  const rec = P.SYNC_ROUTES.records + "claude/" + SID;
  assert.equal((await sync$("PUT", rec + "/meta", { "content-type": "text/plain", "x-byx": "1" }, "{}")).status, 403, "JSON only");
  assert.equal((await sync$("PUT", rec + "/meta", { "content-type": "application/json" }, "{}")).status, 403, "X-Byx: 1 needed");
  const meta = await sync$("PUT", rec + "/meta", J, JSON.stringify({ metaRev: 1, recordSchema: 1, name: "Fix the parser", cwd: "C:\\src\\parser", model: "claude-test", turns: 1, lastActiveAt: Date.now() }));
  assert.equal(meta.status, 200, meta.body);
  const a = chunk(0, 0, [userLine("u1", "why does the parser drop the last token?"), botLine("a1", "m1", "Because the loop stops one short. Fixed.")]);
  const put = (c, part = "main") => sync$("POST", rec + "/parts/" + part, J, JSON.stringify(c));
  const r1 = await put(a); assert.equal(r1.status, 200, r1.body); assert.equal(r1.json.committed, a.to);
  assert.equal((await put(a)).json.duplicate, true, "a retry is a 200 that writes nothing");
  const gap = await put(chunk(0, a.to + 9, [userLine("u2", "x")])); assert.equal(gap.status, 409); assert.equal(gap.json.code, "offset"); assert.equal(gap.json.committed, a.to);
  const other = await put(chunk(0, 0, ["not json"], a.to)); assert.equal(other.status, 409, "a committed range with other bytes is refused"); assert.equal(other.json.code, "offset"); assert.equal(other.json.committed, a.to);
  const secret = "ghp_" + "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7aB3dE6gH9";
  const b = chunk(0, a.to, [userLine("u2", "here is my token " + secret)]); const r2 = await put(b); assert.equal(r2.status, 200, r2.body); assert.equal(r2.json.redacted, 1);
  const stored = fs.readFileSync(path.join(s.data, "sync", deviceId, "claude-" + SID, "main.jsonl"), "utf8"); assert.ok(!stored.includes(secret), "never stored"); assert.match(stored, /\[redacted: github\]/);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(s.data, "sync")).mode & 0o077, 0, "owner-only");
  assert.deepEqual((await sync$("GET", P.SYNC_ROUTES.state)).json.records[0].parts, [{ part: "main", gen: 0, committed: b.to }]);

  // ---- a picture, once
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 3)]), h = sha256(png);
  assert.equal((await sync$("GET", P.SYNC_ROUTES.images + h)).json.have, false);
  const img = await sync$("PUT", P.SYNC_ROUTES.images + h, { "content-type": "image/png", "x-byx": "1" }, png); assert.equal(img.status, 200, img.body); assert.equal(img.json.stored, true);
  assert.equal((await sync$("PUT", P.SYNC_ROUTES.images + h, { "content-type": "image/png", "x-byx": "1" }, png)).json.duplicate, true);
  assert.equal((await sync$("PUT", P.SYNC_ROUTES.images + h, { "content-type": "image/svg+xml", "x-byx": "1" }, png)).status, 403, "only picture types pass the write check");

  // ---- the quota: over the device's space, Sync pauses with the reason
  const big = await put(chunk(0, b.to, [JSON.stringify({ type: "user", uuid: "u3", message: { content: "z".repeat(60000) } })])); assert.equal(big.status, 507); assert.equal(big.json.code, "quota"); assert.match(big.json.error, /paused/);

  // ---- the console: Synced from devices, the record read-only, and its routes closed to devices
  const list = await s.req("GET", "/api/v2/synced"); assert.equal(list.status, 200, list.body);
  assert.deepEqual(list.json.devices.map((d) => [d.id, d.name, d.paired, d.records]), [[deviceId, "Laptop", true, 1]]);
  assert.equal(list.json.records[0].name, "Fix the parser"); assert.equal(list.json.records[0].cwd, "C:\\src\\parser");
  const one = await s.req("GET", "/api/v2/synced/record?device=" + deviceId + "&cli=claude&sid=" + SID); assert.equal(one.status, 200, one.body);
  assert.deepEqual(one.json.chat.messages.map((m) => [m.role, m.content[0].text]), [["user", "why does the parser drop the last token?"], ["assistant", "Because the loop stops one short. Fixed."], ["user", "here is my token [redacted: github]"]]);
  assert.equal(one.json.chat.deviceName, "Laptop"); assert.equal(one.json.chat.paired, true);
  const pic = await s.req("GET", "/api/v2/synced/image?device=" + deviceId + "&sha=" + h); assert.equal(pic.status, 200);
  assert.equal(pic.headers["content-type"], "image/png"); assert.equal(pic.headers["x-content-type-options"], "nosniff"); assert.match(pic.headers["content-security-policy"], /^sandbox;/);
  for (const q of ["device=" + deviceId + "&sha=" + "0".repeat(64), "device=" + deviceId + "&sha=../../x", "device=nope&sha=" + h]) assert.equal((await s.req("GET", "/api/v2/synced/image?" + q)).status, 404, q);
  assert.equal((await desk("GET", "/api/v2/synced/image?device=" + deviceId + "&sha=" + h, S)).json.code, "console_only", "a device never reads the pictures back");
  assert.equal((await s.req("GET", "/api/v2/synced/record?device=" + deviceId + "&cli=claude&sid=../../x")).status, 400);
  assert.equal((await s.req("POST", "/api/v2/synced/continue", J, "null")).status, 400, "a body that is not an object is a 400, not a 500");

  // ---- a delete on the Server: the record goes, the Desktop is told 410 on its next append; Sync again lifts it at the next generation
  const del = await s.req("POST", "/api/v2/synced/delete", J, JSON.stringify({ deviceId, cli: "claude", sid: SID })); assert.equal(del.status, 200, del.body); assert.equal(del.json.deleted, true);
  const gone = await put(chunk(0, b.to, [userLine("u4", "more")])); assert.equal(gone.status, 410); assert.equal(gone.json.code, "tombstoned");
  assert.deepEqual((await sync$("GET", P.SYNC_ROUTES.state)).json.tombstoned, [{ cli: "claude", sid: SID, gen: 0 }]);
  assert.equal((await sync$("DELETE", rec + "?tombstone=clear")).status, 403, "X-Byx: 1 needed");
  const clear = await sync$("DELETE", rec + "?tombstone=clear", { "x-byx": "1" }); assert.equal(clear.status, 200, clear.body); assert.equal(clear.json.gen, 1);
  assert.equal((await put(chunk(1, 0, [userLine("u5", "back again")]))).status, 200);
  const own = await sync$("DELETE", rec, { "x-byx": "1" }); assert.equal(own.json.deleted, true, "the Desktop's own Delete synced copy");

  // ---- Revoke: the very next Sync request is refused; the records stay until the person deletes them
  const SID2 = "0b0e6c2a-1111-4222-8333-444455556667";
  assert.equal((await sync$("POST", P.SYNC_ROUTES.records + "codex/" + SID2 + "/parts/main", J, JSON.stringify(chunk(0, 0, [JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] } })])))).status, 200);
  assert.equal((await s.req("POST", "/api/v2/security/devices/revoke", J, JSON.stringify({ id: deviceId }))).status, 200);
  const after = await sync$("GET", P.SYNC_ROUTES.state); assert.equal(after.status, 401); assert.equal(after.json.code, "device_removed");
  const kept = (await s.req("GET", "/api/v2/synced")).json; assert.deepEqual(kept.devices.map((d) => [d.name, d.paired, d.records]), [["Laptop", false, 1]], "kept, marked as no longer paired");
  const dd = await s.req("POST", "/api/v2/synced/delete-device", J, JSON.stringify({ deviceId })); assert.equal(dd.status, 200, dd.body); assert.equal(dd.json.records, 1);
  assert.ok(!fs.existsSync(path.join(s.data, "sync", deviceId)), "a revoked device's folder goes whole");
  assert.deepEqual((await s.req("GET", "/api/v2/synced")).json.devices, []);

  // ---- the audit log: a start, the stop, the catch, the deletes; no secret, never one line per chunk
  const audit = (await s.req("GET", "/api/v2/security")).json.audit.map((e) => e.what);
  for (const re of [/Sync started from 'Laptop'/, /Sync paused for 'Laptop': its Sync space on this Server is full/, /Secrets redacted on arrival from 'Laptop' \(1\)/, /A synced record from 'Laptop' was deleted; it will not come back/, /deleted by the device/, /Every synced record from 'Laptop' was deleted \(1\)/]) assert.ok(audit.some((w) => re.test(w)), re + " in " + JSON.stringify(audit));
  assert.equal(audit.filter((w) => /^Sync started/.test(w)).length, 1);
  assert.ok(!audit.some((w) => w.includes(secret)));
});

// ---- in process: the HTTP edges of the Sync API with a fake request (no server)
function call(api, d, { method = "GET", url = "/api/v2/sync/state", headers = {}, body } = {}) {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.isBuffer(body) ? body : Buffer.from(body)]), { method, url, headers: { "byx-sync": "1", ...headers } });
  const res = { statusCode: 200, headers: {}, body: "", setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body += b || ""; this.done(); } };
  const done = new Promise((ok) => { res.done = ok; });
  return api.handle(req, res, new URL(url, "http://x"), d).then(() => done).then(() => ({ status: res.statusCode, json: JSON.parse(res.body), headers: res.headers }));
}
test("the Sync API's edges: no device, Sync switched off, another version, an encoded body, the rate cap, the body caps, wrong methods", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-syncapi-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createSyncStore({ dir: path.join(dir, "sync"), diskFree: () => null });
  let on = true, clock = 1000;
  const api = createSyncApi({ store, readBody, sendJson, writeOk: (req, re) => req.headers["x-byx"] === "1" && re.test(String(req.headers["content-type"] || "")), enabled: () => on, now: () => clock });
  const D = "devAAAAAAAA";
  assert.equal((await call(api, null)).status, 401);
  on = false; const off = await call(api, D); assert.equal(off.status, 403); assert.equal(off.json.code, "sync_disabled"); on = true;
  const v = await call(api, D, { headers: { "byx-sync": "2" } }); assert.equal(v.status, 426); assert.deepEqual(v.json.versions, [1]);
  assert.equal((await call(api, D, { method: "POST", url: "/api/v2/sync/records/claude/" + SID + "/parts/main", headers: { "content-encoding": "gzip", "x-byx": "1", "content-type": "application/json" }, body: "x" })).status, 415);
  assert.equal((await call(api, D, { method: "POST" })).status, 405);
  assert.equal((await call(api, D, { method: "GET", url: "/api/v2/sync/records/claude/" + SID + "/parts/main" })).status, 405);
  assert.equal((await call(api, D, { url: "/api/v2/sync/elsewhere" })).status, 404);
  const tooBig = await call(api, D, { method: "POST", url: "/api/v2/sync/records/claude/" + SID + "/parts/main", headers: { "x-byx": "1", "content-type": "application/json", "content-length": String(3 * 1048576) }, body: "{}" });
  assert.equal(tooBig.status, 413); assert.equal(tooBig.json.code, "body_too_large");
  const badJson = await call(api, D, { method: "PUT", url: "/api/v2/sync/records/claude/" + SID + "/meta", headers: { "x-byx": "1", "content-type": "application/json" }, body: "{nope" }); assert.equal(badJson.status, 400);
  // the rate cap: a burst, then 429 with Retry-After until the bucket refills
  clock += 60000; let n = 0, last = null;
  for (let i = 0; i < RATE_BURST + 5; i++) { last = await call(api, D); if (last.status === 200) n++; }
  assert.equal(n, RATE_BURST); assert.equal(last.status, 429); assert.equal(last.json.code, "rate_limited"); assert.equal(last.headers["retry-after"], "1");
  clock += 1000; assert.equal((await call(api, D)).status, 200, "it refills");
  assert.equal((await call(api, "devBBBBBBBB")).status, 200, "one device's burst does not slow another");
});

test("the console's Accept synced records switch: on by default, switched off and on (audited); with BYX_SYNC set it only shows what the env says", { timeout: 120000 }, async (t) => {
  const s = await startServer(t, { prefix: "byx-syncacc-", env: ANY_DISK });
  assert.deepEqual((await s.req("GET", "/api/v2/synced")).json.accept, { on: true, env: false });
  const off = await s.req("POST", "/api/v2/synced/accept", J, JSON.stringify({ on: false })); assert.equal(off.status, 200, off.body); assert.deepEqual(off.json.accept, { on: false, env: false });
  assert.equal((await s.req("POST", "/api/v2/synced/accept", J, JSON.stringify({ on: "no" }))).status, 400);
  assert.equal((await request(s.port, "POST", "/api/v2/synced/accept", { ...DESK, ...J }, JSON.stringify({ on: true }))).status, 401, "not without the console's unlock");
  assert.equal((await s.req("POST", "/api/v2/synced/accept", J, JSON.stringify({ on: true }))).json.accept.on, true);
  const audit = (await s.req("GET", "/api/v2/security")).json.audit.map((e) => e.what);
  assert.ok(audit.some((w) => /Accept synced records switched off/.test(w)) && audit.some((w) => /Accept synced records switched on/.test(w)), JSON.stringify(audit));
  const e = await startServer(t, { prefix: "byx-syncacc2-", env: { BYX_SYNC: "off", ...ANY_DISK } });
  assert.deepEqual((await e.req("GET", "/api/v2/synced")).json.accept, { on: false, env: true });
  const no = await e.req("POST", "/api/v2/synced/accept", J, JSON.stringify({ on: true })); assert.equal(no.status, 409); assert.equal(no.json.code, "env");
});

test("a storage error while handling (ENOSPC on append) is logged and answered 503 storage, never a hanging request", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-syncerr-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const real = createSyncStore({ dir: path.join(dir, "sync"), diskFree: () => null }), logs = [];
  const store = { ...real, append() { throw Object.assign(new Error("no space left on device, write"), { code: "ENOSPC" }); } };
  const api = createSyncApi({ store, readBody, sendJson, writeOk: () => true, log: (s) => logs.push(s) });
  const r = await call(api, "devAAAAAAAA", { method: "POST", url: "/api/v2/sync/records/claude/" + SID + "/parts/main", headers: { "x-byx": "1", "content-type": "application/json" }, body: JSON.stringify(chunk(0, 0, ["{}"])) });
  assert.equal(r.status, 503); assert.equal(r.json.code, "storage");
  assert.ok(logs.some((s) => /ENOSPC/.test(s)), JSON.stringify(logs));
  assert.equal((await call(api, "devAAAAAAAA")).status, 200, "the next request is answered as usual");
});

test("the console's synced view shows a synced picture by its hash (the Claude reader keeps it), only as the type it was stored as, never anything else", async (t) => {
  const { createSynced } = require("../v2/synced");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-syncimg-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createSyncStore({ dir: path.join(dir, "sync"), diskFree: () => null }), D = "devAAAAAAAA", INFO = { name: "Laptop" };
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]), h = sha256(png);
  assert.equal(store.putImage(D, h, "image/png", png, INFO).ok, true);
  const img = (src) => JSON.stringify({ type: "user", uuid: "u" + Math.random(), timestamp: "2026-11-27T10:00:00Z", message: { role: "user", content: [{ type: "image", source: src }, { type: "text", text: "look" }] } });
  const lines = [img({ type: "byx-image", sha256: h, media_type: "image/png", bytes: png.length }), img({ type: "omitted", media_type: "image/png", bytes: 9 }), img({ type: "byx-image", sha256: "../../etc", media_type: "image/png" }), img({ type: "byx-image", sha256: "b".repeat(64), media_type: "image/png" })];
  assert.equal(store.append(D, "claude", SID, "main", chunk(0, 0, lines), INFO).ok, true);
  const v = createSynced({ store }), handle = routesOf(v.routes, { send: sendJson, read: async () => ({}) });
  const r = v.readChat(D, "claude", SID); assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.chat.messages.map((m) => m.content), [[{ type: "image", sha256: h }, { type: "text", text: "look" }], [{ type: "text", text: "[image not synced]" }, { type: "text", text: "look" }], [{ type: "text", text: "[image not synced]" }, { type: "text", text: "look" }], [{ type: "text", text: "[image not synced]" }, { type: "text", text: "look" }]], "a hash that is not one, or a picture not stored here, is a note, never a link");
  const get = async (q) => { const res = { statusCode: 200, headers: {}, body: Buffer.alloc(0), setHeader(k, val) { this.headers[k.toLowerCase()] = val; }, end(b) { if (b) this.body = Buffer.isBuffer(b) ? b : Buffer.from(b); } }; await handle({ method: "GET", headers: {} }, res, new URL("/api/v2/synced/image?" + q, "http://x")); return res; };
  const ok = await get("device=" + D + "&sha=" + h); assert.equal(ok.statusCode, 200); assert.ok(ok.body.equals(png)); assert.equal(ok.headers["content-type"], "image/png"); assert.equal(ok.headers["x-content-type-options"], "nosniff"); assert.match(ok.headers["content-security-policy"], /^sandbox; default-src 'none'/); assert.equal(ok.headers["cache-control"], "no-store", "a deleted picture does not stay in the browser");
  const { messagesOf } = require("../v2/synced");
  assert.deepEqual(messagesOf([{ type: "message", role: "user", blocks: [{ type: "text", text: "see [image: sha256:" + h + "] here" }] }])[0].content, [{ type: "text", text: "see [image] here" }], "a Codex or Copilot picture note shows as [image], not a hash");
  const { syncedHandoffText } = require("../v2/earlier-handoff");
  assert.match(syncedHandoffText(r.chat), /You asked: \[image\] look/, "the hand-off note names the picture");
  // a file in the store that is not what its name says (only a hand-made one could be) is refused, not served under the stored type
  const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"), hs = sha256(svg);
  fs.writeFileSync(path.join(dir, "sync", D, "images", hs + ".png"), svg);
  const bad = await get("device=" + D + "&sha=" + hs); assert.equal(bad.statusCode, 415); assert.notEqual(bad.headers["content-type"], "image/svg+xml");
  assert.equal((await get("device=" + D + "&sha=" + "a".repeat(64))).statusCode, 404);
});
