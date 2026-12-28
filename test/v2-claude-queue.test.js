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
// Byx was killed: what it had begun is done, and it writes nothing after that (two that are alive at once would overwrite each other's file, which a real one never does)
const killed = async (r) => { await new Promise((f) => setImmediate(f)); await r.bridge._queues.flushed(); return r.dir; };
const stored = (r) => (fs.existsSync(r.file) ? fs.readFileSync(r.file, "utf8") : "");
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
  assert.ok(await until(() => !/README/.test(stored(r))), "no text is kept of a message Claude took");
});

test("the same text twice is two entries; lines without text and hidden notifications stay hidden", async () => {
  const r = rig(); r.open();
  await send(r, "again"); await send(r, "again");
  r.append(op("enqueue", "<task-notification>x</task-notification>") + op("enqueue", "again") + op("enqueue") + op("enqueue", "again") + op("enqueue", "typed in the terminal")); r.tick();
  assert.deepEqual(r.queue().waiting.map((w) => w.text), ["again", "again", "typed in the terminal"]);
  r.append(op("dequeue") + op("dequeue")); r.tick();      // the notification, then the first "again"
  assert.deepEqual(r.queue().waiting.map((w) => w.text), ["again", "typed in the terminal"]);
  r.append(op("dequeue")); r.tick(); assert.equal(r.queue().waiting.length, 2, "the line without text was not a message");
});

test("a system prompt's line without text never stands for a message being typed: it keeps its pictures, and one held back is typed when it is tried again", async () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const system = op("enqueue") + op("dequeue") + JSON.stringify({ type: "user", uuid: "sys", promptSource: "system", timestamp: "2026-01-01T10:00:03.000Z", message: { role: "user", content: "a job ended: please look at this now" } }) + "\n";
  const r = rig(); r.open(); let n = 0, full = "";
  r.terms.submit = async (id, text) => { if (++n === 1) { r.append(system); r.tick(); assert.equal(r.queue().waiting.length, 1); throw Object.assign(new Error("a question is open"), { code: "busy", hold: true }); } full = text; r.writes.push(text); };
  const m = { type: "v2_term_send", id: "t1", mid: "m-7", text: "please look at this now", images: [{ data: png, mimeType: "image/png" }] };
  assert.equal((await r.call(m)).code, "busy"); r.tick(); assert.deepEqual(r.queue(), { waiting: [], returned: 0 }); await r.bridge._queues.flushed(); assert.doesNotMatch(stored(r), /m-7/);
  assert.equal((await r.call(m)).type, "v2_term_ack"); assert.equal(r.writes.length, 1, "typed on the retry, once");
  r.append(system.replace('"sys"', '"sys2"') + op("enqueue", full)); r.tick(); assert.equal(r.queue().waiting.length, 1);
  r.t.p = null; r.t.status = "stopped"; r.tick();
  const back = (await r.call({ type: "v2_term_returned", id: "t1" })).returned; assert.equal(back.length, 1); assert.equal(back[0].text, "please look at this now"); assert.equal(back[0].images.length, 1);
});

test("a message being typed is not taken by a line with other words around it", async () => {
  const r = rig(); r.open(); r.append(op("enqueue", "please run all the tests again and fix them")); r.tick();
  r.terms.submit = async () => { r.append(op("dequeue") + human("please run all the tests again and fix them", "u-8")); r.tick(); assert.deepEqual(r.queue().waiting.map((w) => w.text), ["please run all the tests"]); };
  assert.equal((await send(r, "please run all the tests")).type, "v2_term_ack");
});

const stamped = (ms, o) => JSON.stringify({ timestamp: new Date(ms).toISOString(), ...o }) + "\n";
const history = (ms) => stamped(ms, { type: "user", uuid: "h-1", promptSource: "queued", message: { role: "user", content: "continue" } }) + stamped(ms, { type: "queue-operation", operation: "enqueue", content: "old idea, edited later" }) + stamped(ms, { type: "queue-operation", operation: "popAll" }) + stamped(ms, { type: "queue-operation", operation: "enqueue", content: "left over last week" });
test("a session that existed before the chat: its old queue lines are history, those written since the chat started are not", async () => {
  const r = rig({ bridge: { lostMs: 1 } }), file = r.t.transcript; r.t.transcript = null; r.open(); r.tick();      // (Continue: the file is known only once Claude Code has started)
  fs.writeFileSync(file, history(Date.now() - 86400000) + stamped(Date.now() + 5, { type: "queue-operation", operation: "enqueue", content: "typed since" }));
  r.t.transcript = file; r.tick();
  assert.deepEqual(r.queue(), { waiting: [{ key: r.queue().waiting[0].key, text: "typed since", images: 0, files: 0 }], returned: 0 });
  r.append(stamped(Date.now() + 9, { type: "queue-operation", operation: "enqueue", content: "and one more" })); r.tick(); assert.equal(r.queue().waiting.length, 2);
});

