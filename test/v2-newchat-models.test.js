"use strict";
// web/src/lib/newChatModels.js: the new-chat model lists, the folder rule, one-start-at-a-time tracking and the v2_term_create message the screen sends.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "newChatModels.js")).href);

test("model list: Claude Code's own aliases for every kind; the saved choice keeps the old storage key", async () => {
  const L = await lib();
  assert.deepEqual(L.modelsFor("claude").map((m) => m[0]), ["sonnet", "fable", "opus", "haiku"]);
  assert.deepEqual(L.modelsFor("").map((m) => m[0]), L.modelsFor("claude").map((m) => m[0]), "an unknown kind is treated as Claude");
  assert.equal(L.modelStorageKey("claude"), "byx.v2.model.byx-claude-code-provider"); assert.equal(L.modelStorageKey(""), "byx.v2.model.byx-claude-code-provider");
});

test("termModel keeps a choice that belongs to the kind, drops a provider prefix, and falls back to the first model otherwise", async () => {
  const { termModel, modelLabel } = await lib();
  assert.equal(termModel("claude", "haiku"), "haiku"); assert.equal(termModel("claude", "byx-claude-code-provider/opus"), "opus");
  assert.equal(termModel("claude", "glm-5.3"), "sonnet", "a saved choice from another provider never leaks in");
  assert.equal(termModel("claude", undefined), "sonnet"); assert.equal(termModel("claude", null), "sonnet");
  assert.equal(modelLabel("claude", "haiku"), "Haiku"); assert.equal(modelLabel("claude", "nope"), "nope");
});

