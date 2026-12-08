"use strict";
// Sync, Byx Desktop's side end to end (spec 8, M6): the real server.js twice, as a Server (the Tailscale identity from the whois stub, as test/sync-http.test.js) and as
// Byx Desktop's engine (the desktop profile, test/helpers/server.js startDesktop), with the shell played here: its own socket to the engine, answering each
// desktop_sync_token_need with a Sync token it signs for with the device key (the engine never sees the key). The engine's requests to the Server's
// https://byx.example.ts.net address go to the test Server (helpers/sync-route.js, --require'd), which also logs every byte that left the engine.
// Covers: first sync (only the chats used since Sync went on), a secret redacted on the Desktop before sending (the Server never received it), pictures by
// SHA-256 sent once, the 30-day backfill, resume after a restart (from the cursor, not from 0; the choice kept owner-only), "Also delete the copy on my Servers"
// (a tombstone), the quota pause with the Server's reason, and the pause after a revoke.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { WebSocket } = require("ws");
const { hotp } = require("../server/stepup");
const P = require("../src/protocol.ts");
const { sha256 } = require("../server/sync-redact");
const { startServer, startDesktop, request, SECRET, sleep } = require("./helpers/server");
// A started Server never pauses Sync for how full the test machine's real disk is (a store made here gets diskFree: () => null instead).
const ANY_DISK = { BYX_SYNC_DISK_FLOOR_MB: "0", BYX_SYNC_DISK_FLOOR_PCT: "0" };
const { newDevice } = require("./helpers/device-client");
const { PNG_BIG } = require("./helpers/png");

const R = P.DEVICE_ROUTES, ORIGIN = "https://byx.example.ts.net", APP = "tauri://localhost";
const DESK = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.3.3.3" };      // the Desktop's tailnet machine (helpers/whois-stub.js)
const J = { "content-type": "application/json", "x-byx": "1" };
const SID_A = "0b0e6c2a-aaaa-4222-8333-444455556661", SID_B = "0b0e6c2a-bbbb-4222-8333-444455556662", SID_C = "0b0e6c2a-cccc-4222-8333-444455556663";
const SECRET_TOKEN = "ghp_" + "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7aB3dE6gH9";
const PICTURE = Buffer.from(PNG_BIG, "base64"), PICTURE_SHA = sha256(PICTURE);
const DAY = 86400000;

async function freshCode(s) { const step = (s.lastStep || 0) + 1; while (step > Math.floor(Date.now() / 30000) + 1) await sleep(500); s.lastStep = step; return hotp(SECRET, step); }
const until = async (what, fn, ms = 20000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail("timed out waiting for " + what); await sleep(100); } };

const line = (o) => JSON.stringify(o) + "\n";
const userLine = (uuid, sid, content) => line({ type: "user", uuid, sessionId: sid, timestamp: "2026-11-27T10:00:00Z", message: { role: "user", content } });
const botLine = (uuid, sid, text) => line({ type: "assistant", uuid, sessionId: sid, timestamp: "2026-11-27T10:00:05Z", message: { id: "m-" + uuid, role: "assistant", model: "claude-test", content: [{ type: "thinking", thinking: "hm", signature: "OPAQUE-SIGNATURE-" + "x".repeat(40) }, { type: "text", text }] } });
const withPicture = (text) => [{ type: "text", text }, { type: "image", source: { type: "base64", media_type: "image/png", data: PNG_BIG } }];

