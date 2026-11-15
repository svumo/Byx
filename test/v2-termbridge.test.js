// v2/terminal-bridge.js against fake terminals (no claude, no pty) and the captured fixtures in test/fixtures/v2-term/.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const B = require("../v2/terminal-bridge");

const FX = path.join(__dirname, "fixtures", "v2-term");
const SCREEN = fs.readFileSync(path.join(FX, "screen-permission-write.raw"), "utf8");
const SID = "735fcb7c-ef06-4534-a5dd-ad65893e3c04";
const until = async (cond, ms = 2000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 10)); } return cond(); };

// A terminals.js look-alike: the same fields the bridge reads, and the calls it makes.
function rig(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-")), eventsFile = path.join(dir, "t1.events.jsonl"), transcript = path.join(dir, SID + ".jsonl");
  fs.copyFileSync(path.join(FX, "events-real.jsonl"), eventsFile); fs.copyFileSync(path.join(FX, "transcript-real.jsonl"), transcript);
  const calls = { write: [], submit: [], create: [], resume: [], kill: [], copy: [], ready: [] }, T = new Map();
  const mk = (id, o = {}) => ({ id, name: "probe", cwd: "C:\\work\\probe", status: "idle", needsInput: null, p: { pid: 42 }, pid: 42, buf: "", outTotal: 0, subs: new Set(), eventsFile, transcript, account: "personal", model: "", permissionMode: "default",
    source: "ui", createdAt: 1000, lastActiveAt: null, turns: 2, sid: SID, exitCode: null, turnStart: 0, sessionStarted: true, lastPrompt: "", lastText: "", ...o });
  const t1 = mk("t1", { allowedTools: ["Bash(git:*)"], disallowedTools: ["WebFetch"] }); T.set("t1", t1);
  const terms = {
    get: (id) => T.get(id) || null, list: () => [...T.values()].map(terms.info),
    info: (t) => ({ id: t.id, name: t.name, cwd: t.cwd, status: t.status, model: t.model, permissionMode: t.permissionMode, account: t.account, pid: t.pid, source: t.source, createdAt: t.createdAt, lastActiveAt: t.lastActiveAt, turns: t.turns, sid: t.sid, exitCode: t.exitCode, live: !!t.p }),
    write: (id, d) => { calls.write.push([id, d]); const t = T.get(id); if (!t || !t.p) return false; t.needsInput = null; return true; },
    submit: async (id, text) => { calls.submit.push([id, text]); },
    create: (c) => { calls.create.push(c); if (over.createThrows) throw over.createThrows; const t = mk("t" + (T.size + 1), { cwd: c.cwd, account: c.account, name: c.name || "n", transcript: null, turns: 0, sid: "new-sid", allowedTools: c.allowedTools, disallowedTools: c.disallowedTools }); T.set(t.id, t); return t; },
    setAccount: (id, a) => { T.get(id).account = a; return true; },
    resume: (id) => { calls.resume.push([id, T.get(id).account]); if (over.resumeThrows) throw over.resumeThrows; const t = T.get(id); t.p = over.resumeExits && calls.resume.length === 1 ? null : { pid: 43 }; if (!t.p) t.exitCode = 1; t.sessionStarted = false; return t; },
    kill: (id) => { calls.kill.push(id); const t = T.get(id); t.p = null; t.killed = true; return true; },
    copyTranscript: (id, to) => { calls.copy.push([id, to]); return over.copyFails ? { ok: false, error: "no transcript yet" } : { ok: true, file: "x", sid: SID }; },
    waitReady: async (t) => { calls.ready.push(t.id); if (!t.p) throw Object.assign(new Error("exited"), { code: "exited" }); t.sessionStarted = true; },
    accounts: async () => ["spare", "work", "personal"].map((name) => ({ name, loggedIn: true })),
  };
  const sent = [], pushed = [];
  const bridge = B.createBridge({ terms, dataDir: dir, projScan: () => [{ name: "probe", path: "C:\\work\\probe" }, { name: "other", path: "C:\\work\\other" }], bcast: (o) => sent.push(o), push: { notify: (n) => { pushed.push(n); return Promise.resolve({}); } },
    home: "C:\\Users\\me", accounts: ["spare", "work", "personal"], defaultAccount: () => "spare", pollMs: 50, interruptMs: 30, worktreeRoot: path.join(dir, "wt"), git: over.git, guard: over.guard, usage: over.usage, log: () => {} });
  const msgs = [], ws = new EventEmitter(), ctx = { reply: (o) => { msgs.push(o); }, login: "me@x", ws };
  const ask = async (m, expect) => { const n = msgs.length; assert.equal(bridge.handleWs(m, ctx), true); if (expect === null) { await new Promise((x) => setTimeout(x, 20)); return msgs.slice(n); } await until(() => msgs.length > n && (!expect || msgs.slice(n).some((x) => x.type === expect))); return msgs.slice(n); };
  const append = (file, ...lines) => fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + "\n").join(""));
  return { dir, terms, bridge, calls, T, t1, mk, sent, pushed, msgs, ws, ctx, ask, append, eventsFile, transcript, sync: () => bridge.tick() };
}
const ev = (name, extra = {}) => ({ t: Date.now(), session_id: SID, hook_event_name: name, ...extra });

