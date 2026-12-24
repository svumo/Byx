// v2/terminal-bridge.js against fake terminals (no claude, no pty) and the captured fixtures in test/fixtures/v2-term/.
const test = require("node:test");
const { pickModel } = require("../src/terminals/bridge/model.ts");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const B = require("../v2/terminal-bridge");
const { createTold } = require("../v2/term-attach");

const FX = path.join(__dirname, "fixtures", "v2-term");
// A fake home and a folder outside it, in this OS's own path form: the bridge resolves folders and checks they sit inside a project or the home, and a C:\ path
// is not absolute on Linux (path.resolve would put the current folder in front of it).
const WIN = process.platform === "win32";
const HOMEP = WIN ? "C:\\Users\\you" : "/home/you", OUTSIDE = WIN ? "C:\\Windows" : "/usr";
const at = (...p) => path.join(HOMEP, ...p);
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SCREEN = fs.readFileSync(path.join(FX, "screen-permission-write.raw"), "utf8");
const SID = "00000000-0000-4000-8000-000000000001";
const until = async (cond, ms = 2000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 10)); } return cond(); };

// A terminals.js look-alike: the same fields the bridge reads, and the calls it makes.
function rig(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-")), eventsFile = path.join(dir, "t1.events.jsonl"), transcript = path.join(dir, SID + ".jsonl");
  fs.copyFileSync(path.join(FX, "events-sample.jsonl"), eventsFile); fs.copyFileSync(path.join(FX, "transcript-sample.jsonl"), transcript);
  const calls = { perm: [], settle: [], write: [], submit: [], create: [], resume: [], kill: [], copy: [], ready: [], remove: [], typed: [], model: [], mode: [], note: [], resumeOpts: [] }, T = new Map();
  const mk = (id, o = {}) => ({ id, name: "probe", cwd: at("projects", "example-app"), status: "idle", needsInput: null, p: { pid: 42 }, pid: 42, buf: "", outTotal: 0, subs: new Set(), eventsFile, transcript, account: "spare", model: "", permissionMode: "default",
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
    settleNeeds: (id, at) => { calls.settle.push([id, at]); const t = T.get(id); if (!t || !t.needsInput) return false; const p = t.permReq; if (p ? p.at < at : t.needsInput.at < at) { t.permReq = null; t.needsInput = null; return true; } return false; },      // terminals.js: the transcript went past the request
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
    setModel: (id, m) => { calls.model.push([id, m]); pickModel(T.get(id), m); return true; },      // as src/terminals/index.ts setModel does
    setPermissionMode: (id, m) => { calls.mode.push([id, m]); T.get(id).permissionMode = m; return true; },
    noteMode: (id, m) => { const t = T.get(id); if (!t || !t.p || t.permissionMode === m) return false; calls.note.push([id, m]); t.permissionMode = m; return true; },      // terminals.js's no-restart record of the mode Claude Code is really in
    create: (c) => { calls.create.push(c); if (over.createThrows) throw over.createThrows; const t = mk("t" + (T.size + 1), { cwd: c.cwd, account: c.account, name: c.name || "n", transcript: null, turns: 0, sid: "new-sid", allowedTools: c.allowedTools, disallowedTools: c.disallowedTools }); T.set(t.id, t); return t; },
    setAccount: (id, a) => { T.get(id).account = a; return true; },
    resume: (id, opts) => { calls.resume.push([id, T.get(id).account]); calls.resumeOpts.push(opts || null); if (over.resumeThrows) throw over.resumeThrows; if (over.resumeOther) return over.resumeOther; const t = T.get(id); t.p = over.resumeExits && calls.resume.length === 1 ? null : { pid: 43 }; if (!t.p) t.exitCode = 1; t.sessionStarted = false; return t; },
    kill: (id) => { calls.kill.push(id); const t = T.get(id); if (over.killStays) return true; t.p = null; t.killed = true; return true; },       // killStays: the process ignores the kill
    remove: (id) => { calls.remove.push(id); for (const s of (T.get(id) || { subs: [] }).subs) { try { s({ type: "gone" }); } catch {} } return T.delete(id); },
    copyTranscript: (id, to) => { calls.copy.push([id, to]); return over.copyFails ? { ok: false, error: "no transcript yet" } : { ok: true, file: "x", sid: SID }; },
    waitReady: async (t) => { calls.ready.push(t.id); if (!t.p) throw Object.assign(new Error("exited"), { code: "exited" }); if (over.waitCode) throw Object.assign(new Error("not logged in"), { code: over.waitCode }); t.sessionStarted = true; },
    accounts: async () => ["default", "work", "spare"].map((name) => ({ name, loggedIn: true })),
    ...(over.known ? { known: over.known } : {}),
  };
  const sent = [], pushed = [];
  const bridge = B.createBridge({ terms, dataDir: dir, projScan: () => [{ name: "probe", path: at("projects", "example-app") }, { name: "other", path: at("projects", "other") }], bcast: (o) => sent.push(o), push: { notify: (n) => { pushed.push(n); return Promise.resolve({}); } },
    home: HOMEP, accounts: ["default", "work", "spare"], createAccounts: over.createAccounts, attachments: over.attachments, earlierHistory: over.earlierHistory, synced: over.synced, dirExists: over.dirExists, defaultAccount: () => "default", formOpts: over.formOpts, formHoldMs: over.formHoldMs, pollMs: 50, interruptMs: 30, forceWaitMs: 300, modelSettleMs: 0, modelDialogMs: 500, restartStopMs: 400, pendTickMs: 20, liveStepMs: 20, worktreeRoot: path.join(dir, "wt"), git: over.git, guard: over.guard, usage: over.usage, log: () => {} });
  const msgs = [], ws = new EventEmitter(), ctx = { reply: (o) => { msgs.push(o); }, login: "me@x", ws };
  const ask = async (m, expect) => { const n = msgs.length; assert.equal(bridge.handleWs(m, ctx), true); if (expect === null) { await new Promise((x) => setTimeout(x, 20)); return msgs.slice(n); } await until(() => msgs.length > n && (!expect || msgs.slice(n).some((x) => x.type === expect))); return msgs.slice(n); };
  const append = (file, ...lines) => fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + "\n").join(""));
  return { dir, terms, bridge, calls, T, t1, mk, sent, pushed, msgs, ws, ctx, ask, append, eventsFile, transcript, sync: () => bridge.tick() };
}
const ev = (name, extra = {}) => ({ t: Date.now(), session_id: SID, hook_event_name: name, ...extra });

// A numbered menu on a screen that answers keys as the CLIs do: arrows move the highlight (it stops at the ends), Enter closes the menu and the input box is back.
const BOX_ROWS = ["─".repeat(40), "❯ ", "─".repeat(40)];
function menu(base) {
  let cur = 1, over = false;
  const OPT = /^[\s❯›]*([1-9])\.\s/;
  const start = () => base.map((l) => (OPT.exec(l) || [])[1]).lastIndexOf("1");
  return {
    rows: () => (over ? BOX_ROWS : base.map((l, i) => { const m = i >= start() && OPT.exec(l); if (!m) return l; const plain = l.replace(/[❯›] /, "  "); return +m[1] === cur ? plain.replace(/ {2}(?=[1-9]\.)/, "❯ ") : plain; })),
    key(k) { const n = base.slice(start()).filter((l) => OPT.test(l)).length; if (k === "\x1b[B") cur = Math.min(n, cur + 1); else if (k === "\x1b[A") cur = Math.max(1, cur - 1); else if (k === "\r" || k === "\x1b") over = true; },
    open() { cur = 1; over = false; },
  };
}
const wire = (r, m) => { const write = r.terms.write; r.terms.write = (id, d, o) => { m.key(d); return write(id, d, o); }; return r; };
const DOWN = "\x1b[B";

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
  const s0 = sum(); assert.equal(s0.project, "probe"); assert.equal(s0.account, "spare"); assert.equal(s0.title, "Greeting reply", "no one has it open, so the title is read from the start and end of the file"); assert.equal(s0.live, true); assert.equal(s0.permissionMode, "default");
  assert.equal(s0.model, "claude-sonnet-5-5", "model comes from SessionStart");
  r.t1.status = "starting"; assert.equal(sum().status, "starting");
  r.t1.status = "busy"; assert.equal(sum().status, "running");
  r.t1.buf = SCREEN; r.t1.outTotal = SCREEN.length; r.t1.needsInput = { type: "permission_prompt", message: "Claude needs your permission", at: 777 };
  const n = sum(); assert.equal(n.status, "needs_you"); assert.equal(n.needs.kind, "permission"); assert.equal(n.needs.at, 777); assert.equal(n.needs.question, "Do you want to create probe.txt?");
  assert.deepEqual([n.needs.options, n.needs.terminalOnly], [[], true], "no emulator here: no answers to press"); assert.equal(n.failure, null);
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
  const st = r.sent.at(-1); assert.deepEqual([st.type, st.id, st.status, st.name, st.project], ["v2_term_state", "t1", "needs_you", "probe", "probe"]); assert.equal(st.needs.kind, "permission"); assert.equal(typeof st.turns, "number", "the turn count rides along: every page names a finish by it");
  assert.deepEqual(r.pushed.map((p) => [p.kind, p.body]), [["needs_you", "Needs your approval"]]); assert.equal(r.pushed[0].title, "probe (spare)"); assert.deepEqual(r.pushed.map((p) => p.url), ["/v2/#/sessions/t1"], "a notification opens its own chat, not the Tasks inbox"); assert.ok(!JSON.stringify(r.pushed).includes("probe.txt"), "no screen or transcript text in a notification");
  r.t1.needsInput = null; r.t1.status = "idle"; r.append(r.eventsFile, ev("StopFailure", { error: "rate_limit", t: 9 })); r.sync();
  assert.deepEqual(r.pushed.map((p) => p.kind), ["needs_you", "failed"]); assert.equal(r.pushed[1].body, "Hit its usage limit"); assert.equal(r.pushed[1].url, "/v2/#/sessions/t1");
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
  await r.bridge.handleApi({ method: "GET" }, {}, new URL("http://x/api/v2/term"), { sendJson }); assert.equal(res.body.terminals.length, 1); assert.deepEqual(res.body.accounts.map((a) => a.name), ["default", "work", "spare"]);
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

test("no screen emulator: the card offers no answers and points at the terminal, except a held request's own, which go through the hook", async () => {
  const r = rig(), needs = () => { r.sync(); return r.bridge.summaries().find((s) => s.id === "t1").needs; }; r.t1.status = "busy"; r.t1.buf = SCREEN; r.t1.outTotal = SCREEN.length;
  r.t1.needsInput = { type: "permission_prompt", message: "m", at: 5 };
  const n = needs(); assert.deepEqual([n.options, n.choices, n.terminalOnly], [[], [], true]); assert.match(n.note, /terminal/i); assert.equal(n.question, "Do you want to create probe.txt?");
  const [e] = await r.ask({ type: "v2_term_answer", id: "t1", choice: "allow_once" }, "v2_term_error"); assert.equal(e.code, "no_prompt"); assert.deepEqual(r.calls.write, []);
  r.t1.permReq = { rid: "aaaaaa", at: 5, tool: "Bash", preview: "", canAlways: false };
  assert.deepEqual(needs().options.map((o) => o.label), ["Yes", "No", "Answer in the terminal instead"]);
  await r.ask({ type: "v2_term_answer", id: "t1", choice: "option", n: 1, label: "Yes", sig: needs().sig }, "v2_term_ack"); assert.deepEqual(r.calls.perm, [["t1", { via: "allow" }]]);
});
test("answer: the bridge moves to the answer the open dialog has for the choice with the arrow keys, then presses Enter", async () => {
  const three = menu(["─".repeat(40), " Do you want to create probe.txt?", " ❯ 1. Yes", "   2. Yes, and switch to accept edits", "   3. No", "", " Esc to cancel"]);
  let rows = three.rows; const r = wire(rig({ screen: () => rows(), formHoldMs: 0, formOpts: { pollMs: 1, timeoutMs: 200, listSettleMs: 0 } }), three); r.t1.status = "busy";
  const keys = () => r.calls.write.map((w) => w[1]);
  const answer = async (m, at) => { three.open(); r.t1.needsInput = { type: "permission_prompt", message: "m", at }; r.sync(); r.calls.write.length = 0; const [a] = await r.ask({ type: "v2_term_answer", id: "t1", ...m }, "v2_term_ack"); return a; };
  assert.equal((await answer({ choice: "allow_once" }, 1)).n, 1); assert.deepEqual(keys(), ["\r"]);
  await answer({ choice: "allow_task" }, 2); assert.deepEqual(keys(), [DOWN, "\r"]);
  await answer({ choice: "deny" }, 3); assert.deepEqual(keys(), [DOWN, DOWN, "\r"]);
  await answer({ choice: "option", n: 2 }, 4); assert.deepEqual(keys(), [DOWN, "\r"]);
  const err = async (m, code) => { const [e] = await r.ask({ type: "v2_term_answer", id: "t1", ...m }, "v2_term_error"); assert.equal(e.code, code, JSON.stringify(e)); };
  three.open(); r.calls.write.length = 0; r.t1.needsInput = { type: "permission_prompt", message: "m", at: 5 };
  r.sync(); await err({ choice: "option", n: 9 }, "not_offered"); await err({ choice: "maybe" }, "bad_request");
  rows = () => ["Allow this?", "❯ 1. Yes", "  2. No"]; await err({ choice: "allow_task" }, "not_offered");
  rows = () => ["nothing on screen"]; await err({ choice: "allow_once" }, "no_prompt");
  r.t1.needsInput = null; await err({ choice: "allow_once" }, "no_prompt");
  assert.deepEqual(keys(), [], "nothing was typed for a refused answer");
});

test("interrupt: Escape, then the terminal is idle (Claude fires no Stop hook for an interrupt)", async () => {
  const r = rig(); r.t1.status = "busy"; r.t1.turnStart = 55; r.sync(); r.msgs.length = 0;
  await r.ask({ type: "v2_term_open", id: "t1" }, "v2_term_snapshot");
  const [ack] = await r.ask({ type: "v2_term_interrupt", id: "t1" }, "v2_term_ack"); assert.equal(ack.op, "interrupt"); assert.deepEqual(r.calls.write.at(-1), ["t1", "\x1b"]);
  assert.ok(await until(() => r.msgs.some((m) => m.type === "v2_term_status" && m.summary.status === "idle")), "a status message with idle follows"); assert.equal(r.t1.status, "idle");
});

