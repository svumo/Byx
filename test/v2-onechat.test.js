// "One chat screen": the pure logic of the terminal chat's right panel, queued follow-ups, the Move sheet's carry-on option and Re-auth for a signed-out account.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const term = (o = {}) => ({ id: "t1", name: "probe", title: "Probe chat", cwd: "C:\\work\\probe", account: "work", model: "haiku", permissionMode: "plan", status: "idle", pid: 4242, live: true, createdAt: 1000, ...o });

test("termAsSession: the fields the panel reads, from a terminal summary", async () => {
  const { termAsSession } = await lib("termData.js");
  const s = termAsSession(term({ status: "running" }));
  assert.deepEqual({ cwd: s.cwd, model: s.model, account: s.account, mode: s.mode, pid: s.pid, alive: s.alive, running: s.running, started: s.started }, { cwd: "C:\\work\\probe", model: "haiku", account: "work", mode: "plan", pid: 4242, alive: true, running: true, started: 1000 });
  assert.equal(s.term, true); assert.equal(s.id, "t1"); assert.equal(s.name, "Probe chat"); assert.equal(s.accKnown, true);
  const stopped = termAsSession(term({ status: "stopped", pid: null, permissionMode: undefined, account: "" }));
  assert.equal(stopped.alive, false); assert.equal(stopped.running, false); assert.equal(stopped.pid, null); assert.equal(stopped.mode, "default"); assert.equal(stopped.accKnown, false);
  assert.equal(termAsSession(null), null); assert.equal(termAsSession({ id: "chat-1" }), null, "only terminal ids");
});

test("termRows carries the pid (the sidebar rows and the panel read it)", async () => {
  const { termRows } = await lib("termData.js");
  const rows = termRows([term(), term({ id: "t2", pid: null, status: "stopped" }), { id: "pi-1" }]);
  assert.deepEqual(rows.map((r) => [r.id, r.pid]), [["t1", 4242], ["t2", null]]);
});

test("panel data for a terminal: its own session, the other live terminals in the same folder (not itself, not stopped ones, not other folders), and this account's Chrome", async () => {
  const P = await lib("termPanel.js");
  const st = { v2terms: [term(), term({ id: "t2", name: "second", pid: 77, cwd: "c:/work/probe/", createdAt: 3000, account: "personal" }), term({ id: "t3", cwd: "C:\\work\\other", pid: 5 }), term({ id: "t4", status: "stopped", pid: null, createdAt: 9000 }), term({ id: "t5", pid: 88, createdAt: 2000, title: null, name: "third" })],
    terms: { browsers: { available: true, accounts: [{ name: "work", chromeOpen: true, extension: true, claudeLoggedIn: true, next: "ready" }, { name: "personal", chromeOpen: false, extension: true, claudeLoggedIn: true }] } } };
  const d = P.terminalPanelData(st, "t1");
  assert.equal(d.session.pid, 4242); assert.equal(d.session.mode, "plan");
  assert.deepEqual(d.siblings.map((x) => [x.id, x.pid, x.account]), [["t2", 77, "personal"], ["t5", 88, "work"]], "newest first, same folder (slashes and case do not matter), live only");
  assert.equal(d.browser.state, "ready"); assert.equal(d.browser.row.name, "work");
  assert.equal(P.terminalPanelData(st, "t9"), null, "unknown terminal");
  assert.equal(P.terminalPanelData({ ...st, terms: {} }, "t1").browser.state, "none", "browsers not loaded yet");
});

test("browserView: unavailable Chrome, no extension, closed and ready each say so", async () => {
  const { browserView } = await lib("termPanel.js");
  assert.equal(browserView({ available: false, reason: "chrome.exe not found" }, "work").state, "unavailable"); assert.match(browserView({ available: false, reason: "chrome.exe not found" }, "work").text, /chrome\.exe/);
  const b = (row) => ({ available: true, accounts: [{ name: "work", ...row }] });
  assert.equal(browserView(b({ extension: false, chromeOpen: true }), "work").state, "no-extension"); assert.equal(browserView(b({ extension: true, chromeOpen: false }), "work").state, "closed");
  assert.equal(browserView(b({ extension: true, chromeOpen: true, claudeLoggedIn: false }), "work").state, "ready"); assert.match(browserView(b({ extension: true, chromeOpen: true, claudeLoggedIn: false }), "work").text, /signed out/);
  assert.equal(browserView(b({}), "nobody").state, "none"); assert.equal(browserView(b({}), "").state, "none");
});

