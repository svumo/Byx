// Attachments reach running Claude Code terminals: a tick made after the conversation started arrives as one "[pi-web note]", either in front of the
// person's next message or by itself when the turn is over. Fake terminals only (no claude, no pty, no home folder, no usage API).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const B = require("../v2/terminal-bridge");
const A = require("../v2/attachments");
const { createTold } = require("../v2/term-attach");
const { createV2 } = require("../v2");

const PROBE = path.join(os.tmpdir(), "probe-proj"), OTHER = path.join(os.tmpdir(), "other-proj");
const until = async (cond, ms = 2000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 10)); } return cond(); };
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const skill = (id, mode = "on") => ({ type: "skill", id, mode });

// A terminals.js look-alike with the fields the bridge reads. `clock` is the bridge's own clock, so waits and retries need no real time.
function rig(t, over = {}) {
  const dir = over.dir || fs.mkdtempSync(path.join(os.tmpdir(), "ta-")); if (!over.dir) t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { now: 1_000_000 };
  const T = new Map(), submitted = [], written = [], resumed = [], created = [];
  const mk = (id, o = {}) => ({ id, name: "chat", cwd: PROBE, status: "idle", needsInput: null, p: { pid: 11 }, pid: 11, buf: "", outTotal: 0, subs: new Set(), eventsFile: null, transcript: null, account: "work", model: "", permissionMode: "default",
    source: "ui", createdAt: 1, lastActiveAt: null, turns: 2, sid: "s-" + id, exitCode: null, turnStart: 0, sessionStarted: true, idleSince: clock.now - 60000, lastPrompt: "", lastText: "", ...o });
  if (!over.noT1) T.set("t1", mk("t1"));
  const terms = {
    get: (id) => T.get(id) || null, list: () => [...T.values()].map(terms.info),
    info: (x) => ({ id: x.id, name: x.name, cwd: x.cwd, status: x.status, model: x.model, permissionMode: x.permissionMode, account: x.account, pid: x.pid, source: x.source, createdAt: x.createdAt, lastActiveAt: x.lastActiveAt, turns: x.turns, sid: x.sid, exitCode: x.exitCode, live: !!x.p }),
    write: (id, d) => { written.push([id, d]); return true; },
    interrupt: (id, opts = {}) => { written.push([id, "\x1b"]); const x = T.get(id); if (!x || !x.p) return false; if (opts.person) { x.needsInput = null; x.interruptedAt = clock.now; } const tm = setTimeout(() => { if (x.status === "busy") x.status = "idle"; if (opts.onSettled) opts.onSettled(); }, opts.settleMs != null ? opts.settleMs : 2000); tm.unref(); return true; },
    takeInterrupted: (id) => { const x = T.get(id); if (!x || !x.interruptedAt) return false; x.interruptedAt = 0; return true; },
    flagNeeds: (id, flag) => { const x = T.get(id); if (!x || x.needsInput || !flag) return false; x.needsInput = flag; return true; },
    clearNeeds: (id, o = {}) => { const x = T.get(id); if (!x || !x.needsInput || (o.screenOnly && !/^screen_/.test(String(x.needsInput.type)))) return false; x.needsInput = null; return true; },
    setChanging: (id, on) => { const x = T.get(id); if (x) x.changing = !!on; },
    submit: async (id, text) => { if (over.submitFails && over.submitFails.n-- > 0) throw new Error("terminal is not running"); submitted.push([id, text]); },
    create: (c) => { created.push(c); const x = mk("t" + (T.size + 1), { cwd: c.cwd, account: c.account, turns: 0, status: "idle", idleSince: clock.now }); T.set(x.id, x); return x; },
    waitReady: async () => {},
    copyTranscript: () => (over.copyFails ? { ok: false, error: "no transcript yet" } : { ok: true, file: "x", sid: "s" }),
    setAccount: (id, a) => { T.get(id).account = a; return true; }, kill: (id) => { const x = T.get(id); x.p = null; x.pid = null; return true; },
    resume: (id) => { resumed.push(id); const x = T.get(id); x.p = { pid: 12 }; x.pid = 12; x.sessionStarted = true; x.idleSince = clock.now; return x; },
    accounts: async () => ["work", "personal"].map((name) => ({ name, loggedIn: true })),
  };
  const store = A.createStore({ file: path.join(dir, "attachments.json") });
  const sent = [];
  const bridge = B.createBridge({ terms, dataDir: dir, projScan: () => [{ name: "probe", path: PROBE }, { name: "other", path: OTHER }], bcast: (o) => sent.push(o), push: over.push || null, home: os.tmpdir(), accounts: ["work", "personal"],
    attachments: store, defaultAccount: () => "work", pollMs: 50, now: () => clock.now, interruptMs: 30, modelSettleMs: 0, restartStopMs: 200, usage: over.usage, log: () => {}, ...(over.bridge || {}) });
  // Make an attach change the way v2/index.js does: one store mutation, then tell the bridge.
  const change = (fn) => { let r; fn((scope, type, id, mode) => { r = store.setItem(scope, type, id, mode); bridge.attachmentsChanged(r.before, r.after); }); };
  const tickNow = (n = 1) => { for (let i = 0; i < n; i++) bridge.tick(); };
  const msgs = [], ws = new EventEmitter(), ctx = { reply: (o) => msgs.push(o), login: "me", ws };
  const ask = async (m, expect) => { const n = msgs.length; assert.equal(bridge.handleWs(m, ctx), true); await until(() => msgs.length > n && (!expect || msgs.slice(n).some((x) => x.type === expect))); return msgs.slice(n); };
  const notes = () => sent.filter((m) => m.type === "attach_note");
  return { dir, clock, T, mk, terms, store, bridge, submitted, written, resumed, created, sent, notes, change, tickNow, ask, msgs };
}
const setup = (r) => (scope, type, id, mode) => r.change((set) => set(scope, type, id, mode));