test("send after Stop: a Codex box is cleared once with Ctrl+U; for Claude Code the bridge presses nothing, submit clears the prompt that came back (terminal-send-gaps.test.js)", async () => {
  for (const account of ["codex", "spare"]) {
  const r = rig(); r.t1.account = account; r.t1.status = "busy"; r.t1.turnStart = 55; r.sync();
  await r.ask({ type: "v2_term_interrupt", id: "t1" }, "v2_term_ack"); r.t1.status = "idle";
  await r.ask({ type: "v2_term_send", id: "t1", text: "next", rid: 1 }, "v2_term_ack");
  assert.deepEqual(r.calls.write.filter(([, k]) => k === "\x1b" || k === "\x15"), account === "codex" ? [["t1", "\x1b"], ["t1", "\x15"]] : [["t1", "\x1b"]]); assert.deepEqual(r.calls.submit.at(-1), ["t1", "next"]);
  await r.ask({ type: "v2_term_send", id: "t1", text: "again", rid: 2 }, "v2_term_ack"); assert.equal(r.calls.write.filter(([, k]) => k === "\x15").length, account === "codex" ? 1 : 0, "only once per Stop");
  }
});

test("send with force while Claude is working: Escape once, wait for idle, then the message; the ack says it interrupted", async () => {
  const r = rig(); r.t1.status = "busy"; r.t1.turnStart = 55; r.sync();
  const [ack] = await r.ask({ type: "v2_term_send", id: "t1", text: "do this instead", force: true, rid: 1 }, "v2_term_ack");
  assert.equal(ack.interrupted, true); assert.equal(r.t1.status, "idle");
  assert.deepEqual(r.calls.write.filter(([, k]) => k === "\x1b" || k === "\x15"), [["t1", "\x1b"]], "one Escape: never two (a double Escape opens Claude Code's rewind)");
  assert.deepEqual(r.calls.submit.at(-1), ["t1", "do this instead"]);
});

test("send with force of a message that is already with Claude (sent by hand from the Terminal tab): the turn that answers it is not stopped", async () => {
  const r = rig({ known: (id, mid) => id === "t1" && mid === "m1" }); r.t1.status = "busy"; r.sync();
  const [ack] = await r.ask({ type: "v2_term_send", id: "t1", text: "do this", force: true, mid: "m1", rid: 1 }, "v2_term_ack");
  assert.ok(!ack.interrupted); assert.equal(r.t1.status, "busy"); assert.equal(r.calls.write.filter(([, k]) => k === "\x1b").length, 0);
  const [two] = await r.ask({ type: "v2_term_send", id: "t1", text: "do that", force: true, mid: "m2", rid: 2 }, "v2_term_ack"); assert.equal(two.interrupted, true, "another message still does");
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
  const gits = []; const git = async (args, cwd) => { gits.push([args, cwd]); if (args[0] === "rev-parse") return at("projects", "example-app") + "\n"; if (cwd && /notgit/.test(cwd)) throw new Error("fatal"); return ""; };
  const r = rig({ git });
  const err = async (m, code) => { const [e] = await r.ask({ type: "v2_term_create", ...m }, "v2_term_error"); assert.equal(e.code, code, JSON.stringify(e)); };
  await err({ project: "probe", account: "root" }, "unknown_account"); await err({ project: "nope", account: "spare" }, "bad_request"); await err({ cwd: OUTSIDE, account: "spare" }, "bad_request"); await err({ account: "spare" }, "bad_request");
  const [c1] = await r.ask({ type: "v2_term_create", project: "probe", account: "work", model: "sonnet", permissionMode: "acceptEdits", name: "Fix it", text: "start here", rid: 4 }, "v2_term_created");
  assert.equal(c1.rid, 4); assert.equal(c1.terminal.id, "t2"); assert.equal(c1.terminal.account, "work"); assert.equal(c1.worktree, null);
  assert.deepEqual(r.calls.create[0], { cwd: at("projects", "example-app"), name: "Fix it", model: "sonnet", permissionMode: "acceptEdits", account: "work", source: "ui", credHint: { project: "probe", attach: [] } });      // credHint: the launch reads its credentials from it (Library > Credentials)
  assert.ok(await until(() => r.calls.submit.length === 1)); assert.deepEqual(r.calls.submit[0], ["t2", "start here"]); assert.deepEqual(r.calls.ready, ["t2"]);
  await r.ask({ type: "v2_term_create", cwd: at("projects", "example-app", "sub", "dir"), account: "spare" }, "v2_term_created"); assert.equal(r.calls.create[1].cwd, path.resolve(at("projects", "example-app", "sub", "dir")));
  await r.ask({ type: "v2_term_create", project: "~", account: "" }, "v2_term_created"); assert.equal(r.calls.create[2].cwd, HOMEP); assert.equal(r.calls.create[2].account, "default", "default account when none is given");
  const [c3] = await r.ask({ type: "v2_term_create", project: "probe", account: "spare", worktree: { name: "My Feature!" } }, "v2_term_created");
  const dest = path.join(r.dir, "wt", "my-feature"); assert.deepEqual(c3.worktree, { branch: "byx/my-feature", dir: dest }); assert.equal(r.calls.create[3].cwd, dest);
  assert.deepEqual(gits.at(-1), [["worktree", "add", "-b", "byx/my-feature", dest], at("projects", "example-app")]);
  const [c4] = await r.ask({ type: "v2_term_create", project: "probe", account: "spare", worktree: true }, "v2_term_created"); assert.match(c4.worktree.branch, /^byx\/[0-9a-f]{6}$/);
  const rr = rig({ git: async () => { throw new Error("fatal: not a git repository"); } });
  const [e] = await rr.ask({ type: "v2_term_create", project: "probe", account: "spare", worktree: true }, "v2_term_error"); assert.equal(e.code, "not_git"); assert.equal(rr.calls.create.length, 0);
  const r3 = rig({ createThrows: Object.assign(new Error("permission mode must be one of ..."), { noRetry: true }) }); const [e3] = await r3.ask({ type: "v2_term_create", project: "probe", account: "spare", permissionMode: "bypassPermissions" }, "v2_term_error"); assert.equal(e3.code, "bad_request");
  const r4 = rig({ createThrows: new Error("too many running terminals (8)") }); const [e4] = await r4.ask({ type: "v2_term_create", project: "probe", account: "spare" }, "v2_term_error"); assert.equal(e4.code, "failed");
});

// ---- create, as the new-chat screen uses it: images, attachments, plan mode, models
const A = require("../v2/attachments");
const { PNG } = require("./helpers/png");

test("create with images: they are saved under term-images and the first message names them in front of the text; a bad image creates nothing", async () => {
  const r = rig();
  await r.ask({ type: "v2_term_create", project: "probe", account: "work", text: "what is this?", images: [{ mimeType: "image/png", data: PNG }] }, "v2_term_created");
  assert.ok(await until(() => r.calls.submit.length === 1));
  const [id, sent] = r.calls.submit[0], m = /^\[image: (.+\.png)\]\nwhat is this\?$/.exec(sent); assert.equal(id, "t2"); assert.ok(m, sent);
  assert.ok(m[1].startsWith(path.join(r.dir, "term-images")) && path.basename(m[1]).startsWith("t2-"), "saved before the terminal had an id, then named for it (removed with the chat)"); assert.ok(fs.statSync(m[1]).size > 0);
  assert.deepEqual(fs.readdirSync(path.join(r.dir, "term-images")).filter((n) => n.startsWith("new-")), [], "no new-... name left behind");
  await r.ask({ type: "v2_term_create", project: "probe", account: "work", images: [{ mimeType: "image/png", data: PNG }] }, "v2_term_created");
  assert.ok(await until(() => r.calls.submit.length === 2)); assert.match(r.calls.submit[1][1], /^\[image: .+\.png\]$/, "an image alone is still a first message");
  const [e] = await r.ask({ type: "v2_term_create", project: "probe", account: "work", text: "x", images: [{ mimeType: "image/svg+xml", data: PNG }] }, "v2_term_error");
  assert.equal(e.code, "bad_request"); assert.equal(r.calls.create.length, 2, "refused before a terminal was made");
  const [e2] = await r.ask({ type: "v2_term_create", project: "probe", account: "work", images: Array(5).fill({ mimeType: "image/png", data: PNG }) }, "v2_term_error"); assert.equal(e2.code, "bad_request");
});

test("create with attachments: the ticks are kept under chat:<terminal id>, and what applies (chat, project, everywhere) goes in front of the first message", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-att-")), store = A.createStore({ file: path.join(dir, "attachments.json") });
  store.setItem("project:probe", "skill", "ui-check", "on"); store.setItem("everywhere", "memory", "byx notes", "on");
  const r = rig({ attachments: store });
  const [c] = await r.ask({ type: "v2_term_create", project: "probe", account: "spare", text: "do it", attach: [{ type: "skill", id: "tdd", mode: "on" }, { type: "bogus", id: "x", mode: "on" }, { type: "skill", id: "bad", mode: "maybe" }] }, "v2_term_created");
  assert.equal(c.terminal.id, "t2"); assert.deepEqual(store.get()["chat:t2"], [{ type: "skill", id: "tdd", mode: "on" }], "only well-formed items are kept");
  assert.ok(await until(() => r.calls.submit.length === 1));
  const sent = r.calls.submit[0][1]; assert.ok(sent.endsWith("\n\ndo it"), sent);
  assert.match(sent, /^\[byx\] Attached to this chat\. skills: tdd, ui-check; memory: byx notes\./i, "chat and project and everywhere ticks all apply");
  await r.ask({ type: "v2_term_create", project: "other", account: "spare", text: "elsewhere" }, "v2_term_created");
  assert.ok(await until(() => r.calls.submit.length === 2)); assert.match(r.calls.submit[1][1], /^\[byx\] Attached to this chat\. memory: Byx notes\.[^\n]*\n\nelsewhere$/i, "another project only gets what applies there");
  const none = rig({ attachments: A.createStore({ file: path.join(dir, "empty.json") }) });
  await none.ask({ type: "v2_term_create", project: "probe", account: "spare", text: "plain" }, "v2_term_created"); assert.ok(await until(() => none.calls.submit.length === 1)); assert.equal(none.calls.submit[0][1], "plain", "nothing attached, nothing added");
});

test("create: plan first is permissionMode plan, the default is 'default', models are passed as given (Claude aliases, Z.ai ids on the glm account)", async () => {
  const r = rig({ createAccounts: ["default", "work", "spare", "glm"] });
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
  await r.ask({ type: "v2_term_create", project: "probe", account: "spare", text: "fresh" }, "v2_term_created");
  assert.equal(store.get()["chat:t2"], undefined, "the stale scope is cleared when t2 is made again");
  assert.ok(await until(() => r.calls.submit.length === 1)); assert.equal(r.calls.submit[0][1], "fresh", "and its ticks do not reach the new chat's first message");
  await r.ask({ type: "v2_term_create", project: "probe", account: "spare", attach: [{ type: "skill", id: "tdd", mode: "on" }] }, "v2_term_created");
  assert.deepEqual(store.get()["chat:t3"], [{ type: "skill", id: "tdd", mode: "on" }], "ticks are kept with no message"); await new Promise((x) => setTimeout(x, 40)); assert.equal(r.calls.submit.length, 1, "nothing was typed into the terminal");
});

test("create: images are saved before a worktree or a terminal exists; a failure after that removes the terminal, the worktree and its branch, the ticks and the files", async () => {
  const gits = []; const git = async (args, cwd) => { gits.push(args.join(" ")); if (args[0] === "rev-parse") return at("projects", "example-app") + "\n"; return ""; };
  const imgDir = (r) => path.join(r.dir, "term-images"), imgs = (r) => (fs.existsSync(imgDir(r)) ? fs.readdirSync(imgDir(r)) : []);
  // 1. the images cannot be written: nothing else was started
  const r1 = rig({ git }); fs.writeFileSync(imgDir(r1), "a file where the folder should be");
  const [e1] = await r1.ask({ type: "v2_term_create", project: "probe", account: "spare", worktree: true, images: [{ mimeType: "image/png", data: PNG }] }, "v2_term_error");
  assert.equal(e1.code, "failed"); assert.equal(r1.calls.create.length, 0); assert.deepEqual(gits, [], "no git call at all, so no worktree");
  // 2. the terminal cannot start: the worktree and the branch go, and so do the saved images
  const r2 = rig({ git, createThrows: new Error("too many running terminals (8)") });
  const [e2] = await r2.ask({ type: "v2_term_create", project: "probe", account: "spare", worktree: { name: "wt-a" }, images: [{ mimeType: "image/png", data: PNG }] }, "v2_term_error");
  assert.equal(e2.code, "failed"); assert.deepEqual(imgs(r2), [], "the image files are removed");
  assert.ok(gits.some((g) => /^worktree add -b byx\/wt-a /.test(g))); assert.ok(gits.some((g) => /^worktree remove --force .*wt-a$/.test(g)), gits.join(" | ")); assert.ok(gits.includes("branch -D byx/wt-a"));
  // 3. the ticks cannot be saved: the terminal is removed (not just killed), with its worktree and files
  gits.length = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-fail-")), real = A.createStore({ file: path.join(dir, "attachments.json") });
  const store = { get: real.get, replaceScope: (s, items) => { if (items.length) throw new Error("disk full"); return real.replaceScope(s, items); } };
  const r3 = rig({ git, attachments: store });
  const [e3] = await r3.ask({ type: "v2_term_create", project: "probe", account: "spare", worktree: { name: "wt-b" }, text: "x", attach: [{ type: "skill", id: "tdd", mode: "on" }], images: [{ mimeType: "image/png", data: PNG }] }, "v2_term_error");
  assert.equal(e3.code, "failed"); assert.match(e3.error, /could not save the attachments: disk full/);
  assert.deepEqual(r3.calls.remove, ["t2"], "removed, so no ghost terminal"); assert.equal(r3.T.has("t2"), false); assert.deepEqual(imgs(r3), []);
  assert.ok(gits.some((g) => /^worktree remove --force .*wt-b$/.test(g))); assert.ok(gits.includes("branch -D byx/wt-b")); assert.equal(r3.calls.submit.length, 0);
});

