"use strict";
// web/src/lib/newChatModels.js: the new-chat model lists, the folder rule, one-start-at-a-time tracking and the v2_term_create message the screen sends.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "newChatModels.js")).href);

test("model lists: Claude accounts get Claude Code's aliases, glm gets the Z.ai ids; the saved choice keeps the old storage keys", async () => {
  const L = await lib();
  assert.deepEqual(L.modelsFor("claude").map((m) => m[0]), ["sonnet", "fable", "opus", "haiku"]);
  assert.deepEqual(L.modelsFor("glm").map((m) => m[0]), ["glm-5.3", "glm-5.3-flash", "glm-5.3-highspeed", "glm-5.2", "glm-5.2-highspeed"]);
  assert.deepEqual(L.modelsFor("").map((m) => m[0]), L.modelsFor("claude").map((m) => m[0]), "an unknown kind is treated as Claude");
  assert.equal(L.modelStorageKey("glm"), "pi.v2.model.zai"); assert.equal(L.modelStorageKey("claude"), "pi.v2.model.pi-claude-code-provider"); assert.equal(L.modelStorageKey(""), "pi.v2.model.pi-claude-code-provider");
});

test("termModel keeps a choice that belongs to the kind, drops a provider prefix, and falls back to the first model otherwise", async () => {
  const { termModel, modelLabel } = await lib();
  assert.equal(termModel("claude", "haiku"), "haiku"); assert.equal(termModel("claude", "pi-claude-code-provider/opus"), "opus");
  assert.equal(termModel("claude", "glm-5.3"), "sonnet", "a saved GLM choice never leaks onto a Claude account");
  assert.equal(termModel("glm", "glm-5.3-highspeed"), "glm-5.3-highspeed"); assert.equal(termModel("glm", "zai/glm-5.2"), "glm-5.2");
  assert.equal(termModel("glm", "haiku"), "glm-5.3"); assert.equal(termModel("glm", undefined), "glm-5.3"); assert.equal(termModel("claude", null), "sonnet");
  assert.equal(modelLabel("glm", "glm-5.3-flash"), "GLM 5.3 Flash"); assert.equal(modelLabel("claude", "nope"), "nope");
});

test("folderIssue: home, '~' and anything inside a listed project are fine; a recent folder, a typed path or a ~/x path is explained", async () => {
  const { folderIssue } = await lib();
  const projects = [{ name: "app", path: "C:\\work\\app" }, { name: "lib", path: "/home/me/lib" }];
  for (const ok of ["", "~", undefined, "C:\\work\\app", "c:/work/app/", "C:\\work\\app\\src\\deep", "/home/me/lib", "/home/me/lib/x"]) assert.equal(folderIssue(ok, projects), "", String(ok));
  for (const bad of ["C:\\work\\appx", "C:\\work", "/home/me/other", "D:\\anything", "~/foo", "~foo"]) assert.match(folderIssue(bad, projects), /Pick a project, or the default folder/, bad);
  assert.match(folderIssue("C:\\work\\apple", projects), /not one of this server's projects/); assert.match(folderIssue("~/foo", projects), /~\/foo/);
});

test("newChatMessage: a plain chat, plan first, a workflow chat, the default folder, the request id; ~/x is never sent as a folder", async () => {
  const { newChatMessage } = await lib();
  const img = [{ mimeType: "image/png", data: "AAAA" }];
  assert.deepEqual(newChatMessage({ text: "hello", images: img, name: "hello", account: "work", kind: "claude", project: "C:\\work\\app", model: "haiku", rid: "nc1-x" }),
    { type: "v2_term_create", account: "work", model: "haiku", permissionMode: "bypassPermissions", name: "hello", rid: "nc1-x", cwd: "C:\\work\\app", text: "hello", images: img });
  const plan = newChatMessage({ text: "design it", name: "design it", account: "spare", kind: "claude", project: "", model: "opus", plan: true });
  assert.equal(plan.permissionMode, "plan"); assert.equal(plan.project, "~", "no folder chosen = home"); assert.equal(plan.cwd, undefined); assert.equal(plan.images, undefined); assert.equal("rid" in plan, false);
  const wf = newChatMessage({ text: "intake text", images: img, name: "Fix: intake", account: "personal", kind: "claude", project: "C:\\work\\app", model: "sonnet", plan: true, workflow: true });
  assert.equal(wf.text, undefined, "the intake goes to the workflow engine, not to the agent"); assert.equal(wf.images, undefined); assert.equal(wf.permissionMode, "bypassPermissions", "a workflow chat never starts in plan mode");
  const glm = newChatMessage({ text: "hi", account: "glm", kind: "glm", project: "~", model: "glm-5.3-flash" });
  assert.equal(glm.account, "glm"); assert.equal(glm.model, "glm-5.3-flash"); assert.equal(glm.project, "~"); assert.equal(glm.cwd, undefined); assert.equal("attach" in glm, false);
  assert.throws(() => newChatMessage({ account: "spare", kind: "claude", project: "~/foo" }), /cannot be sent/); assert.throws(() => newChatMessage({ account: "spare", kind: "claude", project: "~x" }), /cannot be sent/);
  assert.equal(newChatMessage({ account: "spare", kind: "claude" }).name, "New chat"); assert.equal(newChatMessage({ name: "x".repeat(90), account: "spare", kind: "claude" }).name.length, 40);
});

test("chooseAccount: auto takes the Claude account with the most room; a picked account at the stop point is swapped (and says so); stale, erroring and glm are handled", async () => {
  const { chooseAccount } = await lib();
  const accounts = [{ id: "spare", kind: "claude" }, { id: "work", kind: "claude" }, { id: "personal", kind: "claude" }, { id: "glm", kind: "glm" }];
  const usage = { spare: { pct: 96, pct7d: 40 }, work: { pct: 30, pct7d: 81 }, personal: { pct: 50, pct7d: 20 }, glm: { pct: 1 } };
  assert.deepEqual(chooseAccount({ pref: "auto", accounts, usage }), { account: "personal", note: "" }, "the fuller window counts: work is at 81% on 7d");
  const sw = chooseAccount({ pref: "spare", accounts, usage });
  assert.equal(sw.account, "personal"); assert.match(sw.note, /spare is at 96%.*personal \(50%\)/);
  assert.deepEqual(chooseAccount({ pref: "work", accounts, usage }), { account: "work", note: "" }, "under the stop point: your pick stands");
  assert.deepEqual(chooseAccount({ pref: "glm", accounts, usage }), { account: "glm", note: "" });
  assert.equal(chooseAccount({ pref: "auto", accounts, usage: { ...usage, personal: { pct: 5, stale: true } } }).account, "work", "stale numbers are not trusted");
  assert.equal(chooseAccount({ pref: "spare", accounts, usage: { spare: { pct: 99 }, work: { pct: 97 }, personal: { pct: 95 } } }).account, "spare", "nowhere better under the limit: stays");
  assert.equal(chooseAccount({ pref: "auto", accounts, usage: {}, fallback: "work" }).account, "work", "no numbers at all: the default");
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

test("chatStartable: only workflows with a manual or inbox trigger go on the chat chip (a weekly cron check does not)", async () => {
  const { chatStartable } = await lib();
  assert.equal(chatStartable({ triggers: [{ id: "t", kind: "inbox" }] }), true);
  assert.equal(chatStartable({ triggers: [{ id: "t", kind: "manual" }, { id: "c", kind: "cron" }] }), true);
  assert.equal(chatStartable({ triggers: [{ id: "weekly", kind: "cron" }] }), false);
  assert.equal(chatStartable({ triggers: [] }), false); assert.equal(chatStartable(null), false);
});