test("/resume into another session, and a copy of the same one in another account: a waiting message is neither taken by old lines nor doubled", async () => {
  const r = rig(); r.open(); await send(r, "continue"); r.append(stamped(Date.now(), { type: "queue-operation", operation: "enqueue", content: "continue" })); r.tick();
  const other = path.join(r.dir, "other.jsonl"); fs.writeFileSync(other, history(Date.now() - 86400000)); r.t.transcript = other; r.tick();
  assert.deepEqual(r.queue().waiting.map((w) => w.text), ["continue"]);
  const copy = path.join(r.dir, "copy.jsonl"); fs.copyFileSync(path.join(r.dir, "session.jsonl"), copy); r.t.transcript = copy; r.tick();
  assert.deepEqual(r.queue().waiting.map((w) => w.text), ["continue"]);
  fs.appendFileSync(copy, stamped(Date.now() + 5, { type: "user", uuid: "n-1", promptSource: "queued", message: { role: "user", content: "continue" } })); r.tick();
  assert.deepEqual(r.queue(), { waiting: [], returned: 0 }, "a new line still counts");
});

test("the queue file is bounded: a message over a chat's limit or over all of them is refused in plain words, and nothing kept is dropped", async () => {
  const Q = await import(pathToFileURL(path.join(__dirname, "..", "src", "terminals", "bridge", "claude-queue.ts")).href), S = await import(pathToFileURL(path.join(__dirname, "..", "src", "terminals", "bridge", "queue-store.ts")).href);
  const r = rig(); r.open();
  for (let i = 0; i < Q.MAX_ENTRIES; i++) assert.equal((await send(r, "message " + i)).type, "v2_term_ack");
  const a = await send(r, "one too many"); assert.equal(a.code, "failed"); assert.match(a.message || a.error, /Too many messages are waiting in this chat, so this one was not sent/);
  assert.equal(r.writes.length, Q.MAX_ENTRIES); r.tick(); assert.equal(r.queue().waiting.length, Q.MAX_ENTRIES);
  const store = S.createQueueStore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "cq-")) }), big = "x".repeat(100000), m = { mid: "", text: big, typed: big, images: [], files: [] };
  let kept = 0, chat = 0, err = null; while (!err) { chat++; for (let i = 0; i < Q.MAX_CHARS / 200000 && !err; i++) await store.add({ id: "c" + chat, createdAt: 1, transcript: null }, m).then(() => kept++, (e) => { err = e; }); }
  assert.equal(err.code, "full"); assert.match(err.message, /in your chats/); assert.equal(kept, S.MAX_TOTAL / 200000);
});

test("entries of the queue file that make no sense are left out, and the chat still opens", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cq-"));
  fs.writeFileSync(path.join(dir, "term-queue.json"), JSON.stringify({ version: 1, chats: { t1: { createdAt: 1000, mirror: [null], items: [null, {}, { key: "a", state: "odd", text: "x", typed: "x" }, { key: "b", state: "returned", text: "good", typed: "good" }] } } }));
  const r = rig({ dir }); r.open(); assert.equal(r.queue().returned, 1);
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
  await killed(one); one.append(op("dequeue"));
  const two = rig({ dir: one.dir, live: false, status: "stopped" }); two.open(); two.tick();
  assert.equal(two.queue().returned, 1);
  two.terms.resume(); two.tick();
  assert.deepEqual(two.writes, []);
  const a = await two.call({ type: "v2_term_returned", id: "t1" });
  assert.deepEqual(a.returned.map((x) => x.text), ["second one"]);
  assert.deepEqual((await two.call({ type: "v2_term_returned", id: "t1" })).returned, [], "claimed: a second view gets nothing");
  await two.call({ type: "v2_term_returned", id: "t1", done: [a.returned[0].key] });
  assert.ok(await until(() => !/ one/.test(stored(two))), "picked up: no text is kept");
  assert.deepEqual(two.writes, []);
});

