"use strict";
// R8 (spec 6.3, 5.6 items 11 and 14): the chat states. Every reason a terminal chat shows a banner (lib/termData.js failures, lib/fleet.js closed and
// watchdog notes, the sign-in screen, the old-browser restart) maps to one banner kind with today's words; the usage-limit banner offers "Sign in again"
// and never a move; the queued box's actions (Send now, Cancel, Clear all, Retry); the needs-you cards' kinds; a chat on a Linked Server's banners;
// the needs-you toasts; and no private trace in any of them (spec 4).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const src = (f) => fs.readFileSync(path.join(ROOT, "web", "src", f), "utf8");
const withDom = (t) => { const restore = dom.install(); t.after(restore); return globalThis.document; };
const text = (el) => gate.visibleText(el);
const buttons = (el) => el.querySelectorAll("button").map((b) => text(b));
const noTrace = (el, what) => { assert.deepEqual(gate.tracesIn([text(el), ...gate.labels(el)]), [], what + ": no private trace"); };

test("failures: every failure kind is an error banner with its title and the CLI's own message; a usage limit or lost login offers Sign in again, never a move", async () => {
  const D = await imp("lib/termData.js");
  const want = { rate_limit: ["Usage limit reached.", "signin"], auth: ["Not signed in.", "signin"], billing: ["Billing problem.", ""], error: ["The last turn failed.", ""] };
  assert.deepEqual(D.FAILURE_KINDS.slice().sort(), Object.keys(want).sort(), "the list of failure kinds is the one the titles know");
  for (const k of D.FAILURE_KINDS) {
    const b = D.failureBanner({ kind: k, message: "API Error: 529 Overloaded. Try again in a moment." });
    assert.equal(b.kind, "e", k + " is an error"); assert.equal(b.title, want[k][0]); assert.equal(b.action, want[k][1], k + " action");
    assert.equal(b.text, "API Error: 529 Overloaded. Try again in a moment.", "the CLI's message as it is");
    assert.deepEqual(gate.tracesIn([b.title, b.text]), []);
  }
  assert.equal(D.failureBanner({ kind: "something-new", message: "x" }).title, "The last turn failed.", "an unknown kind reads as a failed turn");
  assert.equal(D.failureBanner(null), null);
  assert.equal(D.failureBanner({ kind: "error", message: "y".repeat(400) }).text.length, 300, "capped like today");
});

test("closed and stopped: every reason Byx closes a terminal for (lib/fleet.js closedIdleText) is a stopped banner with today's words and Resume", async () => {
  const D = await imp("lib/termData.js"), F = await imp("lib/fleet.js");
  const tail = "The history below is read from its session file. Resume starts Claude again on alice.";
  const want = {
    "": ["This terminal has no running process.", tail],
    idle: ["Closed (idle), resume to continue.", "Byx closed it after it sat idle. " + tail],
    recycled: ["Closed (idle), resume to continue.", "Byx closed it to make room for a new chat. " + tail],
    memory: ["Closed (memory limit), resume to continue.", "Byx closed it because it used too much memory, or the machine ran short. " + tail],
  };
  assert.deepEqual(D.CLOSED_REASONS, Object.keys(want));
  for (const why of D.CLOSED_REASONS) {
    const s = { status: "stopped", account: "alice", live: false, closedIdle: why ? { why } : null };
    const bs = D.termBanners(s, { who: "Claude" });
    assert.equal(bs.length, 1, why || "no process"); const [b] = bs;
    assert.equal(b.kind, "n", "stopped kind"); assert.equal(b.action, "resume");
    assert.equal(b.title, want[why][0]); assert.equal(b.text, want[why][1]);
    if (why) assert.ok(F.closedIdleText(s).startsWith(b.title.toLowerCase().slice(0, 12)), "the Fleet row's note and the banner say the same: " + F.closedIdleText(s));
    else assert.equal(F.closedIdleText(s), "", "no Byx note on a row that simply has no process");
  }
  assert.equal(D.termBanners({ status: "stopped", closedIdle: null }, { who: "Codex" })[0].text, "The history below is read from its session file. Resume starts Codex again.", "no account: no 'on'");
});

