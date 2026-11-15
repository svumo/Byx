// v2 wiring, no server process: createV2 with fake sessions. Covers the attach notes (running chat at its next pause, idle chat with its
// next message, attach-then-detach cancels), chat scope canonicalising, the new-chat preamble, workflow/terminal sessions being left alone,
// and the HTTP handler's validation and write guard.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const { createV2 } = require("../v2");

function rig(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v2w-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const proj = path.join(dir, "pi-web"), other = path.join(dir, "other");
  const sessions = new Map(), bc = [], writes = [];
  const add = (o) => { sessions.set(o.id, { alive: true, running: false, cwd: other, ...o }); return sessions.get(o.id); };
  const v2 = createV2({
    dataDir: path.join(dir, "data"), home: dir, projScan: () => [{ name: "pi-web", path: proj }], sessions,
    bcast: (o) => bc.push(o), write: (s, c) => writes.push({ id: s.id, ...c }),
    sendJson: (res, code, o) => { res.code = code; res.body = o; return res; }, writeAllowed: (req) => req.headers["x-pi-web"] === "1",
    loadUsage: async () => { throw new Error("no usage here"); }, log: () => {}, ...extra,
  });
  const call = (method, url, body, headers = { "x-pi-web": "1" }) => new Promise((resolve) => {
    const req = new EventEmitter(); req.method = method; req.headers = headers; req.destroy = () => {};
    const res = {}; const u = new URL(url, "http://x");
    Promise.resolve(v2.handleApi(req, res, u)).then(() => resolve(res));
    process.nextTick(() => { if (body !== undefined) req.emit("data", typeof body === "string" ? body : JSON.stringify(body)); req.emit("end"); });
  });
  return { dir, proj, other, sessions, add, v2, bc, writes, call, notes: () => bc.filter((m) => m.type === "attach_note") };
}

test("a change reaches a running chat at its next pause, once, and shows up as attach_note chips", async (t) => {
  const r = rig(t), run = r.add({ id: "1", file: "/s/a.jsonl", running: true, cwd: r.proj });
  const res = await r.call("POST", "/api/v2/attachments", { scope: "everywhere", type: "skill", id: "ui-check", mode: "on" });
  assert.equal(res.code, 200); assert.deepEqual(res.body, { ok: true, scope: "everywhere", items: [{ type: "skill", id: "ui-check", mode: "on" }], notified: 1 });
  assert.deepEqual(r.notes().map((n) => [n.chat, n.file, n.text, n.pending]), [["1", "/s/a.jsonl", "Attached skill ui-check", true]]);
  assert.equal(r.writes.length, 0, "nothing is sent while the agent is working");
  run.running = false; r.v2.onSettled(run);
  assert.equal(r.writes.length, 1); assert.equal(r.writes[0].type, "prompt"); assert.match(r.writes[0].message, /^\[pi-web note\] Attached skill ui-check\./);
  const last = r.notes().at(-1); assert.deepEqual([last.pending, last.delivered, last.text], [false, true, "Attached skill ui-check"]);
  r.v2.onSettled(run); assert.equal(r.writes.length, 1, "told once");
});

test("an idle chat hears about it with its next message, but slash commands and running chats are left alone", async (t) => {
  const r = rig(t), idle = r.add({ id: "2", file: "/s/b.jsonl" });
  await r.call("POST", "/api/v2/attachments", { scope: "everywhere", type: "memory", id: "notes", mode: "on" });
  assert.equal(r.v2.beforeSend(idle, "/compact"), "/compact", "commands are never prefixed"); assert.equal(r.v2.beforeSend(idle, ""), "");
  idle.running = true; assert.equal(r.v2.beforeSend(idle, "hi"), "hi", "a running chat gets it at its pause instead"); idle.running = false;
  assert.equal(r.v2.beforeSend(idle, "hi"), "[pi-web note] Attached memory notes. Treat this as current from now on; no reply needed.\n\nhi");
  assert.equal(r.v2.beforeSend(idle, "again"), "again", "only once");
  assert.equal(r.notes().at(-1).delivered, true);
});

