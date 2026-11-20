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
  const calls = { perm: [], write: [], submit: [], create: [], resume: [], kill: [], copy: [], ready: [], remove: [], typed: [], model: [], mode: [], resumeOpts: [] }, T = new Map();
  const mk = (id, o = {}) => ({ id, name: "probe", cwd: "C:\\work\\probe", status: "idle", needsInput: null, p: { pid: 42 }, pid: 42, buf: "", outTotal: 0, subs: new Set(), eventsFile, transcript, account: "personal", model: "", permissionMode: "default",
    source: "ui", createdAt: 1000, lastActiveAt: null, turns: 2, sid: SID, exitCode: null, turnStart: 0, sessionStarted: true, lastPrompt: "", lastText: "", ...o });
  const t1 = mk("t1", { allowedTools: ["Bash(git:*)"], disallowedTools: ["WebFetch"] }); T.set("t1", t1);
  const terms = {
    get: (id) => T.get(id) || null, list: () => [...T.values()].map(terms.info),
    screenLines: over.screen ? () => over.screen() : undefined,      // the emulator's rows (a test passes `screen`); without it the bridge reads the raw bytes as before
    info: (t) => ({ id: t.id, name: t.name, cwd: t.cwd, status: t.status, model: t.model, permissionMode: t.permissionMode, account: t.account, pid: t.pid, source: t.source, createdAt: t.createdAt, lastActiveAt: t.lastActiveAt, turns: t.turns, sid: t.sid, exitCode: t.exitCode, live: !!t.p }),
    // the verbs terminals.js offers for state (the bridge never assigns to a terminal record): same rules as the real ones
    interrupt: (id, opts = {}) => {
      calls.write.push([id, "\x1b"]); const t = T.get(id); if (!t || !t.p) return false;
      if (opts.person) { t.needsInput = null; t.interruptedAt = Date.now(); }
      const ts = t.turnStart; const tm = setTimeout(() => { if (t.p && t.status === "busy" && t.turnStart === ts && !over.interruptNoSettle) { t.status = "idle"; t.needsInput = null; } if (opts.onSettled) opts.onSettled(); }, opts.settleMs != null ? opts.settleMs : 2000); tm.unref();       // interruptNoSettle: Claude is slow to stop (a long tool), so no idle follows
      return true;
    },
    takeInterrupted: (id) => { const t = T.get(id); if (!t || !t.interruptedAt) return false; t.interruptedAt = 0; return true; },
    flagNeeds: (id, flag) => { const t = T.get(id); if (!t || t.needsInput || !flag) return false; t.needsInput = flag; return true; },
    clearNeeds: (id, o = {}) => { const t = T.get(id); if (!t || !t.needsInput || (o.screenOnly && !/^screen_/.test(String(t.needsInput.type)))) return false; t.needsInput = null; return true; },
    permRequest: (id) => (T.get(id) || {}).permReq || null,      // a request the PermissionRequest hook is holding (terminal-perm.js)
    answerPermission: (id, o) => { calls.perm.push([id, o]); const t = T.get(id); if (!t || !t.permReq) return false; t.permReq = null; t.needsInput = null; return true; },
    setChanging: (id, on) => { const t = T.get(id); if (t) t.changing = !!on; },
    write: (id, d, opts = {}) => { calls.write.push([id, d]); const t = T.get(id); if (!t || !t.p) return false; if (!opts.keepNeeds) t.needsInput = null; if (d === "1" && t.dialogOpen) { t.dialogOpen = false; const s = "  ⎿  Set model to Sonnet 5.5 and saved as your default\r\n"; t.buf += s; t.outTotal += s.length; } return true; },
    submit: async (id, text) => { calls.submit.push([id, text]); },
    typeLine: async (id, text) => {
      calls.typed.push([id, text]);
      const t = T.get(id), put = (s) => { t.buf += s; t.outTotal += s.length; };
      if (over.modelNoConfirm) return;                                                                                                  // Claude Code said nothing (the line was not taken)
      if (over.modelUnknown) return put("Unknown model: " + text.slice(7) + "\r\n");
      if (over.modelDialog) { t.dialogOpen = true; put("Switch model?\r\nThis conversation is cached for the current model.\r\n  ❯ 1. Yes, switch to Sonnet 5.5\r\n    2. No, go back\r\n"); }      // what Claude Code asks once the conversation has history
      else put("  ⎿  Set model to " + text.slice(7) + " and saved as your default for new sessions\r\n");
    },
    setModel: (id, m) => { calls.model.push([id, m]); T.get(id).model = m; return true; },
    setPermissionMode: (id, m) => { calls.mode.push([id, m]); T.get(id).permissionMode = m; return true; },
    create: (c) => { calls.create.push(c); if (over.createThrows) throw over.createThrows; const t = mk("t" + (T.size + 1), { cwd: c.cwd, account: c.account, name: c.name || "n", transcript: null, turns: 0, sid: "new-sid", allowedTools: c.allowedTools, disallowedTools: c.disallowedTools }); T.set(t.id, t); return t; },
    setAccount: (id, a) => { T.get(id).account = a; return true; },
    resume: (id, opts) => { calls.resume.push([id, T.get(id).account]); calls.resumeOpts.push(opts || null); if (over.resumeThrows) throw over.resumeThrows; const t = T.get(id); t.p = over.resumeExits && calls.resume.length === 1 ? null : { pid: 43 }; if (!t.p) t.exitCode = 1; t.sessionStarted = false; return t; },
    kill: (id) => { calls.kill.push(id); const t = T.get(id); if (over.killStays) return true; t.p = null; t.killed = true; return true; },       // killStays: the process ignores the kill
    remove: (id) => { calls.remove.push(id); for (const s of (T.get(id) || { subs: [] }).subs) { try { s({ type: "gone" }); } catch {} } return T.delete(id); },
    copyTranscript: (id, to) => { calls.copy.push([id, to]); return over.copyFails ? { ok: false, error: "no transcript yet" } : { ok: true, file: "x", sid: SID }; },
    waitReady: async (t) => { calls.ready.push(t.id); if (!t.p) throw Object.assign(new Error("exited"), { code: "exited" }); if (over.waitCode) throw Object.assign(new Error("not logged in"), { code: over.waitCode }); t.sessionStarted = true; },
    accounts: async () => ["spare", "work", "personal"].map((name) => ({ name, loggedIn: true })),
  };
  const sent = [], pushed = [];
  const bridge = B.createBridge({ terms, dataDir: dir, projScan: () => [{ name: "probe", path: "C:\\work\\probe" }, { name: "other", path: "C:\\work\\other" }], bcast: (o) => sent.push(o), push: { notify: (n) => { pushed.push(n); return Promise.resolve({}); } },
    home: "C:\\Users\\me", accounts: ["spare", "work", "personal"], createAccounts: over.createAccounts, attachments: over.attachments, piHistory: over.piHistory, dirExists: over.dirExists, defaultAccount: () => "spare", formOpts: over.formOpts, formHoldMs: over.formHoldMs, pollMs: 50, interruptMs: 30, forceWaitMs: 300, modelSettleMs: 0, modelDialogMs: 500, restartStopMs: 400, worktreeRoot: path.join(dir, "wt"), git: over.git, guard: over.guard, usage: over.usage, log: () => {} });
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

