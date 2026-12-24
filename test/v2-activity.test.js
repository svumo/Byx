// Background work of a Claude Code chat (src/terminals/bridge/activity.ts): sub-agents, background shell jobs and monitors read from its session file, the footer
// guard, the bridge's summary and broadcast (v2/terminal-bridge.js), the held "Finished" push (bridge/status.ts) and keepReason (terminals/capacity.ts).
// The fixture (test/fixtures/v2-term/claude-activity.jsonl) has the shapes Claude Code 2.x writes: a foreground Agent, an async Agent, two background Bash
// calls (one with toolUseResult.backgroundTaskId, one with only the result text), a Monitor with its events, a queue-operation, a TaskStop and the end notes.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const A = require("../src/terminals/bridge/activity.ts");

const FX = path.join(__dirname, "fixtures", "v2-term", "claude-activity.jsonl");
const LINES = fs.readFileSync(FX, "utf8").split("\n").filter(Boolean);
const AT = (m) => Date.UTC(2026, 11, 20, 12, m, 0);
const c3 = (c) => [c.subagents, c.background, c.monitors];

test("the ledger, line by line: what runs after each line of the fixture", () => {
  const L = A.createActivity(), now = AT(20), seen = [];
  for (const l of LINES) { L.push(l + "\n"); seen.push(c3(L.counts({ now }))); }
  assert.deepEqual(seen[1], [1, 0, 0], "a foreground Agent with no result yet is a running sub-agent");
  assert.deepEqual(seen[2], [1, 0, 0], "a sub-agent's own lines (isSidechain) are not counted");
  assert.deepEqual(seen[3], [0, 0, 0], "its result ends it");
  assert.deepEqual(seen[5], [1, 0, 0], "an async Agent opens on its async_launched result");
  assert.deepEqual(seen[7], [1, 1, 0], "a background Bash opens on its backgroundTaskId");
  assert.deepEqual(seen[9], [1, 2, 0], "the result text alone also opens one (Command running in background with ID)");
  assert.deepEqual(seen[11], [1, 2, 1], "a Monitor opens on its taskId");
  assert.deepEqual(seen[13], [1, 2, 1], "a monitor's event (no <status>) does not end it");
  assert.deepEqual(seen[14], [1, 1, 1], "a queue-operation's completed note ends the job at once");
  assert.deepEqual(seen[15], [1, 1, 1], "the same note again as a user line changes nothing");
  assert.deepEqual(seen[17], [1, 0, 1], "TaskStop ends the job it names");
  assert.deepEqual(seen[18], [0, 0, 1], "the agent's completed note ends it");
  assert.deepEqual(seen[19], [0, 0, 0], "the monitor's completed note ends it");
  assert.equal(L.size, 0, "nothing is kept once everything ended");
});

test("the file in any cut: whole lines only, a line cut in two waits for the rest", () => {
  const all = LINES.slice(0, 12).join("\n") + "\n";
  for (const at of [1, 37, 500, all.length - 3]) {
    const L = A.createActivity(); L.push(all.slice(0, at)); L.push(all.slice(at));
    assert.deepEqual(c3(L.counts({ now: AT(20) })), [1, 2, 1], "cut at " + at);
  }
});

test("a monitor ends by itself after its timeout unless persistent; work older than the process start is not counted", () => {
  const L = A.createActivity(); L.push(LINES.slice(0, 12).join("\n") + "\n");
  assert.equal(L.counts({ now: AT(6) + 1800000 - 1 }).monitors, 1);
  assert.equal(L.counts({ now: AT(6) + 1800000 + 1 }).monitors, 0, "past timeout_ms: over");
  const P = A.createActivity();
  P.push(JSON.stringify({ type: "assistant", timestamp: new Date(AT(1)).toISOString(), message: { content: [{ type: "tool_use", id: "m", name: "Monitor", input: { persistent: true, timeout_ms: 1000 } }] } }) + "\n");
  P.push(JSON.stringify({ type: "user", timestamp: new Date(AT(1)).toISOString(), message: { content: [{ type: "tool_result", tool_use_id: "m", content: "" }] }, toolUseResult: { taskId: "p1", timeoutMs: 1000, persistent: true } }) + "\n");
  assert.equal(P.counts({ now: AT(60) }).monitors, 1, "a persistent monitor stays until its end note");
  const S = A.createActivity(); S.push(LINES.slice(0, 12).join("\n") + "\n");
  assert.deepEqual(c3(S.counts({ now: AT(20), since: AT(5) })), [0, 1, 1], "a restart at 12:05: only the work started after it counts");
});