test("watchdog, sign-in screen and the old-browser restart: needs-you banners with today's words, in the order the chat shows them", async () => {
  const D = await imp("lib/termData.js"), F = await imp("lib/fleet.js");
  const t = { status: "running", live: true, memWarn: { rss: 3.4 * 1024 ** 3, max: 4 * 1024 ** 3 } };
  const mem = F.memWarnText(t); assert.ok(mem);
  const [m] = D.termBanners(t, { mem });
  assert.deepEqual([m.kind, m.title, m.text], ["need", "Near its memory limit.", mem]);
  assert.deepEqual(D.termBanners({ ...t, status: "stopped" }, { mem }).map((b) => b.key), ["stopped"], "a stopped terminal shows no memory warning");
  for (const [kind, how] of [["claude", "sign in (or type /login)"], ["codex", "choose how to sign in"], ["copilot", "type /login"]]) {
    const [b] = D.termBanners({ status: "idle", live: true, needsLogin: true }, { kind });
    assert.deepEqual([b.kind, b.title, b.action], ["need", "This account is not signed in.", "terminal"]);
    assert.equal(b.text, "Open the Terminal tab and " + how + ". The login stays in this account's own folder.");
  }
  assert.deepEqual(D.termBanners({ status: "needs_you", live: true, needsLogin: true, needs: { kind: "startup" } }), [], "the startup card already says it");
  const [r] = D.termBanners({ status: "idle", live: true, browserRestart: true });
  assert.deepEqual([r.kind, r.title], ["need", "Restart this chat to use its browser."]);
  const all = D.termBanners({ status: "failed", live: true, needsLogin: true, browserRestart: true, memWarn: t.memWarn, failure: { kind: "auth", message: "401" } }, { mem });
  assert.deepEqual(all.map((b) => b.key), ["failure", "login", "mem", "restart"]);
  for (const b of all) assert.ok(["e", "need", "i", "n"].includes(b.kind), "a kind banner() knows");
});

const { fakeSession } = require("./helpers/fake-session.js");
/** A chat view context like termView.js gives its parts. */
function ctx(sum, o = {}) {
  let s = sum; const calls = [], navs = [], flashes = [];
  const v = { summary: () => s, who: () => "Claude", id: () => "t1", key: () => "t1", changed: () => true, setTab: (x) => calls.push(["tab", x]), nav: (x) => navs.push(x), flash: (k, x) => flashes.push([k, x]),
    call: async (m) => { calls.push(["call", m.type]); return { type: "v2_term_ack" }; }, errText: (r) => (r && r.error) || "error", redraw() {},
    session: fakeSession({ call: (m, ms) => { calls.push(["ws", m, ms]); return o.reply ? o.reply(m) : { type: "v2_term_ack" }; } }).session, queue: o.queue };
  return { v, set: (x) => { s = x; }, calls, navs, flashes };
}

