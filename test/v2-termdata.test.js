// Pure logic of the v2 terminal chat (web/src/lib/termData.js, pushView.js): the terminal list, the normalised stream built from the
// captured real transcript (test/fixtures/v2-term), the permission dialog, the account-swap sheet and the notification control.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const T = require("../v2/transcript.js");

const realItems = () => { const n = T.createNormalizer(); n.push(fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "transcript-sample.jsonl"), "utf8")); return n.items(); };

test("createNoteBox: bounded, oldest first out, taken once, and forgotten for terminals that are gone", async () => {
  const { createNoteBox } = await lib("termData.js");
  const box = createNoteBox({ maxIds: 3, perId: 2 });
  box.park("t1", { kind: "", text: "a" }); box.park("t1", { kind: "err", text: "b" }); box.park("t1", { kind: "", text: "c" });
  assert.deepEqual(box.take("t1").map((n) => n.text), ["b", "c"], "at most perId per terminal, the newest kept"); assert.deepEqual(box.take("t1"), [], "taken once");
  for (const id of ["t1", "t2", "t3", "t4"]) box.park(id, { kind: "", text: id });
  assert.equal(box.size(), 3, "at most maxIds terminals"); assert.deepEqual(box.take("t1"), [], "the oldest terminal went first"); assert.equal(box.take("t4").length, 1);
  box.park("t2", { kind: "", text: "x" }); box.park("t9", { kind: "", text: "y" }); box.prune(["t3", "t9"]);
  assert.deepEqual([box.take("t2").length, box.take("t3").length, box.take("t9").length], [0, 1, 1], "a removed terminal's notes are dropped");
});

test("viewAccount: a terminal chat shows the terminal's own account and never an earlier chat's remembered one; a new terminal chat never shows another account", async () => {
  const { viewAccount } = await lib("termData.js");
  const terms = [{ id: "t5", account: "work" }, { id: "t6", account: "" }];
  assert.equal(viewAccount({ routeId: "t5", terms, own: { acc: "spare", known: true }, fallback: "default" }), "work");
  assert.equal(viewAccount({ routeId: "t5", terms: [], own: null, fallback: "default" }), "default", "not in the list yet: the account new chats start on");
  assert.equal(viewAccount({ routeId: "t6", terms, own: { acc: "spare", known: true }, fallback: "default" }), "default", "an earlier record is never read for a terminal id");
  assert.equal(viewAccount({ routeId: "7", terms, own: { acc: "spare", known: true }, fallback: "default" }), "spare"); assert.equal(viewAccount({ routeId: "7", terms, own: { acc: "x", known: false }, fallback: "default" }), "default");
});

test("isTermId only accepts terminal ids, never an earlier chat id", async () => {
  const { isTermId } = await lib("termData.js");
  assert.ok(isTermId("t7")); assert.ok(isTermId("t12345678"));
  for (const bad of ["7", "", null, undefined, "t", "t1x", "tt1", "T1", "/t1", "t123456789"]) assert.equal(isTermId(bad), false, String(bad));
});

test("reduceTerms: list replaces, state patches by id, status and snapshot carry a whole summary, created adds", async () => {
  const { reduceTerms, termRows, needsYouCount } = await lib("termData.js");
  let l = reduceTerms([], { type: "v2_term_list", terminals: [{ id: "t1", status: "idle", name: "a", cwd: "C:\\x", account: "default", createdAt: 5 }, { id: "t2", status: "running", name: "b" }] });
  assert.equal(l.length, 2);
  l = reduceTerms(l, { type: "v2_term_state", id: "t1", status: "needs_you", needs: { kind: "permission" }, failure: null, turns: 4, name: "a2", project: "byx" });
  assert.equal(l.find((t) => t.id === "t1").turns, 4, "the turn count rides along (the done sound names a finish by it)");
  assert.equal(l[0].status, "needs_you"); assert.equal(l[0].name, "a2"); assert.equal(l[0].project, "byx"); assert.equal(l[0].cwd, "C:\\x", "fields the state message does not carry are kept");
  assert.equal(needsYouCount(l), 1);
  l = reduceTerms(l, { type: "v2_term_status", id: "t2", summary: { id: "t2", status: "failed", failure: { kind: "rate_limit" } } });
  assert.equal(l[1].status, "failed");
  l = reduceTerms(l, { type: "v2_term_created", terminal: { id: "t3", status: "starting" } });
  assert.equal(l.length, 3);
  const same = reduceTerms(l, { type: "usage_all" }); assert.strictEqual(same, l, "other messages leave the list alone");
  const rows = termRows(l);
  assert.deepEqual(rows.map((r) => r.cstatus), ["needs_you", "failed", "starting"]);
  assert.equal(rows[0].running, false); assert.equal(rows[2].alive, true);
  assert.equal(termRows([{ id: "t9", status: "stopped" }])[0].alive, false);
});

test("statusOf maps a Claude terminal row to the colours: needs amber, failed red, running green, stopped hollow", async () => {
  const { statusOf } = await lib("group.js");
  const m = { running: "running", needs_you: "needs", failed: "failed", stopped: "stopped", idle: "idle", starting: "idle" };
  for (const [c, want] of Object.entries(m)) assert.equal(statusOf({ cstatus: c }), want, c);
  assert.equal(statusOf({ running: true }), "running", "earlier chats are unchanged");
});

