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

test("two Servers, and this computer, each have a chat with the same id: what is written, attached, said and remembered in one never shows in another", async (t) => {
  withDom(t);
  const { createRemoteChat } = await imp("ui/remoteChat.js"), { pendingFirst } = await imp("lib/termData.js"), { setChatNames } = await imp("lib/group.js"), { createOutbox, createOutboxes } = await imp("lib/outbox.js");
  const wait = () => new Promise((r) => setTimeout(r, 5)), waiting = [], told = [];
  const mk = (id) => { const x = fake({ terms: [{ id: "t1", name: "Chat", title: "", status: "idle", cwd: "/home/demo/app", project: "", account: "", permissionMode: id === "s1" ? "acceptEdits" : "plan", createdAt: 1, lastActiveAt: 2 }], modes: ["default", "acceptEdits", "plan"],
    call: (m) => new Promise((ok) => waiting.push({ id, m, ok })), extra: { id, origin: "https://" + id + ".example.ts.net", name: id, access: () => "full", net: deadNet() } }); return { ...x, s: x.session }; };
  const S = { s1: mk("s1"), s2: mk("s2") }, m = (id) => ({ id, name: id, status: "connected", lastSeen: 1, chats: [{ id: id + "~t1", term: "t1", name: "Chat", status: "idle", cwd: "/home/demo/app", project: "" }] });
  const boxes = createOutboxes((id) => createOutbox({ session: S[id].s, onFail: (x, why, queued) => told.push([id, x, why, queued]), setTimer: () => 1, clearTimer: () => {} }));
  let st = { route: { id: "" }, machines: [m("s1"), m("s2")], projects: [] };
  const rc = createRemoteChat({ getState: () => st, sessionOf: (id) => S[id].s, outboxFor: (id) => boxes.for(id) });
  const show = (id) => { st = { ...st, route: { id: id + "~t1" } }; rc.update(st); }, flash = () => { const f = rc.el.querySelector(".tflash"); return f.hidden ? "" : f.textContent; };
  const PIC = { data: "AAAA", mimeType: "image/png" }, send = async () => { rc.el.querySelectorAll(".sendbtn").find((b) => b.getAttribute("aria-label") === "Send").click(); await wait(); };
  setChatNames(["t1\tMine", "s2~t1\tTheirs"]); pendingFirst.park("t1", { text: "a first message on this computer" }); t.after(() => { setChatNames([]); pendingFirst.clear("t1"); });

  show("s1"); S.s1.emit({ type: "v2_term_snapshot", id: "t1", items: [], truncatedBefore: 0 });
  assert.doesNotMatch(text(rc.el), /a first message on this computer/); assert.ok(pendingFirst.get("t1"), "and this computer's is kept"); assert.doesNotMatch(text(rc.el.querySelector(".chat-head")), /Mine/, "nor this computer's chat name");
  rc.composer.setText("for the first Server"); rc.composer.setPictures([PIC]);
  const agent = () => rc.el.querySelectorAll("button").map((b) => /^Agent: works on the task \((.*)\)/.exec(b.getAttribute("title") || "")).find(Boolean)[1], first = agent();
  show("s2"); assert.notEqual(agent(), first, "the mode Agent goes back to is not the first Server's");
  assert.deepEqual([rc.composer.getText(), rc.composer.pictures().length], ["", 0]); assert.match(text(rc.el.querySelector(".chat-head")), /Theirs/); rc.composer.setText("for the second");
  show("s1"); assert.deepEqual([rc.composer.getText(), rc.composer.pictures().length], ["for the first Server", 1]);
  // sent on the first, which fails once the second is on screen
  await send(); assert.equal(waiting.length, 1); show("s2"); waiting.shift().ok({ type: "v2_term_error", code: "failed", error: "no room" }); await wait();
  assert.equal(flash(), "", "the second says nothing"); assert.deepEqual(told, [["s1", "t1", "no room", false]]); assert.equal(rc.composer.getText(), "for the second");
  show("s1"); assert.equal(flash(), "A message was not sent: no room"); assert.equal(rc.composer.getText(), "for the first Server");
  // sent again, and taken once the second is on screen
  await send(); show("s2"); rc.composer.setText("for the first Server"); waiting.shift().ok({ type: "v2_term_ack", ok: true }); await wait();
  assert.equal(rc.composer.getText(), "for the first Server", "the same words in the second Server's box are its own"); show("s1"); assert.deepEqual([rc.composer.getText(), rc.composer.pictures().length], ["", 0]);
});