test("send after Stop: the input box is cleared first (Claude Code puts a prompt stopped before its answer back into the box); a plain send clears nothing", async () => {
  const r = rig(); r.t1.status = "busy"; r.t1.turnStart = 55; r.sync();
  await r.ask({ type: "v2_term_interrupt", id: "t1" }, "v2_term_ack"); r.t1.status = "idle";
  await r.ask({ type: "v2_term_send", id: "t1", text: "next", rid: 1 }, "v2_term_ack");
  assert.deepEqual(r.calls.write.slice(-2), [["t1", "\x1b"], ["t1", "\x15"]]); assert.deepEqual(r.calls.submit.at(-1), ["t1", "next"]);
  await r.ask({ type: "v2_term_send", id: "t1", text: "again", rid: 2 }, "v2_term_ack"); assert.equal(r.calls.write.filter(([, k]) => k === "\x15").length, 1, "only once per Stop");
});

test("send with force while Claude is working: Escape once, wait for idle, clear the box (Ctrl+U), then the message; the ack says it interrupted", async () => {
  const r = rig(); r.t1.status = "busy"; r.t1.turnStart = 55; r.sync();
  const [ack] = await r.ask({ type: "v2_term_send", id: "t1", text: "do this instead", force: true, rid: 1 }, "v2_term_ack");
  assert.equal(ack.interrupted, true); assert.equal(r.t1.status, "idle");
  assert.deepEqual(r.calls.write.filter(([, k]) => k === "\x1b" || k === "\x15"), [["t1", "\x1b"], ["t1", "\x15"]], "one Escape, then the clear: never two Escapes (a double Escape opens Claude Code's rewind)");
  assert.deepEqual(r.calls.submit.at(-1), ["t1", "do this instead"]);
});

test("send with force when Claude is already idle (the turn ended between the click and the send): no Escape, no clear, just the message", async () => {
  const r = rig();
  const [ack] = await r.ask({ type: "v2_term_send", id: "t1", text: "hello", force: true, rid: 1 }, "v2_term_ack");
  assert.ok(!ack.interrupted); assert.equal(r.calls.write.filter(([, k]) => k === "\x1b" || k === "\x15").length, 0); assert.deepEqual(r.calls.submit.at(-1), ["t1", "hello"]);
});

test("send with force never presses Escape over an open prompt (Escape would answer it with a denial): refused as busy, nothing typed", async () => {
  const r = rig(); r.t1.status = "busy"; r.t1.needsInput = { type: "permission_prompt", message: "Claude needs your permission", at: 9 }; r.sync();
  const [e] = await r.ask({ type: "v2_term_send", id: "t1", text: "x", force: true, rid: 1 }, "v2_term_error");
  assert.equal(e.code, "busy"); assert.equal(r.calls.write.length, 0); assert.equal(r.calls.submit.length, 0);
});

test("send with force: if Claude does not stop in time the message is NOT typed (busy), and no second Escape is sent", async () => {
  const r = rig({ interruptNoSettle: true }); r.t1.status = "busy"; r.t1.turnStart = 55; r.sync();
  const [e] = await r.ask({ type: "v2_term_send", id: "t1", text: "x", force: true, rid: 1 }, "v2_term_error");
  assert.equal(e.code, "busy"); assert.match(e.error || e.message || "", /did not stop/i);
  assert.equal(r.calls.submit.length, 0); assert.equal(r.calls.write.filter(([, k]) => k === "\x1b").length, 1);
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

// ---- create, as the new-chat screen uses it: images, attachments, plan mode, models
const A = require("../v2/attachments");
const { PNG } = require("./helpers/png");

test("create with images: they are saved under term-images and the first message names them in front of the text; a bad image creates nothing", async () => {
  const r = rig();
  await r.ask({ type: "v2_term_create", project: "probe", account: "work", text: "what is this?", images: [{ mimeType: "image/png", data: PNG }] }, "v2_term_created");
  assert.ok(await until(() => r.calls.submit.length === 1));
  const [id, sent] = r.calls.submit[0], m = /^\[image: (.+\.png)\]\nwhat is this\?$/.exec(sent); assert.equal(id, "t2"); assert.ok(m, sent);
  assert.ok(m[1].startsWith(path.join(r.dir, "term-images")) && path.basename(m[1]).startsWith("new-"), "saved before the terminal has an id"); assert.ok(fs.statSync(m[1]).size > 0);
  await r.ask({ type: "v2_term_create", project: "probe", account: "work", images: [{ mimeType: "image/png", data: PNG }] }, "v2_term_created");
  assert.ok(await until(() => r.calls.submit.length === 2)); assert.match(r.calls.submit[1][1], /^\[image: .+\.png\]$/, "an image alone is still a first message");
  const [e] = await r.ask({ type: "v2_term_create", project: "probe", account: "work", text: "x", images: [{ mimeType: "image/svg+xml", data: PNG }] }, "v2_term_error");
  assert.equal(e.code, "bad_request"); assert.equal(r.calls.create.length, 2, "refused before a terminal was made");
  const [e2] = await r.ask({ type: "v2_term_create", project: "probe", account: "work", images: Array(5).fill({ mimeType: "image/png", data: PNG }) }, "v2_term_error"); assert.equal(e2.code, "bad_request");
});

test("create with attachments: the ticks are kept under chat:<terminal id>, and what applies (chat, project, everywhere) goes in front of the first message", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-att-")), store = A.createStore({ file: path.join(dir, "attachments.json") });
  store.setItem("project:probe", "skill", "ui-check", "on"); store.setItem("everywhere", "memory", "pi-web notes", "on");
  const r = rig({ attachments: store });
  const [c] = await r.ask({ type: "v2_term_create", project: "probe", account: "personal", text: "do it", attach: [{ type: "skill", id: "tdd", mode: "on" }, { type: "bogus", id: "x", mode: "on" }, { type: "skill", id: "bad", mode: "maybe" }] }, "v2_term_created");
  assert.equal(c.terminal.id, "t2"); assert.deepEqual(store.get()["chat:t2"], [{ type: "skill", id: "tdd", mode: "on" }], "only well-formed items are kept");
  assert.ok(await until(() => r.calls.submit.length === 1));
  const sent = r.calls.submit[0][1]; assert.ok(sent.endsWith("\n\ndo it"), sent);
  assert.match(sent, /^\[pi-web\] Attached to this chat\. skills: tdd, ui-check; memory: pi-web notes\./, "chat and project and everywhere ticks all apply");
  await r.ask({ type: "v2_term_create", project: "other", account: "personal", text: "elsewhere" }, "v2_term_created");
  assert.ok(await until(() => r.calls.submit.length === 2)); assert.match(r.calls.submit[1][1], /^\[pi-web\] Attached to this chat\. memory: pi-web notes\.[^\n]*\n\nelsewhere$/, "another project only gets what applies there");
  const none = rig({ attachments: A.createStore({ file: path.join(dir, "empty.json") }) });
  await none.ask({ type: "v2_term_create", project: "probe", account: "personal", text: "plain" }, "v2_term_created"); assert.ok(await until(() => none.calls.submit.length === 1)); assert.equal(none.calls.submit[0][1], "plain", "nothing attached, nothing added");
});

test("create: plan first is permissionMode plan, the default is 'default', models are passed as given (Claude aliases, Z.ai ids on the glm account)", async () => {
  const r = rig({ createAccounts: ["spare", "work", "personal", "glm"] });
  await r.ask({ type: "v2_term_create", project: "probe", account: "work", model: "haiku", permissionMode: "plan", text: "plan it" }, "v2_term_created");
  assert.equal(r.calls.create[0].permissionMode, "plan"); assert.equal(r.calls.create[0].model, "haiku");
  const [c] = await r.ask({ type: "v2_term_create", project: "probe", account: "glm", model: "glm-5.3-highspeed" }, "v2_term_created");
  assert.equal(r.calls.create[1].account, "glm"); assert.equal(r.calls.create[1].model, "glm-5.3-highspeed"); assert.equal(r.calls.create[1].permissionMode, "default"); assert.equal(c.terminal.account, "glm");
  await r.ask({ type: "v2_term_create", project: "probe", account: "glm", model: "glm-5.2-highspeed" }, "v2_term_created"); assert.equal(r.calls.create[2].model, "glm-5.2-highspeed");
  const plain = rig(); const [e] = await plain.ask({ type: "v2_term_create", project: "probe", account: "glm" }, "v2_term_error"); assert.equal(e.code, "unknown_account", "a server that does not offer glm refuses it");
});

test("create: a reused terminal id never inherits the ticks of the chat that had it; ticks with no first message stay saved and send nothing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-reuse-")), store = A.createStore({ file: path.join(dir, "attachments.json") });
  store.setItem("chat:t2", "skill", "stale", "on");                       // left over from a removed terminal whose id comes round again
  const r = rig({ attachments: store });
  await r.ask({ type: "v2_term_create", project: "probe", account: "personal", text: "fresh" }, "v2_term_created");
  assert.equal(store.get()["chat:t2"], undefined, "the stale scope is cleared when t2 is made again");
  assert.ok(await until(() => r.calls.submit.length === 1)); assert.equal(r.calls.submit[0][1], "fresh", "and its ticks do not reach the new chat's first message");
  await r.ask({ type: "v2_term_create", project: "probe", account: "personal", attach: [{ type: "skill", id: "tdd", mode: "on" }] }, "v2_term_created");
  assert.deepEqual(store.get()["chat:t3"], [{ type: "skill", id: "tdd", mode: "on" }], "ticks are kept with no message"); await new Promise((x) => setTimeout(x, 40)); assert.equal(r.calls.submit.length, 1, "nothing was typed into the terminal");
});