test("upsertItems replaces by id in place and appends new ids", async () => {
  const { upsertItems } = await lib("termData.js");
  const a = [{ id: "1", v: 1 }, { id: "2", v: 1 }];
  const b = upsertItems(a, [{ id: "1", v: 2 }, { id: "3", v: 1 }]);
  assert.deepEqual(b, [{ id: "1", v: 2 }, { id: "2", v: 1 }, { id: "3", v: 1 }]);
  assert.deepEqual(a, [{ id: "1", v: 1 }, { id: "2", v: 1 }], "input is not mutated");
});

test("buildTimeline on the captured real transcript: user bubble, text, a folded tool call with its allowed-once result, turn ends", async () => {
  const { buildTimeline, decisionLabel, runningSince } = await lib("termData.js");
  const items = realItems(), tl = buildTimeline(items);
  assert.deepEqual(tl.map((e) => e.kind), ["user", "text", "turn", "user", "tools", "text", "turn"]);
  assert.equal(tl[0].text, "Reply with exactly: hi");
  const tools = tl[4]; assert.equal(tools.steps.length, 1);
  assert.equal(tools.steps[0].name, "Write"); assert.equal(decisionLabel(tools.steps[0].result.decision), "allowed once");
  assert.equal(new Set(tl.map((e) => e.key)).size, tl.length, "keys are unique so rows can be updated one by one");
  assert.equal(runningSince(items), null, "the last turn ended");
  assert.ok(runningSince(items.slice(0, 4)) > 0, "a user message after the last turn_end means a turn is running");
});

test("buildTimeline: consecutive tool calls fold into one group that keeps its key as it grows; sidechain is hidden and counted; compact rows", async () => {
  const { buildTimeline } = await lib("termData.js");
  const tu = (id, status = "done") => ({ type: "tool_use", id, name: id === "k2" ? "Grep" : "Read", label: id, input: {}, status, result: status === "running" ? null : { text: "", isError: status === "error" } });
  const items = [{ type: "message", id: "a1", role: "assistant", at: 1, blocks: [tu("k1"), tu("k2", "running")] }];
  let tl = buildTimeline(items); assert.equal(tl.length, 1); const key = tl[0].key;
  assert.deepEqual(tl[0].steps.map((x) => x.name), ["Read", "Grep"]);
  items.push({ type: "message", id: "a2", role: "assistant", at: 2, blocks: [tu("k3", "error")] });
  items.push({ type: "message", id: "s1", role: "assistant", at: 3, sidechain: true, blocks: [{ type: "text", text: "subagent" }] });
  items.push({ type: "compact", id: "c1", at: 6, text: "sum" });
  tl = buildTimeline(items);
  assert.deepEqual(tl.map((e) => e.kind), ["tools", "compact"]);
  assert.equal(tl[0].key, key); assert.equal(tl[0].steps.length, 3); assert.equal(tl[0].side, 1);
  assert.equal(buildTimeline(items, { sidechain: true }).some((e) => e.kind === "text"), true);
});

test("pendingTool finds the newest tool call with no result: what a permission dialog is about", async () => {
  const { pendingTool, inputPreview } = await lib("termData.js");
  const items = [{ type: "message", id: "a", role: "assistant", blocks: [{ type: "tool_use", id: "x", name: "Bash", label: "npm test", input: { command: "npm test" }, status: "running", result: null }] }];
  assert.equal(pendingTool(items).id, "x"); assert.equal(inputPreview(pendingTool(items)), "npm test");
  assert.equal(pendingTool(realItems()), null);
});

test("needsView: every numbered screen line is a button that answers with its own number; Allow once is the primary action", async () => {
  const { needsView, answerMessage } = await lib("termData.js");
  const v = needsView({ kind: "permission", message: "Claude needs your permission", question: "Do you want to create probe.txt?", options: [
    { n: 1, label: "Yes", choice: "allow_once" }, { n: 2, label: "Yes, and switch to accept edits (shift+tab) for this session", choice: "allow_task" }, { n: 3, label: "No", choice: "deny" }] });
  assert.equal(v.title, "Do you want to create probe.txt?"); assert.equal(v.message, "Claude needs your permission");
  assert.deepEqual(v.buttons.map((b) => [b.n, b.label, b.primary, b.danger]), [[1, "Allow once", true, false], [2, "Allow for this task", false, false], [3, "Deny", false, true]]);
  assert.match(v.buttons[1].title, /accept edits/, "the real screen text stays available");
  assert.deepEqual(answerMessage("t1", 2), { type: "v2_term_answer", id: "t1", choice: "option", n: 2 });
  const q = needsView({ kind: "question", message: "pick one", question: "", options: [{ n: 1, label: "Red", choice: null }, { n: 2, label: "Blue", choice: null }] });
  assert.deepEqual(q.buttons.map((b) => [b.label, b.primary]), [["Red", true], ["Blue", false]]); assert.equal(q.kind, "question");
  assert.equal(needsView({ kind: "permission", message: "m", options: [] }).onScreen, false, "no readable options: the page points to the Terminal tab");
  assert.equal(needsView(null), null);
});