test("answers that come once another Server's chat with the same id is on screen are not that chat's: earlier messages, a permission; a banner hidden here is not hidden there", async (t) => {
  withDom(t); const hadLs = Object.getOwnPropertyDescriptor(globalThis, "localStorage"), kept = new Map([["byx.signin.readyHidden", JSON.stringify(["t1"])]]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v); }, removeItem: (k) => { kept.delete(k); } } }); t.after(() => { if (hadLs) Object.defineProperty(globalThis, "localStorage", hadLs); else delete globalThis.localStorage; });
  const realTimeout = globalThis.setTimeout, realFetch = globalThis.fetch; globalThis.setTimeout = (f, ms, ...a) => { const x = realTimeout(f, ms, ...a); if (ms > 100) x.unref(); return x; }; t.after(() => { globalThis.setTimeout = realTimeout; globalThis.fetch = realFetch; });
  globalThis.fetch = async () => ({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ ok: true, accounts: [{ id: "work", signedIn: true }] }) });
  const { createRemoteChat } = await imp("ui/remoteChat.js"), wait = () => new Promise((r) => setTimeout(r, 5)), pages = [], calls = [];
  const term = { id: "t1", name: "Chat", title: "", status: "idle", needs: null, cwd: "/home/demo/app", project: "", account: "work", createdAt: 1, lastActiveAt: 2 };
  const PERM = { status: "needs_you", needs: { kind: "permission", at: 5, message: "Claude needs your permission", question: "Do you want to proceed?", options: [{ n: 1, label: "Yes", choice: "allow_once" }, { n: 2, label: "No", choice: "deny" }] } };
  const mk = (id, x) => fake({ terms: [{ ...term, ...x }], call: (m) => new Promise((ok) => calls.push({ m, ok })), extra: { id, origin: "https://" + id + ".example.ts.net", name: id, access: () => "full", net: { ...deadNet(), getJson: (p) => (String(p).startsWith("/api/v2/voice") ? Promise.resolve(null) : new Promise((ok) => pages.push(ok))) } } });
  const S = { s1: mk("s1", PERM), s2: mk("s2", { signedInAt: 5, live: true }) }, m = (id) => ({ id, name: id, status: "connected", lastSeen: 1, chats: [{ id: id + "~t1", term: "t1", name: "Chat", status: "idle", cwd: "/home/demo/app", project: "" }] });
  let st = { route: { id: "" }, machines: [m("s1"), m("s2")], projects: [] }; const rc = createRemoteChat({ getState: () => st, sessionOf: (id) => S[id].session }), show = (id) => { st = { ...st, route: { id: id + "~t1" } }; rc.update(st); };
  const button = (re) => rc.el.querySelectorAll("button").find((b) => re.test(text(b)));
  show("s1"); S.s1.emit({ type: "v2_term_snapshot", id: "t1", items: [], truncatedBefore: 10 }); button(/earlier item/).click(); button(/^\W*1?\s*Yes/).click(); await wait(); assert.deepEqual([pages.length, calls.length], [1, 1]);
  show("s2"); assert.match(rc.el.querySelectorAll(".tbanners").map((b) => b.textContent).join(), /You're set up/, "hidden for this computer's t1 only");
  calls[0].ok({ type: "v2_term_ack", ok: true }); pages[0]({ ok: true, items: [{ type: "message", id: "u0", role: "user", at: 1, blocks: [{ type: "text", text: "older words of the first Server" }] }], truncatedBefore: 0 }); await wait();
  assert.ok(rc.el.querySelector(".tneeds--done") === null, "no answered card"); assert.doesNotMatch(text(rc.el), /older words of the first Server/);
});