test("a failed launch (is_error) or a foreground Bash opens nothing; an interrupted foreground Agent ends with its result", () => {
  const L = A.createActivity(), t = new Date(AT(1)).toISOString();
  const line = (o) => L.push(JSON.stringify({ timestamp: t, ...o }) + "\n");
  line({ type: "assistant", message: { content: [{ type: "tool_use", id: "x1", name: "Bash", input: { command: "ls" } }, { type: "tool_use", id: "x2", name: "Bash", input: { command: "x", run_in_background: true } }, { type: "tool_use", id: "x3", name: "Agent", input: { prompt: "p" } }] } });
  assert.deepEqual(c3(L.counts({ now: AT(2) })), [1, 0, 0]);
  line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "x2", is_error: true, content: "denied" }, { type: "tool_result", tool_use_id: "x3", content: "[Request interrupted by user for tool use]" }] }, toolUseResult: { backgroundTaskId: "nope" } });
  assert.deepEqual(c3(L.counts({ now: AT(2) })), [0, 0, 0]);
});

test("footerWork reads Claude Code's footer under the prompt box: work, none, or unknown; a dialog with a rule in it is not a footer", () => {
  const B = "\u2500".repeat(40), box = (...foot) => ["\u25CF Done.", "", B, "\u276F hi", B, ...foot];
  assert.equal(A.footerWork(box("  \u23F5\u23F5 bypass permissions on \u00b7 1 monitor \u00b7 \u2193 to manage")), true);
  assert.equal(A.footerWork(box("  \u23F5\u23F5 bypass permissions on \u00b7 2 background tasks \u00b7 esc to interrupt")), true);
  assert.equal(A.footerWork(box("  \u23F5\u23F5 bypass permissions on", "  \u25CF main", "  \u25EF general-purpose   9m 35s \u00b7 \u2193 108.4k tokens")), true, "a sub-agent row under the footer");
  assert.equal(A.footerWork(box("  \u23F5\u23F5 bypass permissions on (alt+m to cycle)", "")), false);
  assert.equal(A.footerWork([B, "> hi", B, "  ? for shortcuts"]), false, "an older prompt sign");
  assert.equal(A.footerWork(box("  \u23F5\u23F5 bypass permissions on \u00b7 \u2193 to \u2026")), null, "cut short: unknown");
  assert.equal(A.footerWork(["Do you want to proceed?", "  1. Yes"]), null, "no prompt box: unknown");
  assert.equal(A.footerWork(["> hi", B, "  \u23F5\u23F5 bypass permissions on"]), null, "one rule alone is not the prompt box");
  // a permission dialog: a rule on top, the question and its choices under it (the real layout, test/fixtures/v2-term/screens/permission-bash-footer.txt)
  assert.equal(A.footerWork(["\u25CF Running the tests", B, " Bash command", "", "   npm test", "", " Do you want to proceed?", " \u276F 1. Yes", "   2. No", "", " Esc to cancel \u00b7 Tab to amend"]), null, "a dialog's rule");
  assert.equal(A.footerWork([B, " Bash command", B, " \u276F 1. Yes", "   2. No"]), null, "a dialog's choice is not the prompt line");
  assert.equal(A.footerWork(null), null);
});

test("followActivity: reads only what was added, starts over on a new file, the footer guard clears stale work only after it has seen the footer name work", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "act-")), f = path.join(dir, "s.jsonl"), B = "\u2500".repeat(40);
  fs.writeFileSync(f, LINES.slice(0, 8).join("\n") + "\n");
  const w = {}, o = { now: AT(20), since: 0, live: true, quietMs: 1000 };
  assert.deepEqual(A.followActivity(w, f, o), { subagents: 1, background: 1, monitors: 0 });
  fs.appendFileSync(f, LINES.slice(8, 12).join("\n") + "\n");
  assert.deepEqual(A.followActivity(w, f, o), { subagents: 1, background: 2, monitors: 1 });
  assert.equal(A.followActivity(w, f, { ...o, live: false }), null, "no process: nothing runs");
  const cold = {}; assert.equal(A.followActivity(cold, f, { ...o, live: false }), null); assert.equal(cold.act, undefined, "a chat with no process is not read at all");
  const none = [B, "\u276F ", B, "  \u23F5\u23F5 bypass permissions on"], some = [B, "\u276F ", B, "  \u23F5\u23F5 bypass permissions on \u00b7 3 background tasks"];
  assert.ok(A.followActivity(w, f, { ...o, rows: none }), "a footer with no work words, never seen naming work: not trusted");
  assert.ok(A.followActivity(w, f, { ...o, now: AT(30), rows: none }));
  assert.ok(A.followActivity(w, f, { ...o, rows: some }));
  assert.ok(A.followActivity(w, f, { ...o, now: AT(21), calm: false, rows: none }), "not calm (busy, a question, a restart): the footer is not read");
  assert.ok(A.followActivity(w, f, { ...o, now: AT(21) + 5000, calm: false, rows: none }), "still not calm: nothing is cleared");
  assert.ok(A.followActivity(w, f, { ...o, now: AT(21), rows: none }), "quiet starts");
  assert.equal(A.followActivity(w, f, { ...o, now: AT(21) + 1500, rows: none }), null, "quiet long enough: the background work is cleared");
  fs.writeFileSync(path.join(dir, "t.jsonl"), LINES.slice(0, 2).join("\n") + "\n");
  assert.deepEqual(A.followActivity(w, path.join(dir, "t.jsonl"), o), { subagents: 1, background: 0, monitors: 0 }, "another file: a new ledger");
  assert.equal(A.total({ subagents: 1, background: 2, monitors: 3 }), 6); assert.equal(A.total(null), 0);
});

