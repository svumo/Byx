"use strict";
// v2/attach-notes.js on its own (the bridge tests in v2-termattach.test.js cover it through the bridge).
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const A = require("../v2/attachments");
const { createTold } = require("../v2/term-attach");
const { createAttachNotes } = require("../v2/attach-notes");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function rig(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "an-")), store = A.createStore({ file: path.join(dir, "attachments.json") }), told = createTold({ file: null });
  const clock = { now: 1_000_000 }, sent = [];
  const t = { id: "t1", source: "ui", p: { pid: 1 }, turns: 2, status: "idle", idleSince: clock.now - 60000, cwd: "C:\\Users\\you\\projects\\example-app", ...over.t };
  const terms = { list: () => [t], get: (id) => (id === t.id ? t : null) };
  let blockedNow = false;
  const notes = createAttachNotes({ terms, attachments: store, told, bcast: (m) => sent.push(m), now: () => clock.now, projectOf: () => "probe", hasConversation: (x) => (x.turns || 0) > 0, blocked: () => blockedNow });
  const change = (fn) => { let r; fn((scope, type, id, mode) => { r = store.setItem(scope, type, id, mode); }); return notes.attachmentsChanged(r.before, r.after); };
  return { t, told, store, notes, sent, clock, change, block: (v) => { blockedNow = v; } };
}

test("a chat that has said something and is told nothing yet owes nothing until a tick changes", () => {
  const r = rig(); r.told.set("t1", { project: "probe", keys: [] });
  assert.deepEqual(r.notes.pendingNotes(), []); assert.equal(r.notes.owes("t1"), false);
  assert.equal(r.change((set) => set("chat:t1", "skill", "review", "on")), 1);
  assert.equal(r.notes.owes("t1"), true); assert.equal(r.notes.pendingNotes().length, 1);
  assert.ok(r.sent.some((m) => m.type === "attach_note" && m.pending === true && m.chat === "t1"), "the page gets a pending chip");
});

test("deliver: waits while something else is typing into the terminal, then sends one note, moves the baseline and tells the page", async () => {
  const r = rig(); r.told.set("t1", { project: "probe", keys: [] }); r.change((set) => set("chat:t1", "skill", "review", "on"));
  const pastes = []; let after = 0;
  const go = () => r.notes.deliver(r.t, "idle", { send: async (text) => { pastes.push(text); }, onSent: () => { after++; } });
  r.block(true); go(); await wait(10); assert.equal(pastes.length, 0, "blocked: nothing typed");
  r.block(false); r.t.needsInput = { type: "permission_prompt" }; go(); await wait(10); assert.equal(pastes.length, 0, "a question is open: nothing typed");
  r.t.needsInput = null; go(); await wait(10);
  assert.equal(pastes.length, 1); assert.match(pastes[0], /review/); assert.equal(after, 1);
  assert.ok(r.sent.some((m) => m.delivered === true && m.pending === false), "the page is told Claude has been told");
  go(); await wait(10); assert.equal(pastes.length, 1, "nothing owed any more: not sent twice");
});

test("deliver: a paste that fails is owed again, and gives up after three failures", async () => {
  const r = rig(); r.told.set("t1", { project: "probe", keys: [] }); r.change((set) => set("chat:t1", "skill", "review", "on"));
  let tries = 0; const go = () => r.notes.deliver(r.t, "idle", { send: async () => { tries++; throw new Error("terminal is not running"); }, onSent: () => {} });
  for (let i = 0; i < 5; i++) { go(); await wait(5); r.clock.now += 6000; }
  assert.equal(tries, 3, "three tries, then it stops asking"); assert.equal(r.notes.pendingNotes().length, 1, "still owed");
});

test("forSend: a note goes in front of the message; a slash command carries nothing and holds notes back; a failed send gives the note back", () => {
  const r = rig(); r.told.set("t1", { project: "probe", keys: [] }); r.change((set) => set("chat:t1", "skill", "review", "on"));
  const cmd = r.notes.forSend(r.t, "/compact", "/compact"); assert.equal(cmd.full, "/compact"); assert.equal(cmd.noted, false);
  const msg = r.notes.forSend(r.t, "hello", "hello"); assert.equal(msg.noted, true); assert.match(msg.full, /review[\s\S]*hello$/);
  assert.equal(r.notes.pendingNotes().length, 0, "taken: the baseline moved");
  msg.failed(); assert.equal(r.notes.pendingNotes().length, 1, "the paste failed: owed again");
});

test("forNewChat: the ticks go in front of the first message and are recorded; a failed first message forgets the record", () => {
  const r = rig({ t: { turns: 0 } }); r.store.setItem("chat:t1", "skill", "review", "on");
  const nc = r.notes.forNewChat(r.t, { project: "probe", text: "start", files: [] });
  assert.match(nc.pre, /review/); assert.ok(r.told.get("t1") && !r.told.get("t1").fresh && r.told.get("t1").keys.length === 1);
  nc.failed(); assert.equal(r.told.get("t1").fresh, true, "told nothing after all");
  const none = r.notes.forNewChat(r.t, { project: "probe", text: "", files: [] });
  assert.equal(none.pre, ""); assert.equal(r.told.get("t1").fresh, true, "no first message: only the project is kept");
});

test("forget drops what a removed terminal owed; hold keeps notes out for a while", async () => {
  const r = rig(); r.told.set("t1", { project: "probe", keys: [] }); r.change((set) => set("chat:t1", "skill", "review", "on"));
  r.notes.hold("t1", 5000); const pastes = [];
  r.notes.deliver(r.t, "idle", { send: async (x) => { pastes.push(x); }, onSent: () => {} }); await wait(5); assert.equal(pastes.length, 0, "held");
  r.clock.now += 5001; r.notes.deliver(r.t, "idle", { send: async (x) => { pastes.push(x); }, onSent: () => {} }); await wait(5); assert.equal(pastes.length, 1, "released");
  r.change((set) => set("chat:t1", "skill", "more", "on")); assert.equal(r.notes.owes("t1"), true);
  r.notes.forget(new Set(["t9"])); assert.equal(r.notes.owes("t1"), false, "t1 is no longer a terminal");
});