test("create: images are saved before a worktree or a terminal exists; a failure after that removes the terminal, the worktree and its branch, the ticks and the files", async () => {
  const gits = []; const git = async (args, cwd) => { gits.push(args.join(" ")); if (args[0] === "rev-parse") return "C:\\work\\probe\n"; return ""; };
  const imgDir = (r) => path.join(r.dir, "term-images"), imgs = (r) => (fs.existsSync(imgDir(r)) ? fs.readdirSync(imgDir(r)) : []);
  // 1. the images cannot be written: nothing else was started
  const r1 = rig({ git }); fs.writeFileSync(imgDir(r1), "a file where the folder should be");
  const [e1] = await r1.ask({ type: "v2_term_create", project: "probe", account: "personal", worktree: true, images: [{ mimeType: "image/png", data: PNG }] }, "v2_term_error");
  assert.equal(e1.code, "failed"); assert.equal(r1.calls.create.length, 0); assert.deepEqual(gits, [], "no git call at all, so no worktree");
  // 2. the terminal cannot start: the worktree and the branch go, and so do the saved images
  const r2 = rig({ git, createThrows: new Error("too many running terminals (8)") });
  const [e2] = await r2.ask({ type: "v2_term_create", project: "probe", account: "personal", worktree: { name: "wt-a" }, images: [{ mimeType: "image/png", data: PNG }] }, "v2_term_error");
  assert.equal(e2.code, "failed"); assert.deepEqual(imgs(r2), [], "the image files are removed");
  assert.ok(gits.some((g) => /^worktree add -b pi\/wt-a /.test(g))); assert.ok(gits.some((g) => /^worktree remove --force .*wt-a$/.test(g)), gits.join(" | ")); assert.ok(gits.includes("branch -D pi/wt-a"));
  // 3. the ticks cannot be saved: the terminal is removed (not just killed), with its worktree and files
  gits.length = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-fail-")), real = A.createStore({ file: path.join(dir, "attachments.json") });
  const store = { get: real.get, replaceScope: (s, items) => { if (items.length) throw new Error("disk full"); return real.replaceScope(s, items); } };
  const r3 = rig({ git, attachments: store });
  const [e3] = await r3.ask({ type: "v2_term_create", project: "probe", account: "personal", worktree: { name: "wt-b" }, text: "x", attach: [{ type: "skill", id: "tdd", mode: "on" }], images: [{ mimeType: "image/png", data: PNG }] }, "v2_term_error");
  assert.equal(e3.code, "failed"); assert.match(e3.error, /could not save the attachments: disk full/);
  assert.deepEqual(r3.calls.remove, ["t2"], "removed, so no ghost terminal"); assert.equal(r3.T.has("t2"), false); assert.deepEqual(imgs(r3), []);
  assert.ok(gits.some((g) => /^worktree remove --force .*wt-b$/.test(g))); assert.ok(gits.includes("branch -D pi/wt-b")); assert.equal(r3.calls.submit.length, 0);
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

test("swap (user) with carryOn:true carries the last message on after the move; the carry-on flag must be exactly true", async () => {
  const usage = async () => [{ name: "work", percent: 20, loggedIn: true }];
  const r = rig({ usage }); const res = await post(r, "t1", { to: "work", carryOn: true }); assert.equal(res.code, 200); assert.equal(res.body.carryOn, undefined, "the prompt text stays on the server");
  assert.ok(await until(() => r.calls.submit.length === 1)); assert.equal(r.calls.submit[0][0], "t1"); assert.match(r.calls.submit[0][1], /swapped for the work account/); assert.match(r.calls.submit[0][1], /last message/);
  const r2 = rig({ usage }); await post(r2, "t1", { to: "work", carryOn: "yes" }); await new Promise((x) => setTimeout(x, 60)); assert.deepEqual(r2.calls.submit, [], "only the boolean true counts");
});

test("model chip: /model <alias> is typed into an idle terminal (Claude aliases for Claude, glm ids for glm), the terminal remembers it, and a busy one is refused", async () => {
  const r = rig(); r.sync();
  let m = await r.ask({ type: "v2_term_model", id: "t1", model: "haiku", rid: 1 }, "v2_term_ack"); assert.equal(m[0].op, "model"); assert.equal(m[0].changed, true);
  assert.deepEqual(r.calls.typed, [["t1", "/model haiku"]]); assert.deepEqual(r.calls.model, [["t1", "haiku"]]); assert.equal(r.t1.model, "haiku");
  m = await r.ask({ type: "v2_term_model", id: "t1", model: "haiku", rid: 2 }, "v2_term_ack"); assert.equal(m[0].changed, false); assert.equal(r.calls.typed.length, 1, "already on it: nothing typed");
  m = await r.ask({ type: "v2_term_model", id: "t1", model: "glm-5.3", rid: 3 }, "v2_term_error"); assert.match(m[0].error, /not a model a Claude terminal accepts/);
  m = await r.ask({ type: "v2_term_model", id: "t1", model: "haiku; rm -rf", rid: 4 }, "v2_term_error"); assert.equal(m[0].code, "bad_request");
  r.t1.status = "busy"; r.sync(); m = await r.ask({ type: "v2_term_model", id: "t1", model: "opus", rid: 5 }, "v2_term_error"); assert.equal(m[0].code, "busy"); assert.match(m[0].error, /Claude is working/);
  assert.equal(r.calls.typed.length, 1, "nothing typed into a busy terminal");
  r.t1.status = "idle"; r.t1.needsInput = { at: 1, type: "permission_prompt", message: "x" }; r.sync(); m = await r.ask({ type: "v2_term_model", id: "t1", model: "opus", rid: 6 }, "v2_term_error"); assert.match(m[0].error, /waiting for your answer/);
  r.t1.needsInput = null; r.t1.p = null; r.sync(); m = await r.ask({ type: "v2_term_model", id: "t1", model: "opus", rid: 7 }, "v2_term_error"); assert.equal(m[0].code, "not_running");
});

test("model chip: Claude Code's 'Switch model?' question (a conversation with history) is answered Yes, because the person already chose; an old dialog left in the buffer is not pressed again", async () => {
  const r = rig({ modelDialog: true }); r.sync(); r.t1.buf = "Switch model?\r\n  ❯ 1. Yes, switch to Opus 5.5\r\n    2. No, go back\r\n"; r.t1.outTotal = r.t1.buf.length;     // a stale one from earlier
  const m = await r.ask({ type: "v2_term_model", id: "t1", model: "sonnet", rid: 1 }, "v2_term_ack"); assert.equal(m[0].changed, true);
  assert.deepEqual(r.calls.write, [["t1", "1"]], "exactly one digit, for the new dialog");
  const plain = rig(); plain.sync(); await plain.ask({ type: "v2_term_model", id: "t1", model: "sonnet", rid: 1 }, "v2_term_ack"); assert.deepEqual(plain.calls.write, [], "no dialog (an empty conversation): nothing pressed");
});

test("mode chip: the same terminal is stopped and resumed with the new permission mode; busy is refused; a failed restart goes back to the old mode", async () => {
  const r = rig(); r.sync();
  let m = await r.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_ack"); assert.equal(m[0].mode, "plan"); assert.equal(m[0].restarted, true);
  assert.deepEqual(r.calls.mode, [["t1", "plan"]]); assert.deepEqual(r.calls.kill, ["t1"]); assert.deepEqual(r.calls.resume, [["t1", "personal"]], "the same id, the same account"); assert.deepEqual(r.calls.resumeOpts, [{ fresh: false }]);
  assert.equal(r.T.size, 1, "no second terminal"); assert.ok(r.t1.p, "running again"); assert.equal(r.calls.create.length, 0);
  m = await r.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 2 }, "v2_term_ack"); assert.equal(m[0].restarted, false, "already in that mode: no restart"); assert.equal(r.calls.kill.length, 1);
  m = await r.ask({ type: "v2_term_mode", id: "t1", mode: "auto", rid: 3 }, "v2_term_error"); assert.match(m[0].error, /mode must be one of/);
  r.t1.status = "busy"; r.sync(); m = await r.ask({ type: "v2_term_mode", id: "t1", mode: "default", rid: 4 }, "v2_term_error"); assert.equal(m[0].code, "busy"); assert.equal(r.calls.kill.length, 1, "a working terminal is never restarted");
  r.t1.status = "idle"; r.sync();
  const bad = rig({ resumeExits: true }); bad.sync();                                         // the first resume exits at once (claude would not start in that mode)
  m = await bad.ask({ type: "v2_term_mode", id: "t1", mode: "acceptEdits", rid: 1 }, "v2_term_error"); assert.match(m[0].error, /could not restart in acceptEdits mode/); assert.match(m[0].error, /back in default mode/);
  assert.equal(bad.t1.permissionMode, "default"); assert.ok(bad.t1.p, "started again in the old mode"); assert.equal(bad.calls.resume.length, 2);
});