test("needsView: a permission card knows its Deny line, so a note to Claude can ride with the denial; questions, plans and reviews have none", async () => {
  const { needsView } = await lib("termData.js");
  const perm = (extra) => needsView({ kind: "permission", message: "m", question: "Do you want to allow Claude to fetch this content?", options: [
    { n: 1, label: "Yes", choice: "allow_once" }, { n: 2, label: "Yes, and don't ask again for example.com", choice: "allow_task" }, { n: 3, label: "No, and tell Claude what to do differently (esc)", choice: "deny" }], ...extra });
  assert.equal(perm().denyN, 3, "the real number the Deny line has on the screen");
  assert.equal(needsView({ kind: "permission", message: "m", options: [{ n: 1, label: "Yes", choice: "allow_once" }, { n: 2, label: "Maybe", choice: null }] }).denyN, null, "nothing to deny with: no note box");
  assert.equal(needsView({ kind: "plan", message: "m", question: "Ready?", options: [{ n: 1, label: "Yes", choice: "allow_once" }, { n: 2, label: "No", choice: "deny" }] }).denyN, null, "a plan has its own feedback block");
  assert.equal(needsView({ kind: "review", message: "m", options: [{ n: 1, label: "Submit answers", choice: "allow_once" }, { n: 2, label: "Cancel", choice: "deny" }] }).denyN, null);
  assert.equal(needsView({ kind: "permission", message: "m", options: [] }).denyN, null);
});

test("failureView: titles", async () => {
  const { failureView } = await lib("termData.js");
  assert.equal(failureView(null), null);
  const f = failureView({ kind: "rate_limit", message: "limit" }); assert.equal(f.title, "Usage limit reached");
  assert.equal(failureView({ kind: "weird", message: "x" }).title, "The last turn failed");
});

test("pushView: unsupported, blocked, server unavailable, off, on", async () => {
  const { pushView, pushError } = await lib("pushView.js");
  assert.equal(pushView({ supported: false, secure: false }).state, "unsupported"); assert.match(pushView({ supported: false, secure: false }).text, /HTTPS/);
  assert.equal(pushView({ supported: true, permission: "denied", subscribed: false, server: "ok" }).state, "blocked");
  const un = pushView({ supported: true, permission: "default", subscribed: false, server: "unavailable" }); assert.equal(un.state, "unavailable"); assert.equal(un.canEnable, false);
  const off = pushView({ supported: true, permission: "default", subscribed: false, server: "ok" }); assert.equal(off.state, "off"); assert.ok(off.canEnable && !off.canDisable && !off.canTest);
  const on = pushView({ supported: true, permission: "granted", subscribed: true, server: "ok" }); assert.equal(on.state, "on"); assert.ok(on.canDisable && on.canTest && !on.canEnable);
  assert.equal(pushError({ ok: true }), ""); assert.match(pushError({ ok: false, code: "denied" }), /blocked/); assert.match(pushError({ ok: false, code: "server", error: "no key" }), /no key/);
});

// ---- the usage guard's prompt in the v2 terminal view (web/src/lib/termData.js guard*), fed with what the REAL terminal-guard.js produces
test("needsView: a question with the transcript's form shows every question; without it the screen's page is a one-question form; plan and review get their own shape", async () => {
  const { needsView } = await lib("termData.js");
  const qs = [{ question: "Which colour?", header: "Colour", multiSelect: false, options: [{ label: "Red", description: "warm" }, { label: "Blue", description: "calm" }] }, { question: "Which toppings?", header: "Top", multiSelect: true, options: [{ label: "Ham", description: "" }, { label: "Egg", description: "" }] }];
  const f = needsView({ kind: "question", message: "m", question: "Which colour?", options: [], form: { questions: qs } });
  assert.equal(f.kind, "question"); assert.equal(f.form.page, false); assert.equal(f.form.questions.length, 2); assert.equal(f.title, "Claude has 2 questions for you"); assert.equal(f.onScreen, true);
  const p = needsView({ kind: "question", message: "", question: "Which size?", page: { header: "Size", multi: true }, form: null, options: [
    { n: 1, label: "Small", description: "tiny" }, { n: 2, label: "Large", description: "big" }, { n: 3, label: "Type something", other: true }, { n: 4, label: "Chat about this", chat: true }] });
  assert.equal(p.form.page, true); assert.equal(p.form.canOther, true); assert.deepEqual(p.form.questions[0].options.map((o) => o.label), ["Small", "Large"]); assert.equal(p.form.questions[0].multiSelect, true); assert.equal(p.title, "Claude has a question for you");
  assert.equal(needsView({ kind: "question", message: "", question: "x", options: [] }).onScreen, false, "nothing readable: the Terminal tab is offered");
  const pl = needsView({ kind: "plan", question: "Claude wants to exit plan mode", plan: "# P", options: [{ n: 1, label: "Yes, and switch to default", choice: "allow_task" }, { n: 2, label: "No", choice: "deny" }] });
  assert.equal(pl.kind, "plan"); assert.equal(pl.plan, "# P"); assert.deepEqual(pl.buttons.map((b) => [b.n, b.label, b.danger]), [[1, "Yes, and switch to default", false], [2, "No", false]], "a plan card never uses the permission names, and nothing on it is red");
  assert.equal(pl.title, "Claude has a plan ready");
  const rv = needsView({ kind: "review", question: "Ready to submit your answers?", review: { answers: [{ question: "q", answer: "a" }], warning: "" }, options: [{ n: 1, label: "Submit answers", choice: "allow_once" }, { n: 2, label: "Cancel", choice: "deny" }] });
  assert.equal(rv.kind, "review"); assert.equal(rv.review.answers[0].answer, "a"); assert.deepEqual(rv.buttons.map((b) => b.title), ["Submit answers", "Cancel"], "the screen's own words stay available: the review card shows them");
});