// The Desktop's home: three Local sessions (terminals.json) with Claude Code transcripts where the engine looks for them
function desktopHome(home) {
  const data = path.join(home, "app-data"), cwd = path.join(home, "work", "app"), t = (id, sid, extra) => ({ id, name: "Chat " + id, cwd, sid, account: "", source: "ui", createdAt: Date.now() - 40 * DAY, turns: 1, ...extra });
  fs.mkdirSync(path.join(data, "terminals"), { recursive: true }); fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(path.join(data, "terminals", "terminals.json"), JSON.stringify({ v: 1, terminals: [t("t1", SID_A, {}), t("t2", SID_B, { lastActiveAt: Date.now() - 40 * DAY }), t("t3", SID_C, { lastActiveAt: Date.now() - 10 * DAY })] }));
  const dir = path.join(home, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-")); fs.mkdirSync(dir, { recursive: true });
  const file = (sid) => path.join(dir, sid + ".jsonl");
  fs.writeFileSync(file(SID_A), userLine("a1", SID_A, withPicture("here is my token " + SECRET_TOKEN + " and a screenshot")) + botLine("a2", SID_A, "Thanks. Do not paste tokens."));
  fs.writeFileSync(file(SID_B), userLine("b1", SID_B, "an old chat from 40 days ago") + botLine("b2", SID_B, "old"));
  fs.writeFileSync(file(SID_C), userLine("c1", SID_C, withPicture("ten days ago, the same picture")) + botLine("c2", SID_C, "seen"));
  const ago = (f, d) => { const at = new Date(Date.now() - d * DAY); fs.utimesSync(f, at, at); };
  ago(file(SID_A), 2); ago(file(SID_B), 40); ago(file(SID_C), 10);
  return { file };
}

// Byx Desktop's shell as far as Sync needs it: its own socket to the engine (no browser headers), the Sync tokens signed for with the device key it holds.
async function shellFor(t, d, s, dev, deviceId) {
  const H = { host: "127.0.0.1:" + d.port, origin: APP };
  const tk = await request(d.port, "POST", "/api/local/ws-ticket", { ...H, "x-byx-launch": d.secret }); assert.equal(tk.status, 200, tk.body);
  const ws = new WebSocket("ws://127.0.0.1:" + d.port + "/ws?ticket=" + encodeURIComponent(tk.json.ticket), { headers: H });
  const sh = { ws, csrf: "", asked: [] };
  t.after(() => { try { ws.terminate(); } catch {} });
  ws.on("message", async (raw) => {
    const m = JSON.parse(String(raw));
    if (m.type === "csrf") sh.csrf = m.token;
    if (m.type !== "desktop_sync_token_need") return;
    sh.asked.push(m.origin);
    const answer = (o) => ws.send(JSON.stringify({ type: "desktop_sync_token", rid: m.rid, origin: m.origin, ...o }));
    if (m.origin !== ORIGIN) return answer({ code: "not_linked", error: "That Server is not linked." });
    const c = await request(s.port, "POST", R.challenge, { ...DESK, ...J }, JSON.stringify({ deviceId }));
    if (c.status !== 200) return answer({ code: c.json && c.json.code, error: c.json && c.json.error });
    const r = await request(s.port, "POST", R.token, { ...DESK, ...J }, JSON.stringify({ deviceId, challenge: c.json.challenge, signature: dev.sign("token", deviceId, c.json.challenge), scope: "sync" }));
    if (r.status !== 200) return answer({ code: r.json && r.json.code, error: r.json && r.json.error });
    answer({ token: r.json.token, expiresAt: r.json.expiresAt });
  });
  await new Promise((ok, no) => { ws.on("open", ok); ws.on("error", no); });
  await until("the engine's csrf token", () => sh.csrf);
  sh.post = (body) => request(d.port, "POST", "/api/v2/sync-out", { ...H, "x-byx-launch": d.secret, ...J, "x-csrf-token": sh.csrf }, JSON.stringify(body));
  sh.status = async () => { const r = await request(d.port, "GET", "/api/v2/sync-out", { ...H, "x-byx-launch": d.secret }); assert.equal(r.status, 200, r.body); return r.json.servers.find((x) => x.origin === ORIGIN) || null; };
  return sh;
}

test("Byx Desktop syncs its Local sessions to a Linked Server: cleaned first, pictures once, backfill, resume after a restart, delete, quota and revoke pauses", { timeout: 180000 }, async (t) => {
  const s = await startServer(t, { prefix: "byx-dsync-s-", env: { BYX_SYNC_DEVICE_MB: "0.4", ...ANY_DISK } });
  // pair the Desktop's key with the Server (as the shell does: pair/start, approval with a fresh code on the Server's console)
  const dev = newDevice();
  const st = await request(s.port, "POST", R.pairStart, { ...DESK, ...J }, JSON.stringify({ name: "Laptop", os: "linux", publicKey: dev.publicKey })); assert.equal(st.status, 200, st.body);
  assert.equal((await s.req("POST", "/api/v2/security/devices/approve", J, JSON.stringify({ id: st.json.requestId, code: await freshCode(s) }))).status, 200);
  const deviceId = (await request(s.port, "GET", R.pairStatus + "?id=" + st.json.requestId, DESK)).json.deviceId;
  const stored = (sid) => { try { return fs.readFileSync(path.join(s.data, "sync", deviceId, "claude-" + sid, "main.jsonl"), "utf8"); } catch { return ""; } };
  const serverState = async () => { const c = await request(s.port, "POST", R.challenge, { ...DESK, ...J }, JSON.stringify({ deviceId })); const tk = await request(s.port, "POST", R.token, { ...DESK, ...J }, JSON.stringify({ deviceId, challenge: c.json.challenge, signature: dev.sign("token", deviceId, c.json.challenge), scope: "sync" })); return (await request(s.port, "GET", P.SYNC_ROUTES.state, { ...DESK, authorization: "Bearer " + tk.json.token, "byx-sync": "1" })).json; };

  let files = null;
  const log = path.join(s.home, "sent.jsonl");
  const desk = (home) => startDesktop(t, { prefix: "byx-dsync-d-", home, setup: home ? undefined : (h) => { files = desktopHome(h); }, nodeArgs: ["--require", path.join(__dirname, "helpers", "sync-route.js")],
    env: { BYX_UI_ORIGIN: APP, BYX_TEST_SYNC_ROUTE: JSON.stringify({ origin: ORIGIN, port: s.port, headers: DESK, log }) } });
  const sent = () => { try { return fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

  let d = await desk(null);
  let sh = await shellFor(t, d, s, dev, deviceId);
  assert.equal((await sh.status()), null, "off until switched on");
  assert.equal((await sh.post({ op: "set", origin: "https://evil.example", on: true })).status, 400, "only a tailnet Server address");

  // ---- first sync: switched on (no backfill); only the chat used since then goes
  const on = await sh.post({ op: "set", origin: ORIGIN, on: true, images: true, backfill: false }); assert.equal(on.status, 200, on.body);
  await sleep(50);      // a file's mtime comes from the kernel's coarse clock, a few ms behind Date.now(): a write this soon could be stamped before Sync went on
  fs.appendFileSync(files.file(SID_A), userLine("a3", SID_A, "one more question after Sync went on"));      // the chat is used now
  const used = new Date(Date.now() + 3000); fs.utimesSync(files.file(SID_A), used, used);      // (a file's time comes from the OS's coarse clock, some ms behind Date.now(): left as written, it can look older than "since" and never go)
  await sh.post({ op: "resume", origin: ORIGIN });
  await until("chat A on the Server", () => stored(SID_A).includes("one more question"));
  await until("synced", async () => (await sh.status()).state === "synced");
  assert.ok(sh.asked.length >= 1 && sh.asked.every((o) => o === ORIGIN), "the engine asked the shell for its Sync token");
  assert.equal(stored(SID_B), "", "40 days old: not sent"); assert.equal(stored(SID_C), "", "10 days old: not sent without the backfill");
  const a = stored(SID_A);
  assert.ok(!a.includes(SECRET_TOKEN)); assert.match(a, /\[redacted: github\]/); assert.ok(!a.includes("OPAQUE-SIGNATURE"), "opaque signatures dropped");
  assert.match(a, new RegExp('"type":"byx-image","sha256":"' + PICTURE_SHA + '"'));
  // the Server never received the secret: not in any byte that left the engine, and the Server's re-check found nothing to redact
  assert.ok(sent().length > 0 && sent().every((r) => !String(r.body || "").includes(SECRET_TOKEN) && !JSON.stringify(r.headers).includes(SECRET_TOKEN)), "nothing sent carried the secret");
  assert.ok(sent().every((r) => !("x-byx-launch" in r.headers) && /^Bearer byxs1\./.test(r.headers.authorization) && r.headers["byx-sync"] === "1"), "a Sync token, never the launch secret");
  const audit = async () => (await s.req("GET", "/api/v2/security")).json.audit.map((e) => e.what);
  assert.ok(!(await audit()).some((w) => /Secrets redacted on arrival/.test(w)), "the Desktop cleaned it before sending");
  assert.ok(fs.existsSync(path.join(s.data, "sync", deviceId, "images", PICTURE_SHA + ".png")), "the picture is there, by its hash");
  const meta = (await s.req("GET", "/api/v2/synced")).json.records.find((r) => r.sid === SID_A); assert.equal(meta.name, "Chat t1"); assert.equal(meta.cli, "claude");
  // the choice and the cursor: owner-only files of the engine's, not the window's storage
  const outDir = path.join(d.data, "sync-out");
  const settings = JSON.parse(fs.readFileSync(path.join(outDir, "settings.json"), "utf8")).servers[ORIGIN];
  assert.equal(settings.on, true); assert.equal(settings.images, true); assert.equal(settings.backfill, false);
  if (process.platform !== "win32") for (const f of fs.readdirSync(outDir)) assert.equal(fs.statSync(path.join(outDir, f)).mode & 0o077, 0, f + " is owner-only");

  // ---- the 30-day backfill (switched off and on again with it): chat C (10 days) goes, chat B (40 days) does not; the same picture is not sent again
  await sh.post({ op: "set", origin: ORIGIN, on: false });
  assert.equal((await sh.status()).state, "off");
  await sh.post({ op: "set", origin: ORIGIN, on: true, backfill: true });
  await until("chat C on the Server", () => stored(SID_C).includes("ten days ago"));
  await until("synced", async () => (await sh.status()).state === "synced");
  assert.equal(stored(SID_B), "", "older than 30 days: never");
  const pics = sent().filter((r) => r.path === P.SYNC_ROUTES.images + PICTURE_SHA);
  assert.deepEqual(pics.map((r) => r.method), ["GET", "PUT"], "asked whether the Server has it, sent once; a second record with the same picture sends only its hash");

  // ---- resume after a restart: the engine stops (Quit), the chat goes on, the next engine carries on from its cursor
  const before = sent().length, lenA = stored(SID_A).length;
  d.proc.stdin.end(); await d.exited;
  fs.appendFileSync(files.file(SID_A), botLine("a4", SID_A, "answered while the app was closed"));
  d = await desk(d.home);
  sh = await shellFor(t, d, s, dev, deviceId);
  await until("the new line on the Server", () => stored(SID_A).includes("answered while the app was closed"));
  assert.equal((await sh.status()).on, true, "the choice survived the restart");
  const after = sent().slice(before).filter((r) => r.path.includes("/" + SID_A + "/parts/"));
  assert.ok(after.length >= 1 && after.every((r) => JSON.parse(r.body).from > 0), "from the cursor, not from 0");
  assert.equal(stored(SID_A).slice(0, lenA), a.slice(0, lenA)); assert.equal((stored(SID_A).match(/one more question/g) || []).length, 1, "nothing twice");

  // ---- delete: "Also delete the copy on my Servers" sends a tombstone; the record does not come back
  const del = await sh.post({ op: "forget", id: "t3" }); assert.equal(del.status, 200, del.body); assert.equal(del.json.deleting, 1, "one Server has a copy");
  await until("the tombstone", async () => (await serverState()).tombstoned.some((x) => x.sid === SID_C));
  assert.equal(stored(SID_C), "");
  fs.appendFileSync(files.file(SID_C), userLine("c3", SID_C, "used again after the delete"));
  await sh.post({ op: "resume", origin: ORIGIN }); await until("synced", async () => (await sh.status()).state === "synced");
  assert.equal(stored(SID_C), "", "a deleted record is never sent again");

  // ---- the quota: over the device's space, Sync pauses with the Server's reason, and does not carry on by itself
  const big = "z".repeat(60000);
  fs.appendFileSync(files.file(SID_A), Array.from({ length: 8 }, (_, i) => userLine("q" + i, SID_A, big + i)).join(""));
  await sh.post({ op: "resume", origin: ORIGIN });
  const paused = await until("the quota pause", async () => { const x = await sh.status(); return x.state === "paused" && x; });
  assert.match(paused.reason, /byx: this device's Sync space on this Server is full/); assert.match(paused.reason, /paused/);
  const n = sent().length; fs.appendFileSync(files.file(SID_A), userLine("q9", SID_A, "more")); await sleep(500);
  assert.equal(sent().length, n, "paused: nothing more is sent until Resume");

  // ---- revoke: the Server removes the device; Sync pauses with that, the copies stay on the Server
  assert.equal((await s.req("POST", "/api/v2/security/devices/revoke", J, JSON.stringify({ id: deviceId }))).status, 200);
  await sh.post({ op: "resume", origin: ORIGIN });
  const gone = await until("the revoke pause", async () => { const x = await sh.status(); return x.state === "paused" && /removed this device/.test(x.reason) && x; });
  assert.match(gone.reason, /^byx removed this device: Sync stopped/);
  assert.ok(stored(SID_A).includes("answered while the app was closed"), "the copies stay on the Server");
  assert.ok(!sent().some((r) => String(r.body || "").includes(SECRET_TOKEN)));
});

// ---- in process: the engine's side against the real Sync store and API (sync-store.js), with a fake fetch: the edges a whole Desktop does not reach easily
const os = require("os");
const { Readable } = require("stream");
const { createSyncStore, createSyncApi } = require("../server/sync-store");
const { readBody, sendJson } = require("../server/http-kit");
const { createSyncOut, createShellTokens } = require("../server/sync-desktop");

function rig(t, { sources, offline = () => false, answer, tokens, now } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-syncout-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createSyncStore({ dir: path.join(dir, "server"), diskFree: () => null });
  const api = createSyncApi({ store, readBody, sendJson, writeOk: (req, re) => req.headers["x-byx"] === "1" && re.test(String(req.headers["content-type"] || "")) });
  const calls = [], timers = [];
  const fetch = async (url, init) => {
    if (offline()) throw new TypeError("fetch failed");
    const u = new URL(url); calls.push(init.method + " " + u.pathname);
    const body = init.body === undefined ? [] : [Buffer.isBuffer(init.body) ? init.body : Buffer.from(init.body)];
    const req = Object.assign(Readable.from(body), { method: init.method, url: u.pathname + u.search, headers: Object.fromEntries(Object.entries(init.headers).map(([k, v]) => [k.toLowerCase(), v])) });
    const res = { statusCode: 200, headers: {}, body: "", setHeader(k, v) { this.headers[k.toLowerCase()] = String(v); }, end(b) { this.body += b || ""; this.done(); } };
    const done = new Promise((ok) => { res.done = ok; });
    await api.handle(req, res, u, "devAAAAAAAA"); await done;
    const swap = answer && answer(init.method, u.pathname, init.body, res);      // a test's own answer in place of the Server's (the request still reached the store)
    if (swap) return new Response(JSON.stringify(swap.json), { status: swap.status, headers: { "content-type": "application/json" } });
    return new Response(res.body, { status: res.statusCode, headers: res.headers });
  };
  const make = () => createSyncOut({ dir: path.join(dir, "desk"), sources, tokens: tokens || { tokenFor: async () => "byxs1.test-token-0123456789", forget() {} }, fetch, ...(now ? { now } : {}),
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {}, watch: () => ({ close() {} }) });
  return { dir, store, calls, timers, make };
}
const settle = async (out, o = ORIGIN) => until("a finished pass", () => { const x = out.status().find((s) => s.origin === o); return x && x.state !== "pending" && x; });

test("the engine's Sync edges: a half-written line waits; a rewritten file is the next generation; a lost cursor resends nothing twice; no network tries again later, with no timer at idle", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-syncsrc-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, SID_A + ".jsonl");
  fs.writeFileSync(file, userLine("u1", SID_A, "first") + '{"type":"user","uuid":"u2","message":{"content":"half');
  let down = false;
  const r = rig(t, { sources: () => [{ cli: "claude", sid: SID_A, file, name: "Edge", lastActiveAt: Date.now() + 1000 }], offline: () => down });
  const stored = () => { try { return fs.readFileSync(path.join(r.dir, "server", "devAAAAAAAA", "claude-" + SID_A, "main.jsonl"), "utf8"); } catch { return ""; } };      // the newest generation's file
  let out = r.make();
  out.set(ORIGIN, { on: true, images: false });
  assert.equal((await settle(out)).state, "synced");
  assert.match(stored(), /first/); assert.doesNotMatch(stored(), /half/, "a line without its end is not sent");
  fs.appendFileSync(file, ' line"}}\n'); out.kick("turn");
  await until("the whole line", () => stored().includes("half line"));
  assert.equal(r.timers.filter((x) => x.ms !== 3000).length, 0, "no timer at idle");
  // the CLI rewrote its file (shorter, other first bytes): generation 1, from 0
  fs.writeFileSync(file, userLine("n1", SID_A, "rewritten")); out.kick("turn");
  await until("the new generation", () => stored().includes("rewritten"));
  assert.deepEqual(r.store.state("devAAAAAAAA").records[0].parts.map((p) => [p.part, p.gen]), [["main", 1]]);
  // the Desktop lost its cursor (a new install of the folder): what the Server has is a duplicate, nothing is stored twice
  out.stop(); fs.rmSync(path.join(r.dir, "desk"), { recursive: true, force: true });
  out = r.make(); out.set(ORIGIN, { on: true, images: false });
  fs.appendFileSync(file, userLine("n2", SID_A, "after the loss")); out.kick("turn");
  await until("the line after", () => stored().includes("after the loss"));
  assert.equal((stored().match(/rewritten/g) || []).length, 1, "nothing twice");
  // no network: an error with the reason, tried again after 30 s (one timer), then fine again
  down = true; fs.appendFileSync(file, userLine("n3", SID_A, "offline")); out.kick("turn");
  const e = await until("the error", () => { const x = out.status()[0]; return x.state === "error" && x; });
  assert.match(e.reason, /Can't reach byx now: Sync tries again later/);
  const retry = r.timers.filter((x) => x.ms === 30000); assert.equal(retry.length, 1);
  down = false; retry[0].fn();
  await until("synced again", () => stored().includes("offline"));
  out.stop();
});

test("the shell's Sync tokens: asked over the shell's socket, kept in memory, refusals become a pause or a wait", async () => {
  const sent = [];
  let connected = true;
  const tk = createShellTokens({ send: (m) => { if (!connected) return false; sent.push(m); return true; }, timeoutMs: 200 });
  const p = tk.tokenFor(ORIGIN);
  assert.equal(sent[0].type, "desktop_sync_token_need"); assert.equal(sent[0].origin, ORIGIN); assert.equal(sent[0].fresh, false);
  assert.equal(tk.onMessage({ type: "desktop_sync_token", rid: sent[0].rid, origin: "https://other.example.ts.net", token: "byxs1.nope-nope-nope" }), true);
  assert.equal(tk.onMessage({ type: "desktop_sync_token", rid: sent[0].rid, origin: ORIGIN, token: "byxs1.good-token-123", expiresAt: Date.now() + 900000 }), true);
  assert.equal(await p, "byxs1.good-token-123", "only the answer for the origin it asked about");
  assert.equal(await tk.tokenFor(ORIGIN), "byxs1.good-token-123"); assert.equal(sent.length, 1, "from memory");
  const q = tk.tokenFor(ORIGIN, true); tk.onMessage({ type: "desktop_sync_token", rid: sent[1].rid, origin: ORIGIN, code: "device_removed", error: "x" });
  await assert.rejects(q, (e) => e.kind === "pause" && /removed this device/.test(e.message));
  const a = tk.tokenFor(ORIGIN, true); tk.onMessage({ type: "desktop_sync_token", rid: sent[2].rid, origin: ORIGIN, token: "byxd1.an-app-token-1" });
  await assert.rejects(a, (e) => e.kind === "pause", "an app token is not a Sync token");
  await assert.rejects(tk.tokenFor(ORIGIN, true), (e) => e.kind === "error" && e.code === "shell_timeout", "the shell took the request but did not answer in time: an error, so the retry timer runs");
  connected = false; await assert.rejects(tk.tokenFor(ORIGIN, true), (e) => e.kind === "wait" && e.code === "no_shell", "no shell socket");
  assert.equal(tk.onMessage({ type: "v2_notify" }), false);
});

test("the engine's Sync review fixes: a chunk's escaped body stays under the Server's limit; the Server holding more than the file is a new generation; Delete counts a record only tried", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-syncsrc-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, SID_A + ".jsonl");
  const quoted = (i) => JSON.stringify({ type: "user", uuid: "q" + i, sessionId: SID_A, message: { role: "user", content: Array.from({ length: 12 }, () => ({ type: "text", text: ('say "' + i + '" ').repeat(3000) })) } }) + "\n";      // ~400 KiB of quotes (each string under the 64 KiB cut), twice that escaped
  fs.writeFileSync(file, Array.from({ length: 6 }, (_, i) => quoted(i)).join(""));
  const r = rig(t, { sources: () => [{ cli: "claude", sid: SID_A, file, name: "Big", lastActiveAt: Date.now() + 1000 }] });
  const stored = () => { try { return fs.readFileSync(path.join(r.dir, "server", "devAAAAAAAA", "claude-" + SID_A, "main.jsonl"), "utf8"); } catch { return ""; } };
  const out = r.make(); out.set(ORIGIN, { on: true, images: false });
  assert.equal((await settle(out)).state, "synced", "no 413 for a body of escaped quotes");
  assert.equal(stored().split("\n").filter(Boolean).length, 6);
  assert.ok(r.calls.filter((c) => c.startsWith("POST")).length >= 2, "split into chunks by their escaped size");
  // the file is now shorter than what the Server holds, with the same first bytes: the next generation, not a loop
  out.stop();
  const cur = path.join(r.dir, "desk"); fs.rmSync(cur, { recursive: true, force: true });
  fs.writeFileSync(file, quoted(9));
  const out2 = r.make(); out2.set(ORIGIN, { on: true, images: false });
  assert.equal((await settle(out2)).state, "synced");
  assert.deepEqual(r.store.state("devAAAAAAAA").records[0].parts.map((p) => [p.part, p.gen]), [["main", 1]]);
  // a record tried (its answer lost) counts for Delete: the Server is asked to delete it
  assert.equal(out2.forget("claude", SID_A).deleting, 1);
  await until("the tombstone", () => r.calls.some((c) => c.startsWith("DELETE")));
  out2.stop();
});

test("a 409 offset whose committed offset is at or past the chunk's end still sends that chunk's pictures before the cursor moves", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-syncsrc-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, SID_A + ".jsonl");
  fs.writeFileSync(file, userLine("p1", SID_A, withPicture("a screenshot")) + botLine("p2", SID_A, "seen"));
  let swapped = 0;
  // the Server stores the chunk, but its answer is a 409 offset at the chunk's end (what a Server that checks a resent range's hash answers when the bytes differ)
  const answer = (method, p, body) => { if (method !== "POST" || !p.includes("/parts/") || swapped) return null; swapped++; const b = JSON.parse(String(body)); return { status: 409, json: { code: "offset", error: "x", gen: b.gen, committed: b.to } }; };
  const r = rig(t, { sources: () => [{ cli: "claude", sid: SID_A, file, name: "Pics", lastActiveAt: Date.now() + 1000 }], answer });
  const out = r.make(); out.set(ORIGIN, { on: true, images: true });
  assert.equal((await settle(out)).state, "synced");
  assert.equal(swapped, 1, "the 409 was given");
  assert.equal(r.calls.filter((c) => c.startsWith("POST")).length, 1, "the cursor moved to the committed offset: the chunk is not sent again");
  assert.deepEqual(r.calls.filter((c) => c.includes("/images/")), ["GET /api/v2/sync/images/" + PICTURE_SHA, "PUT /api/v2/sync/images/" + PICTURE_SHA], "the chunk's picture went anyway");
  assert.ok(fs.existsSync(path.join(r.dir, "server", "devAAAAAAAA", "images", PICTURE_SHA + ".png")), "the picture is on the Server");
  out.stop();
});