// ---- the screen
test("the real permission screen: question, numbered options, and what each one means", () => {
  const d = B.parseDialog(SCREEN);
  assert.equal(d.question, "Do you want to create probe.txt?");
  assert.deepEqual(d.options.map((o) => [o.n, o.choice]), [[1, "allow_once"], [2, "allow_task"], [3, "deny"]]);
  assert.match(d.options[1].label, /^Yes, and switch to accept edits/); assert.deepEqual(d.choices, ["allow_once", "allow_task", "deny"]);
  assert.equal(B.pickOption(d, "deny").n, 3); assert.equal(B.pickOption(d, "allow_task").n, 2); assert.equal(B.pickOption(d, "option", 2).n, 2); assert.equal(B.pickOption(d, "option", 7), null);
  assert.equal(B.parseDialog("just some output, no menu"), null);
});

test("other dialog shapes: a Bash prompt with 'don't ask again', a Yes/No only prompt, a free-form question, a boxed older style", () => {
  const bash = B.parseDialog("Do you want to proceed?\r\n  1. Yes\r\n  2. Yes, and don't ask again for npm test commands in C:\\x\r\n  3. No, and tell Claude what to do differently (esc)\r\n");
  assert.deepEqual(bash.options.map((o) => o.choice), ["allow_once", "allow_task", "deny"]);
  const yn = B.parseDialog("Allow this?\n❯ 1. Yes\n  2. No\n"); assert.deepEqual(yn.choices, ["allow_once", "deny"]); assert.equal(B.pickOption(yn, "allow_task"), null, "not offered");
  const q = B.parseDialog("Which database should I use?\n❯ 1. Postgres\n  2. SQLite\n  3. Something else\n"); assert.deepEqual(q.choices, []); assert.deepEqual(q.options.map((o) => o.label), ["Postgres", "SQLite", "Something else"]);
  const boxed = B.parseDialog("│ Do you want to run this? │\n│ ❯ 1. Yes │\n│   2. No │\n"); assert.equal(boxed.question, "Do you want to run this?"); assert.deepEqual(boxed.options.map((o) => o.label), ["Yes", "No"]);
  assert.equal(B.parseDialog("1. one line only"), null, "a single numbered line is not a menu");
  const old = B.parseDialog("Do you want to create a.txt?\n❯ 1. Yes\n  2. No\n\nDo you want to create b.txt?\n❯ 1. Yes\n  2. Yes, allow all edits during this session\n  3. No\n");
  assert.equal(old.question, "Do you want to create b.txt?"); assert.equal(old.options.length, 3, "only the newest menu counts");
});

test("StopFailure becomes a kind and a message", () => {
  assert.equal(B.failureOf({ error: "rate_limit", error_details: "5-hour limit reached", t: 5 }).kind, "rate_limit");
  assert.equal(B.failureOf({ error: "billing_error" }).kind, "billing"); assert.equal(B.failureOf({ message: "Not logged in. Please run /login" }).kind, "auth");
  assert.deepEqual(B.failureOf({ error: "server_error", error_details: "overloaded", t: 9 }), { kind: "error", message: "overloaded", at: 9 }); assert.equal(B.failureOf({}).message, "the turn failed");
});