test("createForm: single choice is one option or your own words, multiple choice is any of them; answers() is what the server takes", async () => {
  const { createForm, formMessage } = await lib("termData.js");
  const fm = createForm([{ question: "a", multiSelect: false, options: [{ label: "x" }, { label: "y" }] }, { question: "b", multiSelect: true, options: [{ label: "p" }, { label: "q" }, { label: "r" }] }]);
  assert.equal(fm.complete(), false);
  fm.pick(0, 1); fm.pick(0, 0); assert.deepEqual(fm.answers()[0], { picks: [0], other: "" }, "single choice replaces");
  fm.setOther(0, "  my own "); assert.deepEqual(fm.answers()[0], { picks: [], other: "my own" }, "words replace the pick"); fm.pick(0, 1); assert.equal(fm.other(0), "", "a pick clears the words");
  fm.pick(1, 2); fm.pick(1, 0); fm.pick(1, 2); assert.deepEqual(fm.answers()[1].picks, [0], "a second tap unticks"); fm.pick(1, 2); fm.setOther(1, "more");
  assert.deepEqual(fm.answers()[1], { picks: [0, 2], other: "more" }, "multiple choice keeps both"); assert.equal(fm.complete(), true);
  assert.equal(createForm([]).complete(), false); assert.equal(fm.picked(5, 0), false); assert.doesNotThrow(() => fm.pick(9, 9));
  assert.deepEqual(formMessage("t1", [{ picks: [0], other: "" }], true), { type: "v2_term_answer", id: "t1", choice: "form", answers: [{ picks: [0], other: "" }], page: true });
});

test("askView: Claude's question call and the person's answers as plain data (the answer text may itself contain quotes)", async () => {
  const { askView } = await lib("termData.js");
  const input = { questions: [{ question: 'I can\'t find a "library" of "prompts" here. What do you mean?', header: "Which library?", multiSelect: false, options: [{ label: "Different project", description: "d" }, { label: "Forms library", description: "f" }] }] };
  const done = askView({ input, result: { text: 'Your questions have been answered: "I can\'t find a "library" of "prompts" here. What do you mean?"="Different project". You can now continue with these answers in mind.' } });
  assert.equal(done[0].answer, "Different project"); assert.deepEqual(done[0].options, ["Different project", "Forms library"]); assert.equal(done[0].header, "Which library?");
  assert.equal(askView({ input, result: null })[0].answer, null, "still open");
  assert.equal(askView({ input, result: { text: "User declined to answer questions" } })[0].answer, "(declined)");
  const two = { questions: [{ question: "Which colour?", options: [{ label: "Red" }] }, { question: "Which size?", options: [{ label: "Large" }] }] };
  assert.deepEqual(askView({ input: two, result: { text: 'Your questions have been answered: "Which colour?"="Red", "Which size?"="Large". You can now continue' } }).map((q) => q.answer), ["Red", "Large"]);
  assert.equal(askView({ input: {}, result: null }), null); assert.equal(askView(null), null);
});

test("buildTimeline: a user row carries the file names of its images (the page shows them as thumbnails) next to the count", async () => {
  const { buildTimeline } = await lib("termData.js");
  const items = [{ type: "message", id: "m1", role: "user", at: 1, blocks: [{ type: "image", name: "t1-1700000000000-a1b2c3.png" }, { type: "image", mediaType: "image/png" }, { type: "text", text: "look" }] }];
  const [row] = buildTimeline(items);
  assert.equal(row.kind, "user"); assert.equal(row.text, "look"); assert.equal(row.images, 2, "the count still includes an image whose file is not ours");
  assert.deepEqual(row.imageNames, ["t1-1700000000000-a1b2c3.png"]);
  const [only] = buildTimeline([{ type: "message", id: "m2", role: "user", at: 2, blocks: [{ type: "image", name: "t1-1700000000000-a1b2c3.png" }] }]);
  assert.equal(only.kind, "user", "an image alone is still a row");
});