test("Stop brings the waiting messages back; a claim that was not confirmed is offered again", async () => {
  let now = 1_000_000;
  const r = rig({ bridge: { now: () => now, stopReturnMs: 5 } }); r.open(); await send(r, "one"); await send(r, "two"); r.append(op("enqueue", "one") + op("enqueue", "two")); r.tick();
  await r.call({ type: "v2_term_interrupt", id: "t1" });
  r.append(op("popAll")); r.tick();      // Claude Code says it took them out of its queue
  assert.equal(r.queue().returned, 2);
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
  await killed(r); const later = rig({ dir }); later.t.createdAt = 2000; later.open(); later.tick();
  assert.deepEqual(later.queue().waiting, []); assert.ok(await until(() => !fs.existsSync(later.file)));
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
  r.append(op("popAll")); r.tick();
  await send(r, "right after");
  r.append(op("enqueue", "right after")); r.tick();
  assert.equal(r.queue().returned, 1);
  await new Promise((f) => setTimeout(f, 80)); r.tick();
  assert.deepEqual((await r.call({ type: "v2_term_returned", id: "t1" })).returned.map((x) => x.text), ["before stop"]);
});

test("a chat opened while a message waits hears that it was taken", async () => {
  const r = rig(); await send(r, "also check the README"); r.append(fx("enqueue")); r.open();
  assert.equal(r.queue().waiting.length, 1);
  r.append(fx("taken-mid-turn")); r.tick();
  assert.deepEqual(r.queue().waiting, []);
});

test("Stop without proof: nothing is returned until it can only say that it cannot tell, never that nothing was sent", async () => {
  let now = 1_000_000;
  const r = rig({ bridge: { now: () => now } }); r.open(); await send(r, "run this later"); r.append(op("enqueue", "run this later")); r.tick();
  await r.call({ type: "v2_term_interrupt", id: "t1" });
  now += 900; r.tick(); assert.equal(r.queue().returned, 0, "a delay proves nothing");
  assert.equal(r.queue().waiting.length, 1);
  now += 8000; r.tick(); assert.equal(r.queue().returned, 1);
  assert.match((await r.call({ type: "v2_term_returned", id: "t1" })).returned[0].note, /cannot tell/);
});

test("Claude Code runs its queue after Esc: what it takes is never returned", async () => {
  let now = 1_000_000;
  const r = rig({ bridge: { now: () => now } }); r.open(); await send(r, "first"); await send(r, "second"); r.append(op("enqueue", "first") + op("enqueue", "second")); r.tick();
  await r.call({ type: "v2_term_interrupt", id: "t1" });
  now += 2000; r.tick();
  r.append(op("dequeue") + human("first", "u-3") + op("dequeue") + human("second", "u-4")); r.tick();
  now += 20000; r.tick();
  assert.deepEqual(r.queue(), { waiting: [], returned: 0 });
});

test("the texts seen back in the input box are proof; the Stop is finished after a restart, and the box's text is Byx's own again", async () => {
  const one = rig(); await send(one, "please also check the notes"); one.append(op("enqueue", "please also check the notes")); one.tick();
  await one.call({ type: "v2_term_interrupt", id: "t1" });
  await one.bridge._queues.flushed();
  // Byx restarted before anything proved it; the terminal (tmux) kept running and shows the text in its box
  const two = rig({ dir: await killed(one), status: "idle" }), restored = [];
  two.terms.boxText = () => "pleasealsocheckthenotes"; two.terms.restored = (id, text) => restored.push(text);
  two.open(); two.tick(); two.tick();
  assert.equal(two.queue().returned, 1);
  assert.deepEqual(restored, ["please also check the notes"]);
  await two.bridge._queues.flushed();
  // and again after a second restart, when it was already returned
  const three = rig({ dir: await killed(one), status: "idle" }), again = [];
  three.terms.boxText = () => "pleasealsocheckthenotes"; three.terms.restored = (id, text) => again.push(text);
  three.tick(); three.tick();
  assert.deepEqual(again, ["please also check the notes"]);
  assert.deepEqual([two.writes, three.writes], [[], []]);
});