test("queued follow-ups: kept while busy, sent once when idle, in order, never twice, and cancellable", async () => {
  const { createFollowQueue, MAX_QUEUED } = await lib("termQueue.js");
  let t = 1000; const q = createFollowQueue({ now: () => t, settleMs: 3000 });
  assert.equal(q.add("t1", { text: "  " }).ok, false, "nothing to queue");
  const a = q.add("t1", { text: "first" }).item, b = q.add("t1", { text: "second", images: [{ data: "x", mimeType: "image/png" }] }).item;
  assert.deepEqual(q.list("t1").map((i) => i.text), ["first", "second"]);
  assert.equal(q.next("t1", { status: "running" }), null, "busy: nothing goes out"); assert.equal(q.next("t1", { status: "needs_you" }), null); assert.equal(q.next("t1", { status: "stopped" }), null);
  assert.equal(q.next("t1", { status: "idle", held: true }), null, "the guard or a move is busy");
  assert.equal(q.next("t1", { status: "idle" }).qid, a.qid, "the Stop hook fired: the first goes");
  assert.equal(q.begin("t1", a.qid), true); assert.equal(q.begin("t1", a.qid), false, "never begun twice");
  assert.equal(q.next("t1", { status: "idle" }), null, "one at a time"); assert.equal(q.cancel("t1", a.qid), false, "already on its way: cannot be cancelled");
  assert.equal(q.done("t1", a.qid), true); assert.deepEqual(q.list("t1").map((i) => i.text), ["second"]);
  assert.equal(q.next("t1", { status: "idle" }), null, "status still reads idle right after a send: wait for Claude to be seen working");
  t += 1000; q.noteStatus("t1", "running"); assert.equal(q.next("t1", { status: "running" }), null); assert.equal(q.next("t1", { status: "idle" }).qid, b.qid, "seen working, then idle: the next goes");
  q.begin("t1", b.qid); q.done("t1", b.qid); assert.equal(q.size("t1"), 0); assert.deepEqual(q.ids(), [], "an empty queue leaves nothing behind");
  q.add("t1", { text: "x" }); const x = q.list("t1")[0]; q.begin("t1", x.qid); q.done("t1", x.qid); q.add("t1", { text: "y" }); assert.equal(q.next("t1", { status: "idle" }), null);
  t += 3001; assert.equal(q.next("t1", { status: "idle" }).text, "y", "or after the settle time even when the work was too quick to see");
  for (let i = 0; i < MAX_QUEUED; i++) q.add("t2", { text: "m" + i }); const full = q.add("t2", { text: "one more" }); assert.equal(full.ok, false); assert.match(full.error, /full/);
});

test("queue: a failed send keeps the message and blocks the rest until retried; Stop pauses; cancel and clear; a send is removed only after the server acknowledged it", async () => {
  const { createFollowQueue, queueHint } = await lib("termQueue.js");
  const q = createFollowQueue({ settleMs: 0 });
  const a = q.add("t1", { text: "a" }).item; q.add("t1", { text: "b" });
  q.begin("t1", a.qid); assert.equal(q.list("t1").length, 2, "still queued until acknowledged"); q.fail("t1", a.qid, "the server did not answer");
  assert.equal(q.next("t1", { status: "idle" }), null, "an error blocks the queue (no retry loop)"); assert.equal(q.list("t1")[0].error, "the server did not answer"); assert.equal(q.list("t1").length, 2, "nothing lost");
  q.resume("t1"); assert.equal(q.next("t1", { status: "idle" }).qid, a.qid, "the person's retry sends the same message again (once)");
  q.pause("t1"); assert.equal(q.next("t1", { status: "idle" }), null, "paused"); assert.equal(q.isPaused("t1"), true); q.resume("t1"); assert.equal(q.isPaused("t1"), false);
  assert.equal(q.cancel("t1", q.list("t1")[1].qid), true); assert.deepEqual(q.list("t1").map((i) => i.text), ["a"]); assert.equal(q.clear("t1"), 1); assert.equal(q.size("t1"), 0);
  q.add("t3", { text: "z" }); q.add("t4", { text: "w" }); q.prune(["t3"]); assert.deepEqual(q.ids(), ["t3"], "terminals that are gone lose their queue");
  assert.match(queueHint({ status: "running" }), /Sent when Claude finishes/); assert.match(queueHint({ paused: true }), /stopped Claude/); assert.match(queueHint({ status: "stopped" }), /Resume/); assert.match(queueHint({ error: "boom" }), /not sent: boom/); assert.match(queueHint({ held: true, status: "idle" }), /Held/);
});