test("needsView for a prompt held by the hook: via and the request's tool and preview come through; a screen prompt has neither; answerMessage carries a denial's note only when there is one", async () => {
  const { needsView, answerMessage } = await lib("termData.js");
  const held = needsView({ kind: "permission", via: "hook", question: "Allow Bash: npm test?", tool: "Bash", preview: '{"command":"npm test"}', options: [{ n: 1, label: "Yes", choice: "allow_once" }, { n: 2, label: "No", choice: "deny" }, { n: 3, label: "Answer in the terminal instead", choice: null }] });
  assert.equal(held.via, "hook"); assert.deepEqual(held.held, { tool: "Bash", preview: '{"command":"npm test"}' }); assert.equal(held.denyN, 2); assert.equal(held.buttons[0].primary, true); assert.equal(held.title, "Allow Bash: npm test?");
  const screen = needsView({ kind: "permission", question: "Do you want to proceed?", options: [{ n: 1, label: "Yes", choice: "allow_once" }] });
  assert.equal(screen.via, null); assert.equal(screen.held, null);
  assert.deepEqual(answerMessage("t1", 2), { type: "v2_term_answer", id: "t1", choice: "option", n: 2 });
  assert.deepEqual(answerMessage("t1", 2, "use the dev db"), { type: "v2_term_answer", id: "t1", choice: "option", n: 2, note: "use the dev db" });
});

test("withoutStaleNeeds: a permission card older than the chat's latest activity is dropped (no card, the composer free); the pending call itself, older entries and Claude's own questions keep it", async () => {
  const { withoutStaleNeeds } = await lib("termData.js");
  const at = 1000, s = { id: "t1", status: "needs_you", needs: { kind: "permission", via: "hook", tool: "Bash", at } };
  const call = { type: "message", id: "a1", role: "assistant", at: at - 50, blocks: [{ type: "tool_use", id: "tu", name: "Bash", status: "running" }] };
  assert.ok(withoutStaleNeeds(s, [call]) === s, "only the pending call: kept");
  assert.ok(withoutStaleNeeds(s, [{ ...call, at: at + 10 }]) === s, "the pending call written just after the request: kept");
  assert.ok(withoutStaleNeeds(s, [{ type: "message", id: "a0", role: "assistant", at: at - 5000, blocks: [{ type: "text", text: "earlier" }] }]) === s, "an older entry: kept");
  const later = withoutStaleNeeds(s, [call, { type: "message", id: "a2", role: "assistant", at: at + 2000, blocks: [{ type: "text", text: "Done." }] }]);
  assert.equal(later.needs, null); assert.equal(later.status, "running", "Claude wrote on: no card, the composer is free");
  const ended = withoutStaleNeeds(s, [call, { type: "turn_end", id: "e1", at: at + 3000 }]); assert.equal(ended.status, "idle", "the turn ended");
  const prompt = withoutStaleNeeds(s, [{ type: "message", id: "u1", role: "user", at: at + 100, blocks: [{ type: "text", text: "go on" }] }]); assert.equal(prompt.needs, null, "a prompt went in");
  assert.ok(withoutStaleNeeds(s, [{ type: "message", id: "s1", role: "assistant", sidechain: true, at: at + 100, blocks: [{ type: "text", text: "sub" }] }]) === s, "a subagent's line does not count");
  const q = { ...s, needs: { kind: "question", at } }; assert.ok(withoutStaleNeeds(q, [{ type: "turn_end", id: "e", at: at + 1 }]) === q, "a question is the screen's to end");
  const idle = { id: "t1", status: "idle", needs: null }; assert.ok(withoutStaleNeeds(idle, []) === idle); assert.equal(withoutStaleNeeds(null, []), null);
});

test("movedOnAt (the server's rule, src/terminals/bridge/transcript-tail.ts): the newest main-thread entry after the request, not the pending call", () => {
  const { movedOnAt } = require("../src/terminals/bridge/transcript-tail.ts");
  const call = { type: "message", role: "assistant", at: 1010, blocks: [{ type: "tool_use", name: "Bash", status: "running" }] };
  assert.equal(movedOnAt([call], 1000, "Bash"), 0); assert.equal(movedOnAt([call], 1000, "Write"), 1010, "a call of another tool: Claude went on past the request");
  assert.equal(movedOnAt([call, { type: "turn_end", at: 1500 }], 1000, "Bash"), 1500); assert.equal(movedOnAt([{ type: "message", role: "user", at: 1200, blocks: [{ type: "text", text: "hi" }] }], 1000), 1200);
  assert.equal(movedOnAt([{ type: "message", role: "user", at: 1200, blocks: [{ type: "tool_result", text: "x" }] }], 1000), 0, "a lone tool result is not counted (a parallel call may finish meanwhile)");
  assert.equal(movedOnAt([{ type: "turn_end", at: 900 }], 1000), 0); assert.equal(movedOnAt([], 0), 0);
});

test("needsView: a stalled answer (typing it into the terminal did not get through) carries the server's reason, on any kind of card", async () => {
  const { needsView } = await lib("termData.js");
  assert.equal(needsView({ kind: "review", question: "q", stalled: "  the answers were not accepted  ", review: { answers: [], warning: "" }, options: [{ n: 1, label: "Submit answers", choice: "allow_once" }, { n: 2, label: "Cancel", choice: "deny" }] }).stalled, "the answers were not accepted");
  const none = needsView({ kind: "permission", stalled: "x".repeat(900), options: [] }); assert.equal(none.stalled.length, 300); assert.equal(none.onScreen, false, "nothing readable: the card still has the reason, and its Terminal button");
  assert.equal(needsView({ kind: "plan", question: "q", options: [{ n: 1, label: "Yes", choice: "allow_once" }] }).stalled, "", "no error unless the server said so");
});