test("create keeps the first message's preamble (still works), and a tick made after the conversation started is told once when the turn is over", async (t) => {
  const r = rig(t, { noT1: true });
  const [c] = await r.ask({ type: "v2_term_create", project: "probe", account: "work", text: "do it", attach: [skill("tdd")] }, "v2_term_created");
  assert.equal(c.terminal.id, "t1");
  assert.ok(await until(() => r.submitted.length === 1)); assert.match(r.submitted[0][1], /^\[pi-web\] Attached to this chat\. skills: tdd\.[^\n]*\n\ndo it$/, "the preamble goes in front of the first message");
  const x = r.T.get("t1"); x.turns = 1; x.status = "busy";                       // the first turn is running
  const set = setup(r);
  set("chat:t1", "skill", "ui-check", "on");
  assert.deepEqual(r.notes().map((n) => [n.chat, n.text, n.pending]), [["t1", "Attached skill ui-check", true]], "a pending chip for the page");
  r.tickNow(3); assert.equal(r.submitted.length, 1, "busy: nothing is typed");
  x.status = "idle"; x.idleSince = r.clock.now;                                  // the Stop hook fired
  r.tickNow(2); assert.equal(r.submitted.length, 1, "it waits a moment first, so a message the person queued goes first and carries the note");
  r.clock.now += 1600; r.tickNow(1);
  assert.ok(await until(() => r.submitted.length === 2)); assert.equal(r.submitted[1][0], "t1");
  assert.equal(r.submitted[1][1], "[pi-web note] Attached skill ui-check. Treat this as current from now on; no reply needed.");
  const last = r.notes().at(-1); assert.deepEqual([last.pending, last.delivered], [false, true]); assert.equal(last.at, r.notes()[0].at, "the same chip is updated in place");
  x.status = "busy"; r.tickNow(1); x.status = "idle"; x.idleSince = r.clock.now; r.clock.now += 3000; r.tickNow(3); await tick();
  assert.equal(r.submitted.length, 2, "told once, never twice");
  assert.deepEqual(r.bridge.pendingNotes(), []);
});

test("unticking tells the chat too; ticking and unticking before delivery cancels both and sends nothing", async (t) => {
  const r = rig(t), set = setup(r), x = r.T.get("t1");
  set("chat:t1", "skill", "a", "on"); r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1)); assert.match(r.submitted[0][1], /^\[pi-web note\] Attached skill a\./);
  x.status = "busy"; set("chat:t1", "skill", "a", null);                          // detach while it works
  assert.equal(r.notes().at(-1).pending, true); assert.equal(r.notes().at(-1).text, "Detached skill a");
  x.status = "idle"; r.tickNow(1); assert.ok(await until(() => r.submitted.length === 2)); assert.match(r.submitted[1][1], /^\[pi-web note\] Detached skill a\./);
  x.status = "busy"; set("chat:t1", "skill", "b", "on"); set("chat:t1", "skill", "b", null);
  assert.equal(r.notes().at(-1).cancelled, true, "a change that nets out is cancelled, like a pi chat's"); x.status = "idle"; r.tickNow(2); await tick(); assert.equal(r.submitted.length, 2, "nothing to say");
  assert.deepEqual(r.bridge.pendingNotes(), []);
});

test("project and everywhere ticks reach the chats they apply to, and only those", async (t) => {
  const r = rig(t), set = setup(r); r.T.set("t2", r.mk("t2", { cwd: OTHER }));
  set("project:probe", "memory", "notes", "on"); r.tickNow(1);
  assert.ok(await until(() => r.submitted.length === 1)); assert.deepEqual([r.submitted[0][0], /Attached memory notes/.test(r.submitted[0][1])], ["t1", true], "the chat in project probe only");
  set("everywhere", "skill", "tdd", "on"); r.tickNow(1); assert.ok(await until(() => r.submitted.length === 3)); assert.deepEqual(r.submitted.slice(1).map((s) => s[0]).sort(), ["t1", "t2"]);
});