test("mode chip on a stopped terminal only records the mode for the next start; a terminal with no conversation yet restarts as a fresh start of the same terminal", async () => {
  const r = rig(); r.t1.p = null; r.sync();
  const m = await r.ask({ type: "v2_term_mode", id: "t1", mode: "acceptEdits", rid: 1 }, "v2_term_ack"); assert.equal(m[0].restarted, false); assert.equal(r.t1.permissionMode, "acceptEdits"); assert.equal(r.calls.resume.length, 0); assert.equal(r.calls.kill.length, 0);
  const e = rig(); e.t1.transcript = null; e.sync();
  await e.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_ack"); assert.deepEqual(e.calls.resumeOpts, [{ fresh: true }], "nothing to --resume yet: same terminal, new start");
});

// ---- review fixes
test("model chip: the change is recorded and acked only when Claude Code confirmed it (Set model to ...); otherwise an error and the recorded model is untouched", async () => {
  const none = rig({ modelNoConfirm: true }); none.sync();
  let m = await none.ask({ type: "v2_term_model", id: "t1", model: "opus", rid: 1 }, "v2_term_error"); assert.equal(m[0].code, "failed"); assert.match(m[0].error, /model was not changed/);
  assert.deepEqual(none.calls.model, [], "nothing recorded"); assert.equal(none.t1.model, "");
  const unk = rig({ modelUnknown: true }); unk.sync();
  m = await unk.ask({ type: "v2_term_model", id: "t1", model: "opus", rid: 1 }, "v2_term_error"); assert.match(m[0].error, /Unknown model/); assert.deepEqual(unk.calls.model, []);
  const ok = rig(); ok.sync(); m = await ok.ask({ type: "v2_term_model", id: "t1", model: "opus", rid: 1 }, "v2_term_ack"); assert.equal(m[0].changed, true); assert.deepEqual(ok.calls.model, [["t1", "opus"]]);
  const dlg = rig({ modelDialog: true }); dlg.sync(); await dlg.ask({ type: "v2_term_model", id: "t1", model: "sonnet", rid: 1 }, "v2_term_ack"); assert.deepEqual(dlg.calls.model, [["t1", "sonnet"]], "the question was answered and then confirmed");
});

