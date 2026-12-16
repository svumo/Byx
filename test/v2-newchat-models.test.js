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