// ---- status
test("status mapping: stopped, starting, idle, running, needs you (with the dialog), failed (cleared by the next prompt)", () => {
  const r = rig(); const sum = () => { r.sync(); return r.bridge.summaries().find((s) => s.id === "t1"); };
  assert.equal(sum().status, "idle", "the real event log ends with a Stop");
  const s0 = sum(); assert.equal(s0.project, "probe"); assert.equal(s0.account, "personal"); assert.equal(s0.title, "Greeting reply", "no one has it open, so the title is read from the start and end of the file"); assert.equal(s0.live, true); assert.equal(s0.permissionMode, "default");
  assert.equal(s0.model, "claude-sonnet-5-5", "model comes from SessionStart");
  r.t1.status = "starting"; assert.equal(sum().status, "starting");
  r.t1.status = "busy"; assert.equal(sum().status, "running");
  r.t1.buf = SCREEN; r.t1.outTotal = SCREEN.length; r.t1.needsInput = { type: "permission_prompt", message: "Claude needs your permission", at: 777 };
  const n = sum(); assert.equal(n.status, "needs_you"); assert.equal(n.needs.kind, "permission"); assert.equal(n.needs.at, 777); assert.equal(n.needs.question, "Do you want to create probe.txt?");
  assert.deepEqual(n.needs.choices, ["allow_once", "allow_task", "deny"]); assert.equal(n.needs.options.length, 3); assert.equal(n.failure, null);
  r.t1.needsInput = null; r.t1.status = "idle";
  r.append(r.eventsFile, ev("UserPromptSubmit", { prompt: "go" }), ev("StopFailure", { error: "rate_limit", error_details: "You've hit your limit", t: 4242 }));
  const f = sum(); assert.equal(f.status, "failed"); assert.deepEqual(f.failure, { kind: "rate_limit", message: "You've hit your limit", at: 4242 }); assert.equal(f.needs, null);
  r.append(r.eventsFile, ev("UserPromptSubmit", { prompt: "again" })); r.t1.status = "busy"; assert.equal(sum().status, "running");
  r.t1.status = "idle"; assert.equal(sum().status, "idle", "a new prompt cleared the failure");
  r.t1.needsInput = { type: "elicitation_dialog", message: "Which one?", at: 5 }; assert.equal(sum().needs.kind, "question");
  r.t1.needsInput = null; r.t1.p = null; r.t1.exitCode = 0; assert.equal(sum().status, "stopped"); assert.equal(sum().live, false);
  fs.writeFileSync(r.eventsFile, ""); r.t1.p = { pid: 1 }; assert.equal(sum().status, "idle", "a truncated events file (restart) resets cleanly");
});

test("the compact v2_term_state goes to everyone only when something real changed; first sight never pushes; needs-you and failed push once each", () => {
  const r = rig(); r.sync();
  assert.deepEqual(r.pushed, [], "first look at a terminal does not notify"); const first = r.sent.length; r.sync(); r.sync(); assert.equal(r.sent.length, first, "an unchanged terminal is silent");
  r.t1.status = "busy"; r.sync(); assert.equal(r.sent.at(-1).status, "running");
  r.t1.buf = SCREEN; r.t1.needsInput = { type: "permission_prompt", message: "m", at: 100 }; r.sync(); r.sync();
  const st = r.sent.at(-1); assert.deepEqual([st.type, st.id, st.status, st.name, st.project], ["v2_term_state", "t1", "needs_you", "probe", "probe"]); assert.equal(st.needs.options.length, 3);
  assert.deepEqual(r.pushed.map((p) => [p.kind, p.body]), [["needs_you", "Needs your approval"]]); assert.equal(r.pushed[0].title, "probe (personal)"); assert.ok(!JSON.stringify(r.pushed).includes("probe.txt"), "no screen or transcript text in a notification");
  r.t1.needsInput = null; r.t1.status = "idle"; r.append(r.eventsFile, ev("StopFailure", { error: "rate_limit", t: 9 })); r.sync();
  assert.deepEqual(r.pushed.map((p) => p.kind), ["needs_you", "failed"]); assert.equal(r.pushed[1].body, "Hit its usage limit");
  r.append(r.eventsFile, ev("UserPromptSubmit")); r.t1.status = "busy"; r.sync(); r.t1.status = "idle"; r.sync();
  assert.equal(r.pushed.at(-1).kind, "finished", "a finish is reported (push.js drops it unless the person wants every finish)");
});

