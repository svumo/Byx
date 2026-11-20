// Pure logic of the v2 terminal chat (web/src/lib/termData.js, pushView.js): the terminal list, the normalised stream built from the
// captured real transcript (test/fixtures/v2-term), the permission dialog, the account-swap sheet and the notification control.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const T = require("../v2/transcript.js");
const { suggestSwap: serverSuggest, withSuggest: serverWith } = require("../usage.js");

const realItems = () => { const n = T.createNormalizer(); n.push(fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "transcript-real.jsonl"), "utf8")); return n.items(); };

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

test("viewAccount: a terminal chat shows the terminal's own account and never a pi chat's remembered one; a new terminal chat never shows another account", async () => {
  const { viewAccount } = await lib("termData.js");
  const terms = [{ id: "t5", account: "work" }, { id: "t6", account: "" }];
  assert.equal(viewAccount({ routeId: "t5", terms, own: { acc: "personal", known: true }, fallback: "spare" }), "work");
  assert.equal(viewAccount({ routeId: "t5", terms: [], own: null, fallback: "spare" }), "spare", "not in the list yet: the account new chats start on");
  assert.equal(viewAccount({ routeId: "t6", terms, own: { acc: "personal", known: true }, fallback: "spare" }), "spare", "a pi record is never read for a terminal id");
  assert.equal(viewAccount({ routeId: "7", terms, own: { acc: "personal", known: true }, fallback: "spare" }), "personal"); assert.equal(viewAccount({ routeId: "7", terms, own: { acc: "x", known: false }, fallback: "spare" }), "spare");
});

test("isTermId only accepts terminal ids, never a pi chat id", async () => {
  const { isTermId } = await lib("termData.js");
  assert.ok(isTermId("t7")); assert.ok(isTermId("t12345678"));
  for (const bad of ["7", "", null, undefined, "t", "t1x", "tt1", "T1", "/t1", "t123456789"]) assert.equal(isTermId(bad), false, String(bad));
});

test("reduceTerms: list replaces, state patches by id, status and snapshot carry a whole summary, created adds", async () => {
  const { reduceTerms, termRows, needsYouCount } = await lib("termData.js");
  let l = reduceTerms([], { type: "v2_term_list", terminals: [{ id: "t1", status: "idle", name: "a", cwd: "C:\\x", account: "spare", createdAt: 5 }, { id: "t2", status: "running", name: "b" }] });
  assert.equal(l.length, 2);
  l = reduceTerms(l, { type: "v2_term_state", id: "t1", status: "needs_you", needs: { kind: "permission" }, failure: null, name: "a2", project: "pi-web" });
  assert.equal(l[0].status, "needs_you"); assert.equal(l[0].name, "a2"); assert.equal(l[0].project, "pi-web"); assert.equal(l[0].cwd, "C:\\x", "fields the state message does not carry are kept");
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
  assert.equal(statusOf({ running: true }), "running", "pi chats are unchanged");
});

test("upsertItems replaces by id in place and appends new ids", async () => {
  const { upsertItems } = await lib("termData.js");
  const a = [{ id: "1", v: 1 }, { id: "2", v: 1 }];
  const b = upsertItems(a, [{ id: "1", v: 2 }, { id: "3", v: 1 }]);
  assert.deepEqual(b, [{ id: "1", v: 2 }, { id: "2", v: 1 }, { id: "3", v: 1 }]);
  assert.deepEqual(a, [{ id: "1", v: 1 }, { id: "2", v: 1 }], "input is not mutated");
});

test("buildTimeline on the captured real transcript: user bubble, text, a folded tool call with its allowed-once result, turn ends", async () => {
  const { buildTimeline, toolsSummary, decisionLabel, runningSince } = await lib("termData.js");
  const items = realItems(), tl = buildTimeline(items);
  assert.deepEqual(tl.map((e) => e.kind), ["user", "text", "turn", "user", "tools", "text", "turn"]);
  assert.equal(tl[0].text, "Reply with exactly: hi");
  const tools = tl[4]; assert.equal(tools.steps.length, 1);
  assert.equal(tools.steps[0].name, "Write"); assert.equal(decisionLabel(tools.steps[0].result.decision), "allowed once");
  assert.deepEqual(toolsSummary(tools.steps), { names: "Write", n: 1, running: 0, failed: 0 });
  assert.equal(new Set(tl.map((e) => e.key)).size, tl.length, "keys are unique so rows can be updated one by one");
  assert.equal(runningSince(items), null, "the last turn ended");
  assert.ok(runningSince(items.slice(0, 4)) > 0, "a user message after the last turn_end means a turn is running");
});