test("nothing is typed into a terminal that is working, waiting, changing, moving, interrupted or under the usage guard; it is delivered once that is over", async (t) => {
  const r = rig(t), set = setup(r), x = r.T.get("t1");
  set("chat:t1", "skill", "a", "on");
  const blocked = (why, on, off) => { on(); r.clock.now += 2000; r.tickNow(2); assert.equal(r.submitted.length, 0, why); off(); };
  blocked("busy", () => { x.status = "busy"; }, () => { x.status = "idle"; });
  blocked("needs an answer", () => { x.needsInput = { at: 5, type: "permission", message: "ok?" }; }, () => { x.needsInput = null; });
  blocked("model or mode is changing", () => { x.changing = true; }, () => { x.changing = false; });
  blocked("interrupted (its prompt is back in the input box)", () => { x.interruptedAt = 5; }, () => { x.interruptedAt = 0; });
  for (const phase of ["pausing", "compacting", "moving", "choose"]) blocked("guard " + phase, () => { x.guard = { phase }; }, () => { x.guard = null; });
  blocked("stopped", () => { x.p = null; x.status = "stopped"; }, () => { x.p = { pid: 3 }; x.status = "idle"; });
  blocked("still starting (no turn finished yet)", () => { x.turns = 0; }, () => { x.turns = 1; });
  blocked("just went idle", () => { x.idleSince = r.clock.now; }, () => { x.idleSince = r.clock.now - 5000; });
  blocked("failed turn (a limit)", () => { r.bridge._W.get("t1").failure = { kind: "rate_limit", message: "m", at: 1 }; }, () => { r.bridge._W.get("t1").failure = null; });
  r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1), "all clear: it goes"); assert.match(r.submitted[0][1], /Attached skill a/);
  r.tickNow(3); await tick(); assert.equal(r.submitted.length, 1);
});

test("a stopped chat keeps what it is owed and hears it after it is resumed", async (t) => {
  const r = rig(t), set = setup(r), x = r.T.get("t1");
  x.p = null; x.status = "stopped"; set("chat:t1", "skill", "a", "on"); r.tickNow(2); assert.equal(r.submitted.length, 0);
  assert.equal(r.bridge.pendingNotes().length, 1, "still owed");
  r.terms.resume("t1"); x.status = "idle"; r.clock.now += 2000; r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1));
});

test("with a message: the note goes in front, in ONE submit, once; a slash command and a refused send leave it owed", async (t) => {
  const r = rig(t), set = setup(r), x = r.T.get("t1");
  set("chat:t1", "memory", "notes", "on");
  const [a] = await r.ask({ type: "v2_term_send", id: "t1", text: "/compact" }, "v2_term_ack"); assert.equal(a.noted, undefined); assert.equal(r.submitted.at(-1)[1], "/compact", "a slash command is typed as it is");
  r.clock.now += 5000; r.tickNow(3); await tick(); assert.equal(r.submitted.length, 1, "and no note is typed in behind a command (it may keep the terminal busy without a turn)");
  x.guard = { phase: "compacting" };
  const [e] = await r.ask({ type: "v2_term_send", id: "t1", text: "hi" }, "v2_term_error"); assert.equal(e.code, "busy"); assert.equal(r.bridge.pendingNotes().length, 1, "a refused send does not use the note up");
  x.guard = null;
  const [ok] = await r.ask({ type: "v2_term_send", id: "t1", text: "what do you know?" }, "v2_term_ack"); assert.equal(ok.noted, true);
  assert.equal(r.submitted.length, 2, "one submit for the note and the message together");
  assert.equal(r.submitted[1][1], "[pi-web note] Attached memory notes. Treat this as current from now on; no reply needed.\n\nwhat do you know?");
  const last = r.notes().at(-1); assert.deepEqual([last.pending, last.delivered], [false, true]);
  const [again] = await r.ask({ type: "v2_term_send", id: "t1", text: "again" }, "v2_term_ack"); assert.equal(again.noted, undefined); assert.equal(r.submitted[2][1], "again", "only once");
  r.clock.now += 5000; r.tickNow(3); await tick(); assert.equal(r.submitted.length, 3, "and the settled delivery finds nothing left");
});

test("a queued message and the settled delivery cannot both tell it: whichever comes first takes the note, the other finds nothing", async (t) => {
  const r = rig(t), set = setup(r);
  set("chat:t1", "skill", "a", "on");
  r.tickNow(1);                                                                  // settled delivery starts (the paste is in flight)
  const send = r.ask({ type: "v2_term_send", id: "t1", text: "next" }, "v2_term_ack");
  await send; assert.ok(await until(() => r.submitted.length === 2));
  assert.match(r.submitted[0][1], /^\[pi-web note\] Attached skill a/); assert.equal(r.submitted[1][1], "next", "the message goes plain, behind the note: right order, no second note");
});

