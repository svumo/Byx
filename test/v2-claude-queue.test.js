// Claude Code's own queue (src/terminals/bridge/claude-queue.ts, queue-store.ts): a message sent while Claude works goes in at once and waits there.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), { pathToFileURL } = require("url");
const B = require("../v2/terminal-bridge");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);
const FX = path.join(__dirname, "fixtures", "v2-term", "queue");
const fx = (n) => fs.readFileSync(path.join(FX, n + ".jsonl"), "utf8");
const until = async (cond, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 10)); } return cond(); };
const RULE = "\u2500".repeat(60), EMPTY_BOX = ["", RULE, "\u276f ", RULE, "  ? for shortcuts"];
const human = (content, uuid = "u-1") => JSON.stringify({ type: "user", uuid, timestamp: "2026-01-01T10:00:09.000Z", message: { role: "user", content } }) + "\n";
const op = (operation, content) => JSON.stringify({ type: "queue-operation", operation, timestamp: "2026-01-01T10:00:02.000Z", ...(content === undefined ? {} : { content }) }) + "\n";

// a busy (or gone) Claude Code terminal that records what is typed into it
function rig({ dir = fs.mkdtempSync(path.join(os.tmpdir(), "cq-")), status = "busy", live = true, bridge: extra = {} } = {}) {
  const transcript = path.join(dir, "session.jsonl"), events = path.join(dir, "events.jsonl");
  if (!fs.existsSync(transcript)) fs.writeFileSync(transcript, human("start the work", "u-0"));
  fs.writeFileSync(events, "");
  const writes = [];
  const t = { id: "t1", name: "probe", cwd: dir, status, needsInput: null, p: live ? { pid: 1 } : null, buf: "", outTotal: 0, subs: new Set(), eventsFile: events, transcript, account: "spare", model: "", permissionMode: "default", source: "ui", createdAt: 1000, turns: 1, sid: "s", sessionStarted: true };
  const terms = {
    get: (id) => (id === "t1" ? t : null), list: () => [{ id: "t1" }], info: (x) => ({ id: x.id, name: x.name, cwd: x.cwd, status: x.status, account: x.account, createdAt: x.createdAt, turns: x.turns, live: !!x.p }),
    screenLines: () => EMPTY_BOX, submit: async (id, text) => { writes.push(text); }, write: (id, d) => { writes.push(d); return true; }, interrupt: (id, o) => { writes.push("\x1b"); t.status = "idle"; if (o.onSettled) setImmediate(o.onSettled); return true; },
    noteWork: () => {}, setChanging: () => {}, resume: () => { t.p = { pid: 2 }; },
  };
  const bridge = B.createBridge({ terms, dataDir: dir, home: dir, accounts: ["spare"], projScan: () => [], pollMs: 20, ...extra });
  const got = [], reply = (m) => got.push(m);
  let seq = 0;
  const call = (m) => new Promise((ok) => { const rid = "r" + ++seq; bridge.handleWs({ ...m, rid }, { reply: (a) => { got.push(a); if (a.rid === rid) ok(a); } }); });
  const open = () => bridge.handleWs({ type: "v2_term_open", id: "t1" }, { reply });
  const queue = () => { const m = got.filter((x) => x.queue).at(-1); return m ? m.queue : { waiting: [], returned: 0 }; };
  const items = () => { const m = new Map(); for (const x of got) for (const it of x.items || x.upserts || []) m.set(it.id, it); return [...m.values()]; };
  const users = () => items().filter((i) => i.role === "user").map((i) => i.blocks.filter((b) => b.type === "text").map((b) => b.text).join(""));
  return { dir, t, terms, bridge, writes, got, call, open, queue, items, users, append: (s) => fs.appendFileSync(transcript, s), tick: () => bridge.tick(), file: path.join(dir, "term-queue.json") };
}
const send = (r, text, mid = "m" + Math.random()) => r.call({ type: "v2_term_send", id: "t1", mid, text });