test("a 409 offset partway through a resent chunk (the first answer was lost) sends the pictures of the lines the Server already holds", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-syncsrc-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, SID_A + ".jsonl");
  fs.writeFileSync(file, userLine("o1", SID_A, withPicture("a screenshot")) + botLine("o2", SID_A, "seen"));
  let lost = 0;
  // the first chunk is stored, but its answer never comes back (an error: the cursor stays where it was)
  const answer = (method, p) => { if (method !== "POST" || !p.includes("/parts/") || lost) return null; lost++; return { status: 503, json: { code: "storage", error: "x" } }; };
  const r = rig(t, { sources: () => [{ cli: "claude", sid: SID_A, file, name: "Pics", lastActiveAt: Date.now() + 1000 }], answer });
  const stored = () => { try { return fs.readFileSync(path.join(r.dir, "server", "devAAAAAAAA", "claude-" + SID_A, "main.jsonl"), "utf8"); } catch { return ""; } };
  const out = r.make(); out.set(ORIGIN, { on: true, images: true });
  assert.equal((await settle(out)).state, "error");
  assert.equal(r.calls.filter((c) => c.includes("/images/")).length, 0, "no picture yet");
  fs.appendFileSync(file, userLine("o3", SID_A, "one more"));      // the next chunk now runs past what the Server holds: an overlap
  r.timers.filter((x) => x.ms === 30000).pop().fn();
  await until("the new line", () => stored().includes("one more"));
  assert.equal((await settle(out)).state, "synced");
  assert.ok(fs.existsSync(path.join(r.dir, "server", "devAAAAAAAA", "images", PICTURE_SHA + ".png")), "the held line's picture is on the Server");
  assert.equal((stored().match(/a screenshot/g) || []).length, 1, "nothing twice");
  out.stop();
});