test("a failed paste gives the note back: it is owed again and goes on the next try, not lost and not doubled", async (t) => {
  const r = rig(t, { submitFails: { n: 1 } }), set = setup(r);
  set("chat:t1", "skill", "a", "on"); r.tickNow(1); await tick(40);
  assert.equal(r.submitted.length, 0); assert.equal(r.bridge.pendingNotes().length, 1, "owed again");
  assert.equal(r.notes().at(-1).pending, true);
  r.tickNow(2); await tick(); assert.equal(r.submitted.length, 0, "it waits a few seconds before trying again");
  r.clock.now += 6000; r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1)); assert.match(r.submitted[0][1], /Attached skill a/);
  const r2 = rig(t, { submitFails: { n: 1 } }); set2(r2)("chat:t1", "skill", "a", "on");
  const [e] = await r2.ask({ type: "v2_term_send", id: "t1", text: "hi" }, "v2_term_error"); assert.match(e.error, /not running/); assert.equal(r2.bridge.pendingNotes().length, 1, "a failed send keeps the note owed");
  await r2.ask({ type: "v2_term_send", id: "t1", text: "hi again" }, "v2_term_ack"); assert.match(r2.submitted[0][1], /^\[pi-web note\] Attached skill a\.[^\n]*\n\nhi again$/);
});
const set2 = (r) => setup(r);

test("a chat created without a first message tells everything attached with its first message, as a preamble, not as a note", async (t) => {
  const r = rig(t, { noT1: true }), set = setup(r);
  set("everywhere", "memory", "notes", "on");
  await r.ask({ type: "v2_term_create", project: "probe", account: "work", attach: [skill("tdd")] }, "v2_term_created");
  assert.equal(r.submitted.length, 0); assert.equal(r.bridge._told.get("t1").fresh, true, "nothing told yet: the record only keeps the project"); assert.equal(r.bridge._told.get("t1").project, "probe");
  set("chat:t1", "skill", "extra", "on"); assert.equal(r.notes().length, 0, "no note for a chat that has said nothing yet"); r.tickNow(3); assert.equal(r.submitted.length, 0);
  await r.ask({ type: "v2_term_send", id: "t1", text: "start" }, "v2_term_ack");
  assert.equal(r.submitted.length, 1); assert.match(r.submitted[0][1], /^\[pi-web\] Attached to this chat\. skills: extra, tdd; memory: notes\.[^\n]*\n\nstart$/);
  r.T.get("t1").turns = 1; r.tickNow(3); assert.equal(r.submitted.length, 1, "and then nothing is owed");
  set("chat:t1", "skill", "later", "on"); r.clock.now += 2000; r.tickNow(1); assert.ok(await until(() => r.submitted.length === 2)); assert.match(r.submitted[1][1], /Attached skill later/);
});

test("a chat from before this feature (no record, but a conversation) is told the change, measured from what was on before it", async (t) => {
  const r = rig(t), set = setup(r);                                              // t1 already has turns and no record
  set("everywhere", "memory", "m1", "on"); r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1)); assert.match(r.submitted[0][1], /Attached memory m1/);
  const r2 = rig(t);                                                             // and with a send: its first message takes the baseline without sending a preamble into an old conversation
  r2.store.setItem("everywhere", "skill", "old", "on");
  await r2.ask({ type: "v2_term_send", id: "t1", text: "hello" }, "v2_term_ack"); assert.equal(r2.submitted[0][1], "hello", "no preamble into a conversation that is already running");
  setup(r2)("everywhere", "skill", "new", "on"); r2.tickNow(1); assert.ok(await until(() => r2.submitted.length === 2)); assert.match(r2.submitted[1][1], /Attached skill new\./); assert.doesNotMatch(r2.submitted[1][1], /old/);
});

test("the baseline survives a server restart: what was owed is still owed, what was told is not told again", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ta-re-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = rig(t, { dir, noT1: true });
  await r.ask({ type: "v2_term_create", project: "probe", account: "work", text: "go", attach: [skill("tdd")] }, "v2_term_created");
  const x = r.T.get("t1"); x.turns = 1;
  setup(r)("chat:t1", "skill", "more", "on");                                    // made while the server runs, never delivered (the server stops first)
  assert.ok(fs.existsSync(path.join(dir, "term-attach.json")));
  const r2 = rig(t, { dir, noT1: true }); r2.T.set("t1", r2.mk("t1"));            // a new server, same data folder, the terminal came back
  assert.deepEqual(r2.bridge.pendingNotes().map((n) => [n.chat, n.text]), [["t1", "Attached skill more"]]);
  r2.bridge.start(); await tick(80); r2.bridge.stop();
  assert.ok(await until(() => r2.submitted.length === 1)); assert.match(r2.submitted[0][1], /Attached skill more/); assert.doesNotMatch(r2.submitted[0][1], /tdd/, "what the first message already said is not repeated");
});

