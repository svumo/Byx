"use strict";
// A chat on a Linked Server opened in Byx Desktop (ui/remoteChat.js): connected, it is the very chat view this computer's chats use (ui/termView.js), pointed at that Server's
// engine session (lib/linkedServers.js session: its socket, and a net with the device's token). Played here with the stand-in session (helpers/fake-session.js) on the mini DOM.
// Covers: the chat view (not a note) with where it runs; it opens the chat on that Server's socket; the transcript from that Server's events; send goes to that Server with the
// Server's own terminal id; Read only says so, and nothing is sent; a chat id it navigates to (Carry on) is that Server's; offline falls back to the not-connected card.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");
const { fakeSession: fake, deadNet } = require("./helpers/fake-session.js");

const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);
const text = (el) => gate.visibleText(el);
function withDom(t) {
  const restore = dom.install();
  const hadWin = "window" in globalThis, win = globalThis.window;
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  t.after(() => { restore(); if (hadWin) globalThis.window = win; else delete globalThis.window; });
}
function fakeSession({ access = "full" } = {}) {
  const terms = [{ id: "t4", name: "Tidy the copy", title: "", status: "idle", cwd: "/home/demo/projects/demo-app", project: "demo-app", account: "", createdAt: 1, lastActiveAt: 2 }];
  const f = fake({ terms, accounts: [{ name: "work" }], modes: ["default", "plan"], extra: { id: "s1", origin: "https://byx.example.ts.net", name: "Your Server", access: () => access, net: deadNet() } });
  return { ...f, s: f.session };
}
const machine = (status = "connected") => ({ id: "s1", name: "Your Server", status, lastSeen: 1, chats: [{ id: "s1~t4", term: "t4", name: "Tidy the copy", status: "idle", cwd: "/home/demo/projects/demo-app", project: "demo-app" }] });

test("connected: the chat view of a chat here, pointed at that Server: it opens the chat there, shows its transcript, and sends with the Server's terminal id", async (t) => {
  withDom(t);
  const { createRemoteChat } = await imp("ui/remoteChat.js");
  const f = fakeSession(), navs = [];
  let st = { route: { id: "s1~t4" }, machines: [machine()], projects: [] };
  const rc = createRemoteChat({ getState: () => st, sessionOf: (id) => (id === "s1" ? f.s : null), nav: (hsh) => navs.push(hsh) });
  rc.update(st);
  assert.ok(rc.el.querySelector(".tchat"), "the chat view (ui/termView.js), not a note");
  assert.equal(rc.el.querySelector(".rchat"), null, "no not-connected card");
  assert.match(text(rc.el.querySelector(".rchat-lead")), /Runs on Your Server/);
  assert.deepEqual(f.sent.filter((m) => m.type === "v2_term_open").map((m) => m.id), ["t4"], "opened on that Server's socket by its own id");
  f.emit({ type: "v2_term_snapshot", id: "t4", items: [{ type: "message", id: "u1", role: "user", at: 1, blocks: [{ type: "text", text: "please tidy the copy" }] }, { type: "message", id: "a1", role: "assistant", at: 2, blocks: [{ type: "text", text: "Done: the copy is tidy." }] }], truncatedBefore: 0 });
  assert.match(text(rc.el), /Done: the copy is tidy\./, "the transcript from that Server's events");
  rc.composer.setText("one more pass");
  const sendBtn = rc.el.querySelector('.dock .sendbtn[aria-label="Send"]') || rc.el.querySelectorAll(".sendbtn").find((b) => b.getAttribute("aria-label") === "Send"); assert.ok(sendBtn, "the composer's Send"); sendBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  const sendCall = f.calls.find((m) => m.type === "v2_term_send"); assert.ok(sendCall, "sent"); assert.equal(sendCall.id, "t4"); assert.equal(sendCall.text, "one more pass");
  assert.equal(f.listeners(), 1, "the view listens to that Server while it shows its chat");
  rc.hide(); assert.ok(f.sent.some((m) => m.type === "v2_term_close" && m.id === "t4"), "leaving closes it there");
  assert.equal(f.listeners(), 0, "and no longer listens to it");
});

test("Read only: the strip says so, the composer says why, and nothing is sent; offline falls back to the not-connected card", async (t) => {
  withDom(t);
  const { createRemoteChat, readOnlyText } = await imp("ui/remoteChat.js");
  const f = fakeSession({ access: "read" });
  let st = { route: { id: "s1~t4" }, machines: [machine()], projects: [] };
  const rc = createRemoteChat({ getState: () => st, sessionOf: () => f.s });
  rc.update(st);
  assert.match(text(rc.el.querySelector(".rchat-lead")), /Read only on Your Server/);
  assert.match(readOnlyText(f.s), /^Read only: Your Server lets this device watch its chats, not change them/);
  rc.composer.setText("try to answer"); rc.el.querySelectorAll(".sendbtn").find((b) => b.getAttribute("aria-label") === "Send").click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(f.calls.filter((m) => m.type === "v2_term_send").length, 0, "nothing sent");
  assert.match(text(rc.el.querySelector(".tflash")), /Read only/);
  st = { ...st, machines: [machine("offline")] }; rc.update(st);
  assert.ok(rc.el.querySelector(".rchat"), "the not-connected card"); assert.equal(rc.el.querySelector(".tchat"), null);
  assert.ok(f.sent.some((m) => m.type === "v2_term_close"), "the chat view let go of it");
});

test("one view for every Server: moved to a chat on another Server it reads, hears and sends to that one only", async (t) => {
  withDom(t);
  const { createRemoteChat } = await imp("ui/remoteChat.js");
  const a = fakeSession(), b = fakeSession();
  const m2 = { ...machine(), id: "s2", name: "Other Server", chats: [{ id: "s2~t4", term: "t4", name: "Tidy the copy", status: "idle", cwd: "/home/demo/projects/demo-app", project: "demo-app" }] };
  let st = { route: { id: "s1~t4" }, machines: [machine(), m2], projects: [] };
  const rc = createRemoteChat({ getState: () => st, sessionOf: (id) => (id === "s1" ? a.s : id === "s2" ? b.s : null) });
  const snap = (words) => ({ type: "v2_term_snapshot", id: "t4", items: [{ type: "message", id: "a1", role: "assistant", at: 2, blocks: [{ type: "text", text: words }] }], truncatedBefore: 0 });
  rc.update(st); a.emit(snap("from the first Server")); assert.match(text(rc.el), /from the first Server/);
  st = { ...st, route: { id: "s2~t4" } }; rc.update(st);
  assert.ok(a.sent.some((m) => m.type === "v2_term_close" && m.id === "t4"), "closed on the Server it left");
  assert.deepEqual(b.sent.filter((m) => m.type === "v2_term_open").map((m) => m.id), ["t4"], "opened on the other");
  assert.doesNotMatch(text(rc.el), /from the first Server/, "the same id there is another chat");
  a.emit(snap("late news from the first")); assert.doesNotMatch(text(rc.el), /late news/, "the Server it left is no longer heard");
  b.emit(snap("from the other Server")); assert.match(text(rc.el), /from the other Server/); assert.match(text(rc.el.querySelector(".rchat-lead")), /Runs on Other Server/);
  rc.composer.setText("to the other"); rc.el.querySelectorAll(".sendbtn").find((x) => x.getAttribute("aria-label") === "Send").click();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([a.calls.filter((m) => m.type === "v2_term_send").length, b.calls.filter((m) => m.type === "v2_term_send").map((m) => m.text)], [0, ["to the other"]]);
  assert.equal(rc.panel().td.raw.id, "t4", "the details panel is drawn from that Server's list");
});