test("the same message again after a restart or after Claude took it is never typed twice", async () => {
  const one = rig(); await send(one, "do it once", "m-1");      // typed, but the answer got lost and Byx restarted
  const two = rig({ dir: await killed(one) }); two.open();
  const a = await send(two, "do it once", "m-1");
  assert.equal(a.type, "v2_term_ack"); assert.deepEqual(two.writes, []);
  const back = await two.call({ type: "v2_term_returned", id: "t1" });
  assert.match(back.returned[0].note, /cannot tell/);

  const r = rig(); r.open(); await send(r, "also check the README", "m-2"); r.append(fx("enqueue") + fx("taken-mid-turn")); r.tick();
  assert.equal((await send(r, "also check the README", "m-2")).type, "v2_term_ack");
  assert.deepEqual(r.writes, ["also check the README"]); assert.deepEqual(r.queue().waiting, []);
  await r.bridge._queues.flushed();
  const later = rig({ dir: await killed(r) }); await send(later, "also check the README", "m-2");
  assert.deepEqual(later.writes, [], "remembered on disk, too");
});

test("short messages sent from the input box are recognised: joined, or each as a whole line", async () => {
  for (const sent of ["fix it\ngo on", "fix it\ngo on\nand tell me"]) {
    const r = rig(); r.open(); await send(r, "fix it"); await send(r, "go on");
    r.append(op("enqueue", "fix it") + op("enqueue", "go on") + op("popAll")); r.tick();
    r.append(human(sent, "u-5")); r.tick();
    r.t.p = null; r.tick();
    assert.deepEqual(r.queue(), { waiting: [], returned: 0 }, JSON.stringify(sent));
  }
});

test("a Stop while a message is still being typed: it is not returned meanwhile, and not at all when it was not sent", async () => {
  for (const outcome of ["typed", "busy"]) {
    let now = 1_000_000, finish;
    const r = rig({ bridge: { now: () => now } }); r.open();
    r.terms.stopping = () => { r.t.stops = (r.t.stops || 0) + 1; };
    r.terms.submit = () => new Promise((ok, no) => { finish = () => (outcome === "typed" ? ok() : no(Object.assign(new Error("a question"), { code: "busy", hold: true }))); });
    const sending = send(r, "slow one");
    assert.ok(await until(() => !!finish));
    await r.call({ type: "v2_term_interrupt", id: "t1" });
    now += 20000; r.tick(); assert.equal(r.queue().returned, 0, outcome + ": in flight");
    finish();
    const a = await sending;
    if (outcome === "busy") { assert.equal(a.code, "failed"); assert.match(a.message || a.error, /Stop was pressed/); r.tick(); assert.deepEqual(r.queue(), { waiting: [], returned: 0 }); }
    else assert.equal(a.type, "v2_term_ack");
  }
});

test("the queue file's write keeps off the event loop and tries a held rename again", async () => {
  const SECURE = require("../server/secure-file"), dir = fs.mkdtempSync(path.join(os.tmpdir(), "cq-")), file = path.join(dir, "f.json");
  let held = 2;
  let tmp = "";
  const rename = async (a, b) => { tmp = a; if (held-- > 0) throw Object.assign(new Error("held"), { code: "EPERM" }); return fs.promises.rename(a, b); };
  const runs = [], execFile = async (f) => { runs.push(path.basename(f)); return ""; };
  await SECURE.writeSecretFileAsync(file, "{}", { platform: "win32", sid: "S-1-5-21-1", execFile, rename });
  assert.equal(fs.readFileSync(file, "utf8"), "{}"); assert.equal(runs.length, 1); assert.match(runs[0], /icacls\.exe$/);
  assert.equal(fs.existsSync(tmp), false, "no temp file is left");
});