test("keepReason holds a chat with background work open", () => {
  const { keepReason } = require("../src/terminals/capacity.ts");
  const t = { id: "t1", p: { pid: 1 }, killed: false, status: "idle", sessionStarted: true, needsInput: null, bgWork: 2 };
  assert.equal(keepReason(t, () => false), "background work running");
  t.bgWork = 0; assert.equal(keepReason(t, () => false), null);
});

test("background work that ends restarts the idle clock: a chat held past idleCloseMs is not closed or recycled the moment its count goes to 0", () => {
  const C = require("../src/terminals/capacity.ts"), t0 = 10_000_000, idleCloseMs = 600e3;
  const t = { id: "t1", p: { pid: 1 }, killed: false, status: "idle", sessionStarted: true, needsInput: null, idleSince: t0, viewedAt: 0, lastInputAt: 0 };
  C.noteBgWork(t, 1, t0 + 1000);
  const late = t0 + 2 * idleCloseMs;      // the job ran far past the idle limit
  assert.deepEqual(C.idleToClose([t], { now: late, idleCloseMs, queued: () => false }), [], "held while it runs");
  C.noteBgWork(t, 0, late);
  assert.equal(t.bgEndedAt, late);
  assert.deepEqual(C.idleToClose([t], { now: late + 15e3, idleCloseMs, queued: () => false }), [], "the next idle check, 15 s later: not closed");
  const fresh = { ...t, id: "t2", bgWork: 0, bgEndedAt: undefined };
  assert.equal(C.pickRecycle([t, fresh], () => false).id, "t2", "the cap recycles the chat idle longest, not the one whose work just ended");
  assert.deepEqual(C.idleToClose([t], { now: late + idleCloseMs, idleCloseMs, queued: () => false }).map((x) => x.id), ["t1"], "a whole idle period after the end: closed as usual");
  C.noteBgWork(t, 0, late + 5e6); assert.equal(t.bgEndedAt, late, "0 -> 0 does not move the clock");
});

test("background work holds a chat against idle closing and the cap, not against memory trouble (a stuck count or a persistent monitor never keeps it through that)", () => {
  const C = require("../src/terminals/capacity.ts"), now = 10_000_000;
  const mk = (id, bgWork) => ({ id, p: { pid: 1 }, killed: false, status: "idle", sessionStarted: true, needsInput: null, bgWork, idleSince: now - 3600e3, viewedAt: 0, lastInputAt: 0 });
  const busy = mk("t1", 1), calm = mk("t2", 0);
  assert.deepEqual(C.idleToClose([busy, calm], { now, idleCloseMs: 60e3, queued: () => false }).map((t) => t.id), ["t2"], "idle closing leaves it");
  assert.equal(C.pickRecycle([busy], () => false), null, "the cap does not recycle it");
  assert.equal(C.keepReason(busy, () => false, now, true), null, "the memory check may close it");
  const v = C.memoryVerdict([{ t: busy, rss: 100 }, { t: calm, rss: 50 }], { perTerminal: 0, total: 0 }, C.PRESSURE_CRITICAL, { now });
  assert.deepEqual(v.close.sort(), ["t1", "t2"], "critical memory pressure closes it too");
  let st; for (let i = 0; i < C.MEM_BREACHES; i++) st = C.memoryVerdict([{ t: busy, rss: 900 }, { t: calm, rss: 100 }], { perTerminal: 0, total: 500 }, null, { now, prev: st && st.state });
  assert.deepEqual(st.stop.map((x) => x.id), ["t1"], "over the total: the biggest goes, work or not");
});

// ---- the bridge: a terminals.js look-alike with one idle Claude chat whose session file grows
function rig() {
  const B = require("../v2/terminal-bridge");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actb-")), transcript = path.join(dir, "s.jsonl"), eventsFile = path.join(dir, "e.jsonl");
  fs.writeFileSync(transcript, ""); fs.writeFileSync(eventsFile, "");
  const t = { id: "t1", name: "probe", cwd: dir, status: "idle", needsInput: null, p: { pid: 42 }, pid: 42, buf: "", subs: new Set(), eventsFile, transcript, account: "work", model: "", permissionMode: "default", source: "ui", createdAt: 1000, lastActiveAt: null, turns: 1, sid: "s", exitCode: null, sessionStarted: true, launchedAt: 0 };
  const work = [];
  const terms = { get: (id) => (id === "t1" ? t : null), list: () => [terms.info(t)], noteWork: (id, n) => work.push([id, n]),
    info: (x) => ({ id: x.id, name: x.name, cwd: x.cwd, status: x.status, model: x.model, permissionMode: x.permissionMode, account: x.account, pid: x.pid, source: x.source, createdAt: x.createdAt, lastActiveAt: x.lastActiveAt, turns: x.turns, sid: x.sid, exitCode: x.exitCode, live: !!x.p }) };
  const sent = [], pushed = [], r = { clock: AT(20) };
  const bridge = B.createBridge({ terms, dataDir: dir, bcast: (m) => sent.push(m), push: { notify: (n) => { pushed.push(n); return Promise.resolve({}); } }, accounts: ["work"], pollMs: 50, now: () => r.clock, log: () => {} });      // the fixture's clock: its monitor has not timed out yet
  const add = (from, to) => fs.appendFileSync(transcript, LINES.slice(from, to).join("\n") + "\n");
  return Object.assign(r, { t, bridge, sent, pushed, work, add, sum: () => bridge.summaries().find((s) => s.id === "t1") });
}