// ---- the stream over ws
test("v2_term_open: snapshot of the real transcript, then live upserts and status; close and a closed socket stop the stream", async () => {
  const r = rig();
  const [snap] = await r.ask({ type: "v2_term_open", id: "t1", rid: 7 }, "v2_term_snapshot");
  assert.equal(snap.rid, 7); assert.equal(snap.id, "t1"); assert.equal(snap.summary.title, "Greeting reply"); assert.equal(snap.items.length, 7); assert.equal(snap.truncatedBefore, 0);
  assert.equal(snap.stats.pct, 32); assert.equal(snap.stats.title, "Greeting reply");
  r.msgs.length = 0;
  r.append(r.transcript, { type: "user", uuid: "new1", isSidechain: false, timestamp: "2026-11-15T03:10:00.000Z", message: { role: "user", content: "and now this" } });
  r.t1.status = "busy"; r.sync();
  const items = r.msgs.find((m) => m.type === "v2_term_items"); assert.equal(items.id, "t1"); assert.equal(items.upserts.length, 1); assert.equal(items.upserts[0].blocks[0].text, "and now this");
  assert.equal(r.msgs.find((m) => m.type === "v2_term_status").summary.status, "running");
  r.msgs.length = 0; await r.ask({ type: "v2_term_close", id: "t1" }, null); r.t1.status = "idle"; r.sync(); assert.equal(r.msgs.length, 0, "closed: nothing more is sent");
  await r.ask({ type: "v2_term_open", id: "t1" }, "v2_term_snapshot"); r.msgs.length = 0; r.ws.emit("close"); r.t1.status = "busy"; r.sync(); assert.equal(r.msgs.length, 0, "a closed socket is forgotten");
});

test("the HTTP transcript view and the list; an account swap that changes the file resets the stream with a new snapshot", async () => {
  const r = rig(); const res = { code: 0, body: null }; const sendJson = (_r, code, body) => { res.code = code; res.body = body; };
  await r.bridge.handleApi({ method: "GET" }, {}, new URL("http://x/api/v2/term/t1/transcript?limit=2"), { sendJson });
  assert.equal(res.code, 200); assert.equal(res.body.items.length, 2); assert.equal(res.body.truncatedBefore, 5); assert.equal(res.body.summary.id, "t1");
  await r.bridge.handleApi({ method: "GET" }, {}, new URL("http://x/api/v2/term"), { sendJson }); assert.equal(res.body.terminals.length, 1); assert.deepEqual(res.body.accounts.map((a) => a.name), ["spare", "work", "personal"]);
  await r.bridge.handleApi({ method: "GET" }, {}, new URL("http://x/api/v2/term/t99/transcript"), { sendJson }); assert.equal(res.code, 404); assert.equal(res.body.code, "no_such_terminal");
  await r.bridge.handleApi({ method: "GET" }, {}, new URL("http://x/api/v2/term/t1/nothing"), { sendJson }); assert.equal(res.code, 404);
  await r.ask({ type: "v2_term_open", id: "t1" }, "v2_term_snapshot"); r.msgs.length = 0;
  const other = path.join(r.dir, "other.jsonl"); fs.copyFileSync(r.transcript, other); r.append(other, { type: "user", uuid: "z", isSidechain: false, timestamp: "2026-11-15T04:00:00.000Z", message: { role: "user", content: "on the new account" } });
  r.t1.transcript = other; r.sync();
  const snap = r.msgs.find((m) => m.type === "v2_term_snapshot"); assert.ok(snap, "a new file means a fresh snapshot"); assert.equal(snap.items.length, 8); assert.equal(snap.items.at(-1).blocks[0].text, "on the new account");
});