test("while a model or mode change is in flight nothing else types into the terminal: send, answer and interrupt are refused, and the guard is told (t.changing)", async () => {
  const r = rig({ modelNoConfirm: true, guardless: true }); r.sync(); let seenChanging = null;
  const pending = r.ask({ type: "v2_term_model", id: "t1", model: "opus", rid: 1 }, "v2_term_error");          // runs for modelDialogMs (150 ms) before it gives up
  await new Promise((x) => setTimeout(x, 30)); seenChanging = r.t1.changing;
  for (const [type, extra] of [["v2_term_send", { text: "hi" }], ["v2_term_interrupt", {}], ["v2_term_answer", { choice: "allow_once" }]]) {
    const m = await r.ask({ type, id: "t1", rid: type, ...extra }, "v2_term_error"); assert.equal(m[0].code, "busy", type); assert.match(m[0].error, /changing its model or mode/, type);
  }
  assert.equal(seenChanging, true, "the guard can see it"); assert.deepEqual(r.calls.submit, []);
  assert.ok(await until(() => r.t1.changing === false, 3000), "released afterwards"); await pending;
  const after = await r.ask({ type: "v2_term_send", id: "t1", text: "hi", rid: 9 }, "v2_term_ack"); assert.equal(after[0].op, "send");
});

test("a message is refused while the usage guard is pausing, compacting or moving the terminal (the page keeps it queued and retries); choose and no guard let it through", async () => {
  const r = rig(); r.sync();
  for (const phase of ["pausing", "compacting", "moving"]) {
    r.t1.guard = { phase }; const m = await r.ask({ type: "v2_term_send", id: "t1", text: "hi", rid: phase }, "v2_term_error"); assert.equal(m[0].code, "busy", phase); assert.match(m[0].error, /usage guard/);
  }
  assert.deepEqual(r.calls.submit, []);
  r.t1.guard = { phase: "choose" }; const ok = await r.ask({ type: "v2_term_send", id: "t1", text: "while you decide", rid: 2 }, "v2_term_ack"); assert.equal(ok[0].op, "send");
  r.t1.guard = { phase: "compacting" }; const mm = await r.ask({ type: "v2_term_model", id: "t1", model: "opus", rid: 3 }, "v2_term_error"); assert.equal(mm[0].code, "busy"); assert.deepEqual(r.calls.typed, [], "no /model typed over the guard's /compact");
});

test("mode chip failures say what is really running: old process would not stop (still the old mode), new process up but signed out (the new mode stands), new process died (old mode, started again)", async () => {
  const stuck = rig({ killStays: true }); stuck.sync();
  let m = await stuck.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_error");
  assert.match(m[0].error, /did not stop, so it is still running in default mode/); assert.doesNotMatch(m[0].error, /back in/); assert.equal(stuck.t1.permissionMode, "default", "recorded mode = running mode"); assert.equal(stuck.calls.resume.length, 0, "no second process started over the first"); assert.equal(stuck.t1.changing, false);
  const login = rig({ waitCode: "not_logged_in" }); login.sync();
  m = await login.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_error");
  assert.match(m[0].error, /restarted in plan mode, but personal is signed out/); assert.doesNotMatch(m[0].error, /back in default/); assert.equal(login.t1.permissionMode, "plan", "the process runs with --permission-mode plan: that is what is recorded"); assert.ok(login.t1.p); assert.equal(login.calls.resume.length, 1);
  const died = rig({ resumeExits: true }); died.sync();
  m = await died.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_error");
  assert.match(m[0].error, /could not restart in plan mode/); assert.match(m[0].error, /back in default mode/); assert.equal(died.t1.permissionMode, "default"); assert.ok(died.t1.p); assert.equal(died.calls.resume.length, 2);
  const dead = rig({ resumeExits: true, resumeThrowsSecond: true }); dead.sync();
  const origResume = dead.terms.resume; let n = 0; dead.terms.resume = (id, o) => { if (++n === 2) throw new Error("no slots"); return origResume(id, o); };
  m = await dead.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_error"); assert.match(m[0].error, /the terminal is stopped, press Resume/); assert.equal(dead.t1.permissionMode, "default");
});

// ---- "Continue in Claude Code" on an earlier pi chat (pi-history.js): a NEW terminal that starts with a hand-off note
const PI_CHAT = (over = {}) => ({ id: "2026-11-13T00-21-51-349Z_aaaa1111", name: "Fix the login page", cwd: "C:\\work\\probe\\sub", model: "sonnet", account: "work", at: 1, messages: [
  { role: "user", content: [{ type: "text", text: "the login page 500s on submit" }] },
  { role: "assistant", content: [{ type: "text", text: "I will look at the handler." }, { type: "toolCall", id: "c1", name: "bash", arguments: "{\"command\":\"ls\"}" }] },
  { role: "toolResult", toolCallId: "c1", toolName: "bash", content: [{ type: "text", text: "TOOL-OUTPUT-NOT-IN-NOTE" }] },
  { role: "assistant", content: [{ type: "text", text: "The handler reads req.body.email before parsing. Fixed in auth.js." }] },
  { role: "user", content: [{ type: "text", text: "now add a test" }] }], ...over });
const fakeHist = (chat) => ({ read: (id) => (chat && id === chat.id ? { ok: true, chat } : { ok: false, code: "no_such_chat", error: "no such earlier chat" }) });

test("continue an earlier pi chat: a new terminal in the chat's own folder when it is a project, the last account, and a hand-off note as the first message", async () => {
  const chat = PI_CHAT(), r = rig({ piHistory: fakeHist(chat), dirExists: () => true });
  const [c] = await r.ask({ type: "v2_term_continue", piId: chat.id, rid: 9 }, "v2_term_created");
  assert.equal(c.rid, 9); assert.equal(c.terminal.account, "work", "the chat's last account (signed in)");
  assert.deepEqual(c.handoff, { from: chat.id, turns: 8, folderFellBack: false, cwd: "C:\\work\\probe\\sub" });
  assert.equal(r.calls.create.length, 1); assert.equal(r.calls.create[0].cwd, path.resolve("C:\\work\\probe\\sub")); assert.equal(r.calls.create[0].name, "Fix the login page"); assert.equal(r.calls.create[0].permissionMode, "default");
  assert.ok(await until(() => r.calls.submit.length === 1)); const note = r.calls.submit[0][1];
  assert.match(note, /^\[pi-web earlier chat\] You are continuing an earlier pi chat \(Fix the login page\)/);
  assert.match(note, /It ran in C:\\work\\probe\\sub\./); assert.doesNotMatch(note, /home folder/);
  assert.match(note, /You asked: the login page 500s on submit\nClaude replied: I will look at the handler\.\nClaude replied: The handler reads req\.body\.email before parsing\. Fixed in auth\.js\.\nYou asked: now add a test/, "the last turns, oldest first");
  assert.doesNotMatch(note, /TOOL-OUTPUT-NOT-IN-NOTE/, "tool output stays out of the note");
});