test("Stop after Claude took a message and before it answered: Claude Code runs it again, and the chat shows it once, where it runs", async () => {
  const r = rig(); r.open(); await send(r, "also check the README");
  const lines = fx("stop-after-taken").trimEnd().split("\n").map((l) => l + "\n");
  let shown = 0;
  for (const l of lines) {      // read line by line, as the file grows
    r.append(l); r.tick();
    const n = r.users().filter((x) => x === "also check the README").length + r.queue().waiting.length;
    assert.ok(n <= 1, "never twice, also for a moment: " + l.slice(0, 120)); shown = n;
  }
  assert.equal(shown, 1); assert.deepEqual(r.queue(), { waiting: [], returned: 0 });
  assert.deepEqual(r.users().filter(Boolean), ["start the work", "[Request interrupted by user]", "also check the README"], "after the interruption, where Claude Code runs it");
  assert.ok(!r.items().at(-1).midTurn, "it starts a turn of its own");
  const { buildTimeline, runningSince } = await imp("lib/termData.js");
  assert.deepEqual(buildTimeline(r.items()).filter((e) => e.kind === "user").map((e) => e.text), ["start the work", "also check the README"]);
  assert.equal(runningSince(r.items()), Date.parse("2026-01-01T10:00:04.500Z"));
  // opened afresh: the whole file read at once
  const again = rig({ dir: await killed(r) }); again.open();
  assert.deepEqual(again.users().filter(Boolean), r.users().filter(Boolean)); assert.deepEqual(again.writes, []);
});

test("the same words really sent again after such a Stop are a second message", async () => {
  const X = "also check the README", r = rig(); r.open(); await send(r, X); r.append(fx("stop-after-taken")); r.tick();
  await send(r, X);
  assert.equal(r.queue().waiting.length, 1, "the second one waits");
  r.append(op("enqueue", X)); r.tick(); assert.equal(r.queue().waiting.length, 1);
  r.append(op("dequeue") + JSON.stringify({ type: "user", uuid: "u-9", promptSource: "queued", timestamp: "2026-01-01T10:00:20.000Z", message: { role: "user", content: X } }) + "\n"); r.tick();
  assert.deepEqual(r.queue(), { waiting: [], returned: 0 });
  assert.equal(r.users().filter((x) => x === X).length, 2);
  // typed twice in the Terminal tab, both taken while Claude works: two messages as well
  const two = rig(); two.open(); two.append(fx("enqueue") + fx("taken-mid-turn")); two.tick();
  two.append(JSON.stringify({ type: "assistant", uuid: "a-1", timestamp: "2026-01-01T10:00:05.000Z", message: { id: "m-1", role: "assistant", content: [{ type: "text", text: "Checked." }] } }) + "\n" + op("enqueue", X)); two.tick();
  assert.equal(two.queue().waiting.length, 1, "Claude answered the first, so this is a new one");
  two.append(JSON.stringify({ type: "attachment", uuid: "at-2", timestamp: "2026-01-01T10:00:07.000Z", attachment: { type: "queued_command", prompt: X, source_uuid: "s-2", commandMode: "prompt", origin: { kind: "human" } } }) + "\n"); two.tick();
  assert.equal(two.users().filter((x) => x === X).length, 2);
});

test("a taken message's own remove line never takes a notification's place in the order, so a later message is not dropped as taken", async () => {
  const note = (n) => "<task-notification>" + n + "</task-notification>";
  const r = rig(); r.open(); await send(r, "also check the README"); await send(r, "still to come");
  r.append(op("enqueue", "also check the README") + op("enqueue", note(1)) + op("enqueue", note(2)) + op("enqueue", "still to come") + fx("taken-mid-turn") + op("remove", note(1)) + op("dequeue")); r.tick();
  assert.deepEqual(r.queue().waiting.map((w) => w.text), ["still to come"], "the dequeue was the second notification");
});