test("buildTimeline: an empty thinking block (Claude Code keeps only its signature) is not drawn, so the tool groups around it join into one; real thinking is a row", async () => {
  const { buildTimeline } = await lib("termData.js");
  const tu = (id, name) => ({ type: "tool_use", id, name, label: id, input: {}, status: "done", result: { text: "" } });
  const items = [
    { type: "message", id: "a1", role: "assistant", at: 1, blocks: [tu("k1", "REPL"), tu("k2", "Poll")] },
    { type: "message", id: "a2", role: "assistant", at: 2, blocks: [{ type: "thinking", text: "" }] },
    { type: "message", id: "a3", role: "assistant", at: 3, blocks: [tu("k3", "Bash"), { type: "thinking", text: "Now check the CSS." }] },
  ];
  const tl = buildTimeline(items);
  assert.deepEqual(tl.map((e) => e.kind), ["tools", "thinking"]);
  assert.equal(tl[0].steps.length, 3, "one summary item for the whole run"); assert.equal(tl[1].text, "Now check the CSS.");
});

test("sameEntry compares the stream objects by identity: an untouched row is not rebuilt, a replaced tool call is", async () => {
  const { buildTimeline, sameEntry, upsertItems } = await lib("termData.js");
  const items = [{ type: "message", id: "a1", role: "assistant", at: 1, blocks: [{ type: "text", text: "hi" }] }, { type: "message", id: "a2", role: "assistant", at: 2, blocks: [{ type: "tool_use", id: "k", name: "Bash", status: "running", input: {} }] }];
  const a = buildTimeline(items), b = buildTimeline(items);
  assert.ok(sameEntry(a[0], b[0])); assert.ok(sameEntry(a[1], b[1]));
  const c = buildTimeline(upsertItems(items, [{ type: "message", id: "a2", role: "assistant", at: 2, blocks: [{ type: "tool_use", id: "k", name: "Bash", status: "done", input: {}, result: { text: "ok" } }] }]));
  assert.ok(sameEntry(a[0], c[0])); assert.ok(!sameEntry(a[1], c[1]));
  assert.ok(sameEntry({ kind: "turn", key: "t", ms: 5 }, { kind: "turn", key: "t", ms: 5 })); assert.ok(!sameEntry({ kind: "turn", key: "t", ms: 5 }, { kind: "turn", key: "t", ms: 6 }));
});

test("isQuietStep leaves a finished Poll out; planLabel shortens Claude Code's plan options", async () => {
  const { planLabel } = await lib("termData.js");
  const { isQuietStep } = await lib("activityRows.js");
  const s = (name, input = {}, status = "done") => ({ name, input, status });
  assert.equal(isQuietStep(s("Poll")), true);
  assert.equal(isQuietStep(s("Poll", {}, "running")), false, "a running Poll still shows");
  assert.equal(planLabel("Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session"), "Yes, and switch to Bypass permissions");
  assert.equal(planLabel("Yes, and bypass permissions"), "Yes, and switch to Bypass permissions");
  assert.equal(planLabel("Yes, manually approve edits"), "Yes, manually approve edits");
  assert.equal(planLabel("Tell Claude what to change"), "Tell Claude what to change");
  assert.equal(planLabel("Yes, and switch to default (ask each time) for this session"), "Yes, and switch to default");
  assert.equal(planLabel("No"), "No");
});

test("needsView for a plan: a fixed title (the tool's name for Copilot and Codex), the plan and its heading, Claude's three lines as buttons with the line as tooltip, only 'manually approve edits' primary", async () => {
  const { needsView, isPlanFeedback } = await lib("termData.js");
  const needs = { kind: "plan", question: "Would you like to proceed?", message: "Claude needs your permission", plan: "# Add hello\nbody", planTitle: "Add hello", options: [
    { n: 1, label: "Yes, and bypass permissions", choice: "allow_once" }, { n: 2, label: "Yes, manually approve edits", choice: "allow_once" }, { n: 3, label: "Tell Claude what to change", choice: null }] };
  const v = needsView(needs);
  assert.equal(v.title, "Claude has a plan ready"); assert.equal(v.plan, "# Add hello\nbody"); assert.equal(v.planTitle, "Add hello"); assert.equal(v.onScreen, true);
  assert.deepEqual(v.buttons.map((b) => [b.n, b.label, b.title]), [[1, "Yes, and switch to Bypass permissions", "Yes, and bypass permissions"], [2, "Yes, manually approve edits", "Yes, manually approve edits"], [3, "Tell Claude what to change", "Tell Claude what to change"]]);
  assert.deepEqual(v.buttons.map((b) => b.primary), [false, true, false]);
  const labels = v.buttons.map((b) => b.label).join("|"); assert.ok(!/Allow once|Allow for this task|Deny/.test(labels), labels);
  assert.deepEqual(v.buttons.map((b) => b.feedback), [false, false, true]); assert.equal(isPlanFeedback("Yes, manually approve edits"), false);
  assert.equal(needsView(needs, "Codex").title, "Codex has a plan ready"); assert.equal(needsView(needs, "Copilot").title, "Copilot has a plan ready");
  assert.equal(needsView({ ...needs, kind: "permission" }).title, "Would you like to proceed?", "permission cards are as they were");
});