test("a part the Server refuses for good (400, or a 413 other than record_full) stops that record only: the pass goes on to the next and says so", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-syncsrc-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fa = path.join(dir, SID_A + ".jsonl"), fb = path.join(dir, SID_B + ".jsonl"), fc = path.join(dir, SID_C + ".jsonl");
  fs.writeFileSync(fa, userLine("a1", SID_A, "refused one")); fs.writeFileSync(fb, userLine("b1", SID_B, "next one")); fs.writeFileSync(fc, userLine("c1", SID_C, "too large one"));
  const answer = (method, p) => (method === "POST" && p.includes(SID_A) ? { status: 400, json: { ok: false, code: "bad_line", error: "x" } } : method === "POST" && p.includes(SID_C) ? { status: 413, json: { ok: false, code: "line_too_large", error: "x" } } : null);
  const t0 = Date.now() + 1000;
  const r = rig(t, { sources: () => [{ cli: "claude", sid: SID_A, file: fa, name: "A", lastActiveAt: t0 + 2 }, { cli: "claude", sid: SID_C, file: fc, name: "C", lastActiveAt: t0 + 1 }, { cli: "claude", sid: SID_B, file: fb, name: "B", lastActiveAt: t0 }], answer });
  const out = r.make(); out.set(ORIGIN, { on: true, images: false });
  const st = await settle(out);
  assert.equal(st.state, "synced"); assert.equal(st.refused, 2); assert.match(st.reason, /2 records were refused by byx/);
  assert.ok(r.calls.some((c) => c.startsWith("POST") && c.includes(SID_B)), "the next record still went");
  const posts = r.calls.filter((c) => c.startsWith("POST")).length;
  out.kick("turn"); await sleep(200); await settle(out);
  assert.equal(r.calls.filter((c) => c.startsWith("POST") && (c.includes(SID_A) || c.includes(SID_C))).length, 2, "a refused record is not sent again");
  assert.ok(r.calls.filter((c) => c.startsWith("POST")).length >= posts);
  out.stop();
});

