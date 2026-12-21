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

test("footerWork reads Claude Code's footer: work, none, or unknown", () => {
  const B = "\u2500".repeat(40);
  assert.equal(A.footerWork(["> hi", B, "  \u23F5\u23F5 bypass permissions on \u00b7 1 monitor \u00b7 \u2193 to manage"]), true);
  assert.equal(A.footerWork(["> hi", B, "  \u23F5\u23F5 bypass permissions on \u00b7 2 background tasks \u00b7 esc to interrupt"]), true);
  assert.equal(A.footerWork(["> hi", B, "  \u23F5\u23F5 bypass permissions on", "  \u25CF main", "  \u25EF general-purpose   9m 35s \u00b7 \u2193 108.4k tokens"]), true, "a sub-agent row under the footer");
  assert.equal(A.footerWork(["> hi", B, "  \u23F5\u23F5 bypass permissions on (alt+m to cycle)", ""]), false);
  assert.equal(A.footerWork(["> hi", B, "  \u23F5\u23F5 bypass permissions on \u00b7 \u2193 to \u2026"]), null, "cut short: unknown");
  assert.equal(A.footerWork(["Do you want to proceed?", "  1. Yes"]), null, "no prompt box: unknown");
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
  const none = [B, "  \u23F5\u23F5 bypass permissions on"], some = [B, "  \u23F5\u23F5 bypass permissions on \u00b7 3 background tasks"];
  assert.ok(A.followActivity(w, f, { ...o, rows: none }), "a footer with no work words, never seen naming work: not trusted");
  assert.ok(A.followActivity(w, f, { ...o, now: AT(30), rows: none }));
  assert.ok(A.followActivity(w, f, { ...o, rows: some }));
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

// ---- the bridge: a terminals.js look-alike with one idle Claude chat whose session file grows
function rig() {
  const B = require("../v2/terminal-bridge");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actb-")), transcript = path.join(dir, "s.jsonl"), eventsFile = path.join(dir, "e.jsonl");
  fs.writeFileSync(transcript, ""); fs.writeFileSync(eventsFile, "");
  const t = { id: "t1", name: "probe", cwd: dir, status: "idle", needsInput: null, p: { pid: 42 }, pid: 42, buf: "", subs: new Set(), eventsFile, transcript, account: "work", model: "", permissionMode: "default", source: "ui", createdAt: 1000, lastActiveAt: null, turns: 1, sid: "s", exitCode: null, sessionStarted: true, launchedAt: 0 };
  const work = [];
  const terms = { get: (id) => (id === "t1" ? t : null), list: () => [terms.info(t)], noteWork: (id, n) => work.push([id, n]),
    info: (x) => ({ id: x.id, name: x.name, cwd: x.cwd, status: x.status, model: x.model, permissionMode: x.permissionMode, account: x.account, pid: x.pid, source: x.source, createdAt: x.createdAt, lastActiveAt: x.lastActiveAt, turns: x.turns, sid: x.sid, exitCode: x.exitCode, live: !!x.p }) };
  const sent = [], pushed = [];
  const bridge = B.createBridge({ terms, dataDir: dir, bcast: (m) => sent.push(m), push: { notify: (n) => { pushed.push(n); return Promise.resolve({}); } }, accounts: ["work"], pollMs: 50, now: () => AT(20), log: () => {} });      // the fixture's clock: its monitor has not timed out yet
  const add = (from, to) => fs.appendFileSync(transcript, LINES.slice(from, to).join("\n") + "\n");
  return { t, bridge, sent, pushed, work, add, sum: () => bridge.summaries().find((s) => s.id === "t1") };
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
  assert.deepEqual(r.pushed.map((p) => [p.kind, p.tag]), [["finished", "t1:finished:2"]]);
  r.bridge.tick(); assert.equal(r.pushed.length, 1, "once");
});