test("continue: a folder pi-web does not list, or one that is gone, falls back to home and the note says so; a signed-out last account falls back to the default", async () => {
  const outside = PI_CHAT({ cwd: "C:\\Windows\\elsewhere" }), r = rig({ piHistory: fakeHist(outside), dirExists: () => true });
  r.terms.accounts = async () => [{ name: "work", loggedIn: false }, { name: "spare", loggedIn: true }];
  const [c] = await r.ask({ type: "v2_term_continue", piId: outside.id }, "v2_term_created");
  assert.equal(r.calls.create[0].cwd, "C:\\Users\\me"); assert.equal(c.handoff.folderFellBack, true); assert.equal(c.handoff.cwd, "C:\\Windows\\elsewhere");
  assert.equal(r.calls.create[0].account, "spare", "work is signed out: the usual default");
  assert.ok(await until(() => r.calls.submit.length === 1)); assert.match(r.calls.submit[0][1], /which is not a project pi-web knows, so this terminal runs in the home folder instead/);
  const gone = PI_CHAT(), g = rig({ piHistory: fakeHist(gone), dirExists: (p) => !/sub$/.test(p) });
  const [c2] = await g.ask({ type: "v2_term_continue", piId: gone.id }, "v2_term_created"); assert.equal(c2.handoff.folderFellBack, true); assert.equal(g.calls.create[0].cwd, "C:\\Users\\me", "a registered folder that no longer exists is not used");
});

test("continue: an account can be chosen, a bad one, an unknown chat and a server without history are refused, and nothing is started for any of them", async () => {
  const chat = PI_CHAT(), r = rig({ piHistory: fakeHist(chat), dirExists: () => true });
  const [c] = await r.ask({ type: "v2_term_continue", piId: chat.id, account: "personal" }, "v2_term_created"); assert.equal(r.calls.create[0].account, "personal");
  const err = async (rr, m, code) => { const [e] = await rr.ask({ type: "v2_term_continue", ...m }, "v2_term_error"); assert.equal(e.code, code, JSON.stringify(e)); assert.equal(rr.calls.create.length, 0); };
  const r2 = rig({ piHistory: fakeHist(chat), dirExists: () => true });
  await err(r2, { piId: chat.id, account: "root" }, "unknown_account"); await err(r2, { piId: "nope" }, "failed"); await err(r2, { piId: "../../etc/passwd" }, "failed"); await err(r2, {}, "failed");
  await err(rig(), { piId: chat.id }, "bad_request");
  assert.ok(c.terminal.id);
});

test("continue is idempotent per request id: a retry (lost answer, second click, reconnect) gets the first answer and starts no second terminal; another id starts another; a failure is forgotten", async () => {
  const chat = PI_CHAT(), r = rig({ piHistory: fakeHist(chat), dirExists: () => true });
  const [a] = await r.ask({ type: "v2_term_continue", piId: chat.id, rid: "pc1-100" }, "v2_term_created");
  const [b] = await r.ask({ type: "v2_term_continue", piId: chat.id, rid: "pc1-100" }, "v2_term_created");
  assert.equal(r.calls.create.length, 1, "one terminal for one request id"); assert.equal(b.terminal.id, a.terminal.id); assert.equal(b.rid, "pc1-100", "the retry's answer carries its request id");
  assert.ok(await until(() => r.calls.submit.length === 1)); await new Promise((x) => setTimeout(x, 50)); assert.equal(r.calls.submit.length, 1, "the hand-off note was sent once");
  const [c] = await r.ask({ type: "v2_term_continue", piId: chat.id, rid: "pc2-200" }, "v2_term_created"); assert.notEqual(c.terminal.id, a.terminal.id); assert.equal(r.calls.create.length, 2);
  // no request id: nothing is remembered (the old behaviour)
  await r.ask({ type: "v2_term_continue", piId: chat.id }, "v2_term_created"); await r.ask({ type: "v2_term_continue", piId: chat.id }, "v2_term_created"); assert.equal(r.calls.create.length, 4);
  // a failed request is forgotten at once, so the same id can be tried again
  const real = r.terms.create; let boom = true; r.terms.create = (x) => { if (boom) { boom = false; throw new Error("too many running terminals (8)"); } return real(x); };
  const [e] = await r.ask({ type: "v2_term_continue", piId: chat.id, rid: "pc3-300" }, "v2_term_error"); assert.equal(e.code, "failed");
  const [ok] = await r.ask({ type: "v2_term_continue", piId: chat.id, rid: "pc3-300" }, "v2_term_created"); assert.ok(ok.terminal.id);
});

test("start() polls on its own and stop() lets go of the terminals", async () => {
  const r = rig(); r.bridge.start(); r.t1.status = "busy"; assert.ok(await until(() => r.sent.some((m) => m.status === "running")), "picked up without a manual tick");
  r.bridge.stop(); assert.equal(r.t1.subs.size, 0);
  const n = r.sent.length; r.t1.status = "idle"; await new Promise((x) => setTimeout(x, 120)); assert.equal(r.sent.length, n);
});

// ---- the screen: questions and plan approval found on it (v2/dialog.js), answered key by key (v2/form-answer.js)
const { sim, Q, RIGHT } = require("./helpers/formsim");
const screenRows = (name) => fs.readFileSync(path.join(FX, "screens", name), "utf8").split("\n");
const askLine = (questions, id = "toolu_q1") => ({ type: "assistant", uuid: "u-" + id, timestamp: new Date().toISOString(), message: { id: "msg_" + id, role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "tool_use", id, name: "AskUserQuestion", input: { questions } }] } });
const sumOf = (r) => r.bridge.summaries().find((s) => s.id === "t1");

test("a question form is found on the screen with no hook: two reads confirm it, the flag follows it, a send is refused, and it ends when the screen shows no dialog", async () => {
  const s = sim([Q.colour]); let rows = s.rows; const r = rig({ screen: () => rows(), formHoldMs: 0 });
  r.sync(); assert.equal(r.t1.needsInput, null, "one read is not enough (summaries() ticks too, so the flag is looked at directly)");
  r.sync(); assert.ok(r.t1.needsInput, "the second read confirms"); const sum = sumOf(r); assert.equal(sum.status, "needs_you"); assert.equal(sum.needs.kind, "question");
  assert.deepEqual(sum.needs.options.slice(0, 3).map((o) => [o.n, o.label, o.description]), [[1, "Red", "desc"], [2, "Green", "desc"], [3, "Blue", "desc"]]);
  assert.equal(r.t1.needsInput.type, "screen_question", "terminals.js's own flag is kept equal, so the usage guard waits too");
  const [e] = await r.ask({ type: "v2_term_send", id: "t1", text: "hi" }, "v2_term_error"); assert.equal(e.code, "busy"); assert.match(e.error, /answer the open question/);
  const at = sum.needs.at; r.sync(); assert.equal(r.t1.needsInput.at, at, "the same dialog keeps its identity");
  rows = () => ["❯ ", "  ⏸ manual mode on · ? for shortcuts"]; r.sync(); assert.ok(r.t1.needsInput, "one miss is not enough"); r.sync();
  assert.equal(r.t1.needsInput, null); assert.equal(sumOf(r).status, "idle");
});