test("userEvent: Claude Code's own user lines (interrupt, slash command, its output, the caveat) are events, not the person's bubbles", async () => {
  const { userEvent, buildTimeline } = await lib("termData.js");
  assert.deepEqual(userEvent("[Request interrupted by user]"), { tone: "stop", label: "You interrupted Claude", sub: "interrupted", rest: "" });
  assert.equal(userEvent("[Request interrupted by user for tool use]").label, "You interrupted a tool call");
  assert.equal(userEvent("[Request interrupted by user]\n\nand do X instead").rest, "and do X instead");
  assert.deepEqual(userEvent("<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args>keep the plan</command-args>"), { tone: "cmd", label: "/compact", sub: "keep the plan", rest: "" });
  assert.deepEqual(userEvent("<local-command-stdout>Compacted</local-command-stdout>"), { tone: "cmd", label: "Compacted", sub: "", rest: "" });
  assert.equal(userEvent("Caveat: The messages below were generated by the user while running local commands. DO NOT respond").hide, true);
  assert.equal(userEvent("<local-command-stdout></local-command-stdout>").hide, true);
  assert.equal(userEvent("fix the [Request interrupted by user] text"), null, "only at the start");
  const msg = (id, at, text) => ({ type: "message", id, role: "user", at, blocks: [{ type: "text", text }] });
  const tl = buildTimeline([msg("u1", 5, "[Request interrupted by user]"), msg("u2", 6, "hello")]);
  assert.deepEqual(tl.map((e) => e.kind), ["event", "user"]);
  assert.equal(tl[0].label, "You interrupted Claude"); assert.equal(tl[0].tone, "stop"); assert.equal(tl[0].at, 5);
  const cmd = buildTimeline([msg("c1", 1, "Caveat: The messages below were generated by the user while running local commands. DO NOT respond"), msg("c2", 2, "<command-name>/compact</command-name><command-args>keep the plan</command-args>"), msg("c3", 3, "<local-command-stdout>Done</local-command-stdout>")]);
  assert.deepEqual(cmd.map((e) => [e.kind, e.label]), [["event", "/compact"], ["event", "Done"]], "the caveat is not drawn");
  assert.equal(cmd[0].sub, "keep the plan");
});

test("buildTimeline: a tool's pictures (result.images) are a shots row right under its tool group; the calls after it start a new group", async () => {
  const { buildTimeline, sameEntry } = await lib("termData.js");
  const shot = { type: "tool_use", id: "s1", name: "mcp__byx-browser__screenshot", status: "done", result: { text: "[image]", isError: false, images: [{ name: "t1-123-abcdef.png", mediaType: "image/png" }, { name: 5 }], imagesLeft: 2 } };
  const items = [{ type: "message", id: "a1", role: "assistant", at: 1, blocks: [{ type: "tool_use", id: "r0", name: "Bash", status: "done", result: { text: "ok" } }, shot, { type: "tool_use", id: "r2", name: "Read", status: "running", result: null }] }];
  const rows = buildTimeline(items);
  assert.deepEqual(rows.map((r) => r.kind + ":" + r.key), ["tools:tools:r0", "shots:shots:s1", "tools:tools:r2"]);
  assert.deepEqual(rows[1].names, ["t1-123-abcdef.png"], "only a name that is a string"); assert.equal(rows[1].left, 2); assert.equal(rows[1].tool, "mcp__byx-browser__screenshot");
  assert.ok(sameEntry(rows[1], buildTimeline(items)[1]), "the same stream object: the row is kept");
  assert.equal(buildTimeline([{ ...items[0], blocks: [{ ...shot, result: { text: "[image]" } }] }]).length, 1, "no pictures: no shots row");
});

test("needsView: the folder-trust startup question carries its folder, whether it is the home folder, and is the only startup question that is answerable", async () => {
  const { needsView, trustMessage } = await lib("termData.js");
  const trust = needsView({ kind: "startup", prompt: "trust", question: "Claude Code is asking whether you trust this folder", message: "m", screen: ["x"], cwd: "/home/you/app", home: false, options: [] });
  assert.equal(trust.kind, "startup"); assert.equal(trust.answerable, true); assert.equal(trust.cwd, "/home/you/app"); assert.equal(trust.home, false); assert.equal(trust.onScreen, false, "no numbered buttons");
  assert.equal(needsView({ kind: "startup", prompt: "trust", cwd: "/home/you", home: true, options: [] }).home, true);
  assert.equal(needsView({ kind: "startup", prompt: "trust", cwd: "/x", home: "yes", options: [] }).home, false, "only a real true counts");
  assert.equal(needsView({ kind: "startup", prompt: "trust", cwd: "x".repeat(900), options: [] }).cwd.length, 400, "the path is cut to 400 characters");
  for (const prompt of ["menu", "setup", "login", "renderer", "waiting", ""]) assert.equal(needsView({ kind: "startup", prompt, cwd: "/x", home: true, options: [] }).answerable, false, prompt);
  assert.deepEqual(trustMessage("t1", "yes"), { type: "v2_term_answer", id: "t1", choice: "trust", answer: "yes" });
  assert.equal(trustMessage("t1", "no").answer, "no"); assert.equal(trustMessage("t1", "anything").answer, "no", "anything but yes is no, never a trust");
});