test("the Move sheet: a plain move sends { to }, 'continue my last message' adds carryOn only when ticked; a turn a usage limit cut off ticks it by default", async () => {
  const { swapBody, continueDefault } = await lib("termData.js");
  assert.deepEqual(swapBody({ to: "personal" }), { to: "personal" }); assert.deepEqual(swapBody({ to: "personal", carryOn: false }), { to: "personal" }); assert.deepEqual(swapBody({ to: "personal", carryOn: true }), { to: "personal", carryOn: true });
  assert.equal(continueDefault({ status: "failed", failure: { kind: "rate_limit" } }), true);
  assert.equal(continueDefault({ status: "failed", failure: { kind: "auth" } }), false); assert.equal(continueDefault({ status: "idle", failure: null }), false); assert.equal(continueDefault(null), false);
});

test("Re-auth is offered exactly for an account the usage service says is signed out (never for stale numbers)", async () => {
  const { needsReauth, signedOutIds } = await lib("usageView.js");
  assert.equal(needsReauth({ id: "work", signedOut: true, stale: true }), true);
  assert.equal(needsReauth({ id: "work", signedOut: false, stale: true, staleReason: "numbers last updated 12 min ago" }), false); assert.equal(needsReauth({ id: "work", tokenExpired: true }), false); assert.equal(needsReauth(null), false);
  const rows = [{ id: "spare", signedOut: false }, { id: "work", signedOut: true }, { id: "personal", signedOut: true }];
  assert.deepEqual(signedOutIds(rows), ["work", "personal"]); assert.deepEqual(signedOutIds(rows, ["work", "spare"]), ["work"]); assert.deepEqual(signedOutIds(null), []);
});

test("the guard's pausing phase has a banner of its own", async () => {
  const { guardView } = await lib("termData.js");
  const v = guardView({ id: "t1", account: "work", live: true, guard: { phase: "pausing", kind: "five_hour", percent: 94 } });
  assert.equal(v.phase, "pausing"); assert.equal(v.tone, "wait"); assert.match(v.title, /94%/); assert.match(v.text, /finish/);
  const w = guardView({ id: "t1", account: "work", live: true, guard: { phase: "pausing", kind: "five_hour", percent: 94, waitingFor: "answer" } });
  assert.match(w.text, /waiting for your answer/); assert.match(w.text, /Nothing is interrupted/);
});

// ---- review fixes
test("attach picker: offered for a pi chat and for a terminal chat that already exists (the server delivers its ticks as notes), never without a chat", async () => {
  const { attachOffered } = await lib("termPanel.js"), { termAsSession } = await lib("termData.js");
  assert.equal(attachOffered({ id: "s1", cwd: "C:\\x" }), true); assert.equal(attachOffered(termAsSession(term())), true); assert.equal(attachOffered(termAsSession(term({ status: "stopped" }))), true, "a stopped terminal too: the note waits for its next turn"); assert.equal(attachOffered(null), false);
  assert.equal(attachOffered({ id: "s9", cwd: "C:\\x", term: true }), false, "a pi session that only runs in a terminal window is never sent notes");
});

test("queue: a failed turn (rate limit) does not block it; starting, stopped, working and waiting terminals still do", async () => {
  const { createFollowQueue, canTakeMessage } = await lib("termQueue.js");
  const q = createFollowQueue({ settleMs: 0 }); const a = q.add("t1", { text: "a" }).item;
  for (const s of ["running", "needs_you", "starting", "stopped", undefined]) assert.equal(q.next("t1", { status: s }), null, String(s));
  assert.equal(q.next("t1", { status: "failed" }).qid, a.qid, "a failed turn is over: the message goes");
  assert.equal(q.next("t1", { status: "idle" }).qid, a.qid); assert.equal(canTakeMessage("failed"), true); assert.equal(canTakeMessage("running"), false);
});