test("a move to another account keeps the ticks and the baseline (same terminal id); a hand-off to a NEW terminal carries the ticks over and tells it after its first turn", async (t) => {
  const r = rig(t), set = setup(r), x = r.T.get("t1");
  set("chat:t1", "skill", "a", "on"); r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1));        // told: baseline = {a}
  set("chat:t1", "skill", "b", "on");                                                                      // owed: b
  const done = await r.bridge.swap("t1", "personal", {}); assert.equal(done.id, "t1");
  assert.deepEqual(r.store.get()["chat:t1"].map((i) => i.id).sort(), ["a", "b"], "the ticks stay under the same id");
  r.clock.now += 2000; r.tickNow(2); await tick(); assert.equal(r.submitted.length, 1, "nothing is typed while the carry-on message is going in");
  r.clock.now += 6000; r.tickNow(1); assert.ok(await until(() => r.submitted.length === 2)); assert.match(r.submitted[1][1], /Attached skill b\./); assert.doesNotMatch(r.submitted[1][1], /skill a/);
  // hand-off: no transcript could be copied, so the move starts a NEW terminal (a new id)
  const hr = rig(t, { copyFails: true }); hr.store.setItem("chat:t1", "skill", "a", "on"); hr.store.setItem("chat:t1", "memory", "m", "on");
  hr.bridge._told.set("t1", { project: "probe", keys: ["skill\0a", "memory\0m"] });
  const out = await hr.bridge.swap("t1", "personal", { send: false }); assert.equal(out.handoff, true); assert.equal(out.previousId, "t1"); const nid = out.id; assert.notEqual(nid, "t1");
  assert.deepEqual(hr.store.get()["chat:" + nid].map((i) => i.id).sort(), ["a", "m"], "the ticks are carried over to the new terminal id");
  assert.deepEqual(hr.store.get()["chat:t1"].map((i) => i.id).sort(), ["a", "m"], "and the old one keeps its own");
  assert.equal(hr.bridge._told.get(nid).keys.length, 0, "the new conversation has been told nothing yet");
  const nt = hr.T.get(nid); hr.clock.now += 9000; hr.tickNow(3); await tick(); assert.equal(hr.submitted.length, 0, "no first turn yet: the hand-off note is its first message");
  nt.turns = 1; nt.idleSince = hr.clock.now - 5000; hr.tickNow(1); assert.ok(await until(() => hr.submitted.length === 1)); assert.equal(hr.submitted[0][0], nid); assert.match(hr.submitted[0][1], /^\[pi-web note\] Attached skill a; attached memory m\./);
  void x;
});

test("the turn that only answers a note does not send a 'finished' push", async (t) => {
  const pushed = [], r = rig(t, { push: { notify: (n) => { pushed.push(n); return Promise.resolve({}); } } }), set = setup(r), x = r.T.get("t1");
  r.tickNow(2); x.status = "busy"; r.tickNow(1); x.status = "idle"; x.turns = 3; r.tickNow(1); assert.equal(pushed.filter((n) => n.kind === "finished").length, 1, "a normal turn still notifies");
  set("chat:t1", "skill", "a", "on"); r.clock.now += 2000; r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1)); await tick();
  x.status = "busy"; x.lastPrompt = "[pi-web note] Attached skill a. Treat this as current from now on; no reply needed."; r.tickNow(1); x.status = "idle"; x.turns = 4; r.tickNow(1);
  assert.equal(pushed.filter((n) => n.kind === "finished").length, 1, "the reply to the note is silent");
});

test("term-attach: the baseline file is cleaned on read, written atomically, and carries only well-formed records", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ta-u-")), file = path.join(dir, "x.json");
  try {
    fs.writeFileSync(file, JSON.stringify({ t1: { project: "p", keys: ["skill\0a", "bogus\0b", 7, "skill\0a"] }, "../evil": { keys: [] }, t2: { keys: "no" }, __proto__: { keys: [] }, t3: { project: "x\u0001y", keys: [] } }));
    const T = createTold({ file });
    assert.deepEqual(T.get("t1"), { project: "p", keys: ["skill\0a"] }); assert.equal(T.get("t2"), null); assert.equal(T.has("../evil"), false); assert.deepEqual(T.get("t3"), { project: null, keys: [] });
    assert.equal(T.set("bad id", { keys: [] }), false); assert.equal(T.set("t4", { project: null, keys: "x" }), false);
    T.reset("t5", "proj"); assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).t5, { project: "proj", keys: [] });
    assert.equal(createTold({ file }).has("t5"), true, "survives a reload"); T.set("t5", null); assert.equal(createTold({ file }).has("t5"), false);
    assert.equal(T.prune(["t1"]), 1, "terminals that are gone lose their record"); assert.deepEqual(T.ids(), ["t1"]);
    assert.equal(createTold({ file: path.join(dir, "missing", "none.json") }).get("t1"), null, "no file is no records");
    const mem = createTold({ file: null }); mem.set("t1", { project: null, keys: [] }); assert.equal(mem.has("t1"), true, "in memory when there is no file");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- v2/index.js: terminals are chats the attach machinery knows about