test("attach then detach before the agent hears about it cancels the note", async (t) => {
  const r = rig(t), s = r.add({ id: "3", file: "/s/c.jsonl", running: true });
  await r.call("POST", "/api/v2/attachments", { scope: "everywhere", type: "skill", id: "a", mode: "on" });
  const res = await r.call("POST", "/api/v2/attachments", { scope: "everywhere", type: "skill", id: "a", mode: null });
  assert.equal(res.body.notified, 0);
  assert.deepEqual(r.notes().at(-1), { ...r.notes().at(-1), text: "", pending: false, cancelled: true });
  s.running = false; r.v2.onSettled(s); assert.equal(r.writes.length, 0);
});

test("scope matters: a project item reaches only that project's chats, and a chat exclusion keeps one chat out", async (t) => {
  const r = rig(t), inProj = r.add({ id: "1", file: "/s/a.jsonl", cwd: path.join(r.proj, "sub"), running: true }), outside = r.add({ id: "2", file: "/s/b.jsonl", running: true });
  let res = await r.call("POST", "/api/v2/attachments", { scope: "project:pi-web", type: "workflow", id: "intake", mode: "on" });
  assert.equal(res.body.notified, 1); assert.deepEqual(r.notes().map((n) => n.chat), ["1"]);
  inProj.running = false; r.v2.onSettled(inProj);
  res = await r.call("POST", "/api/v2/attachments", { scope: "chat:1", type: "workflow", id: "intake", mode: "off" });      // live id: stored under the session file
  assert.equal(res.body.scope, "chat:/s/a.jsonl"); assert.equal(res.body.notified, 1);
  assert.match(r.notes().at(-1).text, /^Detached workflow intake/);
  const got = await r.call("GET", "/api/v2/attachments?chat=1");
  assert.deepEqual(got.body.resolved.map((x) => [x.id, x.state]), [["intake", "excluded"]]);
  assert.equal(outside.running, true);
  const proj = await r.call("GET", "/api/v2/attachments?project=pi-web");
  assert.deepEqual(proj.body.resolved.map((x) => [x.id, x.state]), [["intake", "ticked"]]);
});

test("workflow and terminal sessions never receive chat notes or preambles", async (t) => {
  const r = rig(t), wf = r.add({ id: "7", file: "/s/w.jsonl", wf: true }), term = r.add({ id: "8", term: true });
  const res = await r.call("POST", "/api/v2/attachments", { scope: "everywhere", type: "skill", id: "a", mode: "on" });
  assert.equal(res.body.notified, 0); r.v2.onSettled(wf); r.v2.onSettled(term);
  assert.equal(r.writes.length, 0); assert.equal(r.v2.beforeSend(wf, "x"), "x");
  assert.equal(r.v2.onCreate(wf, { text: "step prompt" }), "step prompt"); assert.equal(r.v2.onCreate(term, { text: "t", wf: true }), "t");
});

test("a new chat saves composer attachments and gets a short preamble; ids move to the session file", async (t) => {
  const r = rig(t);
  await r.call("POST", "/api/v2/attachments", { scope: "project:pi-web", type: "skill", id: "ui-check", mode: "on" });
  const s = r.add({ id: "5", cwd: r.proj });                                       // no file yet
  const text = r.v2.onCreate(s, { text: "build it", attach: [{ type: "workflow", id: "intake", mode: "on" }, { type: "bogus", id: "x", mode: "on" }] });
  assert.match(text, /^\[pi-web\] Attached to this chat\. skills: ui-check; workflows: intake\./); assert.match(text, /\n\nbuild it$/);
  assert.deepEqual(Object.keys(r.v2._store.get()).sort(), ["chat:5", "project:pi-web"]);
  s.file = "/s/new.jsonl";                                                          // pi reports its session file a moment later
  const got = await r.call("GET", "/api/v2/attachments?chat=5");
  assert.deepEqual(got.body.resolved.map((x) => x.id).sort(), ["intake", "ui-check"]);
  assert.deepEqual(Object.keys(r.v2._store.get()).sort(), ["chat:/s/new.jsonl", "project:pi-web"], "chat:5 became chat:<file>");
  assert.equal(r.v2.onCreate(r.add({ id: "6", cwd: r.other }), { text: "plain" }), "plain", "nothing attached: the prompt is untouched");
  assert.equal(r.v2.onCreate(r.add({ id: "9", cwd: r.other }), { text: "" }), "", "no first prompt, no preamble");
});

