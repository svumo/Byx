"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { createChatStarter, MESSAGE_MAX } = require("../server/chat-start");

const until = async (cond, ms = 500) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 5)); } return cond(); };
function rig(over = {}) {
  const calls = { create: [], ready: [], submit: [], log: [] };
  const terms = {
    create: (c) => { calls.create.push(c); if (over.createThrows) throw over.createThrows; return { id: "t" + calls.create.length }; },
    waitReady: async (t) => { calls.ready.push(t.id); if (over.readyThrows) throw over.readyThrows; },
    submit: async (id, text) => { calls.submit.push([id, text]); },
  };
  const CHAT = createChatStarter({ terms, creatable: ["default", "work", "glm"], defaultAccount: () => "default", log: (s) => calls.log.push(s) });
  return { CHAT, calls };
}

test("creates the terminal with the account, then types the first message once claude is ready", async () => {
  const { CHAT, calls } = rig(); const t = CHAT.start({ cwd: "C:\\p", name: "n", model: "opus", permissionMode: "plan", account: "work", message: "hello" });
  assert.equal(t.id, "t1"); assert.deepEqual(calls.create[0], { cwd: "C:\\p", name: "n", model: "opus", permissionMode: "plan", account: "work", source: "ui" });
  assert.ok(await until(() => calls.submit.length === 1)); assert.deepEqual(calls.submit[0], ["t1", "hello"]); assert.deepEqual(calls.ready, ["t1"]);
});

test("no account asked for: the default one; a glm (non-Claude) account is allowed", () => {
  const { CHAT, calls } = rig(); CHAT.start({ cwd: "x" }); CHAT.start({ cwd: "x", account: "glm" });
  assert.equal(calls.create[0].account, "default"); assert.equal(calls.create[1].account, "glm"); assert.equal(calls.create[0].permissionMode, "default");
});

test("an unknown account is refused with a code, and nothing is created", () => {
  const { CHAT, calls } = rig();
  assert.throws(() => CHAT.start({ cwd: "x", account: "stranger" }), (e) => e.code === "unknown_account" && /unknown account/.test(e.message));
  assert.equal(calls.create.length, 0);
});

test("a first message that was held back (busy, or no input box) is tried again, and a long turn in between does not use up its time", async () => {
  for (const code of ["busy", "unseen"]) {
    const opts = [], sent = []; let n = 0;
    const terms = { create: () => ({ id: "t1" }), waitReady: async (t, o) => { opts.push((o && o.timeoutMs) || 0); }, submit: async (id, text) => { if (++n === 1) throw Object.assign(new Error("held"), { code }); sent.push(text); } };
    createChatStarter({ terms, creatable: ["default"], defaultAccount: () => "default" }).start({ cwd: "x", message: "hello" });
    assert.ok(await until(() => sent.length === 1, 3000), code); assert.deepEqual(sent, ["hello"]); assert.equal(opts[0], 0); assert.ok(opts[1] > 3600e3);
  }
});

test("no first message (or only spaces): the terminal starts and nothing is typed", async () => {
  const { CHAT, calls } = rig(); CHAT.start({ cwd: "x" }); CHAT.start({ cwd: "x", message: "  \n " }); CHAT.start({ cwd: "x", message: 42 });
  await new Promise((r) => setTimeout(r, 30)); assert.equal(calls.create.length, 3); assert.equal(calls.ready.length, 0); assert.equal(calls.submit.length, 0);
});

test("the first message is cut at MESSAGE_MAX characters", async () => {
  const { CHAT, calls } = rig(); CHAT.start({ cwd: "x", message: "a".repeat(MESSAGE_MAX + 50) });
  assert.ok(await until(() => calls.submit.length === 1)); assert.equal(calls.submit[0][1].length, MESSAGE_MAX);
});

test("a first message that cannot be sent is logged, not thrown: the terminal exists and the caller already answered", async () => {
  const { CHAT, calls } = rig({ readyThrows: new Error("exited") }); const t = CHAT.start({ cwd: "x", message: "hi" });
  assert.ok(t); assert.ok(await until(() => calls.log.length === 1)); assert.match(calls.log[0], /terminal t1: first message not sent: exited/); assert.equal(calls.submit.length, 0);
});

test("whatever terminals.create throws reaches the caller unchanged", () => {
  const boom = Object.assign(new Error("folder does not exist"), { noRetry: true }); const { CHAT } = rig({ createThrows: boom });
  assert.throws(() => CHAT.start({ cwd: "x" }), (e) => e === boom);
});
