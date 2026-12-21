"use strict";
// A chat whose session file keeps growing after its turn ended (a Stop hook such as /goal kept the turn going) is not idle: behaviour tests with real files whose time is set.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");

const MIN = 60000;
const load = () => import("../src/terminals/capacity.ts");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-idle-tr-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
/** A session file whose last write was ago ms before now. */
const session = (now, ago) => { const f = path.join(dir, "s" + (n++) + ".jsonl"); fs.writeFileSync(f, "{}\n"); fs.utimesSync(f, new Date(now - ago), new Date(now - ago)); return f; };
/** An idle running terminal whose turn ended turnAgo ms before now. */
const term = (id, now, turnAgo, transcript) => ({ id, p: {}, killed: false, status: "idle", sessionStarted: true, idleSince: now - turnAgo, launchedAt: now - 3 * 60 * MIN, transcript });
const sweep = async (list, now) => { const c = await load(); for (const t of list) c.noteTranscript(t, fs); return c.idleToClose(list, { now, idleCloseMs: 30 * MIN, queued: () => false }).map((t) => t.id); };

test("idle close: a session file that grew after the turn ended keeps the chat open, and the 30 minutes count from its last write", async () => {
  const now = Date.now();
  const quiet = term("quiet", now, 40 * MIN, session(now, 40 * MIN));                 // finished 40 min ago, file not touched since
  const working = term("working", now, 40 * MIN, session(now, 2 * MIN));             // turn ended 40 min ago, file written 2 min ago
  const cooled = term("cooled", now, 60 * MIN, session(now, 35 * MIN));              // file last written 35 min ago, after the turn ended: idle long enough
  const recent = term("recent", now, 60 * MIN, session(now, 20 * MIN));              // file written 20 min ago: only 20 minutes idle
  assert.deepEqual(await sweep([quiet, working, cooled, recent], now), ["quiet", "cooled"]);
  const c = await load();
  assert.equal(c.idleSince(working), working.transcriptAt);
  assert.equal(c.keepReason(working, () => false, now), "still writing its session file");
});

test("recycle for a new chat: a chat still writing its session file is not picked, a finished one is", async () => {
  const c = await load(), now = Date.now();
  const working = term("working", now, 40 * MIN, session(now, 30000)), finished = term("finished", now, 50 * MIN, session(now, 50 * MIN));
  for (const t of [working, finished]) c.noteTranscript(t, fs);
  assert.equal(c.pickRecycle([working, finished], () => false).id, "finished");
  assert.equal(c.pickRecycle([working], () => false), null);   // nothing may give way: the new chat is refused rather than cutting the working one
});

test("a normally finished chat, whose last writes land at Stop, can still be recycled at once", async () => {
  const c = await load(), now = Date.now();
  const t = term("done", now, 5000, session(now, 4000));       // turn ended 5 s ago, last write 1 s after Stop
  c.noteTranscript(t, fs);
  assert.equal(t.transcriptAt, now - 4000);
  assert.equal(c.keepReason(t, () => false, now), null);
  assert.equal(c.pickRecycle([t], () => false), t);
  const late = term("late", now, 60000, session(now, 20000));  // a write 40 s after Stop is not a normal finish
  c.noteTranscript(late, fs);
  assert.equal(c.keepReason(late, () => false, now), "still writing its session file");
  assert.equal(c.keepReason(late, () => false, now + 3 * MIN), null);   // and it lets go once the file has been quiet for 3 minutes
});

test("memory: the total and pressure closes skip a chat that is still writing, the per-terminal limit does not", async () => {
  const c = await load(), now = Date.now(), GB = 1024 ** 3;
  const working = term("working", now, 40 * MIN, session(now, 30000)), finished = term("finished", now, 40 * MIN, session(now, 40 * MIN));
  for (const t of [working, finished]) c.noteTranscript(t, fs);
  const samples = [{ t: working, rss: 3 * GB }, { t: finished, rss: 1 * GB }];
  // together over their limit on two samples in a row: the bigger one is still writing, so the smaller one that may give way goes
  let v = c.memoryVerdict(samples, { perTerminal: 0, total: 2 * GB }, null, { now });
  v = c.memoryVerdict(samples, { perTerminal: 0, total: 2 * GB }, null, { now, prev: v.state });
  assert.deepEqual(v.stop.map((x) => x.id + ":" + x.why), ["finished:total"]);
  // critical pressure closes only the one that may give way
  assert.deepEqual(c.memoryVerdict(samples, { perTerminal: 0, total: 0 }, 4, { now }).close, ["finished"]);
  // over its own limit twice in a row: stopped whatever it is doing
  v = c.memoryVerdict(samples, { perTerminal: 2 * GB, total: 0 }, null, { now });
  v = c.memoryVerdict(samples, { perTerminal: 2 * GB, total: 0 }, null, { now, prev: v.state });
  assert.deepEqual(v.stop.map((x) => x.id + ":" + x.why), ["working:terminal"]);
});

test("noteTranscript never moves back, ignores busy or stopped terminals, and a missing file is fine", async () => {
  const c = await load(), now = Date.now();
  const t = term("a", now, 40 * MIN, session(now, 5 * MIN));
  c.noteTranscript(t, fs); const first = t.transcriptAt;
  fs.utimesSync(t.transcript, new Date(now - 20 * MIN), new Date(now - 20 * MIN));
  c.noteTranscript(t, fs); assert.equal(t.transcriptAt, first);
  const busy = { ...term("b", now, 40 * MIN, session(now, 1000)), status: "busy" }; c.noteTranscript(busy, fs); assert.equal(busy.transcriptAt, undefined);
  const gone = term("c", now, 40 * MIN, path.join(dir, "nope.jsonl")); c.noteTranscript(gone, fs); assert.equal(gone.transcriptAt, undefined);
});