test("folderIssue: home, '~' and anything inside a listed project are fine; a recent folder, a typed path or a ~/x path is explained", async () => {
  const { folderIssue } = await lib();
  const projects = [{ name: "app", path: "C:\\Users\\you\\projects\\app" }, { name: "lib", path: "/home/me/lib" }];
  for (const ok of ["", "~", undefined, "C:\\Users\\you\\projects\\app", "c:/users/you/projects/app/", "C:\\Users\\you\\projects\\app\\src\\deep", "/home/me/lib", "/home/me/lib/x"]) assert.equal(folderIssue(ok, projects), "", String(ok));
  for (const bad of ["C:\\Users\\you\\projects\\appx", "C:\\other", "/home/me/other", "D:\\anything", "~/foo", "~foo"]) assert.match(folderIssue(bad, projects), /Pick a project, or the default folder/, bad);
  assert.match(folderIssue("C:\\Users\\you\\projects\\apple", projects), /not one of this server's projects/); assert.match(folderIssue("~/foo", projects), /~\/foo/);
});

test("newChatMessage: a plain chat (asks first), plan first, the default folder, the request id; ~/x is never sent as a folder", async () => {
  const { newChatMessage } = await lib();
  const img = [{ mimeType: "image/png", data: "AAAA" }];
  assert.deepEqual(newChatMessage({ text: "hello", images: img, name: "hello", account: "work", kind: "claude", project: "C:\\Users\\you\\projects\\app", model: "haiku", rid: "nc1-x" }),
    { type: "v2_term_create", account: "work", model: "haiku", permissionMode: "default", name: "hello", rid: "nc1-x", cwd: "C:\\Users\\you\\projects\\app", text: "hello", images: img });
  const plan = newChatMessage({ text: "design it", name: "design it", account: "default", kind: "claude", project: "", model: "opus", plan: true });
  assert.equal(plan.permissionMode, "plan"); assert.equal(plan.project, "~", "no folder chosen = home"); assert.equal(plan.cwd, undefined); assert.equal(plan.images, undefined); assert.equal("rid" in plan, false);
  assert.throws(() => newChatMessage({ account: "default", kind: "claude", project: "~/foo" }), /cannot be sent/); assert.throws(() => newChatMessage({ account: "default", kind: "claude", project: "~x" }), /cannot be sent/);
  assert.equal(newChatMessage({ account: "default", kind: "claude" }).name, "New chat"); assert.equal(newChatMessage({ name: "x".repeat(90), account: "default", kind: "claude" }).name.length, 40);
});

test("createStartTracker: one start at a time, only the answer with our request id counts, any error that ends it frees the screen, a lost start times out", async () => {
  const { createStartTracker } = await lib();
  let t = 1000; const tr = createStartTracker({ now: () => t, timeoutMs: 20000 });
  const a = tr.begin({ text: "one" }); assert.ok(a.rid && a.entry.text === "one");
  assert.deepEqual(tr.begin({ text: "two" }), { busy: true }, "a second Start while one waits is refused, and says so");
  const created = (rid, id = "t7") => ({ type: "v2_term_created", rid, terminal: { id } });
  assert.equal(tr.claim(created("someone-else")), null, "another screen's or an old request's answer cannot navigate"); assert.equal(tr.claim(created(undefined)), null); assert.ok(tr.pending());
  assert.equal(tr.claim({ type: "v2_term_status", rid: a.rid }), null, "only a v2_term_created answer");
  assert.equal(tr.claim(created(a.rid)).text, "one"); assert.equal(tr.pending(), null); assert.equal(tr.claim(created(a.rid)), null, "an answer counts once");
  // errors
  const b = tr.begin({}); assert.equal(tr.failure({ type: "v2_term_error", rid: "other", op: "create" }), null, "another request's error is not ours");
  assert.equal(tr.failure({ type: "v2_term_error", rid: b.rid, op: "send" }) !== null, true, "our own error ends it whatever its op"); assert.equal(tr.pending(), null);
  tr.begin({}); assert.ok(tr.failure({ type: "v2_term_error", error: "x" }), "an error that names no request and no op ends it");
  tr.begin({}); assert.equal(tr.failure({ type: "v2_term_error", op: "open", id: "t1" }), null, "an error about another terminal does not");
  assert.ok(tr.pending()); assert.ok(tr.abort(), "a lost socket ends it"); assert.equal(tr.abort(), null);
  // timeout
  const c = tr.begin({}); t += 19000; assert.deepEqual(tr.begin({}), { busy: true }); assert.equal(tr.expire(), null);
  t += 1500; assert.equal(tr.expire().rid, c.rid); assert.equal(tr.pending(), null);
  const d = tr.begin({}); t += 25000; const e = tr.begin({}); assert.notEqual(e.rid, d.rid, "a start that never got an answer does not block the next one"); assert.equal(tr.claim(created(d.rid)), null, "and its late answer is ignored");
  assert.equal(new Set([a.rid, b.rid, c.rid, d.rid, e.rid]).size, 5, "every start has its own request id");
});

test("the new-chat screen takes its model list from the account's tool (it was fixed to Claude, which sent Claude's \"sonnet\" to Copilot)", async () => {
  const fs = require("fs"), path = require("path");
  const src = fs.readFileSync(path.join(__dirname, "..", "web", "src", "ui", "newChat.js"), "utf8");
  assert.match(src, /const kind = \(\) => modelKind\(account\)/); assert.doesNotMatch(src, /const kind = \(\) => "claude"/);
  const M = await import("../web/src/lib/newChatModels.js");
  assert.equal(M.termModel("copilot", "sonnet"), "auto", "a Claude alias is not a Copilot model"); assert.equal(M.termModel("codex", "opus"), "auto");
});

test("contextChips: a Space chip after the folder only when a Space exists; an unknown id reads none", async () => {
  const L = await lib();
  assert.equal(L.contextChips({ mode: "browser", spaces: [] }).some((c) => c.key === "space"), false, "no Spaces, no chip");
  assert.deepEqual(L.contextChips({ mode: "browser" }).map((c) => c.key), ["machine", "folder", "worktree", "perm"], "without Spaces the row is as it was");
  const spaces = [{ id: "s1", name: "Work" }];
  const on = L.contextChips({ mode: "browser", spaces, space: "s1" });
  assert.deepEqual(on.map((c) => c.key), ["machine", "folder", "space", "worktree", "perm"], "just after the folder chip");
  assert.equal(on[2].label, "Space: Work"); assert.equal(on[2].menu, true);
  assert.equal(L.contextChips({ mode: "browser", spaces, space: "gone" })[2].label, "Space: none");
  assert.equal(L.contextChips({ mode: "browser", spaces, space: "" })[2].label, "Space: none");
});

// ---- the Open chats button on New chat: back to the open chat tabs (the split view st.mux, or the last chat), else the newest chat running or needing you
const chat = (id, cstatus, at = 0) => ({ id, name: "Chat " + id, cstatus, lastAt: at, started: 1, alive: cstatus !== "stopped", running: cstatus === "running" });

test("openChatsTarget: nothing to open gives null; the last chat stands in when there is no split; a gone last chat is ignored", async () => {
  const { openChatsTarget } = await lib();
  const { emptyMux } = await import("../web/src/lib/mux.js");
  assert.equal(openChatsTarget({}), null);
  assert.equal(openChatsTarget({ mux: emptyMux(), last: "", sessions: [chat("t1", "idle")] }), null, "an idle chat, nothing open: no button");
  assert.deepEqual(openChatsTarget({ mux: emptyMux(), last: "t1", sessions: [chat("t1", "idle")] }), { id: "t1", open: ["t1"], running: 0, label: "Open chat" });
  assert.deepEqual(openChatsTarget({ mux: emptyMux(), last: "t1", sessions: [chat("t1", "running")] }), { id: "t1", open: ["t1"], running: 1, label: "Open chat (1 running)" });
  assert.equal(openChatsTarget({ mux: null, last: "gone", sessions: [chat("t1", "idle")] }), null, "the last chat was deleted");
});

test("openChatsTarget: a split opens its focused chat; a missing focus or a closed chat falls back to the first open tab; counts and labels", async () => {
  const { openChatsTarget } = await lib();
  const M = await import("../web/src/lib/mux.js");
  const m = M.open(M.open(M.emptyMux(), "t2", "t1"), "t3");      // windows t1, t2, t3; focus t3
  const sessions = [chat("t1", "running"), chat("t2", "running"), chat("t3", "idle"), chat("t4", "running"), chat("t5", "needs_you")];
  assert.deepEqual(openChatsTarget({ mux: m, last: "t1", sessions }), { id: "t3", open: ["t1", "t2", "t3"], running: 3, label: "Open chats (3 running)" }, "running counts every chat, open or not");
  assert.equal(openChatsTarget({ mux: { ...m, focus: "" }, sessions }).id, "t1", "no focus: the first open tab");
  assert.equal(openChatsTarget({ mux: { ...m, focus: "t9" }, sessions }).id, "t1", "a focus that is not open");
  const lessT3 = sessions.filter((s) => s.id !== "t3");
  assert.deepEqual(openChatsTarget({ mux: m, sessions: lessT3 }).open, ["t1", "t2"], "a deleted chat is not counted as open");
  assert.equal(openChatsTarget({ mux: m, sessions: lessT3 }).id, "t1", "the focused chat was deleted");
  const idle = sessions.map((s) => ({ ...s, cstatus: "idle", running: false }));
  assert.equal(openChatsTarget({ mux: m, sessions: idle }).label, "Open chats (3 open)", "none running: how many are open");
  assert.equal(openChatsTarget({ mux: m, sessions: [] }), null, "no chats at all");
});

test("openChatsTarget: nothing open but chats running or needing you: the newest of them; pickUpBeside leaves out the button's chats, then caps at 3", async () => {
  const { openChatsTarget, pickUpBeside, PICKUP_BESIDE } = await lib();
  const t = openChatsTarget({ mux: null, last: "", sessions: [chat("a", "running", 5), chat("b", "needs_you", 9), chat("c", "idle", 20)] });
  assert.deepEqual(t, { id: "b", open: [], running: 1, label: "Open chat (1 running)" });
  assert.equal(openChatsTarget({ sessions: [chat("n", "needs_you", 1)] }).label, "Open chat", "needs you, none running");
  assert.equal(openChatsTarget({ sessions: [chat("a", "running", 5), chat("b", "running", 9)] }).label, "Open chats (2 running)", "one target but two running: never Open chat (2 running)");
  assert.equal(openChatsTarget({ last: "t1", sessions: [chat("t1", "idle"), chat("x", "running"), chat("y", "running"), chat("z", "running")] }).label, "Open chats (3 running)", "one open, three running");
  assert.equal(openChatsTarget({ last: "t1", sessions: [chat("t1", "idle"), chat("x", "running")] }).label, "Open chat (1 running)");
  assert.equal(PICKUP_BESIDE, 3);
  const rows = ["r1", "r2", "r3", "r4", "r5"].map((id) => ({ id }));
  assert.deepEqual(pickUpBeside(rows, null), rows, "no button: the list as it was");
  assert.deepEqual(pickUpBeside(rows, { id: "r1", open: [] }).map((r) => r.id), ["r2", "r3", "r4"], "without the button's chat, then 3 rows");
  assert.deepEqual(pickUpBeside(rows, { id: "r2", open: ["r1", "r2", "r4"] }).map((r) => r.id), ["r3", "r5"], "the open tabs the button brings back are left out too");
  assert.deepEqual(pickUpBeside([{ id: "x" }], { id: "x" }), [], "the only row is the chat the button opens: no list");
  assert.deepEqual(pickUpBeside([{ id: "y" }], { id: "x" }).map((r) => r.id), ["y"]);
});

test("openChatsTarget before the chat list arrives (loaded: false): the saved tabs and last chat show the button at once, no running count", async () => {
  const { openChatsTarget } = await lib();
  const M = await import("../web/src/lib/mux.js");
  const m = M.open(M.open(M.emptyMux(), "t2", "t1"), "t3");
  assert.deepEqual(openChatsTarget({ mux: m, last: "t1", sessions: [], loaded: false }), { id: "t3", open: ["t1", "t2", "t3"], running: 0, label: "Open chats (3 open)" });
  assert.deepEqual(openChatsTarget({ mux: null, last: "t7", sessions: [], loaded: false }), { id: "t7", open: ["t7"], running: 0, label: "Open chat" });
  assert.equal(openChatsTarget({ mux: null, last: "", sessions: [], loaded: false }), null, "nothing saved: no button until the list arrives");
  assert.equal(openChatsTarget({ mux: null, last: "t7", sessions: [chat("t1", "idle")] }), null, "once loaded a gone chat is dropped again");
  assert.equal(openChatsTarget({ mux: null, last: "t7", sessions: [chat("t7", "running", 3)], loaded: false }).running, 0, "the rows are not read before the list is loaded");
});