test("send: text goes in as typed; images are saved and their paths put in front; refused while a question is open or the terminal is stopped", async () => {
  const r = rig();
  const [ack] = await r.ask({ type: "v2_term_send", id: "t1", text: "hello there", rid: 3 }, "v2_term_ack"); assert.deepEqual([ack.type, ack.op, ack.rid, ack.id], ["v2_term_ack", "send", 3, "t1"]); assert.deepEqual(r.calls.submit, [["t1", "hello there"]]);
  const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
  await r.ask({ type: "v2_term_send", id: "t1", text: "look", images: [{ mimeType: "image/png", data: png }] }, "v2_term_ack");
  const sent = r.calls.submit[1][1], m = /^\[image: (.+\.png)\]\nlook$/.exec(sent); assert.ok(m, sent); assert.ok(m[1].startsWith(path.join(r.dir, "term-images"))); assert.deepEqual([...fs.readFileSync(m[1])], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const err = async (msg, code) => { const [e] = await r.ask(msg, "v2_term_error"); assert.equal(e.code, code, JSON.stringify(e)); return e; };
  await err({ type: "v2_term_send", id: "t1", text: "x", images: [{ mimeType: "image/svg+xml", data: png }] }, "bad_request");
  await err({ type: "v2_term_send", id: "t1", text: "x", images: Array(5).fill({ mimeType: "image/png", data: png }) }, "bad_request");
  await err({ type: "v2_term_send", id: "t1", images: [{ mimeType: "image/png", data: "!!!" }] }, "bad_request");
  await err({ type: "v2_term_send", id: "t1", text: "  " }, "bad_request"); await err({ type: "v2_term_send", id: "nope", text: "x" }, "bad_request"); await err({ type: "v2_term_send", id: "t9", text: "x" }, "no_such_terminal");
  r.t1.needsInput = { type: "permission_prompt", message: "m", at: 1 }; await err({ type: "v2_term_send", id: "t1", text: "x" }, "busy"); r.t1.needsInput = null;
  r.t1.p = null; await err({ type: "v2_term_send", id: "t1", text: "x" }, "not_running"); assert.equal(r.calls.submit.length, 2);
  const e = await err({ type: "v2_term_bogus", id: "t1" }, "bad_request"); assert.match(e.error, /unknown/);
  assert.equal(r.bridge.handleWs({ type: "v2_sync" }, r.ctx), false, "not ours"); assert.equal(r.bridge.handleWs({ type: "saved" }, r.ctx), false);
});

test("answer: the bridge presses the digit the open dialog assigns to the choice", async () => {
  const r = rig(); r.t1.status = "busy"; r.t1.buf = SCREEN; r.t1.outTotal = 1; r.t1.needsInput = { type: "permission_prompt", message: "m", at: 1 };
  const keys = () => r.calls.write.map((w) => w[1]);
  const [a1] = await r.ask({ type: "v2_term_answer", id: "t1", choice: "allow_once", rid: 1 }, "v2_term_ack"); assert.equal(a1.n, 1); assert.deepEqual(keys(), ["1"]);
  r.t1.needsInput = { type: "permission_prompt", message: "m", at: 2 }; await r.ask({ type: "v2_term_answer", id: "t1", choice: "allow_task" }, "v2_term_ack"); assert.deepEqual(keys(), ["1", "2"]);
  r.t1.needsInput = { type: "permission_prompt", message: "m", at: 3 }; await r.ask({ type: "v2_term_answer", id: "t1", choice: "deny" }, "v2_term_ack"); assert.deepEqual(keys(), ["1", "2", "3"]);
  r.t1.needsInput = { type: "permission_prompt", message: "m", at: 4 }; await r.ask({ type: "v2_term_answer", id: "t1", choice: "option", n: 2 }, "v2_term_ack"); assert.deepEqual(keys(), ["1", "2", "3", "2"]);
  const err = async (m, code) => { const [e] = await r.ask({ type: "v2_term_answer", id: "t1", ...m }, "v2_term_error"); assert.equal(e.code, code, JSON.stringify(e)); };
  r.t1.needsInput = { type: "permission_prompt", message: "m", at: 5 };
  await err({ choice: "option", n: 9 }, "not_offered"); await err({ choice: "maybe" }, "bad_request"); assert.equal(keys().length, 4, "nothing was typed for a refused answer");
  r.t1.buf = "Allow this?\n❯ 1. Yes\n  2. No\n"; await err({ choice: "allow_task" }, "not_offered");
  r.t1.buf = "nothing on screen"; await err({ choice: "allow_once" }, "no_prompt");
  r.t1.needsInput = null; await err({ choice: "allow_once" }, "no_prompt");
});

test("interrupt: Escape, then the terminal is idle (Claude fires no Stop hook for an interrupt)", async () => {
  const r = rig(); r.t1.status = "busy"; r.t1.turnStart = 55; r.sync(); r.msgs.length = 0;
  await r.ask({ type: "v2_term_open", id: "t1" }, "v2_term_snapshot");
  const [ack] = await r.ask({ type: "v2_term_interrupt", id: "t1" }, "v2_term_ack"); assert.equal(ack.op, "interrupt"); assert.deepEqual(r.calls.write.at(-1), ["t1", "\x1b"]);
  assert.ok(await until(() => r.msgs.some((m) => m.type === "v2_term_status" && m.summary.status === "idle")), "a status message with idle follows"); assert.equal(r.t1.status, "idle");
});

test("create: account checked, folder only from a registered project or home, worktree via git, first message once ready", async () => {
  const gits = []; const git = async (args, cwd) => { gits.push([args, cwd]); if (args[0] === "rev-parse") return "C:\\work\\probe\n"; if (cwd && /notgit/.test(cwd)) throw new Error("fatal"); return ""; };
  const r = rig({ git });
  const err = async (m, code) => { const [e] = await r.ask({ type: "v2_term_create", ...m }, "v2_term_error"); assert.equal(e.code, code, JSON.stringify(e)); };
  await err({ project: "probe", account: "root" }, "unknown_account"); await err({ project: "nope", account: "personal" }, "bad_request"); await err({ cwd: "C:\\Windows", account: "personal" }, "bad_request"); await err({ account: "personal" }, "bad_request");
  const [c1] = await r.ask({ type: "v2_term_create", project: "probe", account: "work", model: "sonnet", permissionMode: "acceptEdits", name: "Fix it", text: "start here", rid: 4 }, "v2_term_created");
  assert.equal(c1.rid, 4); assert.equal(c1.terminal.id, "t2"); assert.equal(c1.terminal.account, "work"); assert.equal(c1.worktree, null);
  assert.deepEqual(r.calls.create[0], { cwd: "C:\\work\\probe", name: "Fix it", model: "sonnet", permissionMode: "acceptEdits", account: "work", source: "ui" });
  assert.ok(await until(() => r.calls.submit.length === 1)); assert.deepEqual(r.calls.submit[0], ["t2", "start here"]); assert.deepEqual(r.calls.ready, ["t2"]);
  await r.ask({ type: "v2_term_create", cwd: "C:\\work\\probe\\sub\\dir", account: "personal" }, "v2_term_created"); assert.equal(r.calls.create[1].cwd, path.resolve("C:\\work\\probe\\sub\\dir"));
  await r.ask({ type: "v2_term_create", project: "~", account: "" }, "v2_term_created"); assert.equal(r.calls.create[2].cwd, "C:\\Users\\me"); assert.equal(r.calls.create[2].account, "spare", "default account when none is given");
  const [c3] = await r.ask({ type: "v2_term_create", project: "probe", account: "personal", worktree: { name: "My Feature!" } }, "v2_term_created");
  const dest = path.join(r.dir, "wt", "my-feature"); assert.deepEqual(c3.worktree, { branch: "pi/my-feature", dir: dest }); assert.equal(r.calls.create[3].cwd, dest);
  assert.deepEqual(gits.at(-1), [["worktree", "add", "-b", "pi/my-feature", dest], "C:\\work\\probe"]);
  const [c4] = await r.ask({ type: "v2_term_create", project: "probe", account: "personal", worktree: true }, "v2_term_created"); assert.match(c4.worktree.branch, /^pi\/[0-9a-f]{6}$/);
  const rr = rig({ git: async () => { throw new Error("fatal: not a git repository"); } });
  const [e] = await rr.ask({ type: "v2_term_create", project: "probe", account: "personal", worktree: true }, "v2_term_error"); assert.equal(e.code, "not_git"); assert.equal(rr.calls.create.length, 0);
  const r3 = rig({ createThrows: Object.assign(new Error("permission mode must be one of ..."), { noRetry: true }) }); const [e3] = await r3.ask({ type: "v2_term_create", project: "probe", account: "personal", permissionMode: "bypassPermissions" }, "v2_term_error"); assert.equal(e3.code, "bad_request");
  const r4 = rig({ createThrows: new Error("too many running terminals (8)") }); const [e4] = await r4.ask({ type: "v2_term_create", project: "probe", account: "personal" }, "v2_term_error"); assert.equal(e4.code, "failed");
});

test("resume and stop pass through and report the status", async () => {
  const r = rig(); r.t1.p = null; r.t1.exitCode = 0; r.sync();
  const out = await r.ask({ type: "v2_term_resume", id: "t1" }, "v2_term_status"); assert.ok(out.some((m) => m.type === "v2_term_ack" && m.op === "resume")); assert.equal(r.calls.resume.length, 1);
  const out2 = await r.ask({ type: "v2_term_stop", id: "t1" }, "v2_term_status"); assert.equal(out2.find((m) => m.type === "v2_term_status").summary.status, "stopped"); assert.deepEqual(r.calls.kill, ["t1"]);
});

// ---- account swap
const post = async (r, id, body, method = "POST") => {
  const res = { code: 0, body: null }, needPost = (req, rs) => { if (req.method !== "POST") { res.code = 405; return false; } return true; };
  await r.bridge.handleApi({ method }, {}, new URL("http://x/api/v2/term/" + id + "/swap"), { sendJson: (_r, code, b) => { res.code = code; res.body = b; }, readJson: async () => body, needPost });
  return res;
};
test("swap: copy, stop, resume on the new account with the same id and session; a marker joins the stream; progress is broadcast", async () => {
  const r = rig(); await r.ask({ type: "v2_term_open", id: "t1" }, "v2_term_snapshot"); r.msgs.length = 0;
  const res = await post(r, "t1", { to: "work" });
  assert.equal(res.code, 200); assert.equal(res.body.ok, true); assert.deepEqual([res.body.id, res.body.from, res.body.to, res.body.resumed], ["t1", "personal", "work", true]); assert.equal(res.body.marker.type, "swap");
  assert.deepEqual(r.calls.copy, [["t1", "work"]]); assert.deepEqual(r.calls.kill, ["t1"]); assert.deepEqual(r.calls.resume, [["t1", "work"]], "resumed on the new account"); assert.equal(r.t1.account, "work"); assert.equal(r.t1.sid, SID);
  assert.deepEqual(r.sent.filter((m) => m.type === "v2_term_swap").map((m) => m.step), ["copying", "stopping", "resuming", "done"]);
  assert.ok(r.msgs.some((m) => m.type === "v2_term_items" && m.upserts[0].type === "swap" && m.upserts[0].to === "work"), "subscribers see the marker");
  const snap = r.bridge.snapshot("t1"); assert.equal(snap.items.at(-1).type, "swap"); assert.equal(snap.summary.account, "work");
});
test("swap: refused when the terminal is working or waiting, on the same account, an unknown account, or twice at once", async () => {
  const r = rig(); r.t1.status = "busy"; let res = await post(r, "t1", { to: "work" }); assert.deepEqual([res.code, res.body.code], [409, "busy"]);
  r.t1.status = "idle"; r.t1.needsInput = { type: "permission_prompt", message: "m", at: 1 }; res = await post(r, "t1", { to: "work" }); assert.equal(res.body.code, "busy"); r.t1.needsInput = null;
  res = await post(r, "t1", { to: "personal" }); assert.deepEqual([res.code, res.body.code], [400, "bad_request"]); res = await post(r, "t1", { to: "root" }); assert.equal(res.body.code, "unknown_account");
  res = await post(r, "t7", { to: "work" }); assert.equal(res.code, 404); res = await post(r, "t1", {}, "GET"); assert.equal(res.code, 405);
  assert.deepEqual(r.calls.copy, [], "nothing was touched"); assert.equal(r.t1.account, "personal");
  const [a, b] = await Promise.all([post(r, "t1", { to: "work" }), post(r, "t1", { to: "spare" })]); assert.ok([a.code, b.code].includes(409), "the second concurrent swap is refused");
});
test("swap: if the new account will not start, the terminal goes back to the old one and the error says so", async () => {
  const r = rig({ resumeExits: true }); const res = await post(r, "t1", { to: "work" });
  assert.deepEqual([res.code, res.body.ok, res.body.code], [500, false, "failed"]); assert.match(res.body.error, /back on personal/); assert.equal(r.t1.account, "personal");
  assert.deepEqual(r.calls.resume, [["t1", "work"], ["t1", "personal"]]); assert.ok(r.sent.some((m) => m.type === "v2_term_swap" && m.step === "failed" && m.error));
  const r2 = rig({ resumeThrows: new Error("too many running terminals") }); const res2 = await post(r2, "t1", { to: "work" }); assert.equal(res2.body.ok, false); assert.equal(r2.t1.account, "personal");
});
test("swap: no transcript to copy -> a fresh terminal on the new account that starts with a hand-off note (no history is invented)", async () => {
  const r = rig({ copyFails: true }); r.t1.lastPrompt = "ignored because the transcript has it";
  const res = await post(r, "t1", { to: "spare" });
  assert.equal(res.code, 200); assert.deepEqual([res.body.resumed, res.body.handoff, res.body.previousId, res.body.id], [false, true, "t1", "t2"]); assert.deepEqual(r.calls.kill, [], "the old terminal is left alone, still on its own account"); assert.equal(r.t1.account, "personal"); assert.ok(r.t1.p);
  assert.equal(res.body.carryOn, undefined, "the hand-off text is not sent back to the browser"); assert.deepEqual(r.calls.create[0].allowedTools, ["Bash(git:*)"], "the allowed tools carry over"); assert.deepEqual(r.calls.create[0].disallowedTools, ["WebFetch"]);
  assert.equal(r.calls.create[0].account, "spare"); assert.equal(r.calls.create[0].cwd, "C:\\work\\probe"); assert.equal(r.calls.resume.length, 0, "no resume: there is nothing to resume from");
  assert.ok(await until(() => r.calls.submit.length === 1)); const [id, text] = r.calls.submit[0]; assert.equal(id, "t2");
  assert.match(text, /account personal and is continuing on spare/); assert.match(text, /Create a file named probe\.txt/); assert.match(text, /I created `probe\.txt`/);
  assert.equal(r.bridge.snapshot("t2").items.at(-1).to, "spare", "the marker is on the new terminal");
});
test("swap (user): the target must be logged in and under the limit; nothing is touched when it is not; no prompt is typed for a user move", async () => {
  const r = rig({ usage: async () => [{ name: "work", percent: 20, loggedIn: false }, { name: "spare", percent: 95, loggedIn: true }, { name: "personal", percent: 10, loggedIn: true }] });
  let res = await post(r, "t1", { to: "work" }); assert.deepEqual([res.code, res.body.code], [409, "not_logged_in"]); assert.match(res.body.error, /not logged in/);
  res = await post(r, "t1", { to: "spare" }); assert.deepEqual([res.code, res.body.code], [409, "over_limit"]); assert.match(res.body.error, /95% of its limit/);
  assert.deepEqual(r.calls.copy, []); assert.deepEqual(r.calls.kill, []); assert.equal(r.sent.filter((m) => m.type === "v2_term_swap").length, 0, "a refusal broadcasts no steps");
  const r2 = rig({ usage: async () => [{ name: "work", percent: 20, loggedIn: true }] }); res = await post(r2, "t1", { to: "work" }); assert.equal(res.code, 200);
  assert.deepEqual(r2.calls.submit, [], "reason user: no carry-on prompt"); assert.ok(r2.sent.filter((m) => m.type === "v2_term_swap").every((m) => m.reason === "user"));
  assert.deepEqual([r2.t1.allowedTools, r2.t1.disallowedTools], [["Bash(git:*)"], ["WebFetch"]], "the same terminal keeps its tools");
});
test("swap route with reason guard goes through the guard (its phases, its refusals); an empty `to` is the guard's 'stay'; other reasons are refused", async () => {
  const seen = []; const guard = { choose: async (id, to) => { seen.push([id, to]); if (to === "nobody") throw Object.assign(new Error("unknown account"), { code: "unknown_account" }); return to ? { ok: true, id, from: "personal", to, resumed: true, handoff: false } : { ok: true, declined: true }; } };
  const r = rig({ guard });
  let res = await post(r, "t1", { to: "work", reason: "guard" }); assert.equal(res.code, 200); assert.deepEqual(res.body, { ok: true, id: "t1", from: "personal", to: "work", resumed: true, handoff: false });
  res = await post(r, "t1", { to: "", reason: "guard" }); assert.deepEqual([res.code, res.body.declined], [200, true]);
  res = await post(r, "t1", { to: "nobody", reason: "guard" }); assert.deepEqual([res.code, res.body.code], [400, "unknown_account"]);
  assert.deepEqual(seen, [["t1", "work"], ["t1", ""], ["t1", "nobody"]]); assert.deepEqual(r.calls.copy, [], "the bridge itself did not move anything");
  for (const reason of ["rate_limit", "not_logged_in", "root"]) { res = await post(r, "t1", { to: "work", reason }); assert.deepEqual([res.code, res.body.code], [400, "bad_request"], reason + " is not a browser reason"); }
  const off = await post(rig(), "t1", { to: "work", reason: "guard" }); assert.deepEqual([off.code, off.body.code], [409, "no_prompt"], "no guard configured");
});
test("swap of a stopped terminal only moves it; Resume starts it on the new account", async () => {
  const r = rig(); r.t1.p = null; r.sync(); const res = await post(r, "t1", { to: "work" });
  assert.equal(res.body.resumed, false); assert.equal(r.t1.account, "work"); assert.equal(r.calls.resume.length, 0); assert.equal(r.calls.kill.length, 0);
});

test("start() polls on its own and stop() lets go of the terminals", async () => {
  const r = rig(); r.bridge.start(); r.t1.status = "busy"; assert.ok(await until(() => r.sent.some((m) => m.status === "running")), "picked up without a manual tick");
  r.bridge.stop(); assert.equal(r.t1.subs.size, 0);
  const n = r.sent.length; r.t1.status = "idle"; await new Promise((x) => setTimeout(x, 120)); assert.equal(r.sent.length, n);
});