test("resume of an ended sign-in while the account's other sign-in runs is refused in a sentence, not acked as resumed", async () => {
  const r = rig({ resumeOther: { id: "t9", source: "login", account: "spare", p: { pid: 77 } } }); r.t1.p = null; r.t1.exitCode = 0; r.t1.source = "login"; r.sync();
  const [e] = await r.ask({ type: "v2_term_resume", id: "t1", rid: 5 }, "v2_term_error");
  assert.equal(e.error, "A sign-in for this account is already running."); assert.equal(e.code, "busy"); assert.equal(e.id, "t1"); assert.equal(r.t1.p, null, "nothing was started");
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
test("model chip: /model <alias> is typed into an idle terminal (Claude aliases for Claude, glm ids for glm), the terminal remembers it, and a busy one is refused", async () => {
  const r = rig(); r.sync();
  let m = await r.ask({ type: "v2_term_model", id: "t1", model: "haiku", rid: 1 }, "v2_term_ack"); assert.equal(m[0].op, "model"); assert.equal(m[0].changed, true);
  assert.deepEqual(r.calls.typed, [["t1", "/model haiku"]]); assert.deepEqual(r.calls.model, [["t1", "haiku"]]); assert.equal(r.t1.model, "haiku");
  m = await r.ask({ type: "v2_term_model", id: "t1", model: "haiku", rid: 2 }, "v2_term_ack"); assert.equal(m[0].changed, false); assert.equal(r.calls.typed.length, 1, "already on it: nothing typed");
  m = await r.ask({ type: "v2_term_model", id: "t1", model: "glm-5.3", rid: 3 }, "v2_term_error"); assert.match(m[0].error, /not a model a Claude terminal accepts/);
  m = await r.ask({ type: "v2_term_model", id: "t1", model: "haiku; rm -rf", rid: 4 }, "v2_term_error"); assert.equal(m[0].code, "bad_request");
  r.t1.status = "busy"; r.sync(); m = await r.ask({ type: "v2_term_model", id: "t1", model: "opus", rid: 5 }, "v2_term_ack"); assert.equal(m[0].queued, true, "a busy terminal takes the model for when the turn ends");
  await new Promise((x) => setTimeout(x, 80)); assert.equal(r.calls.typed.length, 1, "nothing typed into a busy terminal");
  r.t1.status = "idle"; r.sync(); assert.ok(await until(() => r.calls.typed.length === 2), "typed once the turn ended"); assert.deepEqual(r.calls.typed[1], ["t1", "/model opus"]);
  r.t1.needsInput = { at: 1, type: "permission_prompt", message: "x" }; r.sync(); m = await r.ask({ type: "v2_term_model", id: "t1", model: "sonnet", rid: 6 }, "v2_term_ack"); assert.equal(m[0].queued, true, "waiting for an answer: queued too");
  r.t1.needsInput = null; r.sync(); assert.ok(await until(() => r.calls.typed.length === 3), "typed once the question was answered and it is idle");
  r.t1.p = null; r.sync(); m = await r.ask({ type: "v2_term_model", id: "t1", model: "opus", rid: 7 }, "v2_term_error"); assert.equal(m[0].code, "not_running");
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
  assert.deepEqual(r.calls.mode, [["t1", "plan"]]); assert.deepEqual(r.calls.kill, ["t1"]); assert.deepEqual(r.calls.resume, [["t1", "spare"]], "the same id, the same account"); assert.deepEqual(r.calls.resumeOpts, [{ fresh: false }]);
  assert.equal(r.T.size, 1, "no second terminal"); assert.ok(r.t1.p, "running again"); assert.equal(r.calls.create.length, 0);
  m = await r.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 2 }, "v2_term_ack"); assert.equal(m[0].restarted, false, "already in that mode: no restart"); assert.equal(r.calls.kill.length, 1);
  m = await r.ask({ type: "v2_term_mode", id: "t1", mode: "yolo", rid: 3 }, "v2_term_error"); assert.match(m[0].error, /mode must be one of/); assert.equal(r.calls.kill.length, 1, "an unknown mode restarts nothing");
  m = await r.ask({ type: "v2_term_mode", id: "t1", mode: "auto", rid: 5 }, "v2_term_ack"); assert.equal(m[0].mode, "auto"); assert.equal(m[0].restarted, true); assert.ok(!m[0].notAvailable, "no footer to read here: the plain ack");
  assert.deepEqual(r.calls.mode.at(-1), ["t1", "auto"]); assert.equal(r.t1.permissionMode, "auto"); assert.equal(r.calls.kill.length, 2); r.t1.permissionMode = "plan"; r.calls.mode.length = 1; r.calls.kill.length = 1; r.calls.resume.length = 1; r.calls.resumeOpts.length = 1;
  r.t1.status = "busy"; r.sync(); m = await r.ask({ type: "v2_term_mode", id: "t1", mode: "default", rid: 4 }, "v2_term_ack"); assert.equal(m[0].queued, true);
  await new Promise((x) => setTimeout(x, 80)); assert.equal(r.calls.kill.length, 1, "a working terminal is never restarted (no footer to switch live here)");
  r.t1.status = "idle"; r.sync(); assert.ok(await until(() => r.calls.kill.length === 2), "restarted into the queued mode once idle"); assert.equal(r.t1.permissionMode, "default");
  const bad = rig({ resumeExits: true }); bad.sync();                                         // the first resume exits at once (claude would not start in that mode)
  m = await bad.ask({ type: "v2_term_mode", id: "t1", mode: "acceptEdits", rid: 1 }, "v2_term_error"); assert.match(m[0].error, /could not restart in acceptEdits mode/); assert.match(m[0].error, /back in default mode/);
  assert.equal(bad.t1.permissionMode, "default"); assert.ok(bad.t1.p, "started again in the old mode"); assert.equal(bad.calls.resume.length, 2);
});

test("mode chip: Auto that Claude Code did not start in is recorded as the mode it really is and the ack says so; a footer that agrees, or none, keeps the plain ack", async () => {
  const un = rig({ screen: () => foot("\u23F8 manual mode on \u00B7 ? for shortcuts") }); un.sync();
  const [m] = await un.ask({ type: "v2_term_mode", id: "t1", mode: "auto", rid: 1 }, "v2_term_ack");
  assert.deepEqual({ op: m.op, mode: m.mode, restarted: m.restarted, notAvailable: m.notAvailable, wanted: m.wanted }, { op: "mode", mode: "default", restarted: true, notAvailable: true, wanted: "auto" });
  assert.equal(un.t1.permissionMode, "default"); assert.deepEqual(un.calls.mode, [["t1", "auto"], ["t1", "default"]]); assert.equal(un.calls.kill.length, 1, "one restart, no second try"); assert.equal(un.t1.changing, false);
  const ok = rig({ screen: () => foot("\u23F5\u23F5 auto mode on (shift+tab to cycle)") }); ok.sync();
  const [a] = await ok.ask({ type: "v2_term_mode", id: "t1", mode: "auto", rid: 1 }, "v2_term_ack"); assert.equal(a.mode, "auto"); assert.equal(a.restarted, true); assert.ok(!a.notAvailable); assert.equal(ok.t1.permissionMode, "auto");
  const none = rig({ screen: () => ["a dialog covers the footer"] }); none.sync();
  const [n] = await none.ask({ type: "v2_term_mode", id: "t1", mode: "auto", rid: 1 }, "v2_term_ack"); assert.equal(n.mode, "auto"); assert.equal(n.restarted, true); assert.ok(!n.notAvailable); assert.equal(none.t1.permissionMode, "auto"); assert.deepEqual(none.calls.mode, [["t1", "auto"]]);
});

