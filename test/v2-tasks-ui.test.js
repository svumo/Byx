// Pure logic of the v2 Tasks screens (web/src/lib/tasksData.js, parseRoute): grouping, filters, router card phases, answer bodies,
// the project-settings patch and the feed reducers. DOM-free ES modules loaded with a dynamic import() from this CommonJS test.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const T = (o) => ({ id: "tk_" + Math.random().toString(36).slice(2, 8), title: "t", text: "t", projectId: null, workflowId: null, account: null, machine: null, pinned: { project: false, workflow: false, account: false, machine: false }, mode: "agent", state: "running", reason: null, question: null, router: null, links: {}, attempt: 1, result: null, createdAt: 1, updatedAt: 1, ...o });

test("routes: tasks, needs, newtask and project (names with spaces decode) parse; old ones are unchanged", async () => {
  const { parseRoute } = await lib("group.js");
  assert.deepEqual(parseRoute("#/tasks"), { dest: "tasks", id: null, draft: false, project: "" });
  assert.equal(parseRoute("#/tasks/tk_abc123").id, "tk_abc123");
  assert.equal(parseRoute("#/needs").dest, "needs");
  assert.equal(parseRoute("#/newtask").dest, "newtask");
  const p = parseRoute("#/project/" + encodeURIComponent("my app")); assert.equal(p.dest, "project"); assert.equal(p.id, "my app");
  assert.equal(parseRoute("#/project").id, null);
  assert.equal(parseRoute("#/sessions/12").id, "12"); assert.equal(parseRoute("#/fleet").id, null); assert.equal(parseRoute("#/nonsense").dest, "sessions");
});

test("kindOf and stateLabel follow the status language", async () => {
  const { kindOf, stateLabel } = await lib("tasksData.js");
  assert.equal(kindOf(T({ state: "running" })), "running"); assert.equal(kindOf(T({ state: "queued" })), "running");
  assert.equal(kindOf(T({ state: "needs_you" })), "needs"); assert.equal(kindOf(T({ state: "failed" })), "failed");
  assert.equal(kindOf(T({ state: "review" })), "review"); assert.equal(kindOf(T({ state: "done" })), "done"); assert.equal(kindOf(T({ state: "stopped" })), "stopped");
  assert.equal(stateLabel(T({ state: "queued", reason: "routing" })), "Routing"); assert.equal(stateLabel(T({ state: "queued" })), "Starting");
  assert.equal(stateLabel(T({ state: "stopped", reason: "paused" })), "Paused"); assert.equal(stateLabel(T({ state: "needs_you" })), "Needs you");
});

test("groupTasks: failed joins Needs you, queued joins Running, empty groups vanish, newest first, filters apply", async () => {
  const { groupTasks, tabCounts, applyScope } = await lib("tasksData.js");
  const tasks = [T({ id: "a", state: "running", updatedAt: 5 }), T({ id: "b", state: "needs_you", updatedAt: 1 }), T({ id: "c", state: "failed", updatedAt: 9 }), T({ id: "d", state: "queued", updatedAt: 8 }), T({ id: "e", state: "done", updatedAt: 3 }), T({ id: "f", state: "review", updatedAt: 2 }), T({ id: "g", state: "stopped", updatedAt: 4 })];
  const g = groupTasks(tasks);
  assert.deepEqual(g.map((x) => x.key), ["needs", "running", "review", "stopped", "done"]);
  assert.deepEqual(g[0].rows.map((t) => t.id), ["c", "b"]); assert.deepEqual(g[1].rows.map((t) => t.id), ["d", "a"]);
  assert.deepEqual(groupTasks(tasks, "running").map((x) => x.key), ["running"]);
  assert.deepEqual(groupTasks([T({ state: "done" })], "needs"), []);
  assert.deepEqual(tabCounts(tasks), { all: 7, needs: 2, running: 2, review: 1, done: 2 });
  const many = Array.from({ length: 50 }, (_, i) => T({ state: "done", updatedAt: i }));
  const d = groupTasks(many, "done", 30)[0]; assert.equal(d.count, 50); assert.equal(d.rows.length, 30, "long done lists are capped but the count stays true");
  const scoped = applyScope([T({ id: "p", projectId: "pi-web", machine: "m1" }), T({ id: "q", projectId: null, machine: "m2" })], { project: "!", server: "" });
  assert.deepEqual(scoped.map((t) => t.id), ["q"]); assert.equal(applyScope([T({ projectId: "x", machine: "m1" })], { project: "x", server: "m2" }).length, 0);
});