test("the whole form comes from the transcript's AskUserQuestion call, and v2_term_answer 'form' fills it in on the screen", async () => {
  const qs = [{ question: Q.colour.question, header: "Colour", multiSelect: false, options: Q.colour.options.map((o) => ({ ...o, description: "d" })) }, { question: Q.size.question, header: "Size", multiSelect: false, options: Q.size.options.map((o) => ({ ...o, description: "d" })) }];
  const s = sim([Q.colour, Q.size]); const r = rig({ screen: () => s.rows(), formHoldMs: 0, formOpts: { pollMs: 2, timeoutMs: 400, typeMs: 1 } });
  const wr = r.terms.write; r.terms.write = (id, d) => { s.key(d); return wr(id, d); };      // the keys reach the simulated Claude
  r.append(r.transcript, askLine(qs)); await r.ask({ type: "v2_term_open", id: "t1" }, "v2_term_snapshot"); r.sync(); r.sync();
  const needs = sumOf(r).needs; assert.equal(needs.kind, "question"); assert.equal(needs.form.questions.length, 2); assert.equal(needs.form.questions[1].options[1].label, "Large");
  const [ack] = await r.ask({ type: "v2_term_answer", id: "t1", choice: "form", answers: [{ picks: [2] }, { picks: [0] }] }, "v2_term_ack");
  assert.equal(ack.submitted, true); assert.deepEqual(s.S.answers.map((a) => [...a.picks]), [[2], [0]]); assert.equal(s.S.done, true);
  assert.deepEqual(r.calls.write.map(([, k]) => k), ["3", "1", "1"], "digit, digit, then Submit on the review page");
  r.sync(); assert.notEqual(sumOf(r).status, "needs_you", "the card is gone straight away (the old frame is not looked at again)");
});

test("a form with several questions is read off the screen when the transcript has no call yet: paged through once, left on its first page, then the card shows", async () => {
  const s = sim([Q.colour, Q.size, Q.top]); const r = rig({ screen: () => s.rows(), formHoldMs: 0, formOpts: { pollMs: 2, timeoutMs: 400, typeMs: 1 } });
  const wr = r.terms.write; r.terms.write = (id, d) => { s.key(d); return wr(id, d); };
  r.sync(); r.sync(); assert.equal(r.t1.needsInput, null, "no card while the form is being read");
  for (let i = 0; i < 40 && !r.t1.needsInput; i++) { await new Promise((ok) => setTimeout(ok, 5)); r.sync(); }
  const needs = sumOf(r).needs; assert.equal(needs.kind, "question"); assert.deepEqual(needs.form.questions.map((q) => [q.header, q.multiSelect, q.options.length]), [["Colour", false, 3], ["Size", false, 2], ["Toppings", true, 3]]);
  assert.equal(s.S.page, 0, "the form is back on its first question"); assert.equal(s.S.answers.every((a) => !a.picks.size), true, "nothing was answered by looking");
  const [ack] = await r.ask({ type: "v2_term_answer", id: "t1", choice: "form", answers: [{ picks: [1] }, { picks: [1] }, { picks: [0, 2] }] }, "v2_term_ack");
  assert.equal(ack.submitted, true); assert.deepEqual(s.S.answers.map((a) => [...a.picks].sort()), [[1], [1], [0, 2]]);
});

test("a form the server cannot read is not shown as a whole form (the page is, one question at a time); a malformed answer is refused before a key is sent", async () => {
  const s = sim([Q.colour, Q.size], { deaf: true }); const r = rig({ screen: () => s.rows(), formHoldMs: 0, formOpts: { pollMs: 2, timeoutMs: 30, typeMs: 1 } });
  for (let i = 0; i < 30 && !r.t1.needsInput; i++) { await new Promise((ok) => setTimeout(ok, 5)); r.sync(); }
  const needs = sumOf(r).needs; assert.equal(needs.kind, "question"); assert.equal(needs.form, null, "the screen did not follow the keys, so there is no whole form");
  const err = async (m) => { const [e] = await r.ask({ type: "v2_term_answer", id: "t1", choice: "form", ...m }, "v2_term_error"); return e; };
  assert.match((await err({ answers: [{ picks: [0] }] })).error, /questions are not known/);
  assert.equal((await err({ page: true, answers: [{ picks: [0, 1] }] })).code, "bad_request");
  const one = sim([Q.colour]); const r2 = rig({ screen: () => one.rows(), formHoldMs: 0, formOpts: { pollMs: 2, timeoutMs: 60, typeMs: 1 } }); r2.sync(); r2.sync();
  assert.equal(sumOf(r2).needs.form.questions.length, 1, "a one-question form is its own page");
  const wr = r2.terms.write; r2.terms.write = (id, d) => { one.key(d); return wr(id, d); };
  const [e2] = await r2.ask({ type: "v2_term_answer", id: "t1", choice: "form", answers: [{ picks: [0, 1] }] }, "v2_term_error"); assert.equal(e2.code, "bad_request"); assert.deepEqual(r2.calls.write, [], "nothing was typed for a refused answer");
  const [ok] = await r2.ask({ type: "v2_term_answer", id: "t1", choice: "form", answers: [{ picks: [1] }] }, "v2_term_ack"); assert.equal(ok.submitted, true);
});

test("a hook permission prompt is read from the screen: a wrapped label stays one option, and a digit answers it", async () => {
  const r = rig({ screen: () => screenRows("permission-plan-write-wrapped.txt"), formHoldMs: 0 });
  r.t1.needsInput = { type: "permission_prompt", message: "Claude needs your permission", at: 7 }; r.sync();
  const n = sumOf(r).needs; assert.equal(n.kind, "permission"); assert.equal(n.options.length, 3); assert.deepEqual(n.choices, ["allow_once", "allow_task", "deny"]);
  assert.match(n.options[1].label, /^Yes, and switch to accept edits/);
  await r.ask({ type: "v2_term_answer", id: "t1", choice: "deny" }, "v2_term_ack"); assert.deepEqual(r.calls.write.at(-1), ["t1", "3"]);
});

test("plan approval is found on the screen without a hook, shows the plan from ExitPlanMode, and the digit answers it", async () => {
  const r = rig({ screen: () => screenRows("plan-exit-dialog.txt"), formHoldMs: 0 });
  r.append(r.transcript, { type: "assistant", uuid: "u-plan", timestamp: new Date().toISOString(), message: { id: "msg_plan", role: "assistant", content: [{ type: "tool_use", id: "toolu_p", name: "ExitPlanMode", input: { plan: "# Plan\n1. do it" } }] } });
  await r.ask({ type: "v2_term_open", id: "t1" }, "v2_term_snapshot"); r.sync(); r.sync();
  const sum = sumOf(r); assert.equal(sum.status, "needs_you"); assert.equal(sum.needs.kind, "plan"); assert.equal(sum.needs.plan, "# Plan\n1. do it"); assert.deepEqual(sum.needs.options.map((o) => o.n), [1, 2]);
  assert.deepEqual(sum.needs.choices, ["allow_task", "deny"], "'Yes, and switch to default ... for this session' counts as for-this-task");
  await r.ask({ type: "v2_term_answer", id: "t1", choice: "option", n: 1 }, "v2_term_ack"); assert.deepEqual(r.calls.write.at(-1), ["t1", "1"]);
});

test("the multi-question review page is a card of its own, with the answers read back", () => {
  const r = rig({ screen: () => screenRows("review-answers.txt") }); r.sync(); r.sync();
  const n = sumOf(r).needs; assert.equal(n.kind, "review"); assert.deepEqual(n.review.answers.map((a) => a.answer), ["Red", "Large"]); assert.deepEqual(n.options.map((o) => o.choice), ["allow_once", "deny"]);
});