test("the reader: only a person's queued message is shown; it ends no running script, no turn clock and no open permission card", async () => {
  const { createNormalizer } = require("../src/terminals/transcript/claude.ts"), { movedOnAt, interruptedAt } = require("../src/terminals/bridge/transcript-tail.ts");
  const { runningSince, runningStep, withoutStaleNeeds } = await imp("lib/termData.js");
  const at = (s) => "2026-01-01T10:00:" + s + ".000Z", line = (o) => JSON.stringify(o) + "\n", n = createNormalizer();
  const queued = (uuid, more) => line({ type: "attachment", uuid, timestamp: at("05"), attachment: { type: "queued_command", prompt: "words " + uuid, commandMode: "prompt", ...more } });
  n.push(human("start", "u-0") + line({ type: "assistant", uuid: "a-1", timestamp: at("10"), message: { id: "m-1", role: "assistant", content: [{ type: "tool_use", id: "r-1", name: "REPL", input: { code: "1" } }] } }) +
    line({ type: "user", uuid: "u-r", timestamp: at("11"), toolUseResult: { asyncDispatched: true, evalId: 1 }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "r-1", content: "started" }] } }));
  const step = () => n.items().flatMap((i) => i.blocks || []).find((b) => b.id === "r-1"), before = [runningSince(n.items()), JSON.stringify(runningStep(n.items()))];
  n.push(queued("x1", {}) + queued("x2", { origin: { kind: "agent" } }) + queued("x3", { origin: { kind: "human" }, commandMode: "task-notification" }));
  assert.equal(n.items().filter((i) => i.midTurn).length, 0, "no human origin, or not a prompt: hidden");
  n.push(line({ type: "attachment", uuid: "x4", timestamp: at("12"), attachment: { type: "queued_command", commandMode: "prompt", origin: { kind: "human" }, prompt: [{ type: "text", text: '<pasted_content id="ab">\nlook at this\n</pasted_content id="ab">' }, { type: "image", source: { type: "base64", media_type: "image/png", data: "" } }] } }));
  const mid = n.items().at(-1); assert.equal(mid.midTurn, true); assert.deepEqual(mid.blocks, [{ type: "text", text: "look at this" }, { type: "image", mediaType: "image/png" }]);
  assert.equal(step().script.state, "running", "the script goes on");
  assert.deepEqual([runningSince(n.items()), JSON.stringify(runningStep(n.items()))], before);
  const asked = Date.parse(at("11")) + 500, card = { id: "t1", status: "needs_you", needs: { kind: "permission", tool: "REPL", at: asked } };
  assert.equal(movedOnAt([mid], asked), 0); assert.equal(withoutStaleNeeds(card, [mid]), card); assert.equal(interruptedAt(n.items()), 0);
});

test("a chat with waiting messages counts as queued, so it is not closed for being idle; its record goes when the chat is removed", async () => {
  const r = rig(); let queued = null; r.terms.setQueued = (fn) => { queued = fn; };
  const bridge = B.createBridge({ terms: r.terms, dataDir: r.dir, home: r.dir, accounts: ["spare"], projScan: () => [], pollMs: 20 });
  assert.equal(queued("t1"), false);
  const answer = await new Promise((ok) => bridge.handleWs({ type: "v2_term_send", id: "t1", mid: "m-1", text: "wait here", rid: "x" }, { reply: ok })); assert.equal(answer.type, "v2_term_ack");
  assert.equal(queued("t1"), true); bridge.tick();
  for (const f of [...r.t.subs]) f({ type: "gone" });
  assert.equal(queued("t1"), false);
  assert.ok(await until(() => !fs.existsSync(r.file)), "an empty file is deleted");
});

test("a message sent after a model change that still waits is held back with the reason, and nothing is typed", async () => {
  const r = rig();
  assert.equal((await r.call({ type: "v2_term_model", id: "t1", model: "sonnet" })).queued, true);
  const a = await send(r, "after the change");
  assert.equal(a.code, "busy"); assert.equal(a.hold, true); assert.match(a.message || a.error, /model or mode change/); assert.deepEqual(r.writes, []); assert.doesNotMatch(stored(r), /after the change/);
});