test("createV2: the picker's POST reaches a terminal chat (notified), v2_sync lists what is waiting, and GET resolves its project", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ta-v2-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const T = new Map(), submitted = [], bc = [];
  const mk = (id, o = {}) => ({ id, name: "chat", cwd: PROBE, status: "busy", needsInput: null, p: { pid: 1 }, pid: 1, buf: "", outTotal: 0, subs: new Set(), eventsFile: null, transcript: null, account: "work", source: "ui", createdAt: 1, turns: 1, sid: "s", sessionStarted: true, idleSince: 1, ...o });
  T.set("t1", mk("t1")); T.set("t2", mk("t2", { source: "workflow" })); T.set("t3", mk("t3", { source: "login" }));
  const terminals = {
    get: (id) => T.get(id) || null, list: () => [...T.values()].map(terminals.info),
    info: (x) => ({ id: x.id, name: x.name, cwd: x.cwd, status: x.status, model: "", permissionMode: "default", account: x.account, pid: 1, source: x.source, createdAt: 1, lastActiveAt: null, turns: x.turns, sid: "s", exitCode: null, live: true }),
    submit: async (id, text) => { submitted.push([id, text]); }, waitReady: async () => {}, accounts: async () => [], write: () => true,
  };
  const v2 = createV2({ dataDir: path.join(dir, "data"), home: dir, projScan: () => [{ name: "probe", path: PROBE }], sessions: new Map(), bcast: (o) => bc.push(o), write: () => {}, terminals, termAccounts: ["work"], defaultAccount: () => "work",
    sendJson: (res, code, o) => { res.code = code; res.body = o; return res; }, writeAllowed: () => true, log: () => {} });
  const call = (method, url, body) => new Promise((resolve) => {
    const req = new EventEmitter(); req.method = method; req.headers = {}; req.destroy = () => {}; const res = {};
    Promise.resolve(v2.handleApi(req, res, new URL(url, "http://x"))).then(() => resolve(res)); process.nextTick(() => { if (body !== undefined) req.emit("data", JSON.stringify(body)); req.emit("end"); });
  });
  const res = await call("POST", "/api/v2/attachments", { scope: "chat:t1", type: "skill", id: "ui-check", mode: "on" });
  assert.equal(res.body.scope, "chat:t1", "a terminal id is its own scope for good"); assert.equal(res.body.notified, 1, "a chat from before the feature: what was on before this change is the baseline, so this change is owed");
  const res2 = await call("POST", "/api/v2/attachments", { scope: "chat:t1", type: "skill", id: "second", mode: "on" });
  assert.equal(res2.body.notified, 1, "the terminal chat counts as notified");
  const n = bc.filter((m) => m.type === "attach_note"); assert.deepEqual(n.map((x) => [x.chat, x.text, x.pending]), [["t1", "Attached skill ui-check", true], ["t1", "Attached skill second; attached skill ui-check", true]], "only the chat: not the workflow step, not the sign-in terminal");
  assert.equal(new Set(n.map((x) => x.at)).size, 1, "one chip, updated in place");
  const out = []; assert.equal(v2.handleWs({ type: "v2_sync" }, { reply: (o) => out.push(o), login: "me" }), true);
  assert.deepEqual(out.find((m) => m.type === "attach_pending").pending.map((p) => [p.chat, p.text]), [["t1", "Attached skill second; attached skill ui-check"]]);
  const g = await call("GET", "/api/v2/attachments?chat=t1"); assert.deepEqual(g.body.resolved.map((r) => [r.id, r.state]), [["second", "ticked"], ["ui-check", "ticked"]]);
  await call("POST", "/api/v2/attachments", { scope: "project:probe", type: "memory", id: "pm", mode: "on" });
  const g2 = await call("GET", "/api/v2/attachments?chat=t1"); assert.ok(g2.body.resolved.some((r) => r.id === "pm" && r.state === "inherited"), "the terminal's project applies");
  assert.equal(v2.bridge.pendingNotes()[0].text, "Attached skill second; attached skill ui-check; attached memory pm");
  T.get("t1").status = "idle"; T.get("t1").idleSince = Date.now() - 10000; v2.bridge.tick();
  assert.ok(await until(() => submitted.length === 1)); assert.equal(submitted[0][0], "t1"); assert.match(submitted[0][1], /^\[pi-web note\] Attached skill second; attached skill ui-check; attached memory pm\./);
  assert.equal(submitted[0][1], A.noteMessage({ text: "Attached skill second; attached skill ui-check; attached memory pm" }), "one wording for the note, from attachments.js");
  v2.stop();
});