test("buildTimeline: consecutive tool calls fold into one group that keeps its key as it grows; sidechain is hidden and counted; swap and compact rows", async () => {
  const { buildTimeline, toolsSummary, swapTrail } = await lib("termData.js");
  const tu = (id, status = "done") => ({ type: "tool_use", id, name: id === "k2" ? "Grep" : "Read", label: id, input: {}, status, result: status === "running" ? null : { text: "", isError: status === "error" } });
  const items = [{ type: "message", id: "a1", role: "assistant", at: 1, blocks: [tu("k1"), tu("k2", "running")] }];
  let tl = buildTimeline(items); assert.equal(tl.length, 1); const key = tl[0].key;
  assert.deepEqual(toolsSummary(tl[0].steps), { names: "Read, Grep", n: 2, running: 1, failed: 0 });
  items.push({ type: "message", id: "a2", role: "assistant", at: 2, blocks: [tu("k3", "error")] });
  items.push({ type: "message", id: "s1", role: "assistant", at: 3, sidechain: true, blocks: [{ type: "text", text: "subagent" }] });
  items.push({ type: "swap", id: "swap-5", at: 5, from: "spare", to: "work" }, { type: "compact", id: "c1", at: 6, text: "sum" });
  tl = buildTimeline(items);
  assert.deepEqual(tl.map((e) => e.kind), ["tools", "swap", "compact"]);
  assert.equal(tl[0].key, key); assert.equal(tl[0].steps.length, 3); assert.equal(tl[0].side, 1);
  assert.equal(buildTimeline(items, { sidechain: true }).some((e) => e.kind === "text"), true);
  assert.deepEqual(swapTrail(items).map((t) => t.name), ["spare", "work"]);
  assert.equal(swapTrail(items)[1].note, "now"); assert.deepEqual(swapTrail([]), []);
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

test("failureView: titles, and moving to another account is offered for a usage limit", async () => {
  const { failureView } = await lib("termData.js");
  assert.equal(failureView(null), null);
  const f = failureView({ kind: "rate_limit", message: "limit" }); assert.equal(f.title, "Usage limit reached"); assert.equal(f.canMove, true);
  assert.equal(failureView({ kind: "weird", message: "x" }).title, "The last turn failed");
});

test("the page reads the server's suggestion for an account (usage_all rows carry `suggest`) and never recomputes it", async () => {
  const { suggestionFor } = await lib("termData.js");
  const rows = serverWith([{ id: "spare", kind: "claude", pct5h: 94 }, { id: "work", kind: "claude", pct5h: 31 }, { id: "personal", kind: "claude", pct5h: 78 }, { id: "glm", kind: "glm", pct5h: 5 }, { id: "bad", kind: "claude", pct5h: 10, error: "x" }]);
  for (const cur of ["spare", "work", "personal", "glm", "nobody"]) { const a = suggestionFor(rows, cur), b = serverSuggest(rows, { current: cur }); assert.equal(a && a.to, b && b.to, cur); }
  assert.equal(suggestionFor(rows, "spare").to, "work"); assert.equal(suggestionFor(undefined, "spare"), null); assert.equal(suggestionFor([{ id: "spare", pct5h: 99 }], "spare"), null, "no suggest from the server, none on the page");
  const mod = fs.readFileSync(path.join(__dirname, "..", "web", "src", "lib", "termData.js"), "utf8"); assert.ok(!/export function suggestSwap/.test(mod), "the page has no copy of the rule");
});

test("swap sheet rows: current and logged-out accounts are disabled, the most free one is tagged and preselected", async () => {
  const { swapRows, canSwapNow, swapBlockedReason, swapOutcome } = await lib("termData.js");
  const accounts = [{ name: "spare", loggedIn: true }, { name: "work", loggedIn: true }, { name: "personal", loggedIn: false }];
  const usage = { spare: { pct: 94, resetAt: 0 }, work: { pct: 31, resetAt: 0 }, personal: { pct: 5, resetAt: 0 } };
  const { rows, pick } = swapRows({ accounts, usage, current: "spare", suggestion: null });
  assert.deepEqual(rows.map((r) => [r.id, r.disabled, r.tag]), [["spare", true, "Current"], ["work", false, "Most free"], ["personal", true, ""]]);
  assert.equal(pick, "work"); assert.match(rows[2].sub, /Not logged in/);
  assert.equal(swapRows({ accounts, usage, current: "spare", suggestion: { to: "personal" } }).pick, "work", "a suggestion for an account that cannot be used is ignored");
  for (const s of ["idle", "failed", "stopped"]) assert.ok(canSwapNow(s), s);
  for (const s of ["running", "starting", "needs_you"]) { assert.equal(canSwapNow(s), false, s); assert.ok(swapBlockedReason(s)); }
  assert.deepEqual(swapOutcome({ ok: false, error: "busy", code: "busy" }, "t1"), { ok: false, error: "busy", code: "busy" });
  const ok = swapOutcome({ ok: true, id: "t1", from: "a", to: "b", resumed: true }, "t1"); assert.equal(ok.stayed, true); assert.equal(ok.handoff, false);
  const hand = swapOutcome({ ok: true, id: "t9", previousId: "t1", from: "a", to: "b", handoff: true }, "t1"); assert.equal(hand.stayed, false); assert.match(hand.note, /hand-off/);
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
test("guard prompt: a terminal the guard has compacted (phase choose) becomes a banner and a swap sheet in guard mode; picking and staying map to the v2 swap route's replies (same terminal id)", async () => {
  const { guardView, guardRows, swapOutcome } = await lib("termData.js");
  const { createGuard } = require("../terminal-guard");
  const { createMover } = require("../terminal-move");
  const os = require("os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-ui-")), ct = path.join(dir, "ct"); fs.mkdirSync(path.join(ct, "sessions"), { recursive: true }); fs.mkdirSync(path.join(ct, "usage"), { recursive: true });
  const sid = "00000000-0000-4000-8000-000000000001", transcript = path.join(dir, "t1.jsonl"); fs.writeFileSync(transcript, '{"type":"user"}\n');
  const rows = new Map(); let n = 1;
  const t1 = { id: "t1", name: "chat", cwd: dir, account: "spare", sid, model: "sonnet", permissionMode: "auto", allowedTools: [], source: "ui", p: {}, sessionStarted: true, transcript, status: "idle", launchedAt: Date.now() - 60000, guard: null }; rows.set("t1", t1);
  const info = (t) => ({ id: t.id, live: !!t.p, source: t.source, login: null, needsLogin: false, guard: t.guard || null, account: t.account });
  const T = { list: () => [...rows.values()].map(info), get: (id) => rows.get(id) || null, info,
    setGuard: (id, g) => { rows.get(id).guard = g || null; return true; },
    async typeLine(id) { setTimeout(() => fs.appendFileSync(rows.get(id).transcript, '{"type":"system","subtype":"compact_boundary"}\n'), 20); },
    interrupt() { return true; }, write() {}, accounts: async () => [{ name: "spare", loggedIn: true }, { name: "work", loggedIn: true }, { name: "personal", loggedIn: false }],
    copyTranscript: () => ({ ok: true, sid }), create: (c) => { const id = "t" + ++n; const t = { ...t1, id, account: c.account, guard: null }; rows.set(id, t); return t; },
    kill: (id) => { rows.get(id).p = null; }, setAccount: (id, a) => { rows.get(id).account = a; return true; }, resume: (id) => { rows.get(id).p = {}; return rows.get(id); }, waitReady: async () => {}, submit: async () => {} };
  let M = null;
  const G = createGuard({ terminals: T, dir: ct, limitPct: 93, compactMs: 400, sleep: () => new Promise((r) => setTimeout(r, 5)), move: (...a) => M.move(...a), autoMove: false });
  M = createMover({ terms: T, usage: (f) => G.usage(f), limitPct: 93 });
  const future = new Date(Date.now() + 3 * 3600 * 1000).toISOString();
  const rec = (profile, sess, percent) => fs.writeFileSync(path.join(ct, "sessions", sess + ".json"), JSON.stringify({ id: sess, profile, usage: { kind: "five_hour", resetsAt: future, percent }, seenAt: Date.now() }));
  rec("default", sid, 94); rec("work", "00000000-0000-4000-8000-0000000000aa", 31);
  G.tick();
  assert.equal(guardView(info(t1)).phase, "compacting", "while it saves the chat the page only says so");
  for (let i = 0; i < 100 && !(t1.guard && t1.guard.phase === "choose"); i++) await new Promise((r) => setTimeout(r, 10));
  const gv = guardView(info(t1));
  assert.equal(gv.phase, "choose"); assert.match(gv.title, /spare is at 94% of its 5-hour limit/); assert.match(gv.text, /compacted/); assert.ok(gv.key.startsWith("t1:"), "one key per terminal and usage window: the sheet opens once for it");
  assert.equal(guardView({ ...info(t1), guard: { ...t1.guard, phase: "declined" } }), null, "declined: nothing to show");
  const usage = await G.usage(true), accounts = ["spare", "work", "personal"];
  const { rows: list, pick } = guardRows({ accounts, usage, current: "spare" });
  assert.deepEqual(list.map((r) => [r.id, r.disabled, r.tag]), [["spare", true, "Current"], ["work", false, "Most free"], ["personal", true, ""]]);
  assert.equal(pick, "work"); assert.match(list[2].sub, /Not logged in/);
  const full = guardRows({ accounts, usage: usage.map((u) => (u.name === "work" ? { ...u, percent: 95, ok: false } : u)), current: "spare" });
  assert.deepEqual([full.rows[1].disabled, full.rows[1].tag, full.pick], [true, "Too full", ""], "an account at the stop point too cannot be picked, so nothing is preselected");
  // what the page does with the two answers
  const moved = await G.choose("t1", "work");
  const out = swapOutcome(moved, "t1");
  assert.equal(out.ok, true); assert.equal(out.stayed, true, "the move keeps the terminal id: the page stays where it is"); assert.equal(out.id, "t1"); assert.equal(out.to, "work"); assert.match(out.note, /Resumed on work/); assert.equal(rows.size, 1, "no second terminal");
  assert.equal(guardView({ ...info(t1), live: true }), null, "a live terminal that moved needs no banner");
  const ho = guardView({ ...info(t1), live: true, guard: { ...t1.guard, handoff: true } }); assert.equal(ho.phase, "moved"); assert.match(ho.text, /new terminal on work was started with a short hand-off note; this one stayed as it was/, "after a hand-off the old terminal is still live on the old account: every device is told");
  const gm = guardView({ ...info(t1), live: false }); assert.equal(gm.phase, "moved"); assert.equal(gm.title, "spare hit its 5-hour limit (94%)."); assert.match(gm.text, /moved to work\. This terminal is stopped: resume it/);
  assert.match(guardView({ ...info(t1), live: true, guard: { ...t1.guard, error: "the carry-on message was not sent" } }).error, /carry-on/, "a live moved terminal speaks up only when something went wrong");
  assert.equal(guardView({ id: "t1", live: true, account: "work", guard: { phase: "arrived", percent: 94 } }), null, "the retired arrived phase shows nothing");
  const stay = swapOutcome({ ok: true, declined: true }, "t1"); assert.deepEqual([stay.ok, stay.declined, stay.stayed, stay.id], [true, true, true, "t1"]);
  assert.deepEqual([swapOutcome({ ok: false, error: "work is at 95% of its limit too" }, "t1").ok, swapOutcome(null, "t1").error], [false, "the move failed"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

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
  assert.equal(pl.kind, "plan"); assert.equal(pl.plan, "# P"); assert.deepEqual(pl.buttons.map((b) => [b.n, b.label, b.danger]), [[1, "Allow for this task", false], [2, "Deny", true]]);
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