test("termBanners.js draws each banner with components.js banner(): its kind, the button that fixes it, and Sign in again opens the account's sign-in chat at its Terminal tab", async (t) => {
  const document = withDom(t);
  const { createTermBanners } = await imp("ui/termBanners.js");
  const c = ctx({ id: "t1", status: "failed", account: "alice", live: true, failure: { kind: "rate_limit", message: "You've hit your limit · resets 3pm" } },
    { reply: (m) => ({ type: "v2_term_created", rid: m.rid, terminal: { id: "t9" } }) });
  const host = document.createElement("div");
  const bv = createTermBanners(c.v, { banners: host });
  bv.draw(c.v.summary());
  const b = host.querySelector(".banner");
  assert.equal(b.dataset.kind, "e"); assert.ok(b.classList.contains("tbanner--failure"));
  assert.match(text(b), /Usage limit reached\. You've hit your limit · resets 3pm/);
  assert.deepEqual(buttons(host), ["Sign in again"], "one way out, and no move or limit offer");
  noTrace(host, "usage-limit banner");
  host.querySelector("button").click();
  await new Promise((r) => setTimeout(r, 0));
  const ws = c.calls.find((x) => x[0] === "ws");
  assert.equal(ws[1].type, "v2_term_create"); assert.equal(ws[1].account, "alice"); assert.equal(ws[1].project, "~", "in the home folder, as Settings › Accounts does");
  assert.deepEqual(c.navs, ["#/sessions/t9?tab=term"]);

  c.set({ id: "t1", status: "stopped", account: "alice", closedIdle: { why: "memory" } }); bv.draw(c.v.summary());
  assert.equal(host.querySelector(".banner").dataset.kind, "n"); assert.deepEqual(buttons(host), ["Resume"]);
  host.querySelector("button").click(); await new Promise((r) => setTimeout(r, 0));
  assert.ok(c.calls.some((x) => x[0] === "call" && x[1] === "v2_term_resume"));

  c.set({ id: "t1", status: "idle", account: "alice", live: true, needsLogin: true }); bv.draw(c.v.summary());
  assert.equal(host.querySelector(".banner").dataset.kind, "need"); assert.deepEqual(buttons(host), ["Open Terminal"]);
  host.querySelector("button").click(); assert.ok(c.calls.some((x) => x[0] === "tab" && x[1] === "term"));

  c.set({ id: "t1", status: "idle", live: true }); bv.draw(c.v.summary());
  assert.equal(host.childNodes.length, 0); assert.equal(host.hidden, true, "no banner, no box");
});

test("queued box: Queued (N) with the hint, Send now (stops the turn while it runs), Cancel per item, Clear all and Retry", async (t) => {
  const document = withDom(t);
  const { createFollowUps } = await imp("ui/termFollowUps.js");
  const { createOutbox } = await imp("lib/outbox.js");
  const box0 = createOutbox({ session: fakeSession({ open: false, call: (m, ms) => c.v.session.call(m, ms) }).session, setTimer: () => 0 }), queue = box0.queue;
  const c = ctx({ id: "t1", status: "running" }, { queue }); c.v.outbox = () => box0;
  const host = document.createElement("div");
  c.v.redraw = () => fu.draw();
  const fu = createFollowUps(c.v, { queueHost: host });
  queue.add("t1", { text: "also add the setting to the Server site" }); queue.add("t1", { text: "and match this screenshot", images: [{ data: "x", mimeType: "image/png" }] });
  fu.draw();
  const box = host.querySelector(".queued");
  assert.ok(box && box.classList.contains("tqueue"));
  assert.match(text(box), /^Queued \(2\) Sent when Claude finishes, while this window is open\./);
  assert.match(text(box), /\[1 image\] and match this screenshot/);
  assert.deepEqual(buttons(box), ["Clear all", "Send now", "Cancel", "Send now", "Cancel"]);
  assert.equal(box.querySelector(".tqueue-n").getAttribute("title"), "Stop Claude's current turn and send this now");
  // Cancel the second
  box.querySelectorAll(".tqueue-c")[1].click();
  assert.equal(queue.size("t1"), 1); assert.match(text(host), /Queued \(1\)/);
  // Send now: forced while running
  host.querySelector(".tqueue-n").click(); await new Promise((r) => setTimeout(r, 0));
  const ws = c.calls.find((x) => x[0] === "ws");
  assert.equal(ws[1].type, "v2_term_send"); assert.equal(ws[1].force, true, "the server stops the turn first"); assert.equal(queue.size("t1"), 0, "acknowledged: gone");
  // a failed one shows Retry; Clear all empties the box
  queue.add("t1", { text: "one" }); const it = queue.list("t1")[0]; queue.begin("t1", it.qid); queue.fail("t1", it.qid, "the server did not answer");
  fu.draw();
  assert.ok(buttons(host).includes("Retry")); assert.match(text(host), /This message was not sent: the server did not answer/);
  host.querySelectorAll("button").find((b) => text(b) === "Retry").click();
  assert.equal(queue.list("t1")[0].error, "", "Retry clears the error so the queue goes on");
  host.querySelector(".tqueue-clr").click();
  assert.equal(queue.size("t1"), 0); assert.equal(host.hidden, true);
  fu.draw(); c.set({ id: "t1", status: "idle" }); fu.draw();
});

test("needs-you cards: a permission, plan, review or startup is the warn card [.ask]; a question form is the info card [.qform]; both show the dot, title and time", async () => {
  const s = src("ui/termNeeds.js"), css = src("chat.css");
  assert.ok(s.includes('class: "tneeds " + (isForm ? "qform" : "ask")'));
  assert.ok(s.includes('h("div", { class: "tneeds-h askh" }, h("span", { class: "dot dot--needs" }), h("b", null, nv.title)'));
  assert.ok(s.includes('relTime(at) === "now" ? "just now"'));
  assert.match(css, /\.tneeds \{[^}]*border: 1px solid var\(--warn\);[^}]*background: var\(--warnbg\)/);
  assert.match(css, /\.tneeds\.qform \{ border-color: var\(--info\); background: var\(--infobg\); \}/);
  assert.match(css, /\.tneeds-t \{[^}]*color: var\(--tx2\)/, "the time is --tx2 (--tx3 is under 4.5:1 on the dark --warnbg)");
  const f = src("ui/termForm.js");
  for (const w of ['"Read the plan"', '"Send answer"', '"Answer in Terminal"', '"Open Terminal"']) assert.ok(f.includes(w), w);
  assert.ok(src("ui/composer.js").includes('"Deny and send"'));      // the permission card (test/v2-perm-card.test.js)
});