// ---- review fixes
test("review 1: a chat made in a worktree without a first message keeps its project (preamble, later notes, summary, the page's lookup)", async (t) => {
  const git = async (args) => (args[0] === "rev-parse" ? PROBE + "\n" : "");
  const wtRoot = path.join(os.tmpdir(), "ta-wt-" + process.pid + "-" + Date.now()); t.after(() => fs.rmSync(wtRoot, { recursive: true, force: true }));
  const r = rig(t, { noT1: true, bridge: { git, worktreeRoot: wtRoot } }), set = setup(r);
  r.store.setItem("project:probe", "skill", "from-project", "on");
  const [c] = await r.ask({ type: "v2_term_create", project: "probe", account: "work", worktree: { name: "wt-x" } }, "v2_term_created");
  const x = r.T.get("t1"); assert.ok(x.cwd.startsWith(wtRoot), "it runs in the worktree, which is not inside the project"); assert.equal(c.terminal.project, "probe", "the summary says which project it belongs to");
  assert.deepEqual(r.bridge.chats().map((s) => [s.id, s.project]), [["t1", "probe"]], "and so does the list the attach model uses (GET /attachments?chat=)");
  await r.ask({ type: "v2_term_send", id: "t1", text: "go" }, "v2_term_ack"); assert.match(r.submitted[0][1], /skills: from-project\./, "the project's ticks are in the preamble");
  x.turns = 1; set("project:probe", "memory", "pm", "on"); r.clock.now += 2000; r.tickNow(1);
  assert.ok(await until(() => r.submitted.length === 2)); assert.match(r.submitted[1][1], /Attached memory pm/, "a project tick made later still reaches it");
  const web = await import(require("url").pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "group.js")).href);
  assert.equal(web.sessionProject({ cwd: x.cwd, project: "probe" }, [{ name: "probe", path: PROBE }]).name, "probe", "the page resolves the recorded project"); assert.equal(web.sessionProject({ cwd: x.cwd }, [{ name: "probe", path: PROBE }]), null, "while the folder alone would not");
});

test("review 3: a failed paste never leaves a 'Claude told' chip: the page sees the same chip go back to queued", async (t) => {
  const r = rig(t, { submitFails: { n: 1 } }), set = setup(r);
  set("chat:t1", "skill", "a", "on"); const first = r.notes()[0];
  r.tickNow(1); await tick(40);
  assert.equal(r.notes().some((n) => n.delivered), false, "nothing claims Claude was told while the paste has not gone through");
  assert.deepEqual([r.notes().at(-1).pending, r.notes().at(-1).at], [true, first.at], "the chip stays queued, under the same key");
  r.clock.now += 6000; r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1)); await tick();
  const d = r.notes().at(-1); assert.deepEqual([d.delivered, d.at], [true, first.at], "told only after it went in, replacing the same chip");
  const r2 = rig(t, { submitFails: { n: 1 } }), set2b = setup(r2); set2b("chat:t1", "skill", "b", "on"); const f2 = r2.notes()[0];
  await r2.ask({ type: "v2_term_send", id: "t1", text: "hi" }, "v2_term_error");
  assert.equal(r2.notes().some((n) => n.delivered), false); assert.deepEqual([r2.notes().at(-1).pending, r2.notes().at(-1).at], [true, f2.at], "a failed send leaves the chip queued too");
  set2b("chat:t1", "skill", "b", null); assert.equal(r2.notes().at(-1).cancelled, true);
});

test("review 4: the notes replayed on connect carry the chip's own key and say they are queued, so a later 'told' replaces the chip", async (t) => {
  const r = rig(t), set = setup(r), x = r.T.get("t1"); x.status = "busy";
  set("chat:t1", "skill", "a", "on"); const chip = r.notes()[0], waiting = r.bridge.pendingNotes();
  assert.deepEqual([waiting[0].at, waiting[0].pending, waiting[0].text], [chip.at, true, "Attached skill a"]);
  x.status = "idle"; r.clock.now += 2000; r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1)); await tick();
  assert.equal(r.notes().at(-1).at, waiting[0].at, "the 'told' message has the key the replayed chip has");
  const r2 = rig(t); r2.T.get("t1").status = "busy"; r2.store.setItem("chat:t1", "skill", "z", "on"); r2.bridge._told.set("t1", { project: "probe", keys: [] });     // after a restart there is no chip yet
  const w2 = r2.bridge.pendingNotes(); assert.ok(w2[0].at > 0); assert.equal(r2.bridge.pendingNotes()[0].at, w2[0].at, "stable until delivered");
});

test("review 5: silence for the note's own turn only: it ends on a different turn, on a timeout, and on the person's own send", async (t) => {
  const fin = (p) => p.filter((n) => n.kind === "finished").length;
  const mkp = () => { const pushed = []; return { pushed, push: { notify: (n) => { pushed.push(n); return Promise.resolve({}); } } }; };
  const turn = (r, x, prompt) => { x.status = "busy"; x.lastPrompt = prompt; r.tickNow(1); x.status = "idle"; x.turns += 1; r.tickNow(1); };
  const note = "[pi-web note] Attached skill a. Treat this as current from now on; no reply needed.";
  // a different turn ends first (the person typed in the raw terminal): their turn is announced
  let a = mkp(), r = rig(t, a), x = r.T.get("t1"); r.tickNow(2); setup(r)("chat:t1", "skill", "a", "on"); r.clock.now += 2000; r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1)); await tick();
  turn(r, x, "something the person typed"); assert.equal(fin(a.pushed), 1, "a turn that is not the note's is announced");
  // the note's turn never happened and a real turn ends long after: announced
  a = mkp(); r = rig(t, a); x = r.T.get("t1"); r.tickNow(2); setup(r)("chat:t1", "skill", "a", "on"); r.clock.now += 2000; r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1)); await tick();
  r.clock.now += 120000; turn(r, x, note); assert.equal(fin(a.pushed), 1, "after the timeout the silence is over");
  // the person sends their own message first
  a = mkp(); r = rig(t, a); x = r.T.get("t1"); r.tickNow(2); setup(r)("chat:t1", "skill", "a", "on"); r.clock.now += 2000; r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1)); await tick();
  await r.ask({ type: "v2_term_send", id: "t1", text: "mine" }, "v2_term_ack"); turn(r, x, "mine"); assert.equal(fin(a.pushed), 1, "a send of the person's own ends the silence");
  // and the note's own turn is still silent
  a = mkp(); r = rig(t, a); x = r.T.get("t1"); r.tickNow(2); setup(r)("chat:t1", "skill", "a", "on"); r.clock.now += 2000; r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1)); await tick();
  turn(r, x, note); assert.equal(fin(a.pushed), 0, "the note's own turn stays silent");
});