test("rowNote explains why a task is where it is", async () => {
  const { rowNote } = await lib("tasksData.js");
  const q = { kind: "router", text: "x", options: [{ project: "pi-web", confidence: 0.61 }, { project: "cc", confidence: 0.24 }, { project: "z", confidence: 0.1 }, { project: null, label: "Just chat", choice: "chat" }] };
  assert.equal(rowNote(T({ state: "needs_you", question: q })), "pi-web 61%, cc 24%");
  assert.match(rowNote(T({ state: "needs_you", question: { kind: "router", text: "x", options: [], error: "boom" } })), /Routing failed/);
  assert.equal(rowNote(T({ state: "needs_you", question: { kind: "permission" } })), "waiting for permission");
  assert.equal(rowNote(T({ state: "failed", reason: "CI failed twice" })), "CI failed twice");
  assert.equal(rowNote(T({ state: "queued", reason: "routing" })), "working out the project");
  assert.match(rowNote(T({ state: "review", result: { diff: { files: 6, insertions: 212, deletions: 40, untracked: 0 }, summary: null } })), /\+212/);
  assert.equal(rowNote(T({ state: "done", result: { diff: { files: 1, insertions: 3, deletions: 1, untracked: 0 } } })), "+3 −1 in 1 file");
});

test("intakePhase and intakeLine: started by itself, asking, chosen, failed - never a countdown the server cannot honour", async () => {
  const { intakePhase, intakeLine } = await lib("tasksData.js");
  assert.equal(intakePhase(null), "none");
  assert.equal(intakePhase(T({ state: "queued", reason: "routing" })), "routing");
  const routed = { project: "pi-web", workflow: null, confidence: 0.94, reasons: ["Mentions Fleet"], alternatives: [], at: 1 };
  assert.equal(intakePhase(T({ state: "running", projectId: "pi-web", router: routed })), "started");
  assert.equal(intakePhase(T({ state: "needs_you", router: { ...routed, confidence: 0.61 }, question: { kind: "router", options: [] } })), "ask");
  assert.equal(intakePhase(T({ state: "running", projectId: "other", router: routed })), "chosen", "router said one project, the person picked another");
  assert.equal(intakePhase(T({ state: "running", projectId: "pi-web", pinned: { project: true } })), "chosen");
  assert.equal(intakePhase(T({ state: "failed" })), "failed"); assert.equal(intakePhase(T({ state: "stopped" })), "stopped");
  assert.match(intakeLine(T({ state: "running", projectId: "pi-web", router: routed }), 0.85), /94% is at or above this project's 85% threshold/);
  assert.match(intakeLine(T({ state: "needs_you", router: { ...routed, confidence: 0.61 }, question: { kind: "router", options: [] } }), 0.85), /Only 61% sure, under pi-web's 85% threshold, so nothing started/);
  assert.match(intakeLine(T({ state: "needs_you", router: { project: null, confidence: 0, reasons: [], alternatives: [], error: "no claude" }, question: { kind: "router", options: [], error: "no claude" } }), null), /could not decide \(no claude\), so nothing started/);
  assert.doesNotMatch(intakeLine(T({ state: "running", projectId: "pi-web", router: routed }), 0.85), /in \d+ seconds/);
});

test("actionsFor matches the server state machine", async () => {
  const { actionsFor, linksFor } = await lib("tasksData.js");
  const ids = (t) => actionsFor(t).map((a) => a.id);
  assert.deepEqual(ids(T({ state: "running", links: { terminalId: "t1" } })), ["pause", "stop"]);
  assert.deepEqual(ids(T({ state: "running", links: { chatId: "tk_x", runId: "r1" } })), ["stop"], "workflow tasks cannot be paused (the server answers 501)");
  assert.deepEqual(ids(T({ state: "stopped", links: { terminalId: "t1" } })), ["resume", "retry"]);
  assert.deepEqual(ids(T({ state: "stopped", links: { runId: "r1" } })), ["retry"], "a workflow task cannot be resumed");
  assert.deepEqual(ids(T({ state: "failed" })), ["retry", "stop"]); assert.deepEqual(ids(T({ state: "done" })), []);
  const l = linksFor(T({ links: { chatId: "tk_x", runId: "r1", terminalId: null } })); assert.equal(l.chat, null, "workflow chat id is the task id, there is no pi chat to open"); assert.equal(l.runId, "r1");
  assert.equal(linksFor(T({ links: { chatId: "c 1" } })).chat, "#/sessions/c%201"); assert.equal(linksFor(T({ links: { terminalId: "t1" } })).terminal, "#/sessions/t1");
});

test("answer bodies are exactly what the server's Question table says", async () => {
  const d = await lib("tasksData.js");
  assert.deepEqual(d.answerRouter("pi-web"), { kind: "router", project: "pi-web" });
  assert.deepEqual(d.answerRouterChoice("chat"), { kind: "router", choice: "chat" }); assert.deepEqual(d.answerRouterChoice("new-project"), { kind: "router", choice: "new-project" });
  assert.deepEqual(d.answerPermission("allow-once"), { kind: "permission", decision: "allow-once" });
  assert.deepEqual(d.answerApproval(true), { kind: "approval", approved: true }); assert.deepEqual(d.answerApproval(false, "no"), { kind: "approval", approved: false, note: "no" });
  assert.deepEqual(d.answerReview("accept"), { kind: "review", decision: "accept" }); assert.deepEqual(d.answerReview("changes", "make it blue"), { kind: "review", decision: "changes", text: "make it blue" });
  assert.match(d.failText({ ok: false, code: "unsupported", error: "no terminals" }), /stays/); assert.match(d.failText({ ok: false, code: "bad_state", error: "x" }), /moved on/); assert.equal(d.failText(null), "The server did not answer.");
});

test("itemFromTask builds the same shape as GET /api/v2/needs-you", async () => {
  const { itemFromTask } = await lib("tasksData.js");
  const perm = itemFromTask(T({ id: "tk_1", state: "needs_you", projectId: "pi-web", question: { kind: "permission", terminalId: "t", message: "npm run build" } }));
  assert.equal(perm.kind, "permission"); assert.equal(perm.group, "needs"); assert.equal(perm.taskId, "tk_1");
  const f = itemFromTask(T({ state: "failed", reason: "CI failed" })); assert.equal(f.kind, "failed"); assert.equal(f.error, "CI failed");
  const r = itemFromTask(T({ state: "review", result: { diff: { files: 2, insertions: 5, deletions: 1, untracked: 0 }, summary: null } })); assert.equal(r.group, "review"); assert.match(r.detail, /2 files, \+5/);
  assert.equal(itemFromTask(T({ state: "running" })), null); assert.equal(itemFromTask(null), null);
});

test("applyFeed: tasks_all replaces, task_update upserts newest first, load only updates the load; counts are coerced", async () => {
  const { applyFeed, upsertTask, addEvent, timeline } = await lib("tasksData.js");
  const a = T({ id: "a", updatedAt: 5 }), b = T({ id: "b", updatedAt: 9 });
  const all = applyFeed({ tasks: [] }, { type: "tasks_all", tasks: [a, b], counts: { needs: 2, review: 1 }, load: { running: 1 } });
  assert.deepEqual(all.tasks.map((t) => t.id), ["b", "a"]); assert.deepEqual(all.taskCounts, { needs: 2, review: 1 }); assert.equal(all.tasksReady, true); assert.equal(all.taskLoad.running, 1);
  const up = applyFeed({ tasks: all.tasks }, { type: "task_update", task: { ...a, state: "done", updatedAt: 20 }, counts: { needs: 1, review: 1 } });
  assert.deepEqual(up.tasks.map((t) => t.id + ":" + t.state), ["a:done", "b:running"]); assert.equal(up.taskCounts.needs, 1);
  assert.deepEqual(applyFeed({}, { type: "load", load: { running: 4 } }), { taskLoad: { running: 4 } });
  assert.equal(applyFeed({}, { type: "sessions" }), null); assert.deepEqual(applyFeed({ tasks: [] }, { type: "tasks_all", tasks: [], counts: null }).taskCounts, { needs: 0, review: 0 });
  assert.equal(upsertTask([a], null).length, 1);
  let ev = addEvent([], { seq: 2, text: "x" }); ev = addEvent(ev, { seq: 1, text: "y" }); ev = addEvent(ev, { seq: 2, text: "dup" });
  assert.deepEqual(ev.map((e) => e.seq), [1, 2]);
  const tl = timeline([{ seq: 1, type: "created", text: "Created", at: 1 }, { seq: 2, type: "state", to: "running", text: "Started", at: 2 }, { seq: 3, type: "state", to: "failed", text: "Broke", at: 3 }]);
  assert.deepEqual(tl.map((e) => e.seq), [3, 2, 1]); assert.equal(tl[0].dot, "var(--err)"); assert.equal(tl[1].dot, "var(--live)");
});

test("newTaskBody sends only what the person set", async () => {
  const { newTaskBody } = await lib("tasksData.js");
  assert.deepEqual(newTaskBody({ text: "  fix it  ", images: [], project: "", account: "", machine: "", mode: "agent" }), { text: "fix it", createdFrom: "new-task", mode: "agent" });
  const b = newTaskBody({ text: "x", images: [1, 2, 3, 4, 5].map((n) => ({ mimeType: "image/jpeg", data: "d" + n, extra: 1 })), project: "pi-web", account: "work", machine: "box", mode: "plan" });
  assert.equal(b.images.length, 4); assert.deepEqual(Object.keys(b.images[0]), ["mimeType", "data"]); assert.equal(b.project, "pi-web"); assert.equal(b.account, "work"); assert.equal(b.machine, "box"); assert.equal(b.mode, "plan");
  assert.equal(newTaskBody({ text: "x", mode: "weird" }).mode, undefined);
});

test("project settings helpers: keywords, threshold, servers and the partial patch", async () => {
  const d = await lib("tasksData.js");
  assert.deepEqual(d.addKeyword(["a"], "  B  C "), ["a", "b c"]); assert.deepEqual(d.addKeyword(["a"], "A"), ["a"], "duplicates and blanks are ignored"); assert.deepEqual(d.addKeyword(["a"], "  "), ["a"]);
  assert.equal(d.addKeyword(Array.from({ length: 40 }, (_, i) => "k" + i), "more").length, 40, "the server allows at most 40");
  assert.equal(d.thresholdToSlider(0.85), 85); assert.equal(d.thresholdToSlider(0.3), 50); assert.equal(d.thresholdToSlider(undefined), 85);
  assert.equal(d.sliderToThreshold(85), 0.85); assert.equal(d.sliderToThreshold(10), 0.5); assert.equal(d.sliderToThreshold(100), 1); assert.equal(d.sliderToThreshold("62"), 0.62);
  assert.deepEqual(d.toggleIn(["a", "b"], "a"), ["b"]); assert.deepEqual(d.toggleIn(["a"], "c"), ["a", "c"]); assert.deepEqual(d.makePrimary(["a", "b", "c"], "c"), ["c", "a", "b"]);
  const saved = d.copyConfig({ name: "pi-web", description: "d", keywords: ["x"], servers: ["s"], accounts: [], defaultWorkflow: null, autostartThreshold: 0.85, delivery: { merge: "squash", deploy: false, previewCommand: "" } });
  assert.deepEqual(d.configPatch(saved, d.copyConfig(saved)), {}, "nothing changed, nothing sent");
  const draft = d.copyConfig(saved); draft.keywords = ["x", "y"]; draft.autostartThreshold = 0.9; draft.delivery.deploy = true;
  assert.deepEqual(d.configPatch(saved, draft), { keywords: ["x", "y"], autostartThreshold: 0.9, delivery: { merge: "squash", deploy: true, previewCommand: "" } });
  assert.ok(!("name" in d.copyConfig({ name: "p" })), "name, path and present are read-only and never sent back");
  assert.equal(d.accountsText([]), "every account"); assert.equal(d.accountsText(["a", "b"]), "a, b");
});

test("time helpers", async () => {
  const { shortAgo, longAgo } = await lib("tasksData.js");
  const now = 10_000_000;
  assert.equal(shortAgo(now - 5000, now), "now"); assert.equal(shortAgo(now - 3 * 60000, now), "3m"); assert.equal(shortAgo(now - 3 * 3600000, now), "3h"); assert.equal(shortAgo(0, now), "");
  assert.equal(longAgo(now - 3 * 60000, now), "3 min ago"); assert.equal(longAgo(now - 3600000, now), "1 hour ago"); assert.equal(longAgo(now - 2 * 3600000, now), "2 hours ago"); assert.equal(longAgo(now - 1000, now), "just now");
});