test("a message sent while Claude works goes in at once, shows as waiting, and becomes one chat message when Claude takes it", async () => {
  const { createSendMessage } = await imp("lib/sendMessage.js"), { createOutbox, directChat } = await imp("lib/outbox.js");
  const r = rig(); r.open();
  const session = { call: r.call, open: () => true, listed: () => true, terms: () => [{ id: "t1", status: "running", createdAt: 1000, account: "spare", directSend: true }] };
  const box = createOutbox({ session, setTimer: () => 1, clearTimer: () => {} });
  const sendMessage = createSendMessage({ session, outbox: () => box });
  const out = [];
  await sendMessage({ text: "also check the README" }, { id: "t1", status: "running", who: "Claude", tool: "claude", readOnly: "", feedback: null, direct: directChat(session.terms()[0]) }, (o) => out.push(o.kind));
  assert.deepEqual(out, ["sent"]); assert.deepEqual(r.writes, ["also check the README"], "typed before the turn ends");
  r.append(fx("enqueue")); r.tick();
  assert.deepEqual(r.queue().waiting.map((w) => w.text), ["also check the README"]);
  r.append(fx("taken-mid-turn")); r.tick();
  assert.deepEqual(r.queue().waiting, []);
  assert.deepEqual(r.users(), ["start the work", "also check the README"]);
  assert.equal(r.items().at(-1).midTurn, true);
  assert.equal(fs.existsSync(r.file), false, "nothing left to keep");
});

test("the same text twice is two entries; lines without text are named from what Byx typed; hidden notifications stay hidden", async () => {
  const r = rig(); r.open();
  await send(r, "again"); await send(r, "again");
  r.append(op("enqueue", "<task-notification>x</task-notification>") + op("enqueue") + op("enqueue", "again") + op("enqueue", "typed in the terminal")); r.tick();
  assert.deepEqual(r.queue().waiting.map((w) => w.text), ["again", "again", "typed in the terminal"]);
  r.append(op("dequeue") + op("dequeue")); r.tick();      // the notification, then the first "again"
  assert.deepEqual(r.queue().waiting.map((w) => w.text), ["again", "typed in the terminal"]);
});

test("saved before it is typed; a failed save types nothing", async () => {
  const r = rig();
  let saved = null; r.terms.submit = async () => { saved = fs.readFileSync(r.file, "utf8"); };
  await send(r, "keep me");
  assert.match(saved, /keep me/);
  if (process.platform !== "win32") assert.equal(fs.statSync(r.file).mode & 0o777, 0o600);
  const broken = rig(); fs.mkdirSync(broken.file);      // the file cannot be written
  const a = await send(broken, "not saved");
  assert.equal(a.type, "v2_term_error"); assert.deepEqual(broken.writes, []);
});

test("the terminal ended with Byx: what Claude took is dropped, the rest comes back as a draft, and nothing is typed", async () => {
  const one = rig(); await send(one, "first one"); await send(one, "second one"); one.append(op("enqueue", "first one") + op("enqueue", "second one")); one.tick();
  one.append(op("dequeue"));
  const two = rig({ dir: one.dir, live: false, status: "stopped" }); two.open(); two.tick();
  assert.equal(two.queue().returned, 1);
  two.terms.resume(); two.tick();
  assert.deepEqual(two.writes, []);
  const a = await two.call({ type: "v2_term_returned", id: "t1" });
  assert.deepEqual(a.returned.map((x) => x.text), ["second one"]);
  assert.deepEqual((await two.call({ type: "v2_term_returned", id: "t1" })).returned, [], "claimed: a second view gets nothing");
  await two.call({ type: "v2_term_returned", id: "t1", done: [a.returned[0].key] });
  assert.equal(fs.existsSync(two.file), false);
  assert.deepEqual(two.writes, []);
});

test("Stop brings the waiting messages back; a claim that was not confirmed is offered again", async () => {
  let now = 1_000_000;
  const r = rig({ bridge: { now: () => now, stopReturnMs: 5 } }); r.open(); await send(r, "one"); await send(r, "two"); r.append(op("enqueue", "one") + op("enqueue", "two")); r.tick();
  await r.call({ type: "v2_term_interrupt", id: "t1" });
  assert.ok(await until(() => r.queue().returned === 2));
  assert.deepEqual(r.queue().waiting, []);
  assert.equal((await r.call({ type: "v2_term_returned", id: "t1" })).returned.length, 2);
  now += 31000;
  assert.equal((await r.call({ type: "v2_term_returned", id: "t1" })).returned.length, 2);
  assert.deepEqual(r.writes, ["one", "two", "\x1b"]);
});