test("each Server's own: a note about a failed send waits for its chat while another Server is on screen; an answered card stays when another Server's answer comes; a note taken back leaves the queue it was put in", async (t) => {
  withDom(t); const { createRemoteChat } = await imp("ui/remoteChat.js"), { createOutbox, createOutboxes } = await imp("lib/outbox.js"), wait = () => new Promise((r) => setTimeout(r, 5));
  const realTimeout = globalThis.setTimeout; globalThis.setTimeout = (f, ms, ...a) => { const x = realTimeout(f, ms, ...a); if (ms > 100) x.unref(); return x; }; t.after(() => { globalThis.setTimeout = realTimeout; });
  const PERM = (at) => ({ status: "needs_you", needs: { kind: "permission", at, message: "Claude needs your permission", question: "Go on?", options: [{ n: 1, label: "Yes", choice: "allow_once" }, { n: 2, label: "No", choice: "deny" }] } });
  const start = (x) => {
    const calls = [], S = {}, m = (id) => ({ id, name: id, status: "connected", lastSeen: 1, chats: [{ id: id + "~t1", term: "t1", name: "Chat", status: "idle", cwd: "/home/demo/app", project: "" }] });
    for (const id of ["s1", "s2"]) S[id] = fake({ terms: [{ id: "t1", name: "Chat", title: "", status: "idle", needs: null, cwd: "/home/demo/app", project: "", account: "", createdAt: 1, lastActiveAt: 2, ...x[id] }], call: (q) => new Promise((ok) => calls.push({ id, q, ok })), extra: { id, origin: "https://" + id + ".example.ts.net", name: id, access: () => "full", net: deadNet() } });
    const boxes = createOutboxes((id) => createOutbox({ session: S[id].session, now: () => 1, setTimer: () => 1, clearTimer: () => {} })); let st = { route: { id: "" }, machines: [m("s1"), m("s2")], projects: [] };
    const rc = createRemoteChat({ getState: () => st, sessionOf: (id) => S[id].session, outboxFor: (id) => boxes.for(id) }), show = (id) => { st = { ...st, route: { id: id + "~t1" } }; rc.update(st); };
    return { rc, calls, boxes, show, send: async (text) => { const ta = rc.el.querySelector("textarea"); ta.value = text; ta.dispatchEvent(dom.makeEvent("input")); dom.key(ta, "Enter"); await wait(); }, yes: async () => { rc.el.querySelectorAll("button").find((b) => /^\W*1?\s*Yes/.test(text(b))).click(); await wait(); } };
  };
  { const p = start({}); p.show("s1"); await p.send("hello"); p.show("s2"); p.calls[0].ok({ type: "v2_term_error", code: "failed", error: "no room" }); await wait(); p.show("s2"); p.show("s1"); assert.equal(p.rc.el.querySelector(".tflash").textContent, "A message was not sent: no room"); }
  { const p = start({ s1: PERM(5), s2: PERM(6) }); p.show("s1"); await p.yes(); p.show("s2"); await p.yes(); assert.deepEqual(p.calls.map((c) => c.id), ["s1", "s2"]);
    p.calls[1].ok({ type: "v2_term_ack", ok: true }); await wait(); assert.ok(p.rc.el.querySelector(".tneeds--done")); p.calls[0].ok({ type: "v2_term_ack", ok: true }); await wait(); p.show("s2"); assert.ok(p.rc.el.querySelector(".tneeds--done"), "still the second's answer"); }
  { const p = start({ s1: PERM(5) }), q = (id) => p.boxes.for(id).queue; p.show("s1"); q("s2").add("t1", { text: "theirs" }); await p.send("not that"); assert.equal(q("s1").size("t1"), 1); p.show("s2"); p.calls[0].ok({ type: "v2_term_error", code: "failed", error: "no" }); await wait(); assert.deepEqual([q("s1").size("t1"), q("s2").list("t1").map((i) => i.text)], [0, ["theirs"]]); }
});

test("a sub-agent of a chat on a Linked Server opens through that Server, also Read only; one without named work shows nothing to press", async (t) => {
  withDom(t);
  const { createRemoteChat } = await imp("ui/remoteChat.js");
  for (const access of ["full", "read"]) {
    const f = fakeSession({ access }), navs = []; f.s.terms()[0].work = [{ id: "a1", use: "u1", kind: "agent", name: "Read the copy", state: "running", startedAt: 1, canOpen: true }];
    let st = { route: { id: "s1~t4" }, machines: [machine()], projects: [] };
    const rc = createRemoteChat({ getState: () => st, sessionOf: () => f.s, nav: (h) => navs.push(h) }); document.body.append(rc.el); rc.update(st);
    assert.match(rc.el.querySelector(".agrow").textContent, /Main chat1 sub-agent/);
    st = { ...st, route: { id: "s1~t4", agent: "a1" } }; rc.update(st);
    const open = f.sent.find((m) => m.type === "v2_term_agent_open"); assert.deepEqual([open.id, open.agent], ["t4", "a1"]);
    f.emit({ type: "v2_term_agent_snapshot", id: "t4", agent: "a1", items: [], truncatedBefore: 0, partial: false, task: "THE-TASK", info: { name: "Read the copy", state: "running", startedAt: 1 } });
    assert.match(text(rc.el.querySelector(".agview")), /THE-TASK/);
    rc.el.querySelector(".agback").click(); assert.deepEqual(navs, ["#/sessions/s1~t4"]);
    assert.equal([...f.sent, ...f.calls].some((m) => /_(send|interrupt|answer|model|mode|stop|attach_image)$/.test(m.type)), false, access);
    rc.hide();
  }
  const old = fakeSession(), rc = createRemoteChat({ getState: () => ({}), sessionOf: () => old.s }), st = { route: { id: "s1~t4" }, machines: [machine()], projects: [] };
  old.s.terms()[0].activity = { subagents: 2, background: 0, monitors: 0 }; rc.update(st);
  assert.equal(rc.el.querySelector(".agrow").hidden, true); assert.match(text(rc.el.querySelector(".chat-head")), /2 sub-agents/); rc.hide();
});