test("returned messages: only as many as the box has room for, in order; a file that is gone is named", async () => {
  const Q = require("../src/terminals/bridge/claude-queue.ts"), q = Q.emptyState();
  const add = (text, images, files) => Q.add(q, { mid: "", text, typed: text, images, files, at: 1 });
  add("one", ["a.png", "b.png"], []); add("two", ["c.png", "d.png", "e.png"], []); add("three", [], ["f-1"]); Q.returnAll(q);
  assert.deepEqual(Q.claim(q, 1000, { images: 4, files: 10 }).map((i) => i.text), ["one"], "the second does not fit, and the third does not overtake it");
  assert.equal(Q.view(q).returned, 3, "they stay saved");
  Q.confirm(q, [q.items[0].key]); assert.deepEqual(Q.claim(q, 2000, { images: 4, files: 10 }).map((i) => i.text), ["two", "three"]);

  const r = rig(), png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  await r.call({ type: "v2_term_send", id: "t1", mid: "m-1", text: "with a picture", images: [{ data: png, mimeType: "image/png" }] });
  await r.call({ type: "v2_term_send", id: "t1", mid: "m-2", text: "its picture is gone", images: [{ data: png, mimeType: "image/png" }] });
  const saved = JSON.parse(stored(r)).chats.t1.items.map((i) => i.images[0]); fs.unlinkSync(saved[1]);
  r.t.p = null; r.tick();
  const { returned } = await r.call({ type: "v2_term_returned", id: "t1" });
  assert.equal(returned[0].text, "with a picture", "the person's words, not the line with the path"); assert.equal(returned[0].images[0].data, png);
  assert.deepEqual(returned[1].images, []); assert.match(returned[1].note, /Could not bring back a picture/);
});

test("the words of a message Claude took leave the file also when the line that follows comes later", async () => {
  const r = rig(); r.open(); await send(r, "keep these words private", "m-9"); r.append(op("enqueue", "keep these words private")); r.tick();
  r.append(op("dequeue")); r.tick(); await r.bridge._queues.flushed(); assert.match(stored(r), /m-9/);
  r.append(JSON.stringify({ type: "user", uuid: "u-9", promptSource: "queued", timestamp: "2026-01-01T10:00:09.000Z", message: { role: "user", content: "keep these words private" } }) + "\n"); r.tick(); await r.bridge._queues.flushed();
  assert.match(stored(r), /m-9/); assert.doesNotMatch(stored(r), /keepthesewords|keep these words/);
});

const queueRules = () => import(pathToFileURL(path.join(__dirname, "..", "src", "terminals", "bridge", "claude-queue.ts")).href);
test("accents, characters without a width and the \"!\" of a command are compared the way Claude Code stores them", async () => {
  const Q = await queueRules(), M = { mid: "", images: [], files: [], at: 1 };
  for (const [typed, stored] of [["cafe\u0301 now", "caf\u00e9 now"], ["go\u200b on\u2060", "go on"], ["fine \u2764\ufe0f", "fine \u2764"], ["!npm test", "npm test"], ["!npm test", "<bash-input>npm test</bash-input>"]]) {
    const q = Q.emptyState(); Q.add(q, { ...M, text: typed, typed }).typing = true;
    Q.apply(q, JSON.parse(op("enqueue", stored))); assert.deepEqual(q.items.map((i) => i.state), ["waiting"], stored);
    Q.apply(q, JSON.parse(op("remove", stored))); assert.equal(q.items.length, 0, stored);
    Q.add(q, { ...M, text: typed, typed }).typing = true; q.gone = []; Q.apply(q, JSON.parse(human(stored))); assert.equal(q.items.length, 0, "as a prompt: " + stored);
  }
  assert.notEqual(Q.norm("!"), "");
});

test("emoji with a variation selector or a joiner are known in the box after Stop", async () => {
  const Q = await queueRules(), item = (typed) => ({ typed });
  assert.equal(Q.inBox("\u2764\ud83d\udc69\ud83d\udcbb", [item("\u2764\ufe0f \ud83d\udc69\u200d\ud83d\udcbb")]), true);
  assert.equal(Q.inBox("ok\u2764", [item("ok \u2764\ufe0f")]), true); assert.equal(Q.inBox("ok", [item("ok \u2764\ufe0f")]), false);
});

test("a send that was held back is forgotten whatever a line with its words said meanwhile", async () => {
  for (const lines of [human("yes, go on", "x-1"), op("enqueue", "yes, go on"), op("enqueue", "yes, go on") + op("dequeue")]) {
    const r = rig(); r.open(); let n = 0;
    r.terms.submit = async (id, text) => { if (++n === 1) { r.append(lines); r.tick(); throw Object.assign(new Error("a question"), { code: "busy", hold: true }); } r.writes.push(text); };
    assert.equal((await send(r, "yes, go on", "m-1")).code, "busy");
    assert.equal((await send(r, "yes, go on", "m-1")).type, "v2_term_ack"); assert.deepEqual(r.writes, ["yes, go on"]);
  }
});