test("no queue lines at all (another version): in doubt it comes back with a note, found in the chat it counts as taken", async () => {
  const r = rig({ bridge: { lostMs: 1 } }); r.open(); await send(r, "did you get this"); await send(r, "and this one was seen");
  r.append(human("and this one was seen", "u-2")); r.t.status = "idle"; r.tick();
  assert.ok(await until(() => { r.tick(); return r.queue().returned === 1; }));
  const a = await r.call({ type: "v2_term_returned", id: "t1" });
  assert.equal(a.returned[0].text, "did you get this"); assert.match(a.returned[0].note, /cannot tell whether Claude got/);
});

test("a damaged file and a reused chat id", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cq-")); fs.writeFileSync(path.join(dir, "term-queue.json"), "{nope");
  const r = rig({ dir }); r.tick(); await send(r, "old chat");
  const later = rig({ dir }); later.t.createdAt = 2000; later.open(); later.tick();
  assert.deepEqual(later.queue().waiting, []); assert.equal(fs.existsSync(later.file), false);
});

test("a slash command waits while Claude has queued messages, and a model change waits with it", async () => {
  const r = rig(); await send(r, "queued");
  const slash = await send(r, "/compact"); assert.equal(slash.code, "busy");
  r.t.status = "idle";
  const m = await r.call({ type: "v2_term_model", id: "t1", model: "sonnet" }); assert.equal(m.queued, true);
  assert.deepEqual(r.writes, ["queued"]);
});

test("the send rules of a direct chat: a command, a hold and waiting messages keep it in Byx; a chat without directSend keeps today's queue", async () => {
  const { createSendMessage } = await imp("lib/sendMessage.js"), { createOutbox, directChat } = await imp("lib/outbox.js");
  assert.equal(directChat({ directSend: true }), true); assert.equal(directChat({ account: "codex" }), false, "Codex, Copilot and an older Server say nothing");
  const run = async (text, { direct = true, hold = false, before = "" } = {}) => {
    const sent = [], session = { call: async (m) => { sent.push(m.text); return { type: "v2_term_ack", ok: true }; }, open: () => true, listed: () => true, terms: () => [] };
    const box = createOutbox({ session, setTimer: () => 1, clearTimer: () => {} });
    if (before) box.queue.add("t1", { text: before });
    if (hold) box.hold(() => true);
    await createSendMessage({ session, outbox: () => box })({ text }, { id: "t1", status: "running", who: "Claude", tool: "claude", readOnly: "", feedback: null, direct }, () => {});
    return { sent, kept: box.queue.list("t1").map((i) => i.text) };
  };
  assert.deepEqual(await run("hello"), { sent: ["hello"], kept: [] });
  assert.deepEqual(await run("/btw why"), { sent: ["/btw why"], kept: [] });
  assert.deepEqual(await run("/compact"), { sent: [], kept: ["/compact"] });
  assert.deepEqual(await run("later", { before: "first" }), { sent: [], kept: ["first", "later"] });
  assert.deepEqual(await run("held", { hold: true }), { sent: [], kept: ["held"] });
  assert.deepEqual(await run("older", { direct: false }), { sent: [], kept: ["older"] });
});

test("a message sent right after Stop is not returned with the ones Stop brought back", async () => {
  const r = rig({ bridge: { stopReturnMs: 40 } }); r.open(); await send(r, "before stop"); r.append(op("enqueue", "before stop")); r.tick();
  await r.call({ type: "v2_term_interrupt", id: "t1" });
  await send(r, "right after");
  assert.ok(await until(() => r.queue().returned === 1));
  await new Promise((f) => setTimeout(f, 80));
  assert.deepEqual((await r.call({ type: "v2_term_returned", id: "t1" })).returned.map((x) => x.text), ["before stop"]);
});

test("a chat opened while a message waits hears that it was taken", async () => {
  const r = rig(); await send(r, "also check the README"); r.append(fx("enqueue")); r.open();
  assert.equal(r.queue().waiting.length, 1);
  r.append(fx("taken-mid-turn")); r.tick();
  assert.deepEqual(r.queue().waiting, []);
});