test("reconfirm_required and not_linked pauses ask the shell at most once a minute per Server, and at once after Resume", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-syncsrc-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, SID_A + ".jsonl"); fs.writeFileSync(file, userLine("r1", SID_A, "hello"));
  const clock = { now: Date.now() }; let asks = 0, refuse = "reconfirm_required";
  // the shell's answers through the real createShellTokens (its refusals become the engine's own pauses)
  const tokens = createShellTokens({ send: (m) => { asks++; setImmediate(() => tokens.onMessage(refuse ? { type: "desktop_sync_token", rid: m.rid, origin: m.origin, code: refuse, error: "x" } : { type: "desktop_sync_token", rid: m.rid, origin: m.origin, token: "byxs1.test-token-0123456789", expiresAt: clock.now + 900000 })); return true; }, now: () => clock.now });
  const r = rig(t, { sources: () => [{ cli: "claude", sid: SID_A, file, name: "R", lastActiveAt: clock.now + 1000 }], tokens, now: () => clock.now });
  const out = r.make(); out.set(ORIGIN, { on: true, images: false });
  assert.equal((await settle(out)).state, "paused"); assert.equal(asks, 1);
  for (let i = 0; i < 5; i++) { out.kick("turn"); await sleep(20); }
  assert.equal(asks, 1, "file changes and turns within the minute do not ask again");
  clock.now += 61000; out.kick("turn"); await until("asked again", () => asks === 2); await sleep(50);
  refuse = "not_linked"; clock.now += 61000; out.kick("turn"); await until("asked again", () => asks === 3); await sleep(50);
  out.kick("turn"); await sleep(50); assert.equal(asks, 3);
  refuse = ""; out.resume(ORIGIN); await until("synced after Resume", () => out.status()[0].state === "synced");
  out.stop();
});