test("a chat on a Linked Server: each connection state is one banner kind with today's words and its one action", async () => {
  const D = await imp("lib/termData.js");
  const now = Date.UTC(2026, 0, 2, 9, 30);
  const m = (o) => ({ id: "s1", name: "Your Server", status: "connected", lastSeen: now - 3600e3, chats: [], ...o });
  const cases = [
    [m({ status: "reconnecting" }), "need", "retry", "Lost Your Server. Reconnecting… The chat keeps running there; nothing is lost."],
    [m({ status: "offline" }), "n", "again", /^Your Server is offline · last seen .+\. Showing the last copy, read only\. It may still be running there\.$/],
    [m({ status: "offline", problem: "Update this app to 1.4 to use this Server." }), "e", "check", "Update this app to 1.4 to use this Server. Showing the last copy, read only."],
    [m({ status: "revoked" }), "e", "link", "This Server removed this device. Link it again to see its chats here."],
  ];
  for (const [mm, kind, action, words] of cases) {
    const bs = D.remoteBanners(mm, now); assert.equal(bs.length, 1, mm.status);
    assert.equal(bs[0].kind, kind, mm.status); assert.equal(bs[0].action, action);
    if (typeof words === "string") assert.equal(bs[0].text, words); else assert.match(bs[0].text, words);
  }
  assert.deepEqual(D.remoteBanners(m({}), now), [], "connected: no banner");
  assert.deepEqual(D.remoteBanners(m({ note: "This Server runs a newer Byx." }), now).map((b) => b.kind), ["i"], "a quiet note while connected");
});