test("the bridge: the summary carries activity while work runs, v2_term_state says so, terminals.js is told the count", () => {
  const r = rig();
  r.bridge.tick(); assert.equal(r.sum().activity, undefined, "nothing runs: no activity field");
  r.add(0, 12); r.bridge.tick();
  assert.deepEqual(r.sum().activity, { subagents: 1, background: 2, monitors: 1 });
  assert.equal(r.sum().status, "idle", "the bridge's own status stays idle (the page maps it to running)");
  const st = r.sent.filter((m) => m.type === "v2_term_state").pop();
  assert.deepEqual(st.activity, { subagents: 1, background: 2, monitors: 1 });
  assert.deepEqual(r.work.pop(), ["t1", 4]);
  r.add(12, 20); r.bridge.tick();
  assert.equal(r.sum().activity, undefined);
  assert.equal(r.sent.filter((m) => m.type === "v2_term_state").pop().activity, null, "the end is broadcast too");
  assert.deepEqual(r.work.pop(), ["t1", 0]);
});

test("the bridge: 'Finished its turn' waits for the background work and fires once when it ends", () => {
  const r = rig();
  r.t.status = "busy"; r.bridge.tick();
  r.add(0, 12); r.t.status = "idle"; r.t.turns = 2; r.bridge.tick();
  assert.deepEqual(r.pushed, [], "the turn ended but work still runs: no push yet");
  r.add(12, 18); r.bridge.tick(); assert.deepEqual(r.pushed, [], "some work still runs");
  r.add(18, 20); r.bridge.tick();
  assert.deepEqual(r.pushed, [], "held a moment: the end note may start a new turn");
  r.clock += 5000; r.bridge.tick();
  assert.deepEqual(r.pushed.map((p) => [p.kind, p.tag]), [["finished", "t1:finished:2"]]);
  r.bridge.tick(); assert.equal(r.pushed.length, 1, "once");
});

// ---- review fixes, in the line shapes Claude Code 2.1 writes (trimmed, made-up ids and text)
const J = (o) => JSON.stringify(o) + "\n", T = (m) => new Date(AT(m)).toISOString();
test("a Bash call with no run_in_background that ran past its timeout is moved to the background: its backgroundTaskId opens a job; a foreground result's text alone opens nothing", () => {
  const L = A.createActivity();
  L.push(J({ type: "assistant", timestamp: T(1), message: { content: [{ type: "tool_use", id: "toolu_long", name: "Bash", input: { command: "npm run build", timeout: 600000 } }, { type: "tool_use", id: "toolu_fg", name: "Bash", input: { command: "cat notes.txt" } }] } }));
  L.push(J({ type: "user", timestamp: T(11), message: { content: [{ type: "tool_result", tool_use_id: "toolu_long", content: "Command was moved to the background after 600000ms. ID: bmoved1" }] },
    toolUseResult: { stdout: "", stderr: "", interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: "bmoved1", backgroundOutputPath: "/tmp/out.txt", timedOutAfterMs: 600000 } }));
  L.push(J({ type: "user", timestamp: T(11), message: { content: [{ type: "tool_result", tool_use_id: "toolu_fg", content: "Command running in background with ID: fake9" }] }, toolUseResult: { stdout: "Command running in background with ID: fake9", stderr: "" } }));
  assert.deepEqual(c3(L.counts({ now: AT(12) })), [0, 1, 0]);
  L.push(J({ type: "queue-operation", operation: "enqueue", timestamp: T(15), content: "<task-notification>\n<task-id>bmoved1</task-id>\n<tool-use-id>toolu_long</tool-use-id>\n<status>completed</status>\n<summary>done</summary>\n</task-notification>" }));
  assert.deepEqual(c3(L.counts({ now: AT(16) })), [0, 0, 0]);
  assert.equal(L.size, 0);
});

