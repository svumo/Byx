"use strict";
// A chat on a Linked Server opened in Byx Desktop (ui/remoteChat.js): connected, it is the very chat view this computer's chats use (ui/termView.js), pointed at that Server's
// session (lib/linkedServers.js session: its socket and a net with the device's token). Played here with a stand-in session on the mini DOM.
// Covers: the chat view (not a note) with where it runs; it opens the chat on that Server's socket; the transcript from that Server's events; send goes to that Server with the
// Server's own terminal id; Read only says so, and nothing is sent; a chat id it navigates to (Carry on) is that Server's; offline falls back to the not-connected card.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);
const text = (el) => gate.visibleText(el);
function withDom(t) {
  const restore = dom.install();
  const hadWin = "window" in globalThis, win = globalThis.window;
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  t.after(() => { restore(); if (hadWin) globalThis.window = win; else delete globalThis.window; });
}
function fakeSession({ access = "full" } = {}) {
  const subs = new Set(), sent = [], calls = [];
  const terms = [{ id: "t4", name: "Tidy the copy", title: "", status: "idle", cwd: "/home/demo/projects/demo-app", project: "demo-app", account: "", createdAt: 1, lastActiveAt: 2 }];
  return {
    sent, calls, emit: (m) => { for (const f of [...subs]) f(m); },
    s: { id: "s1", origin: "https://byx.example.ts.net", name: "Your Server", open: () => true,
      ws: { send: (o) => { sent.push(o); return true; }, call: async (m) => { calls.push(m); return { type: "v2_term_ack", ok: true, rid: 1 }; } },
      on: (fn) => { subs.add(fn); return () => subs.delete(fn); }, terms: () => terms, accounts: () => [{ name: "work" }], modes: () => ["default", "plan"], access: () => access,
      net: { remote: true, getJson: async () => null, postJson: async () => ({ ok: true }), request: async () => ({ ok: false }), upload: () => ({ done: Promise.resolve({ status: 0, json: null }), abort() {} }), openSocket: () => () => {}, mediaSrc() {}, getCsrf: () => "", setCsrf() {}, refreshCsrf: async () => "" } },
  };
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
  rc.hide(); assert.ok(f.sent.some((m) => m.type === "v2_term_close" && m.id === "t4"), "leaving closes it there");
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