test("remoteChat.js: the banner is banner() with the server icon and its button; offline dims the last copy and the composer says why it is off", async (t) => {
  const document = withDom(t);
  const { createRemoteChat } = await imp("ui/remoteChat.js");
  let st = { route: { id: "s1~t1" }, machines: [{ id: "s1", name: "Your Server", status: "reconnecting", lastSeen: 1, chats: [{ id: "s1~t1", term: "t1", name: "Tidy the copy", status: "running", cwd: "/home/demo/projects/demo-app", project: "demo-app" }] }] };
  const retries = [], pairs = [];
  const rc = createRemoteChat({ getState: () => st, retry: (id) => retries.push(id), pairAgain: () => pairs.push(1) });
  rc.update(st);
  const b = rc.el.querySelector(".rchat-banners .banner");
  assert.ok(b, "a banner"); assert.equal(b.dataset.kind, "need"); assert.ok(b.querySelector(".banner-ic svg, .banner-ic .ic, .banner-ic *"), "an icon");
  assert.deepEqual(buttons(b), ["Retry now"]); b.querySelector("button").click(); assert.deepEqual(retries, ["s1"]);
  assert.ok(rc.el.querySelector(".rchat").classList.contains("rchat--off"));
  assert.match(text(rc.el.querySelector(".rchat-composer")), /Can't send: Your Server is not connected/);
  st = { ...st, machines: [{ ...st.machines[0], status: "revoked" }] }; rc.update(st);
  const r = rc.el.querySelector(".rchat-banners .banner"); assert.equal(r.dataset.kind, "e"); assert.deepEqual(buttons(r), ["Link again"]);
  r.querySelector("button").click(); assert.equal(pairs.length, 1);
  st = { ...st, machines: [{ ...st.machines[0], status: "connected" }] }; rc.update(st);
  assert.equal(rc.el.querySelector(".rchat-banners .banner"), null); assert.ok(!rc.el.querySelector(".rchat").classList.contains("rchat--off"));
  assert.match(text(rc.el), /This chat runs on Your Server: its terminal, files and CLI login are all there\./);
  assert.match(text(rc.el.querySelector(".rchat-composer")), /Can't answer a preview Server from here/, "no session (the dev flag's made-up Servers): it says so");
  noTrace(rc.el, "remote chat");
});

test("needs-you toasts are the toast() card: Open / Open beside, newest on top, at most three; a notice stays and has no buttons", async (t) => {
  withDom(t);
  const { createMachineToasts } = await imp("ui/machineToasts.js");
  const opened = [], beside = [];
  const mt = createMachineToasts({ open: (id) => opened.push(id), beside: (id) => beside.push(id) });
  const m = { id: "s1", name: "Your Server" };
  mt.add(["a", "b", "c", "d"].map((x) => ({ machine: m, chat: { id: x, name: "Chat " + x } })), ["c"]);
  const cards = mt.el.querySelectorAll(".mtoast");
  assert.deepEqual(cards.map((c) => text(c.querySelector(".mtoast-t"))), ["Chat d needs you", "Chat b needs you", "Chat a needs you"], "newest first, none for the one on screen");
  assert.deepEqual(buttons(cards[0]), ["", "Open", "Open beside"], "dismiss (icon), Open, Open beside");
  cards[0].querySelectorAll("button")[1].click(); assert.deepEqual(opened, ["d"]);
  mt.el.querySelector(".mtoast").querySelectorAll("button")[2].click(); assert.deepEqual(beside, ["b"]);
  mt.notice({ key: "start", from: "Your Server", title: "Chat not started", text: "Your Server is not connected, so a chat can't start there." });
  const n = mt.el.querySelector(".mtoast--note");
  assert.equal(n.getAttribute("role"), "status"); assert.match(text(n), /Chat not started Your Server is not connected/);
  mt.prune(() => false); assert.ok(mt.el.querySelector(".mtoast--note"), "a notice stays until dismissed");
  noTrace(mt.el, "toasts");
});

test("a message that was not sent: the notice says which kind, which chat and where; it goes when that chat is opened, not when it is already on screen", async (t) => {
  withDom(t); const { createMachineToasts } = await imp("ui/machineToasts.js"), mt = createMachineToasts({ open() {}, beside() {} }), cards = () => mt.el.querySelectorAll(".mtoast--note").map((c) => [c.querySelector(".grow"), c.querySelector(".mtoast-t"), c.querySelector(".mtoast-p")].map((x) => (x ? x.textContent : "")));
  mt.notSent({ chat: "t1", name: "Tidy up", why: "no room", queued: false }); assert.deepEqual(cards(), [["Message", "A message was not sent: Tidy up", "no room"]]);
  mt.notSent({ chat: "t1", why: "no room", queued: true }); assert.deepEqual(cards(), [["Queued message", "A queued message was not sent", "no room"]], "one card a chat");
  mt.notSent({ chat: "s1~t1", server: "Your Server", name: "Copy", why: "busy", queued: true }); assert.deepEqual(cards()[0], ["Your Server", "A queued message was not sent: Copy", "busy"]);
  mt.notice({ key: "start", from: "Your Server", title: "Can't start", text: "" }); mt.clear();
  mt.notSent({ chat: "t1", why: "a", queued: false }); mt.opened(["t2", "s1~t1"]); assert.equal(cards().length, 1); mt.opened(["t2", "t1"]); assert.equal(cards().length, 0, "opened");
  mt.notSent({ chat: "t1", why: "a", queued: false, here: true }); mt.opened(["t1"]); assert.equal(cards().length, 1, "its Terminal tab is on screen"); mt.opened([]); mt.opened(["t1"]); assert.equal(cards().length, 0, "left and opened again");
  mt.notice({ key: "start", from: "Your Server", title: "Can't start", text: "" }); mt.opened(["t1"]); assert.equal(cards().length, 1, "a notice about no chat stays");
  let wrote = 0; Object.defineProperty(mt.el.style, "bottom", { configurable: true, get: () => "", set() { wrote++; } }); mt.place(); mt.place(); assert.equal(wrote, 0, "the same place is not written again");
});

test("chat states stylesheet: only tokens for colours, 44 px targets at 899 px and below, and the rchat rules live in chat.css", () => {
  const css = src("chat.css");
  const mob = css.slice(css.indexOf("@media (max-width: 899px)"));
  assert.match(mob, /\.tbanners \.banner\[data-kind\] \.btn \{[^}]*min-height: 44px/);
  assert.match(mob, /\.mtoast-row \.btn \{[^}]*min-height: 44px/);
  assert.match(mob, /\.tqueue-h \.btn, \.tqueue-c, \.tqueue-n \{ min-height: 44px; \}/);
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(css.replace(/\/\*[\s\S]*?\*\//g, "")), "no raw colours");
  assert.ok(css.includes(".rchat-composer.off { background: var(--bg2); border-style: dashed; }"));
  assert.ok(!src("sidebar.css").includes(".rchat-"), "moved out of sidebar.css");
});