test("an Agent started from a REPL call whose launch result is written after its completed note stays ended (the real order)", () => {
  const L = A.createActivity();
  L.push(J({ type: "assistant", timestamp: T(1), message: { content: [{ type: "tool_use", id: "repl_ab12cd", name: "Agent", input: { description: "d", prompt: "p", run_in_background: true, subagent_type: "general-purpose" } }] } }));
  L.push(J({ type: "queue-operation", operation: "enqueue", timestamp: T(5), content: "<task-notification>\n<task-id>a9f00d</task-id>\n<status>completed</status>\n<summary>Agent finished</summary>\n</task-notification>" }));
  L.push(J({ type: "user", timestamp: T(5), origin: { kind: "task-notification", producer: "session-task" }, message: { content: "<task-notification>\n<task-id>a9f00d</task-id>\n<status>completed</status>\n</task-notification>" } }));
  L.push(J({ type: "user", isVirtual: true, timestamp: T(6), message: { content: [{ type: "tool_result", tool_use_id: "repl_ab12cd", content: "Async agent launched" }] },
    toolUseResult: { isAsync: true, status: "async_launched", agentId: "a9f00d", description: "d", prompt: "p", outputFile: "/tmp/a.out", canReadOutputFile: true } }));
  assert.deepEqual(c3(L.counts({ now: AT(7) })), [0, 0, 0], "the launch came after its end: nothing opens");
});

test("a Claude Code Workflow (called directly or from a REPL call) runs until its note: the launch answers at once, and its agents write to files of their own", (t) => {
  const L = A.createActivity(), launch = (id, task, virt) => J({ type: "assistant", ...virt, timestamp: T(1), message: { content: [{ type: "tool_use", id, name: "Workflow", input: { script: "export const meta = {}" } }] } })
    + J({ type: "user", ...virt, timestamp: T(1), message: { content: [{ type: "tool_result", tool_use_id: id, content: virt ? "" : "Workflow launched in background. Task ID: " + task }] },
      toolUseResult: { status: "async_launched", taskId: task, taskType: "local_workflow", workflowName: "setup", runId: "wf_1" } });
  L.push(launch("repl_wf1", "wflow1", { isVirtual: true })); L.push(launch("toolu_wf2", "wflow2"));
  assert.deepEqual(L.counts({ now: AT(400) }), { subagents: 0, background: 2, monitors: 0 }, "hours later both still run, each one background job");
  assert.equal(A.total(L.counts({ now: AT(400) })), 2, "it holds the chat open like other work");
  assert.deepEqual(L.counts({ now: AT(400), since: AT(5) }), { subagents: 0, background: 0, monitors: 0 }, "it died with an older process");
  const note = (task, status) => J({ type: "queue-operation", operation: "enqueue", timestamp: T(9), content: "<task-notification>\n<task-id>" + task + "</task-id>\n" + (status ? "<status>" + status + "</status>\n" : "") + "</task-notification>" });
  L.push(note("wflow1", "")); assert.equal(L.counts({ now: AT(10) }).background, 2, "a note with no status is progress");
  L.push(note("wflow1", "completed")); assert.equal(L.counts({ now: AT(10) }).background, 1);
  L.push(J({ type: "assistant", timestamp: T(11), message: { content: [{ type: "tool_use", id: "toolu_stop", name: "TaskStop", input: { task_id: "wflow2" } }] } }) + J({ type: "user", timestamp: T(11), message: { content: [{ type: "tool_result", tool_use_id: "toolu_stop", content: "ok" }] } }));
  assert.deepEqual(L.counts({ now: AT(12) }), { subagents: 0, background: 0, monitors: 0 }); assert.equal(L.size, 0);
  L.push(J({ type: "assistant", timestamp: T(13), message: { content: [{ type: "tool_use", id: "toolu_bad", name: "Workflow", input: {} }] } }) + J({ type: "user", timestamp: T(13), message: { content: [{ type: "tool_result", tool_use_id: "toolu_bad", is_error: true, content: "Task ID: nope" }] } }));
  assert.equal(L.size, 0, "a failed launch opens nothing");
  // the footer guard: Claude Code draws a running workflow as a row under the footer; once the row is gone (killed from /tasks, no note written) the count goes too
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actwf-")), f = path.join(dir, "s.jsonl"), B = "\u2500".repeat(40); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(f, launch("toolu_wf3", "wflow3"));
  const w = {}, o = { now: AT(20), since: 0, live: true, calm: true, quietMs: 1000 }, foot = [B, "\u276F ", B, "  \u23F5\u23F5 bypass permissions on (alt+m to cycle)", ""];
  assert.equal(A.followActivity(w, f, { ...o, rows: [...foot, "  \u25EF byx-unified-setup  \u25B0\u25B0\u25B1  \u2193 5.0m"] }).background, 1);
  assert.equal(A.followActivity(w, f, { ...o, rows: foot }).background, 1, "quiet starts");
  assert.equal(A.followActivity(w, f, { ...o, now: AT(20) + 1500, rows: foot }), null);
});