test("no emulator (terms.screenLines missing): a hook prompt is still read from the raw bytes, and no screen dialog is invented", async () => {
  const r = rig(); r.t1.needsInput = { type: "permission_prompt", message: "m", at: 9 }; r.t1.buf = SCREEN; r.sync();
  const n = sumOf(r).needs; assert.equal(n.kind, "permission"); assert.ok(n.options.length >= 2);
  r.t1.needsInput = null; r.sync(); r.sync(); assert.equal(sumOf(r).status, "idle");
});

test("startFrom: a chat begun from a terminal (a /btw answer) uses its folder and creatable account, and its first message is the text", async () => {
  const r = rig({ dirExists: () => true });
  const out = await r.bridge.startFrom("t1", { name: "Side: why", text: "background" });
  assert.equal(out.type, "v2_term_created"); assert.equal(out.terminal.id, "t2");
  assert.deepEqual([r.calls.create[0].cwd, r.calls.create[0].account, r.calls.create[0].name], ["C:\\work\\probe", "personal", "Side: why"]);
  assert.ok(await until(() => r.calls.submit.length === 1)); assert.deepEqual(r.calls.submit[0], ["t2", "background"]);
  await assert.rejects(r.bridge.startFrom("nope", { text: "x" }), /no such terminal/);
  const gone = rig({ dirExists: () => false }); await gone.bridge.startFrom("t1", { text: "x" });
  assert.equal(gone.calls.create[0].cwd, "C:\\Users\\me", "a folder that no longer exists falls back to home");
});

test("held permission (PermissionRequest hook): the card comes from the request, and the answer goes back through the hook, never as a keypress", async () => {
  const r = rig(); r.t1.status = "busy";
  const hold = (canAlways, at) => { r.t1.permReq = { rid: "aaaaaa", at, tool: "Bash", label: "npm test", preview: '{"command":"npm test"}', canAlways }; r.t1.needsInput = { type: "permission_hook", hook: true, message: "Allow Bash: npm test?", at }; };
  hold(true, 11);
  const n = (r.sync(), sumOf(r)).needs;
  assert.equal(n.kind, "permission"); assert.equal(n.via, "hook"); assert.equal(n.tool, "Bash"); assert.match(n.preview, /npm test/); assert.equal(n.question, "Allow Bash: npm test?");
  assert.deepEqual(n.options.map((o) => [o.n, o.choice]), [[1, "allow_once"], [2, "allow_task"], [3, "deny"], [4, null]]); assert.deepEqual(n.choices, ["allow_once", "allow_task", "deny"]);
  const ans = async (m) => (await r.ask({ type: "v2_term_answer", id: "t1", ...m }, "v2_term_ack"))[0];
  assert.equal((await ans({ choice: "allow_task" })).n, 2); assert.deepEqual(r.calls.perm[0], ["t1", { via: "always", message: undefined }]);
  hold(true, 12); await ans({ choice: "option", n: 3, note: "use the dev database" }); assert.deepEqual(r.calls.perm[1], ["t1", { via: "deny", message: "use the dev database" }], "a denial's note goes to Claude with it");
  hold(true, 13); await ans({ choice: "option", n: 4 }); assert.equal(r.calls.perm[2][1].via, "defer", "'answer in the terminal' hands the dialog back to Claude Code");
  hold(false, 14); const none = (r.sync(), sumOf(r)).needs; assert.deepEqual(none.options.map((o) => o.choice), ["allow_once", "deny", null], "no 'for this session' when Claude offered nothing to remember");
  const [e] = await r.ask({ type: "v2_term_answer", id: "t1", choice: "allow_task" }, "v2_term_error"); assert.equal(e.code, "not_offered");
  assert.deepEqual(r.calls.write, [], "nothing was typed into the terminal for any of it");
});

// ---- image paste in the raw Terminal tab: the page shrinks the picture, the bridge saves it, and the page types "[image: <path>] " into the terminal itself
test("attach_image: the images are saved under term-images and their paths come back; nothing is typed, submitted or noted by the server", async () => {
  const r = rig(), png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
  const [ack] = await r.ask({ type: "v2_term_attach_image", id: "t1", images: [{ mimeType: "image/png", data: png }, { mimeType: "image/png", data: png }], rid: 7 }, "v2_term_ack");
  assert.deepEqual([ack.op, ack.rid, ack.id], ["attach_image", 7, "t1"]); assert.equal(ack.paths.length, 2);
  for (const p of ack.paths) { assert.ok(p.startsWith(path.join(r.dir, "term-images")) && /\.png$/.test(p), p); assert.deepEqual([...fs.readFileSync(p)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); }
  assert.notEqual(ack.paths[0], ack.paths[1]); assert.deepEqual(r.calls.submit, [], "not a message: nothing is submitted");
  const err = async (msg, code) => { const [e] = await r.ask(msg, "v2_term_error"); assert.equal(e.code, code, JSON.stringify(e)); };
  await err({ type: "v2_term_attach_image", id: "t1", images: [{ mimeType: "image/svg+xml", data: png }] }, "bad_request");
  await err({ type: "v2_term_attach_image", id: "t1", images: [{ mimeType: "image/png", data: "!!!" }] }, "bad_request");
  await err({ type: "v2_term_attach_image", id: "t1", images: Array(5).fill({ mimeType: "image/png", data: png }) }, "bad_request");
  await err({ type: "v2_term_attach_image", id: "t1" }, "bad_request"); await err({ type: "v2_term_attach_image", id: "t1", images: [] }, "bad_request");
  await err({ type: "v2_term_attach_image", id: "t9", images: [{ mimeType: "image/png", data: png }] }, "no_such_terminal");
  const before = fs.readdirSync(path.join(r.dir, "term-images")).length;
  r.t1.p = null; await err({ type: "v2_term_attach_image", id: "t1", images: [{ mimeType: "image/png", data: png }] }, "not_running");
  assert.equal(fs.readdirSync(path.join(r.dir, "term-images")).length, before, "a refused attach saves nothing");
});

test("the Context tab's numbers: the snapshot carries what the session used, and every live update carries the new total", async () => {
  const r = rig();
  const [snap] = await r.ask({ type: "v2_term_open", id: "t1", rid: 1 }, "v2_term_snapshot");
  const before = snap.stats.spend; assert.ok(before && before.messages > 0 && before.tokens.total > 0, "tokens counted from the transcript's assistant messages"); assert.equal(before.estimated, true); assert.ok(before.usd > 0 && before.models.length >= 1);
  r.msgs.length = 0;
  r.append(r.transcript, { type: "assistant", uuid: "usage-new", isSidechain: false, timestamp: "2026-11-15T03:11:00.000Z", message: { id: "msg_usage_new", role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 1000 } } });
  r.t1.status = "busy"; r.sync();
  const upd = r.msgs.find((m) => m.type === "v2_term_items"); assert.ok(upd && upd.stats && upd.stats.spend, "the update carries stats");
  assert.equal(upd.stats.spend.messages, before.messages + 1); assert.equal(upd.stats.spend.tokens.total, before.tokens.total + 1150); assert.ok(upd.stats.spend.usd > before.usd);
});