test("review 6: a chat with a transcript but no counted turn (resumed, imported) is told by itself once idle; a chat with neither is not queued", async (t) => {
  const r = rig(t), set = setup(r), x = r.T.get("t1"); x.turns = 0; x.transcript = path.join(r.dir, "s.jsonl"); fs.writeFileSync(x.transcript, "{}\n");
  set("chat:t1", "skill", "a", "on"); assert.equal(r.notes().length, 1); r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1), "the chip said queued, and it is delivered");
  const r2 = rig(t), x2 = r2.T.get("t1"); x2.turns = 0; setup(r2)("chat:t1", "skill", "a", "on");
  assert.equal(r2.notes().length, 0, "no conversation at all: no queued chip, because its first message carries the ticks"); r2.tickNow(3); assert.equal(r2.submitted.length, 0);
});

test("review 7: nothing is pasted while the person is typing in the raw Terminal tab, and it goes once they have stopped", async (t) => {
  const r = rig(t), set = setup(r), x = r.T.get("t1");
  set("chat:t1", "skill", "a", "on"); x.lastInputAt = r.clock.now - 3000;       // a keystroke 3 s ago
  r.tickNow(3); await tick(); assert.equal(r.submitted.length, 0, "a half-typed draft is never pasted over");
  r.clock.now += 6000; r.tickNow(1); assert.ok(await until(() => r.submitted.length === 1), "quiet for 8 s: it goes");
  const srv = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8"); assert.match(srv, /TERMS\.write\(id, m\.data, \{ person: true \}\)/, "the raw terminal socket stamps the person's keystrokes");
});

test("review 8: the baseline holds the whole union of chat, project and everywhere ticks, so a restart never announces the cut-off ones again", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ta-big-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = rig(t, { dir, noT1: true });
  r.store.replaceScope("project:probe", Array.from({ length: 500 }, (_, i) => ({ type: "memory", id: "m" + i, mode: "on" }))); r.store.replaceScope("everywhere", Array.from({ length: 500 }, (_, i) => ({ type: "workflow", id: "w" + i, mode: "on" })));
  await r.ask({ type: "v2_term_create", project: "probe", account: "work", text: "go", attach: Array.from({ length: 200 }, (_, i) => ({ type: "skill", id: "s" + i, mode: "on" })) }, "v2_term_created");
  assert.equal(r.bridge._told.get("t1").keys.length, 1200, "all of it");
  const r2 = rig(t, { dir, noT1: true }); r2.T.set("t1", r2.mk("t1"));
  assert.equal(r2.bridge._told.get("t1").keys.length, 1200); assert.deepEqual(r2.bridge.pendingNotes(), [], "after a restart nothing is owed");
  const T = createTold({ file: path.join(dir, "big.json") }); T.set("t9", { project: null, keys: Array.from({ length: 1500 }, (_, i) => "skill\0k" + i) }); assert.equal(createTold({ file: path.join(dir, "big.json") }).get("t9").keys.length, 1500);
});

test("review 10: a hand-off terminal's panel hears about its carried-over ticks", async (t) => {
  const r = rig(t, { copyFails: true }); r.store.setItem("chat:t1", "skill", "a", "on"); r.bridge._told.set("t1", { project: "probe", keys: ["skill\0a"] });
  const out = await r.bridge.swap("t1", "personal", { send: false }); assert.equal(out.handoff, true);
  const n = r.notes().filter((x) => x.chat === out.id); assert.equal(n.length, 1, "one attach_note for the new terminal (the page re-reads the attach data on it)"); assert.deepEqual([n[0].pending, n[0].text], [true, "Attached skill a"]);
  assert.equal(r.notes().some((x) => x.chat === "t1"), false, "the old chat is not disturbed");
});

test("review 9: one note wording (attachments.js)", () => {
  assert.equal(A.noteMessage({ text: "Attached skill x" }), "[pi-web note] Attached skill x. Treat this as current from now on; no reply needed.");
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, "..", "v2", "index.js"), "utf8") + fs.readFileSync(path.join(__dirname, "..", "v2", "terminal-bridge.js"), "utf8"), /"\[pi-web note\] " \+/, "neither v2/index.js nor the bridge builds its own");
});