test("the footer with a row selected, or replaced by something else, does not clear work that runs (Claude Code 2.1.358's own screens)", (t) => {
  const B = "\u2500".repeat(40), mode = "  \u23F5\u23F5 bypass permissions on (shift+tab to cycle)", box = (...foot) => ["", B, "\u276F\u00a0", B, ...foot], row = "\u25EF demo-setup  \u25B1\u25B1\u25B1  0/1 \u00b7 35s";
  const picked = box("  enter to view \u00b7 x to stop", "", "\u276F " + row), help = box("  ! for shell mode     / for commands", "  @ for file paths     & for background");
  assert.equal(A.footerWork(box(mode, "", "  " + row)), true); assert.equal(A.footerWork(picked), true, "a selected row");
  assert.equal(A.footerWork(box(mode, "", "  \u25EF main", "  \u25CF Explore  reading   12s")), true, "the agent's own chat is shown");
  assert.equal(A.footerWork(box(mode, "", "  \u25CF main")), false, "the chat's own row is not work");
  for (const m of ["  >> bypass permissions on", "  \u23F5 accept edits on", "  \u23F8 plan mode on"]) assert.equal(A.footerWork(box(m)), false, m);
  assert.equal(A.footerWork(box("  -- INSERT -- \u23F5\u23F5 bypass permissions on")), false, "vim mode"); assert.equal(A.footerWork(box("  \u25CF feature/x", mode)), false, "a statusline that starts with a dot is not work");
  assert.equal(A.footerWork(help), null, "the ? help: unknown"); assert.equal(A.footerWork(box("  enter to view \u00b7 x to stop")), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actrow-")), f = path.join(dir, "s.jsonl"); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(f, LINES.slice(0, 8).join("\n") + "\n");
  const w = {}, o = { since: 0, live: true, calm: true, quietMs: 1000 }, at = (ms, rows) => A.total(A.followActivity(w, f, { ...o, now: AT(20) + ms, rows }));
  assert.equal(at(0, box(mode, "  " + row)), 2);
  for (const [ms, rows] of [[1000, picked], [9000, picked], [10000, help], [19000, help], [20000, box(mode, "  " + row)]]) assert.equal(at(ms, rows), 2, "at " + ms);
  at(21000, box(mode)); assert.equal(at(23000, box(mode)), 0, "the plain footer with no work still clears it");
});

test("a workflow paused from /workflows is not running (its note has no status); launched again, also under the same id, it is", () => {
  const L = A.createActivity(), go = (use, id) => J({ type: "assistant", timestamp: T(1), message: { content: [{ type: "tool_use", id: use, name: "Workflow", input: {} }] } })
    + J({ type: "user", timestamp: T(1), message: { content: [{ type: "tool_result", tool_use_id: use, content: "" }] }, toolUseResult: { status: "async_launched", taskId: id, taskType: "local_workflow" } });
  const note = (id, summary) => J({ type: "queue-operation", operation: "enqueue", timestamp: T(2), content: "<task-notification>\n<task-id>" + id + "</task-id>\n<summary>" + summary + "</summary>\n<note>It is not running, and no result follows until it is resumed.</note>\n</task-notification>" });
  L.push(go("u1", "w1")); L.push(note("w1", 'Task "demo" is half way')); assert.equal(L.counts({ now: AT(3) }).background, 1, "progress");
  L.push(note("w1", 'Task "demo" was paused by the user')); assert.equal(L.counts({ now: AT(3) }).background, 0);
  L.push(go("u2", "w1")); assert.equal(L.counts({ now: AT(3) }).background, 1);
});

test("after a Byx restart, work launched further back than the tail is found, in steps, from where the process started; ended and older work is not", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actback-")), f = path.join(dir, "s.jsonl"); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const MIN = 60000, t0 = AT(0), iso = (m) => new Date(t0 + m * MIN).toISOString();
  const go = (m, id) => J({ type: "assistant", timestamp: iso(m), message: { content: [{ type: "tool_use", id: "u" + id, name: "Workflow", input: {} }] } }) + J({ type: "user", timestamp: iso(m), message: { content: [{ type: "tool_result", tool_use_id: "u" + id, content: "" }] }, toolUseResult: { status: "async_launched", taskId: id, taskType: "local_workflow" } });
  const end = (m, id) => J({ type: "queue-operation", operation: "enqueue", timestamp: iso(m), content: "<task-notification>\n<task-id>" + id + "</task-id>\n<status>completed</status>\n</task-notification>" });
  const pad = (m, mb) => { let s = ""; for (let i = 0; i < mb * 4; i++) s += J({ type: "assistant", timestamp: iso(m + i / (mb * 4)), message: { content: [{ type: "text", text: "x".repeat(256 << 10) }] } }); return s; };
  // before the process (minute 10): an old launch and 6 MB; after it: one that still runs, one that ended in the older part, one that ended in the tail; then 8 MB
  fs.writeFileSync(f, go(0, "old") + pad(1, 6) + go(11, "runs") + go(12, "ended1") + go(13, "ended2") + pad(14, 2) + end(16, "ended1") + pad(17, 6) + end(30, "ended2"));
  const size = fs.statSync(f).size, since = t0 + 10 * MIN, at = A.startOffset(f, size, since), launch = fs.readFileSync(f).indexOf('"uruns"');
  assert.ok(at > 0 && at <= launch, "starts before the process did, not at the top (" + at + " / " + launch + ")");
  const w = {}, o = { now: t0 + 40 * MIN, since, live: true, calm: true }; let read = 0;
  assert.equal(A.followActivity(w, f, { ...o, onText: (s) => { read += s.length; } }), null, "the first read is the tail alone");
  let n = 0, c = null; const seen = new Set(); while (w.actBack && n++ < 50) { c = A.followActivity(w, f, { ...o, onText: (s) => { read += s.length; } }); seen.add(A.total(c)); }
  assert.ok(n > 1 && n < 10, "in steps (" + n + ")"); assert.deepEqual(c, { subagents: 0, background: 1, monitors: 0 }); assert.deepEqual([...seen].sort(), [0, 1], "never a count of work that had ended");
  assert.ok(read <= A.START_BYTES, "the model reader gets the tail once, not the older part");
  fs.appendFileSync(f, end(41, "runs")); assert.equal(A.followActivity(w, f, { ...o, now: t0 + 42 * MIN }), null, "its end is read as usual");
});