test("queue: Stop pauses it (the person just aborted), Send now ends the pause, an empty queue cannot stay paused, and a busy refusal keeps the message without an error", async () => {
  const { createFollowQueue, queueHint } = await lib("termQueue.js"); let t = 1000;
  const q = createFollowQueue({ now: () => t, settleMs: 3000 });
  q.pause("t1"); assert.equal(q.isPaused("t1"), false, "nothing queued: nothing to pause");
  const a = q.add("t1", { text: "a" }).item, b = q.add("t1", { text: "b" }).item; q.pause("t1");
  assert.equal(q.next("t1", { status: "idle" }), null, "paused after Stop: nothing goes out"); assert.match(queueHint({ status: "idle", paused: true }), /Paused because you stopped Claude/);
  q.resume("t1"); assert.equal(q.next("t1", { status: "idle" }).qid, a.qid, "Send now");
  q.begin("t1", a.qid); q.defer("t1", a.qid); assert.equal(q.list("t1")[0].error, "", "no error: the server was only busy"); assert.equal(q.list("t1")[0].sending, false);
  assert.equal(q.next("t1", { status: "idle" }), null, "waits the settle time before trying again"); t += 3001; assert.equal(q.next("t1", { status: "idle" }).qid, a.qid, "then the same message goes again");
  q.cancel("t1", a.qid); q.pause("t1"); q.cancel("t1", b.qid); assert.equal(q.isPaused("t1"), false, "cancelling the last message ends the pause");
  const c = q.add("t1", { text: "c" }).item; assert.equal(q.next("t1", { status: "idle", held: false }) && q.next("t1", { status: "idle" }).qid, c.qid, "a later message is not stuck behind an old pause");
  assert.match(queueHint({ status: "running" }), /while this chat is open/);
});

test("queue: sendNow hands back the chosen message whatever Claude is doing, first in line, ending a pause; never while the guard holds the terminal or one is in flight", async () => {
  const { createFollowQueue } = await lib("termQueue.js"); let t = 1000;
  const q = createFollowQueue({ now: () => t, settleMs: 3000 });
  const a = q.add("t1", { text: "a" }).item, b = q.add("t1", { text: "b" }).item, c = q.add("t1", { text: "c" }).item;
  q.pause("t1");
  assert.equal(q.sendNow("t1", b.qid, { held: true }), null, "the usage guard or an account move holds the terminal");
  assert.equal(q.sendNow("t1", "nope"), null, "no such message");
  const it = q.sendNow("t1", b.qid); assert.equal(it.qid, b.qid); assert.equal(q.isPaused("t1"), false, "the pause (Stop) ends");
  assert.deepEqual(q.list("t1").map((i) => i.text), ["b", "a", "c"], "the chosen one goes first, the rest keep their order");
  assert.ok(q.begin("t1", b.qid)); assert.equal(q.sendNow("t1", a.qid), null, "one at a time: b is on its way");
  q.fail("t1", b.qid, "boom"); assert.equal(q.list("t1")[0].error, "boom");
  assert.equal(q.sendNow("t1", b.qid).error, "", "Send now on a failed message retries it");
  q.done("t1", b.qid); assert.deepEqual(q.list("t1").map((i) => i.text), ["a", "c"]);
});

test("chip model lists follow the account table's kind (not the name glm)", async () => {
  const A = await lib("accounts.js"), C = await lib("termControls.js");
  A.setAccounts([{ id: "spare", kind: "claude" }, { id: "zed", kind: "glm" }, { id: "glm", kind: "claude" }]);
  try {
    assert.equal(C.kindOfAccount("zed"), "glm"); assert.equal(C.kindOfAccount("glm"), "claude", "the name alone decides nothing"); assert.equal(C.kindOfAccount(""), "claude"); assert.equal(C.kindOfAccount("nobody"), "claude");
    assert.ok(C.modelItems("zed", "").every((i) => /^glm-/.test(i.value)));
  } finally { A.setAccounts(A.BUILTIN); }
});

test("Fleet and the terminal chat share one Re-auth instance (one sign-in per account)", async () => {
  const R = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "ui", "reauth.js")).href); R._resetSharedReauth();
  const opts = { getState: () => ({}), refreshTerms: () => {} }; let n = 0;
  const a = R.sharedReauth({ ...opts, render: () => n++ }), b = R.sharedReauth({ ...opts, render: () => n++ });
  assert.equal(a, b); R._resetSharedReauth();
});