test("the HTTP handler validates input, needs writeAllowed for every POST, and rejects wrong methods", async (t) => {
  const r = rig(t);
  assert.equal((await r.call("POST", "/api/v2/attachments", { scope: "everywhere", type: "skill", id: "a", mode: "on" }, {})).code, 403, "no x-pi-web header");
  assert.equal((await r.call("POST", "/api/v2/settings", { theme: "light" }, {})).code, 403);
  for (const bad of [{ scope: "nonsense", type: "skill", id: "a", mode: "on" }, { scope: "everywhere", type: "x", id: "a", mode: "on" }, { scope: "everywhere", type: "skill", id: "", mode: "on" }, { scope: "everywhere", type: "skill", id: "a", mode: "maybe" }, { scope: "everywhere", items: [{ type: "skill" }] }, { scope: "everywhere", items: "no" }]) {
    const res = await r.call("POST", "/api/v2/attachments", bad); assert.equal(res.code, 400, JSON.stringify(bad)); assert.equal(res.body.ok, false);
  }
  assert.equal((await r.call("POST", "/api/v2/attachments", "{not json")).code, 400);
  assert.equal((await r.call("POST", "/api/v2/attachments", "x".repeat(70000))).code, 413, "oversized body: 413 (was 400, and the socket was destroyed on a real server)");
  assert.equal((await r.call("PUT", "/api/v2/attachments", {})).code, 405); assert.equal((await r.call("POST", "/api/v2/skills", {})).code, 405); assert.equal((await r.call("POST", "/api/v2/usage", {})).code, 405);
  assert.equal((await r.call("GET", "/api/v2/nope")).code, 404);
  assert.deepEqual(r.v2._store.get(), {}, "nothing was stored by any rejected request");
});

test("usage endpoint: empty and stale when the source is down, with a swap suggestion once numbers exist", async (t) => {
  const r = rig(t);
  let res = await r.call("GET", "/api/v2/usage?current=spare"); assert.deepEqual(res.body, { ok: true, accounts: [], at: 0, stale: true, suggestion: null });
  r._p = r.v2._poller; const sec = (n, p) => ({ id: "claude-" + n, title: n, meters: [{ label: "5h", percent: p }] });
  const rr = rig(t, { loadUsage: async () => [sec("spare", 95), sec("work", 20)] });
  await rr.v2._poller.poll();
  res = await rr.call("GET", "/api/v2/usage?current=spare"); assert.equal(res.body.stale, false); assert.equal(res.body.suggestion.to, "work"); assert.equal(res.body.accounts.length, 2);
  assert.deepEqual(rr.bc.filter((m) => m.type === "usage_all").map((m) => m.accounts.map((a) => a.id)), [["spare", "work"]], "a successful poll is pushed to every client");
  assert.equal((await rr.call("GET", "/api/v2/usage")).body.suggestion, null);
});

test("v2_sync replies with usage, this person's settings and the notes still waiting", async (t) => {
  const r = rig(t); r.add({ id: "1", file: "/s/a.jsonl", running: true });
  await r.call("POST", "/api/v2/settings", { accent: "#0f7a70" }, { "x-pi-web": "1", "tailscale-user-login": "me@x.com" });
  await r.call("POST", "/api/v2/attachments", { scope: "everywhere", type: "skill", id: "a", mode: "on" });
  const out = []; const handled = r.v2.handleWs({ type: "v2_sync" }, { reply: (o) => out.push(o), login: "me@x.com" });
  assert.equal(handled, true); assert.deepEqual(out.map((o) => o.type), ["usage_all", "v2_settings", "attach_pending"]);
  assert.equal(out[1].settings.accent, "#0f7a70");
  assert.deepEqual(out[2].pending.map((p) => [p.chat, p.text]), [["1", "Attached skill a"]]);
  assert.equal(r.v2.handleWs({ type: "v2_other" }, { reply() {}, login: "" }), false, "unknown v2_ messages fall through");
});