test("after a Byx restart, old work that ended with no note (a kill from /tasks) is dropped by a footer that shows none; newer work is not, and the chat is held open while the file is read", (t) => {
  const r = rig(), MIN = 60000, t0 = AT(0), iso = (m) => new Date(t0 + m * MIN).toISOString(), B = "\u2500".repeat(40); t.after(() => fs.rmSync(path.dirname(r.t.transcript), { recursive: true, force: true }));
  const go = (m, id) => J({ type: "assistant", timestamp: iso(m), message: { content: [{ type: "tool_use", id: "u" + id, name: "Bash", input: { run_in_background: true } }] } }) + J({ type: "user", timestamp: iso(m), message: { content: [{ type: "tool_result", tool_use_id: "u" + id, content: "" }] }, toolUseResult: { backgroundTaskId: id } });
  let pad = ""; for (let i = 0; i < 40; i++) pad += J({ type: "assistant", timestamp: iso(2 + i / 10), message: { content: [{ type: "text", text: "x".repeat(256 << 10) }] } });
  fs.writeFileSync(r.t.transcript, go(1, "killed") + pad + go(8, "newer"));
  const none = ["", B, "\u276F ", B, "  \u23F5\u23F5 bypass permissions on"], w = {}, at = (ms, rows) => A.followActivity(w, r.t.transcript, { now: AT(9) + ms, since: t0, live: true, calm: true, rows, quietMs: 1000 });
  let ms = 0; do at(ms += 10, none); while (w.actBack);
  assert.equal(at(ms += 10, null).background, 2, "both are counted while the footer is not read");
  at(ms += 10, none); assert.deepEqual(at(ms + 1500, none), { subagents: 0, background: 1, monitors: 0 }, "the footer was never seen naming work: only the old one goes");
  r.t.launchedAt = t0; r.t.transcript = path.join(path.dirname(r.t.transcript), "big.jsonl"); fs.writeFileSync(r.t.transcript, go(1, "old") + pad);
  r.bridge.tick(); assert.deepEqual(r.work.pop(), ["t1", 1], "still reading: held open"); assert.equal(r.sum().activity, undefined, "but not said to run");
  fs.rmSync(r.t.transcript); r.bridge.tick(); assert.deepEqual(r.work.pop(), ["t1", 0], "the file went away: not held for ever");
});

test("a person who pastes a task-notification into a message ends nothing; Claude Code's own note (origin task-notification) does", () => {
  const L = A.createActivity();
  L.push(J({ type: "assistant", timestamp: T(1), message: { content: [{ type: "tool_use", id: "toolu_b", name: "Bash", input: { command: "sleep 600", run_in_background: true } }] } }));
  L.push(J({ type: "user", timestamp: T(1), message: { content: [{ type: "tool_result", tool_use_id: "toolu_b", content: "started" }] }, toolUseResult: { backgroundTaskId: "bsleep" } }));
  const note = "<task-notification>\n<task-id>bsleep</task-id>\n<status>completed</status>\n</task-notification>";
  L.push(J({ type: "user", timestamp: T(2), message: { content: "Look at this: " + note } }));
  L.push(J({ type: "user", timestamp: T(2), origin: { kind: "human" }, message: { content: [{ type: "text", text: note }] } }));
  assert.deepEqual(c3(L.counts({ now: AT(3) })), [0, 1, 0], "still running");
  L.push(J({ type: "user", timestamp: T(4), origin: { kind: "task-notification" }, message: { content: note } }));
  assert.deepEqual(c3(L.counts({ now: AT(5) })), [0, 0, 0]);
});

test("the bridge: a Finished held for the work does not fire twice when the end note starts a new turn", () => {
  const r = rig();
  r.t.status = "busy"; r.bridge.tick();
  r.add(0, 12); r.t.status = "idle"; r.t.turns = 2; r.bridge.tick();
  r.add(12, 20); r.bridge.tick();
  assert.deepEqual(r.pushed, [], "held: the end note may start a turn");
  r.t.status = "busy"; r.t.turns = 3; r.bridge.tick();       // it does: Claude Code answers the note
  r.clock += 10000; r.t.status = "idle"; r.bridge.tick(); r.clock += 10000; r.bridge.tick();
  assert.deepEqual(r.pushed.map((p) => p.tag), ["t1:finished:3"], "one Finished, for the turn that answered the note");
});