test("the first message of a new chat: parked, shown as the person's own pending bubble until the transcript has a message of theirs", async () => {
  const { createPendingFirst, withPendingFirst, buildTimeline } = await lib("termData.js");
  let t = 1000; const box = createPendingFirst({ now: () => t, maxIds: 2, ttlMs: 5000 });
  assert.equal(box.park("t1", { text: "   " }), false, "nothing to show for an empty message");
  assert.equal(box.park("t1", { text: " hi ", images: 1, files: 2 }), true); assert.deepEqual({ ...box.get("t1"), at: 0 }, { text: "hi", images: 1, files: 2, at: 0 });
  const p = box.get("t1"), timeline = buildTimeline([]);
  // the empty transcript: the bubble, never the empty state; a running or idle or starting chat shows it
  for (const status of ["starting", "idle", "running", ""]) {
    const r = withPendingFirst(timeline, p, { status }); assert.equal(r.settled, false); assert.equal(r.entries.length, 1, status);
    assert.deepEqual({ kind: r.entries[0].kind, text: r.entries[0].text, pending: r.entries[0].pending, images: r.entries[0].images, fileCount: r.entries[0].fileCount }, { kind: "user", text: "hi", pending: true, images: 1, fileCount: 2 });
  }
  // the folder-trust question: not on its way until the person has clicked an answer; a stopped chat shows nothing
  assert.equal(withPendingFirst(timeline, p, { status: "needs_you", answered: false }).entries.length, 0, "the card is still waiting for the person");
  assert.equal(withPendingFirst(timeline, p, { status: "needs_you", answered: true }).entries.length, 1, "after the click: shown at once");
  assert.equal(withPendingFirst(timeline, p, { status: "stopped", answered: true }).entries.length, 0);
  // the transcript has a message of the person's: the real one replaces it, and the parked one can go
  const real = buildTimeline([{ id: "m1", type: "message", role: "user", at: 1, blocks: [{ type: "text", text: "hi" }] }]);
  const done = withPendingFirst(real, p, { status: "running" }); assert.equal(done.settled, true); assert.equal(done.entries, real);
  assert.deepEqual(withPendingFirst(timeline, null, { status: "idle" }), { entries: timeline, settled: false });
  // bounds: oldest out, a stale one forgotten, gone terminals pruned
  box.park("t2", { text: "a" }); box.park("t3", { text: "b" }); assert.equal(box.get("t1"), null, "at most two kept");
  t += 6000; assert.equal(box.get("t2"), null, "kept at most ttlMs");
  box.park("t4", { text: "c" }); box.prune(["t9"]); assert.equal(box.get("t4"), null); box.park("t5", { text: "d" }); box.clear("t5"); assert.equal(box.get("t5"), null);
});

test("a finished script whose calls are listed is hidden across cards, and sameEntry notices", async () => {
  const { buildTimeline, sameEntry } = await lib("termData.js");
  const use = (id, name, extra = {}) => ({ type: "tool_use", id, name, input: {}, status: "done", ...extra });
  const msg = (id, ...blocks) => ({ type: "message", id, role: "assistant", blocks });
  const script = msg("m1", use("s1", "REPL", { script: { state: "ended" } })), text = msg("m2", { type: "text", text: "hi" });
  const before = buildTimeline([script, text]);
  const after = buildTimeline([script, text, msg("m3", use("repl_1", "Read", { inner: true, scriptId: "s1" }))]);
  assert.deepEqual(before.map((e) => e.kind), ["tools", "text"]);
  assert.deepEqual(after.map((e) => e.kind), ["text", "tools"], "the script's card has nothing left to show");
  const same = buildTimeline([msg("m1", use("s1", "REPL", { script: { state: "ended" } }), use("r", "Read"))]);
  assert.equal(sameEntry(same[0], { ...same[0], hide: ["s1"] }), false);
});

test("runningStep: the newest running call of this turn; one an earlier turn left without a result is not running", async () => {
  const { runningStep } = await lib("termData.js");
  const msg = (role, ...blocks) => ({ type: "message", id: role + blocks[0].type, role, blocks }), call = { type: "tool_use", id: "1", name: "Bash", input: {}, status: "running" };
  assert.equal(runningStep([msg("user", { type: "text", text: "go" }), msg("assistant", call)]), call);
  assert.equal(runningStep([msg("assistant", call), msg("user", { type: "text", text: "go on" })]), null);
  assert.equal(runningStep([msg("assistant", call), { type: "turn_end", id: "e" }]), null);
});

test("runningStep: a script that still runs wins over the Poll that waits for it", async () => {
  const { runningStep } = await lib("termData.js");
  const msg = (id, block) => ({ type: "message", id, role: "assistant", blocks: [block] });
  const script = { type: "tool_use", id: "1", name: "REPL", input: {}, status: "done", script: { state: "running" } }, poll = { type: "tool_use", id: "2", name: "Poll", input: {}, status: "running" };
  assert.equal(runningStep([msg("a", script), msg("b", poll)]), script);
  assert.equal(runningStep([msg("b", poll)]), poll, "alone it still counts");
  assert.equal(runningStep([msg("a", script), { type: "turn_end", id: "e" }, msg("b", poll)]), poll, "never past the turn's start");
});