test("mode chip: a Codex or Copilot chat's own footer is never read as a Claude Code mode after the restart (Codex shows '? for shortcuts' in every mode)", async () => {
  const idle = fs.readFileSync(path.join(__dirname, "fixtures", "codex-term", "idle.txt"), "utf8").split(/\r?\n/);
  assert.ok(idle.some((l) => /^\s*\? for shortcuts/.test(l)), "the recorded Codex screen has the line an older Claude Code shows for Asks first");
  for (const account of ["codex", "copilot"]) {
    const r = rig({ screen: () => idle }); r.t1.account = account; r.sync();
    const [m] = await r.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_ack");
    assert.equal(m.mode, "plan", account); assert.equal(m.restarted, true); assert.ok(!m.notAvailable, account + ": the plain ack");
    assert.equal(r.t1.permissionMode, "plan", account + ": the mode asked for stays recorded"); assert.deepEqual(r.calls.mode, [["t1", "plan"]]);
  }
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

test("mode chip failures say what is really running: old process would not stop (still the old mode), new process up but signed out (the new mode stands), new process died (old mode, started again)", async () => {
  const stuck = rig({ killStays: true }); stuck.sync();
  let m = await stuck.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_error");
  assert.match(m[0].error, /did not stop, so it is still running in default mode/); assert.doesNotMatch(m[0].error, /back in/); assert.equal(stuck.t1.permissionMode, "default", "recorded mode = running mode"); assert.equal(stuck.calls.resume.length, 0, "no second process started over the first"); assert.equal(stuck.t1.changing, false);
  const login = rig({ waitCode: "not_logged_in" }); login.sync();
  m = await login.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_error");
  assert.match(m[0].error, /restarted in plan mode, but spare is signed out/); assert.doesNotMatch(m[0].error, /back in default/); assert.equal(login.t1.permissionMode, "plan", "the process runs with --permission-mode plan: that is what is recorded"); assert.ok(login.t1.p); assert.equal(login.calls.resume.length, 1);
  const died = rig({ resumeExits: true }); died.sync();
  m = await died.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_error");
  assert.match(m[0].error, /could not restart in plan mode/); assert.match(m[0].error, /back in default mode/); assert.equal(died.t1.permissionMode, "default"); assert.ok(died.t1.p); assert.equal(died.calls.resume.length, 2);
  const dead = rig({ resumeExits: true, resumeThrowsSecond: true }); dead.sync();
  const origResume = dead.terms.resume; let n = 0; dead.terms.resume = (id, o) => { if (++n === 2) throw new Error("no slots"); return origResume(id, o); };
  m = await dead.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_error"); assert.match(m[0].error, /the terminal is stopped, press Resume/); assert.equal(dead.t1.permissionMode, "default");
});

// ---- "Continue in Claude Code" on an earlier chat (earlier-history.js): a NEW terminal that starts with a hand-off note
const EARLIER_CHAT = (over = {}) => ({ id: "2026-11-13T00-21-51-349Z_aaaa1111", name: "Fix the login page", cwd: at("projects", "example-app", "sub"), model: "sonnet", account: "work", at: 1, messages: [
  { role: "user", content: [{ type: "text", text: "the login page 500s on submit" }] },
  { role: "assistant", content: [{ type: "text", text: "I will look at the handler." }, { type: "toolCall", id: "c1", name: "bash", arguments: "{\"command\":\"ls\"}" }] },
  { role: "toolResult", toolCallId: "c1", toolName: "bash", content: [{ type: "text", text: "TOOL-OUTPUT-NOT-IN-NOTE" }] },
  { role: "assistant", content: [{ type: "text", text: "The handler reads req.body.email before parsing. Fixed in auth.js." }] },
  { role: "user", content: [{ type: "text", text: "now add a test" }] }], ...over });
const fakeHist = (chat) => ({ read: (id) => (chat && id === chat.id ? { ok: true, chat } : { ok: false, code: "no_such_chat", error: "no such earlier chat" }) });

test("continue an earlier chat: a new terminal in the chat's own folder when it is a project, the last account, and a hand-off note as the first message", async () => {
  const chat = EARLIER_CHAT(), r = rig({ earlierHistory: fakeHist(chat), dirExists: () => true });
  const [c] = await r.ask({ type: "v2_term_continue", earlierId: chat.id, rid: 9 }, "v2_term_created");
  assert.equal(c.rid, 9); assert.equal(c.terminal.account, "work", "the chat's last account (signed in)");
  assert.deepEqual(c.handoff, { from: chat.id, turns: 8, folderFellBack: false, cwd: at("projects", "example-app", "sub") });
  assert.equal(r.calls.create.length, 1); assert.equal(r.calls.create[0].cwd, path.resolve(at("projects", "example-app", "sub"))); assert.equal(r.calls.create[0].name, "Fix the login page"); assert.equal(r.calls.create[0].permissionMode, "default");
  assert.ok(await until(() => r.calls.submit.length === 1)); const note = r.calls.submit[0][1];
  assert.match(note, /^\[Byx earlier chat\] You are continuing an earlier chat \(Fix the login page\)/);
  assert.match(note, new RegExp("It ran in " + reEsc(at("projects", "example-app", "sub")) + "\\.")); assert.doesNotMatch(note, /home folder/);
  assert.match(note, /You asked: the login page 500s on submit\nClaude replied: I will look at the handler\.\nClaude replied: The handler reads req\.body\.email before parsing\. Fixed in auth\.js\.\nYou asked: now add a test/, "the last turns, oldest first");
  assert.doesNotMatch(note, /TOOL-OUTPUT-NOT-IN-NOTE/, "tool output stays out of the note");
});

test("continue: a folder Byx does not list, or one that is gone, falls back to home and the note says so", async () => {
  const outside = EARLIER_CHAT({ cwd: path.join(OUTSIDE, "elsewhere") }), r = rig({ earlierHistory: fakeHist(outside), dirExists: () => true });
  const [c] = await r.ask({ type: "v2_term_continue", earlierId: outside.id }, "v2_term_created");
  assert.equal(r.calls.create[0].cwd, HOMEP); assert.equal(c.handoff.folderFellBack, true); assert.equal(c.handoff.cwd, path.join(OUTSIDE, "elsewhere"));
  assert.ok(await until(() => r.calls.submit.length === 1)); assert.match(r.calls.submit[0][1], /which is not a project Byx knows, so this terminal runs in the home folder instead/);
  const gone = EARLIER_CHAT(), g = rig({ earlierHistory: fakeHist(gone), dirExists: (p) => !/sub$/.test(p) });
  const [c2] = await g.ask({ type: "v2_term_continue", earlierId: gone.id }, "v2_term_created"); assert.equal(c2.handoff.folderFellBack, true); assert.equal(g.calls.create[0].cwd, HOMEP, "a registered folder that no longer exists is not used");
});

test("continue: an account can be chosen, a bad one, an unknown chat and a server without history are refused, and nothing is started for any of them", async () => {
  const chat = EARLIER_CHAT(), r = rig({ earlierHistory: fakeHist(chat), dirExists: () => true });
  const [c] = await r.ask({ type: "v2_term_continue", earlierId: chat.id, account: "spare" }, "v2_term_created"); assert.equal(r.calls.create[0].account, "spare");
  const err = async (rr, m, code) => { const [e] = await rr.ask({ type: "v2_term_continue", ...m }, "v2_term_error"); assert.equal(e.code, code, JSON.stringify(e)); assert.equal(rr.calls.create.length, 0); };
  const r2 = rig({ earlierHistory: fakeHist(chat), dirExists: () => true });
  await err(r2, { earlierId: chat.id, account: "root" }, "unknown_account"); await err(r2, { earlierId: "nope" }, "failed"); await err(r2, { earlierId: "../../etc/passwd" }, "failed"); await err(r2, {}, "failed");
  await err(rig(), { earlierId: chat.id }, "bad_request");
  assert.ok(c.terminal.id);
});

test("continue is idempotent per request id: a retry (lost answer, second click, reconnect) gets the first answer and starts no second terminal; another id starts another; a failure is forgotten", async () => {
  const chat = EARLIER_CHAT(), r = rig({ earlierHistory: fakeHist(chat), dirExists: () => true });
  const [a] = await r.ask({ type: "v2_term_continue", earlierId: chat.id, rid: "pc1-100" }, "v2_term_created");
  const [b] = await r.ask({ type: "v2_term_continue", earlierId: chat.id, rid: "pc1-100" }, "v2_term_created");
  assert.equal(r.calls.create.length, 1, "one terminal for one request id"); assert.equal(b.terminal.id, a.terminal.id); assert.equal(b.rid, "pc1-100", "the retry's answer carries its request id");
  assert.ok(await until(() => r.calls.submit.length === 1)); await new Promise((x) => setTimeout(x, 50)); assert.equal(r.calls.submit.length, 1, "the hand-off note was sent once");
  const [c] = await r.ask({ type: "v2_term_continue", earlierId: chat.id, rid: "pc2-200" }, "v2_term_created"); assert.notEqual(c.terminal.id, a.terminal.id); assert.equal(r.calls.create.length, 2);
  // no request id: nothing is remembered (the old behaviour)
  await r.ask({ type: "v2_term_continue", earlierId: chat.id }, "v2_term_created"); await r.ask({ type: "v2_term_continue", earlierId: chat.id }, "v2_term_created"); assert.equal(r.calls.create.length, 4);
  // a failed request is forgotten at once, so the same id can be tried again
  const real = r.terms.create; let boom = true; r.terms.create = (x) => { if (boom) { boom = false; throw new Error("too many running terminals (8)"); } return real(x); };
  const [e] = await r.ask({ type: "v2_term_continue", earlierId: chat.id, rid: "pc3-300" }, "v2_term_error"); assert.equal(e.code, "failed");
  const [ok] = await r.ask({ type: "v2_term_continue", earlierId: chat.id, rid: "pc3-300" }, "v2_term_created"); assert.ok(ok.terminal.id);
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
const sumOf = (r) => r.bridge.summaries().find((s) => s.id === "t1"), sum2 = (r) => r.bridge.summaries().find((s) => s.id === "t2") || {};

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

test("a hook permission prompt is read from the screen: a wrapped label stays one option, and arrows and Enter answer it", async () => {
  const m = menu(screenRows("permission-plan-write-wrapped.txt")); const r = wire(rig({ screen: () => m.rows(), formHoldMs: 0, formOpts: { pollMs: 1, timeoutMs: 200 } }), m);
  r.t1.needsInput = { type: "permission_prompt", message: "Claude needs your permission", at: 7 }; r.sync();
  const n = sumOf(r).needs; assert.equal(n.kind, "permission"); assert.equal(n.options.length, 3); assert.deepEqual(n.choices, ["allow_once", "allow_task", "deny"]);
  assert.match(n.options[1].label, /^Yes, and switch to accept edits/);
  await r.ask({ type: "v2_term_answer", id: "t1", choice: "deny" }, "v2_term_ack"); assert.deepEqual(r.calls.write.map((w) => w[1]), [DOWN, DOWN, "\r"]);
});

test("plan approval is found on the screen without a hook, shows the plan from ExitPlanMode, and Enter answers it", async () => {
  const m = menu(screenRows("plan-exit-dialog.txt")); const r = wire(rig({ screen: () => m.rows(), formHoldMs: 0, formOpts: { pollMs: 1, timeoutMs: 200 } }), m);
  r.append(r.transcript, { type: "assistant", uuid: "u-plan", timestamp: new Date().toISOString(), message: { id: "msg_plan", role: "assistant", content: [{ type: "tool_use", id: "toolu_p", name: "ExitPlanMode", input: { plan: "# Plan\n1. do it" } }] } });
  await r.ask({ type: "v2_term_open", id: "t1" }, "v2_term_snapshot"); r.sync(); r.sync();
  const sum = sumOf(r); assert.equal(sum.status, "needs_you"); assert.equal(sum.needs.kind, "plan"); assert.equal(sum.needs.plan, "# Plan\n1. do it"); assert.deepEqual(sum.needs.options.map((o) => o.n), [1, 2]);
  assert.deepEqual(sum.needs.choices, ["allow_task", "deny"], "'Yes, and switch to default ... for this session' counts as for-this-task");
  await r.ask({ type: "v2_term_answer", id: "t1", choice: "option", n: 1 }, "v2_term_ack"); assert.deepEqual(r.calls.write.map((w) => w[1]), ["\r"]);
});

test("plan approval: 'Tell Claude what to change' with a note moves onto the feedback field with the arrows, types the text and presses Enter; no digit is ever typed", async () => {
  const base = screenRows("plan-ready-to-code.txt"), opts = { formHoldMs: 0, formOpts: { pollMs: 1, timeoutMs: 100, typeMs: 1 } };
  const m = menu(base); const r = wire(rig({ screen: () => m.rows(), ...opts }), m);
  r.sync(); r.sync(); assert.equal(sumOf(r).needs.kind, "plan");
  const [ack] = await r.ask({ type: "v2_term_answer", id: "t1", choice: "option", n: 3, note: "keep it to one file\nplease" }, "v2_term_ack"); assert.equal(ack.n, 3);
  assert.deepEqual(r.calls.write.map((w) => w[1]), [DOWN, DOWN, "keep it to one file please", "\r"]);
  const m2 = menu(base); const r2 = wire(rig({ screen: () => m2.rows(), ...opts }), m2); r2.sync(); r2.sync();
  await r2.ask({ type: "v2_term_answer", id: "t1", choice: "option", n: 2 }, "v2_term_ack"); assert.deepEqual(r2.calls.write.map((w) => w[1]), [DOWN, "\r"]);
  const r3 = rig({ screen: () => base, ...opts }); r3.sync(); r3.sync();
  const [e] = await r3.ask({ type: "v2_term_answer", id: "t1", choice: "option", n: 3, note: "x" }, "v2_term_error"); assert.equal(e.code, "no_prompt");
  assert.deepEqual(r3.calls.write.map((w) => w[1]), [DOWN], "the screen did not follow: nothing more is typed");
});

test("the multi-question review page is a card of its own, with the answers read back", () => {
  const r = rig({ screen: () => screenRows("review-answers.txt") }); r.sync(); r.sync();
  const n = sumOf(r).needs; assert.equal(n.kind, "review"); assert.deepEqual(n.review.answers.map((a) => a.answer), ["Red", "Large"]); assert.deepEqual(n.options.map((o) => o.choice), ["allow_once", "deny"]);
});

test("no emulator (terms.screenLines missing): a hook prompt still gets its question from the raw bytes, without answers, and no screen dialog is invented", async () => {
  const r = rig(); r.t1.needsInput = { type: "permission_prompt", message: "m", at: 9 }; r.t1.buf = SCREEN; r.sync();
  const n = sumOf(r).needs; assert.equal(n.kind, "permission"); assert.ok(n.question); assert.deepEqual(n.options, []);
  r.t1.needsInput = null; r.sync(); r.sync(); assert.equal(sumOf(r).status, "idle");
});

test("Deny picked by its number: a Copilot or Codex screen prompt is refused with Esc, a Claude one gets arrows and Enter", async () => {
  for (const [account, sent] of [["copilot", ["\x1b"]], ["codex", ["\x1b"]], ["spare", [DOWN, DOWN, "\r"]]]) {
    const rows = ["Do you want to create probe.txt?", "❯ 1. Yes", "  2. Yes, and don't ask again this session", "  3. No, and tell it what to do differently"];
    const m = menu(rows); const r = wire(rig({ screen: () => m.rows(), formHoldMs: 0, formOpts: { pollMs: 1, timeoutMs: 200 } }), m); r.t1.account = account; r.t1.status = "busy"; r.t1.needsInput = { type: "permission_prompt", message: "m", at: 5 }; r.sync(); r.sync();
    await r.ask({ type: "v2_term_answer", id: "t1", choice: "option", n: 3 }, "v2_term_ack");
    assert.deepEqual(r.calls.write.map((w) => w[1]), sent, account);
  }
});

test("a Copilot or Codex denial whose Esc does not close the menu is an error, and the card stays with the reason", async () => {
  for (const account of ["copilot", "codex"]) {
    const rows = ["Do you want to create probe.txt?", "❯ 1. Yes", "  2. No, and tell it what to do differently"];
    const r = rig({ screen: () => rows, formHoldMs: 0, formOpts: { pollMs: 1, timeoutMs: 40 } }); r.t1.account = account; r.t1.status = "busy"; r.t1.needsInput = { type: "permission_prompt", message: "m", at: 5 }; r.sync(); r.sync();
    const n = sumOf(r).needs, [e] = await r.ask({ type: "v2_term_answer", id: "t1", choice: "option", n: 2, label: n.options[1].label, sig: n.sig }, "v2_term_error");
    assert.equal(e.code, "no_prompt"); assert.match(e.error, /did not go through/); assert.deepEqual(r.calls.write.map((w) => w[1]), ["\x1b"], account);
    assert.match(sumOf(r).needs.stalled, /Terminal tab/);
  }
});
test("plan feedback: a second answer is refused until the first one's Enter is in, and an Enter that does not close the plan is an error", async () => {
  const base = screenRows("plan-ready-to-code.txt"), m = menu(base), r = wire(rig({ screen: () => m.rows(), formHoldMs: 0, formOpts: { pollMs: 1, timeoutMs: 100, typeMs: 60 } }), m); r.sync(); r.sync();
  const first = r.ask({ type: "v2_term_answer", id: "t1", choice: "option", n: 3, note: "keep it small", rid: 1 }, "v2_term_ack");
  for (let i = 0; i < 200 && !r.calls.write.some((w) => w[1] === "keep it small"); i++) await new Promise((x) => setTimeout(x, 1));
  const [e] = await r.ask({ type: "v2_term_answer", id: "t1", choice: "option", n: 1, rid: 2 }, "v2_term_error"); assert.equal(e.code, "busy");
  await first; assert.deepEqual(r.calls.write.map((w) => w[1]), [DOWN, DOWN, "keep it small", "\r"]);
  const d = menu(base), key = d.key; d.key = (k) => { if (k !== "\r") key(k); };
  const r2 = wire(rig({ screen: () => d.rows(), formHoldMs: 0, formOpts: { pollMs: 1, timeoutMs: 40, typeMs: 1 } }), d); r2.sync(); r2.sync();
  const [e2] = await r2.ask({ type: "v2_term_answer", id: "t1", choice: "option", n: 3, note: "x" }, "v2_term_error"); assert.match(e2.error, /did not go through/);
});
test("held permission (PermissionRequest hook): the card comes from the request, and the answer goes back through the hook, never as a keypress", async () => {
  const r = rig({ formOpts: { pollMs: 1, timeoutMs: 20, listSettleMs: 0 } }); r.t1.status = "busy";
  const hold = (canAlways, at) => { r.t1.permReq = { rid: "aaaaaa", at, tool: "Bash", label: "npm test", preview: '{"command":"npm test"}', canAlways }; r.t1.needsInput = { type: "permission_hook", hook: true, message: "Allow Bash: npm test?", at }; };
  hold(true, 11);
  const n = (r.sync(), sumOf(r)).needs;
  assert.equal(n.kind, "permission"); assert.equal(n.via, "hook"); assert.equal(n.tool, "Bash"); assert.match(n.preview, /npm test/); assert.equal(n.question, "Allow Bash: npm test?");
  assert.deepEqual(n.options.map((o) => [o.n, o.choice]), [[1, "allow_once"], [2, "allow_task"], [3, "deny"], [4, null]]); assert.deepEqual(n.choices, ["allow_once", "allow_task", "deny"]);
  const ans = async (m) => (await r.ask({ type: "v2_term_answer", id: "t1", ...m }, "v2_term_ack"))[0];
  assert.equal((await ans({ choice: "allow_task" })).n, 2); assert.deepEqual(r.calls.perm[0], ["t1", { via: "always" }]);
  hold(true, 12); r.sync(); const noted = await ans({ choice: "option", n: 3, note: "use the dev database" }); assert.deepEqual(r.calls.perm[1], ["t1", { via: "deny", message: "use the dev database" }]);
  assert.equal(noted.undelivered, undefined, "with no screen to say the prompt has closed, the note goes with the denial"); assert.deepEqual(r.calls.submit, []);
  hold(true, 13); r.sync(); await ans({ choice: "option", n: 4 }); assert.equal(r.calls.perm[2][1].via, "defer", "'answer in the terminal' hands the dialog back to Claude Code");
  hold(false, 14); const none = (r.sync(), sumOf(r)).needs; assert.deepEqual(none.options.map((o) => o.choice), ["allow_once", "deny", null], "no 'for this session' when Claude offered nothing to remember");
  const [e] = await r.ask({ type: "v2_term_answer", id: "t1", choice: "allow_task" }, "v2_term_error"); assert.equal(e.code, "not_offered");
  assert.deepEqual(r.calls.write, [], "nothing was typed into the terminal for any of it");
});

test("a held permission the transcript has gone past (answered in the terminal, or the CLI moved on): the bridge has terminals.js settle it, so every client loses the card", async () => {
  const r = rig(); r.t1.status = "busy";
  const at = Date.now(), iso = (ms) => new Date(ms).toISOString();
  r.t1.permReq = { rid: "bbbbbb", at, tool: "Bash", label: "git checkout --theirs a.txt", preview: "", canAlways: false };
  r.t1.needsInput = { type: "permission_hook", hook: true, message: "Allow Bash: git checkout --theirs a.txt?", at };
  r.bridge.snapshot("t1"); r.sync();
  assert.equal(sumOf(r).status, "needs_you", "nothing newer than the request in the transcript: the card stays"); assert.deepEqual(r.calls.settle, []);
  // the call the request is about, still running, written just after the request: not a sign of anything
  r.append(r.transcript, { type: "assistant", uuid: "u-call", timestamp: iso(at + 200), message: { id: "m-call", role: "assistant", content: [{ type: "tool_use", id: "tu-1", name: "Bash", input: { command: "git checkout --theirs a.txt" } }] } });
  r.sync(); assert.equal(sumOf(r).status, "needs_you", "the pending call itself does not clear it");
  // Claude wrote on (the person answered in the terminal): the card goes, on the server
  r.append(r.transcript, { type: "assistant", uuid: "u-late", timestamp: iso(at + 1500), message: { id: "m-late", role: "assistant", content: [{ type: "text", text: "Resolved the conflict." }] } });
  r.sync();
  assert.equal(r.calls.settle.at(-1)[0], "t1"); assert.equal(r.calls.settle.at(-1)[1], Date.parse(iso(at + 1500)));
  assert.notEqual(sumOf(r).status, "needs_you"); assert.equal(sumOf(r).needs, null); assert.equal(r.t1.permReq, null);
});

test("Esc in the Terminal tab fires no Stop hook: the transcript's interrupt line ends the running turn", () => {
  const r = rig(), calls = []; r.terms.settleInterrupted = (id, at) => calls.push([id, at]);
  r.t1.status = "busy"; r.bridge.snapshot("t1"); r.sync(); assert.deepEqual(calls, []);
  const at = new Date().toISOString();
  r.append(r.transcript, { type: "user", uuid: "u-stop", timestamp: at, message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } });
  r.sync(); assert.deepEqual(calls.at(-1), ["t1", Date.parse(at)]);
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

// ---- plan mode: the form submits itself, and a stall says so instead of spinning
const planRig = (s, over = {}) => {
  const r = rig({ screen: () => s.rows(), formHoldMs: 0, formOpts: { pollMs: 2, timeoutMs: 120, typeMs: 1 }, ...over });
  const wr = r.terms.write; r.terms.write = (id, d, o) => { s.key(d); return wr(id, d, o); };      // the keys reach the simulated Claude
  return r;
};
const settle = async (r) => { for (let i = 0; i < 60 && !r.t1.needsInput; i++) { await new Promise((ok) => setTimeout(ok, 5)); r.sync(); } };
const ansForm = async (r, m) => {
  const n = r.msgs.length, done = (x) => x.type === "v2_term_ack" || x.type === "v2_term_error";
  assert.equal(r.bridge.handleWs({ type: "v2_term_answer", id: "t1", choice: "form", ...m }, r.ctx), true); await until(() => r.msgs.slice(n).some(done), 3000);
  return r.msgs.slice(n).find(done);
};

test("plan mode: a two-question form read off the screen is answered and submitted by itself, the plan menu that follows is its own card, and nothing is left busy", async () => {
  const s = sim([Q.colour, Q.size], { plan: true, afterPlan: true }), r = planRig(s);
  r.sync(); r.sync(); await settle(r);
  assert.equal(sumOf(r).needs.kind, "question"); assert.equal(sumOf(r).needs.form.questions.length, 2);
  const ack = await ansForm(r, { answers: [{ picks: [1] }, { picks: [0] }] });
  assert.equal(ack.type, "v2_term_ack"); assert.equal(ack.submitted, true); assert.equal(s.S.done, true, "Submit answers was pressed without a second click");
  assert.deepEqual(r.calls.write.map(([, k]) => k).slice(-3), ["2", "1", "1"], "digit, digit, then Submit on the review page");
  r.sync(); r.sync(); const n = sumOf(r).needs; assert.equal(n.kind, "plan", "Claude's plan menu is the next card"); assert.equal(n.stalled, undefined);
  r.t1.needsInput = null; r.sync(); r.sync();
  const again = await ansForm(r, { answers: [{ picks: [0] }, { picks: [0] }] }); assert.notEqual(again.code, "busy", "the form is not stuck 'being filled in'");
});

test("plan mode, one page at a time (a form the server could not read as a whole): the review page that follows the last page is submitted by itself, once", async () => {
  const s = sim([Q.colour, Q.size], { plan: true }), r = planRig(s);
  r.t1.needsInput = null; r.sync(); r.sync(); await settle(r);
  const page = async (picks) => { const a = await ansForm(r, { page: true, answers: [{ picks }] }); assert.equal(a.type, "v2_term_ack", JSON.stringify(a)); assert.equal(a.submitted, false); r.sync(); r.sync(); };
  await page([0]); assert.equal(s.S.page, 1, "on to the second question"); assert.equal(s.S.review, false);
  await page([1]); assert.equal(s.S.review, true, "the review page is up");
  await until(() => s.S.done, 1000); assert.equal(s.S.done, true, "and it was submitted with no click on the chat");
  assert.deepEqual(r.calls.write.map(([, k]) => k).filter((k) => k === "1").length, 2, "digit for question 1 and Submit: Submit is pressed once");
  await new Promise((ok) => setTimeout(ok, 30)); r.sync(); r.sync(); assert.deepEqual(r.calls.write.map(([, k]) => k).slice(-2), ["2", "1"], "no further key after Submit");
});

test("a review page the person reached in the Terminal tab is NOT submitted for them (a review page with a warning is covered in v2-needscards)", async () => {
  const s = sim([Q.colour, Q.size], { plan: true }); s.S.review = true; s.S.answers[0].picks.add(0); s.S.answers[1].picks.add(1);
  const r = planRig(s); r.sync(); r.sync(); r.sync(); assert.equal(sumOf(r).needs.kind, "review"); assert.deepEqual(r.calls.write, [], "not armed: nothing pressed");
  const warn = planRig({ rows: () => screenRows("review-unanswered.txt"), key: () => {} }); warn.sync(); warn.sync();
  assert.equal(sumOf(warn).needs.review.warning.length > 0, true); assert.deepEqual(warn.calls.write, []);
});

test("a send that a dialog held back is answered as busy, so the page keeps it queued; a new chat's first message is typed again", async () => {
  const r = rig(), submit = r.terms.submit, mids = [], note = () => (sum2(r).firstNote || null); let open = true;
  r.terms.submit = async (id, text, o) => { mids.push(o && o.mid); if (open) throw Object.assign(new Error("claude has a question open on its screen"), { code: "busy" }); return submit(id, text); };
  const [e] = await r.ask({ type: "v2_term_send", id: "t1", mid: "m1", text: "hello" }, "v2_term_error"); assert.equal(e.code, "busy"); assert.match(e.error, /question open/); assert.deepEqual(mids, ["m1"]);
  await r.ask({ type: "v2_term_create", project: "probe", account: "work", text: "start here" }, "v2_term_created"); assert.deepEqual(r.calls.submit, []);
  assert.ok(await until(() => note(), 3000)); assert.match(note().note, /^Your first message waits\. claude has a question open/);      // the page says why
  open = false; assert.ok(await until(() => r.calls.submit.length === 1, 3000)); assert.deepEqual(r.calls.submit, [["t2", "start here"]]); assert.equal(new Set(mids.slice(1)).size, 1); assert.ok(mids[1]); await until(() => !note(), 1000); assert.equal(note(), null);
});
test("a first message that was held back outlasts a long turn the person runs meanwhile; when the input box is not found, the note says it goes by itself", async () => {
  const r = rig(), opts = [], ready = r.terms.waitReady; let n = 0;
  r.terms.waitReady = (t, o) => { opts.push((o && o.timeoutMs) || 0); return ready(t, o); };
  r.terms.submit = async () => { if (++n === 1) throw Object.assign(new Error("close what is open there, then try again"), { code: "unseen" }); };
  await r.ask({ type: "v2_term_create", project: "probe", account: "work", text: "start here" }, "v2_term_created");
  assert.ok(await until(() => sum2(r).firstNote, 3000)); assert.match(sum2(r).firstNote.note, /sent by itself/); assert.doesNotMatch(sum2(r).firstNote.note, /try again/); assert.equal(sum2(r).firstNote.text, "start here", "with its text, so a prompt of the person's own does not clear the note");
  assert.ok(await until(() => n === 2, 3000)); assert.equal(opts[0], 0, "a start has its usual limit"); assert.ok(opts[1] > 3600e3, "a waiting message does not");
});
test("a new chat that is removed while its first message waits: no error is thrown past the log", async () => {
  const r = rig(), errs = [], on = (e) => errs.push(e); process.on("unhandledRejection", on); let n = 0;
  try {
    r.terms.submit = async () => { n++; if (n === 1) throw Object.assign(new Error("a question is open"), { code: "busy" }); throw new Error("terminal is not running"); };
    await r.ask({ type: "v2_term_create", project: "probe", account: "work", text: "start here" }, "v2_term_created"); assert.ok(await until(() => n === 1, 2000)); const get = r.terms.get; r.terms.get = (id) => (id === "t2" ? null : get(id));    assert.ok(await until(() => n === 2, 3000)); await new Promise((x) => setTimeout(x, 100)); assert.deepEqual(errs, []);
  } finally { process.off("unhandledRejection", on); }
});
test("a new chat's first message that cannot be sent is kept on the page with the reason", async () => {
  const r = rig(); r.terms.submit = async () => { throw Object.assign(new Error("it may already have been sent"), { code: "unsure" }); };
  await r.ask({ type: "v2_term_create", project: "probe", account: "work", text: "start here" }, "v2_term_created");
  assert.ok(await until(() => sum2(r).firstNote, 3000)); const s = sum2(r); assert.deepEqual(s.firstNote, { note: "Your first message was not sent. it may already have been sent", text: "start here" });
  const D = await import("../web/src/lib/termData.js"), b = D.termBanners(s).find((x) => x.key === "first"); assert.ok(b && /was not sent/.test(b.title) && b.text === "start here");
});
test("unsent text in the input box: a send is refused in plain words before a picture is saved or the turn is stopped; /model is not typed; a queued model waits for the box", async () => {
  const WHY = "There is unsent text in the input box in the Terminal tab: send it or delete it there.", r = rig(); let why = WHY; r.terms.blocked = () => why;
  r.t1.status = "busy"; const [e] = await r.ask({ type: "v2_term_send", id: "t1", text: "x", force: true, images: [{ data: "not a picture", mimeType: "image/png" }] }, "v2_term_error");
  assert.equal(e.code, "busy"); assert.equal(e.hold, true); assert.equal(e.error, WHY); assert.deepEqual(r.calls.write, []); assert.deepEqual(r.calls.submit, []);
  r.t1.status = "idle"; const [m] = await r.ask({ type: "v2_term_model", id: "t1", model: "sonnet" }, "v2_term_error"); assert.equal(m.code, "busy"); assert.equal(m.error, WHY); assert.deepEqual(r.calls.typed, []); assert.ok(!r.t1.changing);
  r.t1.status = "busy"; await r.ask({ type: "v2_term_model", id: "t1", model: "sonnet" }, "v2_term_ack"); r.t1.status = "idle"; await new Promise((x) => setTimeout(x, 1000)); assert.deepEqual(r.calls.typed, []);
  why = ""; assert.ok(await until(() => r.calls.typed.length === 1, 3000), "typed once the box is empty"); assert.deepEqual(r.calls.typed, [["t1", "/model sonnet"]]);
});
test("a stall is shown: the answer is refused with the reason, the need stays with an error the card can show, busy is cleared, and it ends when the person moves on", async () => {
  const s = sim([Q.colour, Q.size], { plan: true, stuckReview: true }), r = planRig(s);
  r.sync(); r.sync(); await settle(r);
  const e = await ansForm(r, { answers: [{ picks: [0] }, { picks: [1] }] });
  assert.equal(e.type, "v2_term_error"); assert.equal(e.code, "no_prompt"); assert.match(e.error, /not accepted/);
  r.sync(); r.sync(); const sum = sumOf(r); assert.equal(sum.status, "needs_you"); assert.match(sum.needs.stalled, /not accepted/);
  assert.equal(sum.needs.kind, "review", "the review page is still on the screen: its Submit button stays on the card");
  assert.deepEqual(r.calls.write.map(([, k]) => k).filter((k) => k === "1").length, 2, "Submit was pressed once (the digit of question 1 is the other 1)");
  const again = await ansForm(r, { answers: [{ picks: [0] }, { picks: [1] }] }); assert.notEqual(again.code, "busy", "busy was cleared");
  r.t1.needsInput = null; r.sync(); r.sync(); assert.equal(sumOf(r).needs && sumOf(r).needs.stalled, undefined, "a key in the Terminal tab ends the error");
});

test("a stall with nothing readable on the screen keeps the need (with its reason) instead of showing an idle chat that waits for ever", async () => {
  const s = sim([Q.colour, Q.size]); let blank = false, mute = false;
  const r = planRig({ rows: () => (blank ? ["", "  Claude is thinking", ""] : s.rows()), key: (k) => { if (!mute) s.key(k); }, S: s.S }, { formOpts: { pollMs: 2, timeoutMs: 30, typeMs: 1 } });
  r.sync(); r.sync(); await settle(r); mute = true;          // the form was read; now the TUI stops following the keys
  const e = await ansForm(r, { answers: [{ picks: [0] }, { picks: [1] }] }); assert.equal(e.type, "v2_term_error"); assert.equal(e.code, "no_prompt");
  blank = true; r.sync(); r.sync(); r.sync();
  const sum = sumOf(r); assert.equal(sum.status, "needs_you"); assert.match(sum.needs.stalled, /no longer what was expected/); assert.deepEqual(sum.needs.options, []);
  r.t1.needsInput = null; r.sync(); r.sync(); assert.equal(sumOf(r).status, "idle");
});

// ---- the mode shown follows the mode Claude Code is really in (its footer line), without a restart
const { modeOfRows } = require("../v2/screen-mode");
const foot = (text) => ["\u276F ", "  " + text];
test("modeOfRows: the footer of each mode, the old default, Claude's own text never counts, and no footer means unknown", () => {
  const m = (text) => modeOfRows(foot(text));
  assert.equal(m("\u23F8 plan mode on (shift+tab to cycle)"), "plan"); assert.equal(m("\u23F5\u23F5 accept edits on (shift+tab to cycle)"), "acceptEdits");
  assert.equal(m("\u23F5\u23F5 bypass permissions on (shift+tab to cycle)"), "bypassPermissions"); assert.equal(m("\u23F5\u23F5 auto mode on"), "auto");
  assert.equal(m("\u23F8 manual mode on \u00B7 esc to interrupt \u00B7 \u2190 2 agents"), "default"); assert.equal(m("\u23F5\u23F5 auto-accept edits on"), "acceptEdits");
  assert.equal(m("? for shortcuts"), "default"); assert.equal(m("\u23F5\u23F5 don't ask on"), "dontAsk");
  assert.equal(modeOfRows(["\u25CF the footer says: plan mode on", "plan mode on", "\u2502 \u23F8 plan mode on \u2502"]), null, "text that does not start with the glyph is not a footer");
  assert.equal(modeOfRows(screenRows("plan-exit-dialog.txt")), null, "a dialog has no footer"); assert.equal(modeOfRows(screenRows("idle-after-answer.txt")), "default"); assert.equal(modeOfRows(null), null);
});

async function planThenAnswer(after, over = {}) {
  let rows = () => screenRows("plan-exit-dialog.txt"); const r = rig({ screen: () => rows(), formHoldMs: 0, ...over }); r.t1.permissionMode = "plan";
  fs.writeFileSync(r.eventsFile, JSON.stringify(ev("UserPromptSubmit", { permission_mode: "plan" })) + "\n");      // a plan-mode chat's hooks say plan
  await r.ask({ type: "v2_term_open", id: "t1" }, "v2_term_snapshot"); r.sync(); r.sync();
  assert.equal(sumOf(r).needs.kind, "plan"); assert.equal(sumOf(r).permissionMode, "plan", "while the plan is being asked about, it is still plan mode");
  r.msgs.length = 0; await r.ask({ type: "v2_term_answer", id: "t1", choice: "option", n: 1 }, "v2_term_ack");
  rows = () => foot(after); return r;
}
const noRestart = (r) => { assert.deepEqual(r.calls.kill, [], "no restart"); assert.deepEqual(r.calls.resume, []); assert.deepEqual(r.calls.mode, [], "the picker's restart path was not used"); };

test("plan approved with accept edits: the header says Edits allowed, the terminal record follows, nobody is restarted, and the open chat is told", async () => {
  const r = await planThenAnswer("\u23F5\u23F5 accept edits on (shift+tab to cycle)");
  r.bridge.tick(); assert.equal(r.t1.permissionMode, "plan", "one read of the footer is not enough (summaries() reads too, so the record is looked at); the first tick after the answer saw the footer once"); r.bridge.tick();
  assert.equal(sumOf(r).permissionMode, "acceptEdits"); assert.equal(r.t1.permissionMode, "acceptEdits"); assert.deepEqual(r.calls.note, [["t1", "acceptEdits"]]); noRestart(r);
  const st = r.msgs.filter((m) => m.type === "v2_term_status"); assert.equal(st.at(-1).summary.permissionMode, "acceptEdits", "pushed to the open chat: no reload needed");
  r.sync(); r.sync(); assert.equal(r.calls.note.length, 1, "told once");
});

test("plan approved with bypass: the true label shows, bypass is still not on offer without BYX_ALLOW_BYPASS, and it is on offer with it", async () => {
  const r = await planThenAnswer("\u23F5\u23F5 bypass permissions on (shift+tab to cycle)"); r.sync(); r.sync();
  assert.equal(sumOf(r).permissionMode, "bypassPermissions"); noRestart(r);
  const [l] = await r.ask({ type: "v2_term_list" }, "v2_term_list"); assert.ok(!l.modes.includes("bypassPermissions"), "the picker's list is unchanged"); assert.equal(l.terminals[0].permissionMode, "bypassPermissions");
  const [e] = await r.ask({ type: "v2_term_mode", id: "t1", mode: "bypassPermissions" }, "v2_term_error"); assert.match(e.error, /mode must be one of/); noRestart(r);
  const on = await planThenAnswer("\u23F5\u23F5 bypass permissions on (shift+tab to cycle)"); on.terms.allowBypass = true; on.sync(); on.sync();
  assert.equal(sumOf(on).permissionMode, "bypassPermissions"); assert.ok((await on.ask({ type: "v2_term_list" }, "v2_term_list"))[0].modes.includes("bypassPermissions"));
});

test("a plain plan approval stays correct: back to default shows Asks first's mode, and a footer that still says plan changes nothing", async () => {
  const d = await planThenAnswer("\u23F8 manual mode on \u00B7 ? for shortcuts"); d.sync(); d.sync(); assert.equal(sumOf(d).permissionMode, "default"); assert.equal(d.t1.permissionMode, "default"); noRestart(d);
  const p = await planThenAnswer("\u23F8 plan mode on (shift+tab to cycle)"); p.sync(); p.sync(); p.sync(); assert.equal(sumOf(p).permissionMode, "plan"); assert.deepEqual(p.calls.note, []); noRestart(p);
});

test("Shift+Tab in the raw tab: the footer changes with no plan dialog and the header follows; a flicker of one read does not", async () => {
  let rows = () => foot("\u23F8 manual mode on \u00B7 ? for shortcuts"); const r = rig({ screen: () => rows() }); r.sync(); r.sync(); assert.equal(sumOf(r).permissionMode, "default");
  rows = () => foot("\u23F5\u23F5 accept edits on"); r.sync(); rows = () => foot("\u23F8 manual mode on"); r.sync(); r.sync(); assert.equal(sumOf(r).permissionMode, "default", "a frame that is gone by the next read is not believed");
  rows = () => foot("\u23F5\u23F5 accept edits on"); r.sync(); r.sync(); assert.equal(sumOf(r).permissionMode, "acceptEdits");
  rows = () => ["a dialog covers the footer"]; r.sync(); r.sync(); assert.equal(sumOf(r).permissionMode, "acceptEdits", "no footer on the screen: what was last seen stands");
});

test("the footer's two reads must be in a row: a covered footer, or a terminal that was not running, in between starts the count again", () => {
  const manual = foot("\u23F8 manual mode on \u00B7 ? for shortcuts"), edits = foot("\u23F5\u23F5 accept edits on");
  let rows = manual; const r = rig({ screen: () => rows }); r.sync(); r.sync(); assert.equal(r.t1.permissionMode, "default");
  rows = edits; r.sync(); rows = ["a dialog covers the footer"]; r.sync(); rows = edits; r.sync();
  assert.equal(r.t1.permissionMode, "default", "one read before the dialog and one after it are not two in a row"); r.sync(); assert.equal(r.t1.permissionMode, "acceptEdits");
  rows = manual; r.sync(); const p = r.t1.p; r.t1.p = null; r.sync(); r.t1.p = p; r.sync();
  assert.equal(r.t1.permissionMode, "acceptEdits", "nor are one read before the terminal stopped and one after it came back"); r.sync(); assert.equal(r.t1.permissionMode, "default");
  assert.deepEqual(r.calls.note, [["t1", "acceptEdits"], ["t1", "default"]]);
});
test("the rows the footer was read from are kept for the background-work reading, and are none when there is no screen", () => {
  let rows = Object.freeze(foot("\u23F5\u23F5 auto mode on \u00B7 1 background task \u00B7 esc to stop")); const r = rig({ screen: () => rows }), w = () => r.bridge._W.get("t1");
  r.sync(); assert.equal(w().modeRows, rows, "the same rows the mode was read from (bridge/activity.ts reads the footer's work from them)");
  const next = Object.freeze(foot("\u23F8 manual mode on")); rows = next; r.sync(); assert.equal(w().modeRows, next);
  rows = null; r.sync(); assert.equal(w().modeRows, null, "no emulator rows: nothing to read work from");
});

test("a mode change from the chip still restarts, and an old footer on the screen does not undo it", async () => {
  let r; r = rig({ screen: () => foot(r.calls.resume.length ? "\u23F8 plan mode on (shift+tab to cycle)" : "\u23F8 manual mode on \u00B7 ? for shortcuts") }); r.sync(); r.sync();
  const [m] = await r.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_ack"); assert.equal(m.restarted, true); assert.deepEqual(r.calls.mode, [["t1", "plan"]]);
  assert.equal(r.t1.permissionMode, "plan", "the old process's footer, read while it was stopping, did not write default back"); r.sync(); r.sync(); assert.equal(sumOf(r).permissionMode, "plan"); assert.deepEqual(r.calls.note, [], "the new process's footer agrees with the record");
});

test("without an emulator the hook's permission_mode is what is shown and recorded", () => {
  const r = rig(); r.append(r.eventsFile, ev("PostToolUse", { permission_mode: "acceptEdits" })); r.sync();
  assert.equal(sumOf(r).permissionMode, "acceptEdits"); assert.equal(r.t1.permissionMode, "acceptEdits");
});

test("carry on in a new chat: a NEW terminal on the account asked for, with a note of the last turns; the old chat is not touched; the same request id starts one terminal", async () => {
  const r = rig({ dirExists: () => true });
  const [c] = await r.ask({ type: "v2_term_carry_on", id: "t1", account: "work", rid: 5 }, "v2_term_created");
  assert.equal(c.rid, 5); assert.equal(c.terminal.account, "work"); assert.equal(r.calls.create.length, 1);
  assert.equal(r.calls.create[0].account, "work"); assert.equal(r.calls.create[0].name, "probe (carried on)"); assert.equal(r.calls.create[0].cwd, path.resolve(at("projects", "example-app")));
  assert.equal(c.handoff.from, "t1"); assert.equal(c.handoff.folderFellBack, false);
  assert.ok(await until(() => r.calls.submit.length === 1)); const note = r.calls.submit[0][1];
  assert.match(note, /^\[Byx new chat\] You are carrying on a chat \(probe\)\. The old chat ran on Claude \(account spare\) and stays open there, untouched\. This new chat runs on Claude \(account work\), so it has none of the old chat's memory/);
  assert.match(note, /Recent turns \(oldest first\):/); assert.match(note, /You asked: /);
  assert.deepEqual(r.calls.kill, [], "the old chat is left running"); assert.deepEqual(r.calls.resume, []);
  const [c2] = await r.ask({ type: "v2_term_carry_on", id: "t1", account: "work", rid: 5 }, "v2_term_created");
  assert.equal(r.calls.create.length, 1, "a retry with the same request id does not start a second terminal"); assert.equal(c2.terminal.id, c.terminal.id);
});

test("carry on: no account = the same one (the note then does not say the memory is lost); an unknown account, an unknown chat and a chat outside a project are handled", async () => {
  const r = rig({ dirExists: () => true });
  await r.ask({ type: "v2_term_carry_on", id: "t1" }, "v2_term_created"); assert.equal(r.calls.create[0].account, "spare");
  assert.ok(await until(() => r.calls.submit.length === 1)); assert.doesNotMatch(r.calls.submit[0][1], /none of the old chat's memory/);
  const [e] = await r.ask({ type: "v2_term_carry_on", id: "t1", account: "nope" }, "v2_term_error"); assert.equal(e.code, "unknown_account"); assert.equal(r.calls.create.length, 1);
  const [e2] = await r.ask({ type: "v2_term_carry_on", id: "t99" }, "v2_term_error"); assert.equal(e2.code, "no_such_terminal");
  const o = rig({ dirExists: () => true }); o.T.get("t1").cwd = path.join(OUTSIDE, "elsewhere");
  const [c] = await o.ask({ type: "v2_term_carry_on", id: "t1", account: "work" }, "v2_term_created"); assert.equal(c.handoff.folderFellBack, true); assert.equal(o.calls.create[0].cwd, HOMEP);
});

test("move to project (the sidebar's right click): the chat's summary and every page get the new project; an unknown project is refused; an empty name goes back to its folder's project", async () => {
  const r = rig(); r.sync();
  const proj = () => r.bridge.summaries().find((s) => s.id === "t1").project;
  let m = await r.ask({ type: "v2_term_project", id: "t1", project: "other", rid: 1 }, "v2_term_ack");
  assert.equal(m.find((x) => x.type === "v2_term_ack").project, "other"); assert.equal(proj(), "other");
  assert.ok(r.sent.some((o) => o.type === "v2_term_state" && o.id === "t1" && o.project === "other"), "every page is told");
  m = await r.ask({ type: "v2_term_project", id: "t1", project: "nope", rid: 2 }, "v2_term_error"); assert.match(m[0].error, /unknown project/); assert.equal(m[0].code, "bad_request"); assert.equal(proj(), "other", "a refused name changes nothing");
  m = await r.ask({ type: "v2_term_project", id: "t1", project: "", rid: 3 }, "v2_term_ack"); assert.equal(proj(), "probe", "back to the project its folder is in");
  m = await r.ask({ type: "v2_term_project", id: "t99", project: "other", rid: 4 }, "v2_term_error"); assert.equal(m[0].code, "no_such_terminal");
});

test("move to project: the project is kept in the chat's attachment record (what was told stays) and is read back after a restart", async () => {
  const r = rig(); r.sync();
  r.bridge._told.set("t1", { project: "probe", keys: ["skill\0tdd"] });
  await r.ask({ type: "v2_term_project", id: "t1", project: "other", rid: 1 }, "v2_term_ack");
  assert.deepEqual(r.bridge._told.get("t1"), { project: "other", keys: ["skill\0tdd"] }, "the keys it was told are kept");
  const again = createTold({ file: path.join(r.dir, "term-attach.json") });
  assert.equal(again.get("t1").project, "other", "read back from the store");
  const n = rig(); n.sync(); await n.ask({ type: "v2_term_project", id: "t1", project: "other", rid: 1 }, "v2_term_ack");
  assert.equal(n.bridge._told.get("t1").project, "other", "a chat with no record gets one that only remembers its project"); assert.equal(n.bridge._told.get("t1").fresh, true);
});

test("a page cannot type a sign-out, exit or bare /resume into a terminal, nor send pictures with a /command; other commands go through", async () => {
  const r = rig(); r.sync();
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
  for (const text of ["/logout", "/exit", "/resume", "/LOGIN", "/quit now"]) { const m = await r.ask({ type: "v2_term_send", id: "t1", text, rid: 1 }, "v2_term_error"); assert.equal(m[0].code, "bad_request", text); assert.match(m[0].error, /not sent from the chat/, text); }
  const withImg = await r.ask({ type: "v2_term_send", id: "t1", text: "/compact", images: [{ mimeType: "image/png", data: png }], rid: 3 }, "v2_term_error");
  assert.equal(withImg[0].code, "bad_request"); assert.match(withImg[0].error, /cannot carry pictures/);
  assert.deepEqual(r.calls.submit, []);
  const ok = await r.ask({ type: "v2_term_send", id: "t1", text: "/compact", rid: 2 }, "v2_term_ack"); assert.ok(ok.some((x) => x.type === "v2_term_ack"));
  const arg = await r.ask({ type: "v2_term_send", id: "t1", text: "/resume abc", rid: 4 }, "v2_term_ack"); assert.ok(arg.some((x) => x.type === "v2_term_ack"), "/resume with an argument is allowed");
  assert.deepEqual(r.calls.submit.map((c) => c[1]), ["/compact", "/resume abc"]);
  // a message that merely starts with a path is not a command: pictures may go with it, and a path ending in a blocked name is not blocked
  const pathImg = await r.ask({ type: "v2_term_send", id: "t1", text: "/home/me/app.log why does this fail?", images: [{ mimeType: "image/png", data: png }], rid: 5 }, "v2_term_ack");
  assert.ok(pathImg.some((x) => x.type === "v2_term_ack"), "a path with a picture is a normal message");
  const pathExit = await r.ask({ type: "v2_term_send", id: "t1", text: "/usr/exit/notes.txt", rid: 6 }, "v2_term_ack"); assert.ok(pathExit.some((x) => x.type === "v2_term_ack"));
});

// ---- "Continue here in a new chat" on a record a Byx Desktop synced (v2/synced.js readChat): a NEW chat on this Server with a hand-off note, never the record itself
test("continue a synced record: a new chat in the record's folder when this Server has it (a listed project that exists), else the home folder; the default account, a note naming the device; a retry starts one", async () => {
  const chat = { deviceId: "devAAAAAAAA", cli: "claude", sid: SID, deviceName: "Laptop", name: "Tidy the parser", cwd: "D:\\work\\parser", messages: EARLIER_CHAT().messages };
  const reads = [];
  const synced = { read: (d, cli, sid, o) => { reads.push([d, cli, sid, o.messages]); return d === chat.deviceId && cli === "claude" && sid === SID ? { ok: true, chat } : { ok: false, code: "not_found", error: "no such synced record" }; } };
  const r = rig({ synced, dirExists: () => true });
  chat.cwd = at("projects", "example-app"); const deviceCwd = chat.cwd;      // a folder Byx lists here, and it exists: the new chat starts there
  const c0 = await r.bridge.continueSynced({ deviceId: chat.deviceId, cli: "claude", sid: SID, rid: "s0" }); assert.equal(r.calls.create[0].cwd, deviceCwd); assert.equal(c0.handoff.cwd, deviceCwd); assert.equal(c0.handoff.folderFellBack, false);
  assert.ok(await until(() => r.calls.submit.length === 1)); assert.match(r.calls.submit[0][1], /the same folder is on this Server and this chat runs there/);
  const gone = rig({ synced, dirExists: () => false });      // the same listed folder, but not on this disk: the home folder
  const g0 = await gone.bridge.continueSynced({ deviceId: chat.deviceId, cli: "claude", sid: SID, rid: "g0" }); assert.equal(gone.calls.create[0].cwd, HOMEP); assert.equal(g0.handoff.folderFellBack, true);
  r.calls.create.length = 0; r.calls.submit.length = 0; chat.cwd = "D:\\work\\parser";      // a folder this Server does not have
  const c = await r.bridge.continueSynced({ deviceId: chat.deviceId, cli: "claude", sid: SID, rid: "s1" });
  assert.equal(c.type, "v2_term_created"); assert.deepEqual(c.handoff, { from: chat.deviceId + "/claude/" + SID, turns: 8, folderFellBack: true, cwd: chat.cwd });
  assert.equal(r.calls.create.length, 1); assert.equal(r.calls.create[0].cwd, HOMEP); assert.equal(r.calls.create[0].account, "default"); assert.equal(r.calls.create[0].name, "Tidy the parser");
  assert.equal(reads[0][3], 120, "the last 120 messages are read for the note");
  assert.ok(await until(() => r.calls.submit.length === 1)); const note = r.calls.submit[0][1];
  assert.match(note, /^\[Byx synced chat\] You are continuing a chat that ran on another device \(Laptop\), "Tidy the parser"\. It was synced to this Server, where it is read-only/);
  assert.match(note, /On that device it ran in D:\\work\\parser; that folder is not here \(or is not a project Byx knows\), so this chat runs in the home folder/);
  assert.match(note, /You asked: the login page 500s on submit\nThe assistant replied: I will look at the handler\./); assert.doesNotMatch(note, /TOOL-OUTPUT-NOT-IN-NOTE/);
  const again = await r.bridge.continueSynced({ deviceId: chat.deviceId, cli: "claude", sid: SID, rid: "s1" });
  assert.equal(again.terminal.id, c.terminal.id); assert.equal(r.calls.create.length, 1, "the same request id starts one chat");
  await assert.rejects(r.bridge.continueSynced({ deviceId: chat.deviceId, cli: "claude", sid: "00000000-0000-4000-8000-00000000000f" }), /no such synced record/);
  await assert.rejects(rig({ dirExists: () => true }).bridge.continueSynced({ deviceId: "x", cli: "claude", sid: SID }), /not available/);
  assert.equal(r.calls.create.length, 1, "nothing started for a refused one");
});

test("mode chip while Claude works: Shift+Tab until the footer shows the wanted mode, no restart; Bypass on a waiting permission request allows it first", async () => {
  const cycle = ["default", "acceptEdits", "plan", "bypassPermissions"], label = { default: "? for shortcuts", acceptEdits: "⏵⏵ accept edits on", plan: "⏸ plan mode on", bypassPermissions: "⏵⏵ bypass permissions on" };
  let at = 0; const r = rig({ screen: () => ["", label[cycle[at]]] }); r.terms.allowBypass = true;      // BYX_ALLOW_BYPASS=1 on the host
  const w0 = r.terms.write; r.terms.write = (id, d, o) => { if (d === "\x1b[Z") { at = (at + 1) % cycle.length; return true; } return w0(id, d, o); };
  r.t1.status = "busy"; r.sync();
  let m = await r.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_ack"); assert.equal(m[0].queued, true);
  assert.ok(await until(() => cycle[at] === "plan"), "cycled to plan");
  // The switch is over only once the footer has been read again (twice) and the mode noted; until then the terminal is busy changing and a Bypass pick would leave the question open
  assert.ok(await until(() => r.calls.note.some((c) => c[1] === "plan")), "the switch finished"); await new Promise((x) => setTimeout(x, 60)); assert.equal(cycle[at], "plan", "and stopped there"); assert.equal(r.calls.kill.length, 0, "no restart");
  r.t1.status = "idle"; r.sync(); await new Promise((x) => setTimeout(x, 80)); assert.equal(r.calls.kill.length, 0, "nothing owed once idle");
  // Claude asks to run Bash; the person picks Bypass instead of answering: the request is allowed, then the mode goes in live once Claude carries on
  r.t1.status = "busy"; r.t1.permReq = { rid: "aaaaaa", at: Date.now(), tool: "Bash", label: "npm test", preview: '{"command":"npm test"}', canAlways: false }; r.t1.needsInput = { type: "permission_hook", hook: true, message: "Allow Bash: npm test?", at: Date.now() }; r.sync();
  m = await r.ask({ type: "v2_term_mode", id: "t1", mode: "bypassPermissions", rid: 2 }, "v2_term_ack"); assert.equal(m[0].queued, true); assert.equal(m[0].answered, true, "the waiting request was allowed");
  assert.equal(r.calls.perm.length, 1); assert.equal(r.t1.permReq, null); r.sync();
  assert.ok(await until(() => cycle[at] === "bypassPermissions"), "then switched to bypass while it works"); assert.equal(r.calls.kill.length, 0);
});

// ---- Auto that does not take (review fixes)
const nap = (ms) => new Promise((x) => setTimeout(x, ms));
const listen = (r, id = "t1") => { const notes = [], w = r.bridge._W.get(id); w.subs.add((m) => { if (m && m.type === "v2_term_mode_note") notes.push(m); }); return notes; };      // what the chat's subscribers (an open page) are sent

const LABEL = { default: "? for shortcuts", acceptEdits: "\u23F5\u23F5 accept edits on", plan: "\u23F8 plan mode on", auto: "\u23F5\u23F5 auto mode on", bypassPermissions: "\u23F5\u23F5 bypass permissions on" };
// A footer that follows a Shift+Tab cycle: `state.at` is the index into `state.cycle`, every key moves it one on. Returns { r, state, presses() }.
function cycling(cycle, start, over = {}) {
  const state = { cycle, at: cycle.indexOf(start), presses: 0 };
  const r = rig({ screen: () => ["", LABEL[state.cycle[state.at]]], ...over });
  const w0 = r.terms.write; r.terms.write = (id, d, o) => { if (d === "\x1b[Z") { state.presses++; state.at = (state.at + 1) % state.cycle.length; return true; } return w0(id, d, o); };
  r.t1.permissionMode = start; r.t1.status = "busy"; r.sync(); r.sync();
  return { r, state };
}

test("mode chip while Claude works: Auto is never switched with Shift+Tab (in the cycle or not); it waits for the restart at idle, which says when it did not take", async () => {
  for (const cycle of [["default", "acceptEdits", "plan"], ["default", "acceptEdits", "plan", "auto"]]) for (const start of ["default", "acceptEdits", "plan"]) {
    const { r, state } = cycling(cycle, start); const notes = listen(r), id = cycle.length + " " + start;
    const [m] = await r.ask({ type: "v2_term_mode", id: "t1", mode: "auto", rid: 1 }, "v2_term_ack"); assert.equal(m.queued, true, id);
    await nap(250); assert.equal(state.presses, 0, id + ": no key while it works"); assert.equal(r.calls.kill.length, 0, id + ": no restart while it works"); assert.deepEqual(r.calls.note, [], id); assert.equal(r.t1.permissionMode, start, id + ": the chat is in the mode it had");
    r.t1.status = "idle"; r.sync();
    assert.ok(await until(() => notes.length === 1), id + ": the note went to the chat's subscribers"); assert.deepEqual(notes[0], { type: "v2_term_mode_note", id: "t1", mode: start, wanted: "auto", notAvailable: true });
    assert.equal(r.calls.kill.length, 1, id + ": one restart at idle"); assert.equal(r.t1.permissionMode, start, "recorded as the mode it really is"); assert.equal(state.presses, 0, "still no key");
  }
});

test("mode chip while Claude works: leaving Auto waits for the restart at idle too (Auto can drop out of the cycle after the first key, so a key cannot be proven safe)", async () => {
  for (const want of ["plan", "bypassPermissions"]) {
    let shown = "auto", presses = 0; const r = rig({ screen: () => ["", LABEL[shown]] }); r.terms.allowBypass = true;
    const w0 = r.terms.write; r.terms.write = (id, d, o) => { if (d === "\x1b[Z") { presses++; return true; } return w0(id, d, o); };
    const re0 = r.terms.resume; r.terms.resume = (id, o) => { const t = re0(id, o); shown = want; return t; };           // the restart starts Claude in the wanted mode
    r.t1.permissionMode = "auto"; r.t1.status = "busy"; r.sync(); r.sync(); const notes = listen(r);
    const [m] = await r.ask({ type: "v2_term_mode", id: "t1", mode: want, rid: 1 }, "v2_term_ack"); assert.equal(m.queued, true, want);
    await nap(250); assert.equal(presses, 0, want + ": no key"); assert.equal(r.calls.kill.length, 0, want + ": no restart yet"); assert.equal(r.t1.permissionMode, "auto");
    r.t1.status = "idle"; r.sync(); assert.ok(await until(() => r.calls.kill.length === 1), want + ": restarted once idle"); assert.ok(await until(() => r.t1.permissionMode === want), want + ": in the mode that was picked");
    assert.equal(presses, 0); assert.deepEqual(notes, [], "it took: nothing to say");
  }
  // the footer says Auto although the record does not (the record lags): still no key
  const { r, state } = cycling(["default", "acceptEdits", "plan", "auto"], "auto"); r.t1.permissionMode = "default"; r.sync(); r.t1.permissionMode = "default";
  const [m] = await r.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_ack"); assert.equal(m.queued, true); await nap(250); assert.equal(state.presses, 0);
});

test("mode chip while Claude works: plan, acceptEdits and bypass still go in with Shift+Tab as before", async () => {
  for (const [cycle, start, want, presses] of [[["default", "acceptEdits", "plan"], "default", "plan", 2], [["default", "acceptEdits", "plan"], "plan", "acceptEdits", 2], [["default", "acceptEdits", "plan", "bypassPermissions"], "plan", "bypassPermissions", 1], [["default", "acceptEdits", "plan", "auto"], "default", "plan", 2]]) {
    const { r, state } = cycling(cycle, start); r.terms.allowBypass = true;
    const [m] = await r.ask({ type: "v2_term_mode", id: "t1", mode: want, rid: 1 }, "v2_term_ack"); assert.equal(m.queued, true);
    assert.ok(await until(() => r.calls.note.some((c) => c[1] === want)), start + " > " + want); assert.equal(state.presses, presses, start + " > " + want + ": as many keys as steps"); assert.equal(r.calls.kill.length, 0, "no restart");
  }
  const { r, state } = cycling(["default", "acceptEdits", "plan"], "default"); const [m] = await r.ask({ type: "v2_term_mode", id: "t1", mode: "bypassPermissions", rid: 1 }, "v2_term_ack");
  assert.equal(m.queued, undefined, "bypass is not offered here without the host's switch"); assert.equal(state.presses, 0);
});

test("a new chat: Auto, or Edits allowed on Copilot or Codex, starts in Asks first so the chip never says what the terminal does not do; a mode that is no mode at all still reaches the terminal's own refusal", async () => {
  const withMode = (r) => { const c0 = r.terms.create; r.terms.create = (c) => { const t = c0(c); t.permissionMode = c.permissionMode; return t; }; return r; };
  for (const account of ["copilot", "codex"]) for (const asked of ["auto", "acceptEdits"]) {
    const r = withMode(rig({ createAccounts: ["default", account] }));
    const [c] = await r.ask({ type: "v2_term_create", project: "probe", account, permissionMode: asked, rid: 1 }, "v2_term_created");
    assert.equal(r.calls.create[0].permissionMode, "default", account + " " + asked); assert.equal(r.T.get(c.terminal.id).permissionMode, "default");
  }
  const rt = withMode(rig({ createAccounts: ["default", "copilot"] })); await rt.ask({ type: "v2_term_create", project: "probe", account: "copilot", permissionMode: "plan", rid: 1 }, "v2_term_created"); assert.equal(rt.calls.create[0].permissionMode, "plan", "a mode that account has is kept");
  const ok = withMode(rig()); await ok.ask({ type: "v2_term_create", project: "probe", account: "work", permissionMode: "auto", rid: 1 }, "v2_term_created"); assert.equal(ok.calls.create[0].permissionMode, "auto");  const odd = rig(); await odd.ask({ type: "v2_term_create", project: "probe", account: "work", permissionMode: "yolo", rid: 1 }, "v2_term_created"); assert.equal(odd.calls.create[0].permissionMode, "yolo", "unknown modes are the terminal's to refuse (it throws 'permission mode must be one of')");
});

test("a chat started in Auto: one footer read after its first ready; a footer that is not Auto is recorded and said once, one that is Auto or none says nothing", async () => {
  const withMode = (r) => { const c0 = r.terms.create; r.terms.create = (c) => { const t = c0(c); t.permissionMode = c.permissionMode; return t; }; return r; };
  const un = withMode(rig({ screen: () => foot("\u23F8 manual mode on \u00B7 ? for shortcuts") })); un.sync();
  const notes = []; const [c] = await un.ask({ type: "v2_term_create", project: "probe", account: "work", permissionMode: "auto", rid: 1 }, "v2_term_created");
  un.bridge._W.get(c.terminal.id).subs.add((m) => { if (m && m.type === "v2_term_mode_note") notes.push(m); });
  assert.ok(await until(() => notes.length === 1), "the note"); assert.deepEqual(notes[0], { type: "v2_term_mode_note", id: c.terminal.id, mode: "default", wanted: "auto", notAvailable: true });
  assert.equal(un.T.get(c.terminal.id).permissionMode, "default", "recorded as the mode it really is"); await nap(150); assert.equal(notes.length, 1, "once");
  for (const screen of [() => foot("\u23F5\u23F5 auto mode on (shift+tab to cycle)"), () => ["a dialog covers the footer"]]) {
    const r = withMode(rig({ screen })); r.sync(); const n = []; const [d] = await r.ask({ type: "v2_term_create", project: "probe", account: "work", permissionMode: "auto", rid: 1 }, "v2_term_created");
    r.bridge._W.get(d.terminal.id).subs.add((m) => { if (m && m.type === "v2_term_mode_note") n.push(m); }); await nap(300);
    assert.deepEqual(n, []);      // (the recorded mode is not asserted here: every fake terminal shares one hook events file that says "default")
  }
});

test("Auto that Claude Code drops a moment after the restart is said once by the footer follow; a chat that was never acked as Auto, or leaves it later, is not", async () => {
  let text = "\u23F5\u23F5 auto mode on (shift+tab to cycle)"; const r = rig({ screen: () => foot(text) }); r.sync();
  const [m] = await r.ask({ type: "v2_term_mode", id: "t1", mode: "auto", rid: 1 }, "v2_term_ack"); assert.equal(m.mode, "auto"); assert.ok(!m.notAvailable, "the footer said Auto at the read");
  const notes = listen(r); r.sync(); r.sync(); assert.deepEqual(notes, [], "still in Auto: nothing to say");
  text = "\u23F8 manual mode on \u00B7 ? for shortcuts"; r.sync(); r.sync();
  assert.equal(notes.length, 1); assert.deepEqual(notes[0], { type: "v2_term_mode_note", id: "t1", mode: "default", wanted: "auto", notAvailable: true }); assert.equal(r.t1.permissionMode, "default");
  r.sync(); r.sync(); assert.equal(notes.length, 1, "once");
  // the person's own Shift+Tab in the Terminal tab (terms.write person: true) within the first seconds: no "not available" note
  let t3 = "\u23F5\u23F5 auto mode on (shift+tab to cycle)"; const k = rig({ screen: () => foot(t3) }); k.sync(); const kw0 = k.terms.write; k.terms.write = (id, d, o) => { if (o && o.person) k.T.get(id).lastInputAt = Date.now(); return kw0(id, d, o); };
  await k.ask({ type: "v2_term_mode", id: "t1", mode: "auto", rid: 1 }, "v2_term_ack"); const kn = listen(k); await nap(5);
  k.terms.write("t1", "\x1b[Z", { person: true }); t3 = "\u23F8 plan mode on"; k.sync(); k.sync(); assert.deepEqual(kn, [], "a key from the person ended the watch"); assert.equal(k.t1.permissionMode, "plan", "the chip still follows the footer");
  t3 = "\u23F5\u23F5 auto mode on"; k.sync(); k.sync(); t3 = "\u23F8 manual mode on"; k.sync(); k.sync(); assert.deepEqual(kn, [], "and it stays ended");
  // never told it was in Auto (an ordinary Shift+Tab in the raw tab): no note
  let t2 = "\u23F5\u23F5 auto mode on"; const q = rig({ screen: () => foot(t2) }); q.sync(); q.sync(); const qn = listen(q); t2 = "\u23F8 manual mode on"; q.sync(); q.sync(); assert.deepEqual(qn, []);
});

test("a chat started in Auto on an account without it: the bridge tick records the real mode while the chat is still starting, and the one note is still sent after its first ready", async () => {
  for (const ticks of [0, 3]) {
    const r = rig({ screen: () => foot("\u23F8 manual mode on \u00B7 ? for shortcuts") }); const c0 = r.terms.create; r.terms.create = (c) => { const t = c0(c); t.permissionMode = c.permissionMode; return t; };
    let ready = null; const wr = r.terms.waitReady; r.terms.waitReady = async (t) => { await new Promise((x) => { ready = x; }); return wr(t); };      // the chat is not ready until the test says so (a real start takes seconds)
    r.sync(); const [c] = await r.ask({ type: "v2_term_create", project: "probe", account: "work", permissionMode: "auto", rid: 1 }, "v2_term_created"); const id = c.terminal.id, notes = listen(r, id);
    for (let i = 0; i < ticks; i++) { await nap(30); r.sync(); }
    await nap(150); r.sync(); r.sync();
    if (ticks) assert.equal(r.T.get(id).permissionMode, "default", "the tick already recorded the real mode while starting");
    assert.deepEqual(notes, [], "not ready yet: nothing said");
    ready(); assert.ok(await until(() => notes.length === 1), ticks + " ticks: the note after the first ready"); assert.deepEqual(notes[0], { type: "v2_term_mode_note", id, mode: "default", wanted: "auto", notAvailable: true });
    assert.equal(r.T.get(id).permissionMode, "default"); await nap(200); r.sync(); assert.equal(notes.length, 1, "once");
  }
  // the person picks another mode before the first ready: the read is cancelled
  const r = rig({ screen: () => foot("\u23F8 manual mode on \u00B7 ? for shortcuts") }); const c0 = r.terms.create; r.terms.create = (c) => { const t = c0(c); t.permissionMode = c.permissionMode; return t; };
  let ready = null; const wr = r.terms.waitReady; r.terms.waitReady = async (t) => { await new Promise((x) => { ready = x; }); return wr(t); };
  r.sync(); const [c] = await r.ask({ type: "v2_term_create", project: "probe", account: "work", permissionMode: "auto", rid: 1 }, "v2_term_created"); const notes = listen(r, c.terminal.id);
  await r.ask({ type: "v2_term_mode", id: c.terminal.id, mode: "plan", rid: 2 }, "v2_term_ack"); ready(); await nap(300); assert.deepEqual(notes, [], "a newer choice replaces the read");
});

test("a chat started in Auto on an account without it: a footer that cannot be read at the one read after ready still gets the note (the recorded mode answers)", async () => {
  for (const [name, blankMs] of [["a dialog over the footer", 400], ["a flicker", 40]]) {
    let blankUntil = 0; const r = rig({ screen: () => (Date.now() < blankUntil ? ["a dialog"] : foot("\u23F8 manual mode on \u00B7 ? for shortcuts")) }); const c0 = r.terms.create; r.terms.create = (c) => { const t = c0(c); t.permissionMode = c.permissionMode; return t; };
    let ready = null; const wr = r.terms.waitReady; r.terms.waitReady = async (t) => { await new Promise((x) => { ready = x; }); return wr(t); };
    r.sync(); const [c] = await r.ask({ type: "v2_term_create", project: "probe", account: "work", permissionMode: "auto", rid: 1 }, "v2_term_created"); const id = c.terminal.id, notes = listen(r, id);
    for (let i = 0; i < 3; i++) { await nap(30); r.sync(); }
    assert.equal(r.T.get(id).permissionMode, "default", name + ": the tick recorded the real mode while starting");
    blankUntil = Date.now() + blankMs; ready();
    assert.ok(await until(() => notes.length === 1), name + ": the note"); assert.deepEqual(notes[0], { type: "v2_term_mode_note", id, mode: "default", wanted: "auto", notAvailable: true });
    await nap(blankMs + 200); r.sync(); r.sync(); assert.equal(notes.length, 1, name + ": once"); assert.equal(r.T.get(id).permissionMode, "default");
  }
});

test("a chat started in Auto on an account that has it: the person pressing Shift+Tab in the Terminal tab during start-up gets no \"Auto is not available\"", async () => {
  for (const unreadable of [false, true]) {
    let pressed = false; const r = rig({ screen: () => (unreadable && pressed ? ["a dialog"] : foot(pressed ? "\u23F8 plan mode on" : "\u23F5\u23F5 auto mode on (shift+tab to cycle)")) }); const c0 = r.terms.create; r.terms.create = (c) => { const t = c0(c); t.permissionMode = c.permissionMode; return t; };
    const w0 = r.terms.write; r.terms.write = (id, d, o) => { if (o && o.person) r.T.get(id).lastInputAt = Date.now(); return w0(id, d, o); };
    let ready = null; const wr = r.terms.waitReady; r.terms.waitReady = async (t) => { await new Promise((x) => { ready = x; }); return wr(t); };
    r.sync(); const [c] = await r.ask({ type: "v2_term_create", project: "probe", account: "work", permissionMode: "auto", rid: 1 }, "v2_term_created"); const id = c.terminal.id, notes = listen(r, id);
    await nap(30); r.sync(); await nap(30); r.terms.write(id, "\x1b[Z", { person: true }); pressed = true;
    if (!unreadable) { r.sync(); r.sync(); assert.equal(r.T.get(id).permissionMode, "plan", "the chip follows the footer"); }
    ready(); await nap(400); r.sync(); r.sync(); assert.deepEqual(notes, [], (unreadable ? "unreadable" : "readable") + ": the person's own key is not a refusal");
  }
});

test("a stopped chat that was set to Auto and is resumed on an account without it: the same note, once; a chat that is already running is not read again", async () => {
  const r = rig({ screen: () => foot("\u23F8 manual mode on \u00B7 ? for shortcuts") }); r.t1.p = null; r.t1.status = "stopped"; r.sync();
  const [a] = await r.ask({ type: "v2_term_mode", id: "t1", mode: "auto", rid: 1 }, "v2_term_ack"); assert.equal(a.mode, "auto"); assert.equal(a.restarted, false, "nothing runs yet: a plain ack"); const notes = listen(r);
  await r.ask({ type: "v2_term_resume", id: "t1", rid: 2 }, "v2_term_ack"); r.sync(); r.sync(); r.sync();      // the tick records what the footer says while it starts
  assert.ok(await until(() => notes.length === 1), "the note"); assert.deepEqual(notes[0], { type: "v2_term_mode_note", id: "t1", mode: "default", wanted: "auto", notAvailable: true }); assert.equal(r.t1.permissionMode, "default");
  await nap(200); r.sync(); assert.equal(notes.length, 1, "once");
  // resumed in a mode that is not Auto, and Resume on a chat that already runs: nothing to read
  const p = rig({ screen: () => foot("\u23F8 manual mode on") }); p.t1.p = null; p.t1.status = "stopped"; p.sync(); await p.ask({ type: "v2_term_mode", id: "t1", mode: "plan", rid: 1 }, "v2_term_ack"); const pn = listen(p);
  await p.ask({ type: "v2_term_resume", id: "t1", rid: 2 }, "v2_term_ack"); await nap(300); assert.deepEqual(pn, []);
  const q = rig({ screen: () => foot("\u23F5\u23F5 auto mode on") }); q.t1.permissionMode = "auto"; q.sync(); const qn = listen(q); await q.ask({ type: "v2_term_resume", id: "t1", rid: 1 }, "v2_term_ack"); await nap(300); assert.deepEqual(qn, []); assert.equal(q.calls.ready.length, 0, "it was running: not started again");
});

test("v2_term_list: the per-account mode lists are worked out once and kept until the accounts change (no mode check per mode per account on every list)", async () => {
  const OPS = require("../v2/term-ops"), ACC = require("../server/accounts"), real = OPS.checkMode; let n = 0; OPS.checkMode = (...a) => { n++; return real(...a); };
  try {
    const r = rig(); const [a] = await r.ask({ type: "v2_term_list", rid: 1 }, "v2_term_list"); const first = n; assert.ok(first > 0 && first <= 3 * 5, "once per account and mode");
    const [b] = await r.ask({ type: "v2_term_list", rid: 2 }, "v2_term_list"); assert.equal(n, first, "the second list reads the kept answer"); assert.deepEqual(b.accounts, a.accounts);
    b.accounts[0].modes.push("x"); const [c] = await r.ask({ type: "v2_term_list", rid: 3 }, "v2_term_list"); assert.deepEqual(c.accounts, a.accounts, "a caller changing its copy does not change the kept one");
    ACC.configure(""); const [d] = await r.ask({ type: "v2_term_list", rid: 4 }, "v2_term_list"); assert.ok(n > first, "the account table changed: worked out again"); assert.deepEqual(d.accounts, a.accounts);
  } finally { OPS.checkMode = real; }
});

test("v2_term_list: each account lists the modes it may be given", async () => {
  const r = rig(); const [l] = await r.ask({ type: "v2_term_list", rid: 1 }, "v2_term_list");
  assert.deepEqual(l.modes, ["plan", "acceptEdits", "auto", "default"]); assert.deepEqual(l.accounts.map((a) => a.name), ["default", "work", "spare"]);
  for (const a of l.accounts) assert.deepEqual(a.modes, ["plan", "acceptEdits", "auto", "default"], a.name);
});

test("each chat's session file is read with its own CLI's reader, and a tool's picture in a Claude Code one is saved through the chat's watcher", () => {
  const r = rig(), J = (o) => JSON.stringify(o) + "\n", now = new Date().toISOString();
  const cx = path.join(r.dir, "rollout.jsonl"), cp = path.join(r.dir, "copilot-events.jsonl");
  fs.writeFileSync(cx, J({ timestamp: now, type: "session_meta", payload: { id: SID, cwd: "/w" } }) + J({ timestamp: now, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "said to codex" }] } }));
  fs.writeFileSync(cp, J({ type: "session.start", timestamp: now, data: { sessionId: "s" } }) + J({ type: "user.message", timestamp: now, data: { messageId: "u1", content: "said to copilot" } }));
  r.T.set("t2", r.mk("t2", { account: "codex", transcript: cx, eventsFile: path.join(r.dir, "t2.events.jsonl") })); r.T.set("t3", r.mk("t3", { account: "copilot", transcript: cp, eventsFile: path.join(r.dir, "t3.events.jsonl") }));
  const shown = (id) => JSON.stringify(r.bridge.snapshot(id).items);
  assert.ok(shown("t2").includes("said to codex"), "a Codex chat: Codex's rollout lines"); assert.ok(shown("t3").includes("said to copilot"), "a Copilot chat: Copilot's session log");
  assert.ok(r.bridge.snapshot("t1").items.length > 0, "a Claude Code chat: its transcript"); assert.ok(!shown("t1").includes("said to"));
  // the watcher hands its reader the picture saver: a Read of a picture ends up as a file of that chat, named in the item
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(30, 7)]);
  r.append(r.transcript, { type: "assistant", uuid: "pa", timestamp: now, message: { id: "pm", role: "assistant", content: [{ type: "tool_use", id: "pr1", name: "Read", input: { file_path: "/w/p.png" } }] } },
    { type: "user", uuid: "pu", timestamp: now, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "pr1", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: png.toString("base64") } }] }] } });
  const m = /"images":\[\{"name":"(t1-\d+-[0-9a-f]{6}\.png)","mediaType":"image\/png"\}\]/.exec(shown("t1")); assert.ok(m, "the picture is named in the tool's result");
  assert.deepEqual(fs.readFileSync(path.join(require("../src/terminals/imagesDir.ts").imagesDirOf(r.dir), m[1])), png);
  r.bridge.stop();
});