test("the bridge: the footer is not trusted while a question or a restart is on screen", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "v2", "terminal-bridge.js"), "utf8");
  assert.match(src, /calm: t\.status === "idle" && !t\.needsInput && !restarts\.busy\(t\.id\)/);
});

test("calls whose result never comes (interrupted, the chat killed mid-call) are not kept forever: past PEND_MAX the oldest goes", () => {
  const L = A.createActivity(), n = A.PEND_MAX + 500;
  let lines = ""; for (let i = 0; i < n; i++) lines += J({ type: "assistant", timestamp: T(1), message: { content: [{ type: "tool_use", id: "toolu_x" + i, name: "Bash", input: { command: "sleep 1" } }] } });
  L.push(lines);
  assert.equal(L.size, A.PEND_MAX, "capped");
  L.push(J({ type: "user", timestamp: T(2), message: { content: [{ type: "tool_result", tool_use_id: "toolu_x" + (n - 1), content: "ok" }] }, toolUseResult: { stdout: "ok", backgroundTaskId: "bnew" } }));
  assert.deepEqual(c3(L.counts({ now: AT(3) })), [0, 1, 0], "the newest call is still matched to its result");
  L.push(J({ type: "user", timestamp: T(2), message: { content: [{ type: "tool_result", tool_use_id: "toolu_x0", content: "ok" }] }, toolUseResult: { stdout: "ok", backgroundTaskId: "bold" } }));
  assert.deepEqual(c3(L.counts({ now: AT(3) })), [0, 1, 0], "the oldest was dropped: its late result opens nothing");
});

test("Finished: the turn that only answered a Byx note stays quiet also when it ended with background work, which may end later", () => {
  const S = require("../src/terminals/bridge/status.ts");
  const pushed = [], t = { id: "t1", lastPrompt: "[Byx note] attached: a skill" }, r = { clock: 1000 };
  const sums = S.createSummaries({ terms: { get: () => t }, told: new Map(), sn: {}, projectOf: () => null, push: { notify: (n) => { pushed.push(n); return Promise.resolve(); } }, now: () => r.clock, log: () => {} });
  const work = { subagents: 0, background: 1, monitors: 0 }, at = (status, turns, activity) => ({ id: "t1", name: "probe", status, turns, ...(activity ? { activity } : {}) });
  const w = { id: "t1", quiet: { turn: 2, until: 1e12 } };
  sums.pushFor(w, at("running", 1), at("idle", 2, work));
  assert.equal(w.owedFinish ?? null, null, "nothing owed for the note's turn");
  sums.pushFor(w, at("idle", 2, work), at("idle", 2)); r.clock += 10000; sums.settleFinish(w, at("idle", 2));
  assert.deepEqual(pushed, [], "the work ended: still nothing to tell");
  // a turn of the person's own with work: owed, then told once the work ends and the chat stays idle
  t.lastPrompt = "fix the header";
  sums.pushFor(w, at("running", 2), at("idle", 3, work)); assert.equal(w.owedFinish, 3);
  sums.pushFor(w, at("idle", 3, work), at("idle", 3)); r.clock += 5000; sums.settleFinish(w, at("idle", 3));
  assert.deepEqual(pushed.map((p) => p.tag), ["t1:finished:3"]);
});

test("a foreground sub-agent whose result never came is dropped when the main turn is over (the chat is idle), so it does not say Running · 1 sub-agent for good", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actfg-")), f = path.join(dir, "s.jsonl"); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(f, J({ type: "assistant", timestamp: T(1), message: { content: [{ type: "tool_use", id: "toolu_fg1", name: "Agent", input: { prompt: "look around" } }] } }));
  const w = {}, o = { now: AT(2), since: 0, live: true };
  assert.deepEqual(A.followActivity(w, f, { ...o, calm: false }), { subagents: 1, background: 0, monitors: 0 }, "the turn runs: it counts");
  assert.equal(A.followActivity(w, f, { ...o, calm: true }), null, "idle: the turn ended without its result, it runs no more");
  assert.equal(w.act.size, 0);
  // a background Agent is not touched by it
  fs.appendFileSync(f, J({ type: "assistant", timestamp: T(3), message: { content: [{ type: "tool_use", id: "toolu_bg1", name: "Agent", input: { prompt: "x", run_in_background: true } }] } })
    + J({ type: "user", timestamp: T(3), message: { content: [{ type: "tool_result", tool_use_id: "toolu_bg1", content: "Async agent launched" }] }, toolUseResult: { status: "async_launched", agentId: "ag1" } }));
  const c = A.followActivity(w, f, { ...o, now: AT(4), calm: true });
  assert.equal(c && c.subagents, 1, "an async agent still runs after the turn");
});
