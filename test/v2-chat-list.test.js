"use strict";
// The chat list redesign and "running includes background work". A Claude chat whose main turn ended while a sub-agent, a background job or a monitor
// still runs counts as running everywhere its status shows, and says what runs ("Running · 1 sub-agent · 2 background jobs"). The server side (the
// ledger read from the session file) is test/v2-activity.test.js; this file is the console: lib/activity.js, lib/chatList.js, the rows and lists that
// read them (termData, fleet, machines, chatRow), the sidebar's groups, chips and tiles, the footer's usage, the phone tabs' sheet and the chat header.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");

const ROOT = path.join(__dirname, "..");
const lib = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const src = (f) => fs.readFileSync(path.join(ROOT, "web", "src", f), "utf8").replace(/\r\n/g, "\n");
const NOW = Date.now(), MIN = 60000;
const DOT = "\u00b7";

test("activity: the counts cleaned, the words (one / many, in a fixed order, joined with a middle dot), and an idle chat with work left is running", async () => {
  const A = await lib("lib/activity.js");
  assert.equal(A.activityOf({}), null); assert.equal(A.activityOf({ activity: null }), null);
  assert.equal(A.activityOf({ activity: { subagents: 0, background: 0, monitors: 0 } }), null, "all zero: nothing runs");
  assert.deepEqual(A.activityOf({ activity: { subagents: "2", background: -1, monitors: 1.7 } }), { subagents: 2, background: 0, monitors: 1 }, "numbers only, whole, never below 0");
  assert.equal(A.activityText({ subagents: 1, background: 0, monitors: 0 }), "1 sub-agent");
  assert.equal(A.activityText({ subagents: 0, background: 2, monitors: 0 }), "2 background jobs");
  assert.equal(A.activityText({ subagents: 0, background: 0, monitors: 1 }), "1 monitor");
  assert.equal(A.activityText({ monitors: 3, subagents: 2, background: 1 }), `2 sub-agents ${DOT} 1 background job ${DOT} 3 monitors`, "the same order every time");
  assert.equal(A.runningText(null), "Running");
  assert.equal(A.runningText({ subagents: 1, background: 0, monitors: 0 }), `Running ${DOT} 1 sub-agent`);
  assert.equal(A.runningText({ subagents: 0, background: 2, monitors: 1 }), `Running ${DOT} 2 background jobs ${DOT} 1 monitor`);
  assert.equal(A.liveStatus({ status: "idle", activity: { monitors: 1 } }), "running");
  assert.equal(A.liveStatus({ status: "idle" }), "idle");
  assert.equal(A.liveStatus({ status: "needs_you", activity: { monitors: 1 } }), "needs_you", "waiting on you wins: the person has to act");
  assert.equal(A.liveStatus({ status: "stopped", activity: { monitors: 1 } }), "stopped");
  assert.ok(!/\u2014/.test(src("lib/activity.js").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "")), "no em dash in the words");
});

test("termData: v2_term_state and v2_term_status carry the activity (and clear it when left out); rows and sessions take it in", async () => {
  const D = await lib("lib/termData.js");
  let list = [{ id: "t1", status: "running", cwd: "/w/app", name: "a" }];
  list = D.reduceTerms(list, { type: "v2_term_state", id: "t1", status: "idle", activity: { subagents: 0, background: 1, monitors: 0 } });
  assert.deepEqual(list[0].activity, { subagents: 0, background: 1, monitors: 0 });
  const row = D.termRows(list)[0];
  assert.equal(row.cstatus, "running", "idle with a background job: the row is running"); assert.equal(row.running, true);
  assert.deepEqual(row.activity, { subagents: 0, background: 1, monitors: 0 });
  const ses = D.termAsSession(list[0]);
  assert.equal(ses.running, true); assert.deepEqual(ses.activity, { subagents: 0, background: 1, monitors: 0 }); assert.equal(ses.status, "idle", "the bridge's own word stays");
  list = D.reduceTerms(list, { type: "v2_term_state", id: "t1", status: "idle" });
  assert.equal(list[0].activity, null, "a state with no activity: the work ended");
  assert.equal(D.termRows(list)[0].cstatus, "idle");
  list = D.reduceTerms(list, { type: "v2_term_status", summary: { id: "t1", status: "idle", activity: { subagents: 1, background: 0, monitors: 0 } } });
  assert.equal(D.termRows(list)[0].cstatus, "running");
  list = D.reduceTerms(list, { type: "v2_term_status", summary: { id: "t1", status: "idle" } });
  assert.equal(list[0].activity, null, "a summary leaves the field out when nothing runs");
});

test("fleet: an idle chat with background work is running, counts as working, and its Now line says what runs; the list takes the activity from the live summaries", async () => {
  const F = await lib("lib/fleet.js"), N = await lib("ui/sidebarNav.js");
  assert.equal(F.terminalStatus({ status: "idle", live: true, activity: { monitors: 1 } }), "running");
  assert.equal(F.terminalStatus({ status: "idle", live: true }), "idle");
  const terms = [{ id: "t1", status: "idle", live: true, cwd: "/w/a" }, { id: "t2", status: "idle", live: true, cwd: "/w/b" }];
  const withA = F.withActivity(terms, [{ id: "t1", activity: { subagents: 1, background: 0, monitors: 0 } }]);
  assert.deepEqual(withA[0].activity, { subagents: 1, background: 0, monitors: 0 }); assert.equal(withA[1].activity, undefined);
  assert.equal(F.withActivity(terms, []), terms, "no summary with activity: the same list");
  const agents = F.buildAgents({ terminals: withA, outside: [] });
  const a1 = agents.find((a) => a.id === "t1");
  assert.equal(a1.status, "running"); assert.deepEqual(a1.activity, { subagents: 1, background: 0, monitors: 0 });
  assert.equal(F.nowText(a1), `Running ${DOT} 1 sub-agent`);
  const st = { sessions: [{ id: "t1", alive: true, cstatus: "running", running: true }, { id: "t2", alive: true, cstatus: "idle" }] };
  assert.equal(N.fleetBadge(st).running, 1, "Fleet's \"N working\" counts it");
});

test("machines and chatRow: a Linked Server's idle chat with work left is running; the chat row carries act for the phone tabs and the header", async () => {
  const M = await lib("lib/machines.js"), C = await lib("lib/chatRow.js");
  const raw = { id: "byx", name: "byx", status: "connected", chats: [{ id: "t5", name: "Remote", cwd: "app", status: "idle", activity: { subagents: 0, background: 0, monitors: 2 } }], archived: [] };
  const machine = M.normalizeMachine(raw);
  const r = M.remoteRows([machine]).find((x) => x.name === "Remote");
  assert.equal(r.cstatus, "running"); assert.deepEqual(r.activity, { subagents: 0, background: 0, monitors: 2 });
  const off = M.normalizeMachine({ ...raw, status: "offline" });
  assert.equal(M.remoteRows([off]).find((x) => x.name === "Remote").activity, null, "a Server out of reach: nothing is known to run");
  const row = C.chatRow({ v2terms: [{ id: "t1", status: "idle", cwd: "/w/app", title: "Mine", activity: { subagents: 1, background: 0, monitors: 0 } }], machines: [] }, "t1");
  assert.equal(row.dot, "running"); assert.deepEqual(row.act, { subagents: 1, background: 0, monitors: 0 });
  assert.equal(C.chatRow({ v2terms: [{ id: "t1", status: "idle", cwd: "/w/app", title: "Mine" }], machines: [] }, "t1").act, null);
});

test("chatList: Running, Needs you, Recent (empty groups left out); Recent cut at max with more; the row's second line; chips; folded groups read back", async () => {
  const L = await lib("lib/chatList.js");
  const c = (i, o = {}) => ({ id: "t" + i, name: "Chat " + i, alive: true, cstatus: "idle", lastAt: NOW - i * MIN, started: NOW - i * MIN, ...o });
  const chats = [c(1), c(2, { cstatus: "running", running: true, activity: { subagents: 0, background: 2, monitors: 0 } }), c(3, { cstatus: "needs_you" }), ...Array.from({ length: 10 }, (_, k) => c(10 + k))];
  const gs = L.chatGroups(chats, { max: 8 });
  assert.deepEqual(gs.map((g) => [g.key, g.name, g.count]), [["running", "Running", 1], ["needs", "Needs you", 1], ["recent", "Recent", 11]]);
  assert.equal(gs[2].chats.length, 8); assert.equal(gs[2].more, 3);
  assert.equal(L.chatGroups(chats, { max: 8, all: true })[2].chats.length, 11, "all: Recent shows every chat");
  assert.deepEqual(L.chatGroups([c(1)]).map((g) => g.key), ["recent"], "only the groups that have chats");
  assert.deepEqual(L.chatGroups(chats, { keep: (s) => s.id === "t3" }).map((g) => g.key), ["needs"], "the filter applies before grouping");
  assert.equal(L.statusLine(chats[1]), `Running ${DOT} 2 background jobs`);
  assert.equal(L.statusLine(chats[2]), "Needs you"); assert.equal(L.statusLine(chats[0]), "Idle");
  assert.equal(L.rowSub(chats[1], "Byx app"), `Byx app ${DOT} Running ${DOT} 2 background jobs`);
  assert.equal(L.rowSub(chats[0], ""), "Idle", "no project: the status alone");
  const chips = L.chatChips([{ key: "/w/a", name: "a" }, { key: "/w/b", name: "b" }, { key: "/w/a", name: "a" }]);
  assert.deepEqual(chips.map((x) => x.label), ["All", "Running", "Needs you", "a", "b"], "one chip per project, once");
  const pk = (s) => (s.id === "t1" ? "/w/a" : "");
  assert.equal(L.chipKeeps("all", chats[0], pk), true); assert.equal(L.chipKeeps("running", chats[1], pk), true); assert.equal(L.chipKeeps("running", chats[0], pk), false);
  assert.equal(L.chipKeeps("needs", chats[2], pk), true); assert.equal(L.chipKeeps("p:/w/a", chats[0], pk), true); assert.equal(L.chipKeeps("p:/w/a", chats[1], pk), false);
  assert.deepEqual([...L.readClosed('["recent","nope"]')], ["recent"]); assert.deepEqual([...L.readClosed("{bad")], []); assert.deepEqual([...L.readClosed(null)], []);
});

test("chatList: pinned chats form the first group, in pin order, never cut, and are left out of the other groups", async () => {
  const L = await lib("lib/chatList.js");
  const c = (id, o = {}) => ({ id, name: id, alive: true, cstatus: "idle", lastAt: NOW, started: NOW, ...o });
  const chats = [c("t1"), c("t2", { cstatus: "running", running: true }), c("t3", { cstatus: "needs_you" }), c("t4", { lastAt: NOW - MIN, started: NOW - MIN }), c("srv~t1", { loc: { id: "srv" } })];
  const ids = (gs) => gs.map((g) => [g.key, g.chats.map((s) => s.id)]);
  const gs = L.chatGroups(chats, { max: 1, pinned: ["srv/t1", "t2", "gone"] });
  assert.deepEqual(ids(gs), [["pinned", ["srv~t1", "t2"]], ["needs", ["t3"]], ["recent", ["t1"]]]);
  assert.deepEqual([gs[0].name, gs[0].count, gs[0].more], ["Pinned", 2, 0]);
  assert.deepEqual(L.chatGroups(chats, { pinned: ["gone"] }), L.chatGroups(chats), "no visible pinned chat: as before");
  assert.deepEqual([...L.readClosed('["pinned","recent","x"]')], ["pinned", "recent"]);
});

test("tiles: a destination's count (Fleet: need you, else working), an extra entry's own count", async () => {
  const N = await lib("ui/sidebarNav.js");
  const fleet = { dest: "fleet" };
  assert.equal(N.navCount(fleet, { sessions: [] }), null, "nothing live: no badge");
  const live = N.navCount(fleet, { sessions: [{ id: "t1", alive: true, cstatus: "running", running: true }, { id: "t2", alive: true, cstatus: "idle" }] });
  assert.deepEqual([live.n, live.kind], [1, "live"]); assert.match(live.title, /2 live . 1 working/);
  const need = N.navCount(fleet, { sessions: [{ id: "t1", alive: true, cstatus: "needs_you" }] });
  assert.deepEqual([need.n, need.kind], [1, "need"]);
  assert.deepEqual(N.navCount({ dest: "library" }, {}), null);
  const own = (st) => (st.n ? { n: st.n, kind: "need", title: st.n + " need you" } : null);
  assert.equal(N.navCount({ dest: "x", count: own }, { n: 1 }).n, 1, "an extra entry gives its own count"); assert.equal(N.navCount({ dest: "x", count: own }, {}), null);
});

// ---- the sidebar itself, in the mini DOM
function browserBits(saved = {}) {
  const store = { ...saved }, listeners = {};
  const prev = { localStorage: globalThis.localStorage, addEventListener: globalThis.addEventListener, getComputedStyle: globalThis.getComputedStyle, requestAnimationFrame: globalThis.requestAnimationFrame };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.addEventListener = (t, f) => { (listeners[t] = listeners[t] || []).push(f); };
  globalThis.getComputedStyle = () => ({ paddingTop: "0" });
  globalThis.requestAnimationFrame = () => 0;
  const doc = globalThis.document, ce = doc.createElement.bind(doc);
  doc.createElement = (t) => { const e = ce(t); if (!e.style.setProperty) e.style.setProperty = (k, v) => { e.style[k] = v; }; if (!e.select) e.select = () => {}; if (!e.blur) e.blur = () => {}; return e; };
  return { store, listeners, restore() { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } } };
}
const chat = (i, o = {}) => ({ id: "t" + i, name: "Chat " + i, cwd: "/w/demo-app", alive: true, cstatus: "idle", lastAt: NOW - i * MIN, started: NOW - i * MIN, ...o });
const baseState = (o = {}) => ({ route: { dest: "sessions", id: "" }, sessions: [], projects: [{ name: "demo-app", path: "/w/demo-app" }, { name: "notes", path: "/w/notes" }], servers: [], earlierChats: [],
  sidebar: { collapsed: [], order: [] }, account: "alice", mode: "server", linked: false, gate: { features: [], mode: "server" }, mux: null, termMax: 0, conn: "open", ...o });
async function build(st, saved) {
  const bits = browserBits(saved);
  const { createSidebar } = await lib("ui/sidebar.js");
  let cur = st;
  const sb = createSidebar({ store: { get: () => cur }, nav() {}, newChat() {}, refreshLists() {}, setLayout: (p) => { cur = { ...cur, sidebar: { ...cur.sidebar, ...p } }; sb.draw(cur); }, createProject() {} });
  sb.draw(cur);
  return { sb, el: sb.el, bits, saved: () => cur.sidebar, set(next) { cur = next; sb.draw(cur); } };
}
const click = (n) => n.dispatchEvent(dom.makeEvent("click"));
const listed = (el) => el.querySelectorAll(".sb-block--recent .srow").map((r) => r.querySelector(".srow-t").textContent);
const heads = (el) => el.querySelectorAll(".sb-ghead").map((b) => b.querySelector(".sb-ghead-t").textContent + " " + b.querySelector(".sb-ghead-n").textContent);

test("sidebar: Running (with a chat whose only work left is a monitor), Needs you, Recent; two-line rows with the status and what runs; a ... menu; the time", async () => {
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1), chat(2, { cstatus: "running", running: true, activity: { subagents: 0, background: 0, monitors: 1 } }), chat(3, { cstatus: "needs_you" }), chat(4, { cwd: "/w/notes" })] }));
  try {
    assert.deepEqual(heads(r.el), ["Running 1", "Needs you 1", "Recent 2"]);
    assert.deepEqual(listed(r.el), ["Chat 2", "Chat 3", "Chat 1", "Chat 4"]);
    const rows = r.el.querySelectorAll(".sb-block--recent .srow");
    assert.equal(rows[0].querySelector(".srow-sub").textContent, `demo-app ${DOT} Running ${DOT} 1 monitor`);
    assert.ok(rows[0].querySelector(".srow-sub").classList.contains("run"));
    assert.equal(rows[3].querySelector(".srow-sub").textContent, `notes ${DOT} Idle`);
    assert.ok(rows.every((x) => x.classList.contains("srow--two") && x.querySelector(".dot") && /\d/.test(x.querySelector(".srow-m").textContent)), "a dot and the time on each");
    const more = rows[2].querySelector(".srow-more");
    assert.equal(more.getAttribute("aria-haspopup"), "menu"); assert.equal(more.getAttribute("aria-label"), "More for Chat 1");
    assert.equal(more.getAttribute("aria-expanded"), "false");
    click(more); assert.equal(more.getAttribute("aria-expanded"), "true", "open: the ... stays shown (sidebar.css)"); assert.ok(document.body.querySelector(".menu"));
    (await lib("components.js")).closeMenu(); assert.equal(more.getAttribute("aria-expanded"), "false", "closed again");
    assert.ok(!/in a tab/.test(rows[2].querySelector(".srow-sub").textContent), "not open in a tab: not said");
  } finally { r.bits.restore(); restore(); }
});

test("sidebar: the pin button and the menu pin and unpin; pinning unfolds Pinned and restores an archived chat; archiving unpins in one save", async () => {
  const restore = dom.install();
  const bits = browserBits({ "byx.v2.sidebar.chatGroupsClosed": '["pinned"]' });
  const { createSidebar } = await lib("ui/sidebar.js"), C = await lib("components.js");
  let cur = baseState({ sessions: [chat(1), chat(2), chat(3, { cstatus: "running", running: true })], sidebar: { collapsed: [], order: [], archived: ["t:t3"] } });
  const saves = [];
  const sb = createSidebar({ store: { get: () => cur }, nav() {}, newChat() {}, refreshLists() {}, createProject() {}, setLayout: (p) => { saves.push(p); cur = { ...cur, sidebar: { ...cur.sidebar, ...p } }; sb.draw(cur); } });
  try {
    sb.draw(cur);
    const row = (n) => sb.el.querySelectorAll(".sb-block--recent .srow").find((x) => x.querySelector(".srow-t").textContent === n);
    const pick = (n, label) => { click(row(n).querySelector(".srow-more")); click(document.body.querySelectorAll(".menu button").find((b) => b.textContent.startsWith(label))); C.closeMenu(); };
    assert.equal(row("Chat 2").querySelector(".srow-pin").getAttribute("aria-label"), "Pin Chat 2");
    click(row("Chat 2").querySelector(".srow-pin"));
    assert.deepEqual(heads(sb.el), ["Pinned 1", "Running 1", "Recent 1"]);
    assert.deepEqual(listed(sb.el), ["Chat 2", "Chat 3", "Chat 1"], "unfolded");
    assert.equal(row("Chat 2").querySelector(".srow-pin").getAttribute("aria-label"), "Unpin Chat 2");
    pick("Chat 3", "Pin");
    assert.deepEqual(saves.at(-1), { pinned: ["t3", "t2"], archived: [] });
    pick("Chat 2", "Archive");
    assert.deepEqual(saves.at(-1), { archived: ["t:t2"], pinned: ["t3"] });
    pick("Chat 3", "Unpin");
    assert.deepEqual(heads(sb.el), ["Running 1", "Recent 1"]);
  } finally { bits.restore(); restore(); }
});

test("sidebar: Pinned with a Linked Server: its chat is told from a local one of the same id, the machine filter and Live only apply, and its pin outlives the Server being away", async () => {
  const restore = dom.install();
  const far = (o = {}) => chat(1, { id: "s1~t1", name: "Far 1", cwd: "~remote/w", loc: { id: "s1", name: "Studio", status: "connected", reach: true }, ...o });
  const st = (sessions, o = {}) => baseState({ sessions, mode: "desktop", linked: true, switching: true, gate: { features: [], mode: "desktop" }, machines: [{ id: "s1", name: "Studio", status: "connected", chats: [], sshHosts: [], projects: [], sync: { on: false, images: true } }], ...o });
  const S = await lib("ui/sidebar.js");
  const r = await build(st([chat(1), chat(2, { alive: false }), far()]));
  const pinsOf = () => r.saved().pinned, groups = (el) => heads(el).join(", ");
  try {
    const row = r.el.querySelectorAll(".sb-block--recent .srow").find((x) => x.querySelector(".srow-t").textContent === "Far 1");
    click(row.querySelector(".srow-pin"));
    assert.deepEqual(pinsOf(), ["s1/t1"]); assert.equal(groups(r.el), "Pinned 1, Recent 2"); assert.deepEqual(listed(r.el), ["Far 1", "Chat 1", "Chat 2"], "the local t1 is not pinned");
    const sidebar = { collapsed: [], order: [], pinned: ["t2", "s1/t1"] };
    r.set(st([chat(1), chat(2, { alive: false })], { sidebar: { ...sidebar, pinned: ["s1/t1"] }, machines: [] }));
    assert.equal(groups(r.el), "Recent 2", "the Server's chats are not known now: no Pinned group");
    click(r.el.querySelectorAll(".sb-block--recent .srow")[0].querySelector(".srow-pin")); assert.deepEqual(pinsOf(), ["t1", "s1/t1"], "its pin is kept through another save");
    r.set(st([chat(1), far({ alive: false, cstatus: "stopped", loc: { id: "s1", name: "Studio", status: "offline", reach: false } })], { sidebar: { ...sidebar, pinned: pinsOf() } }));
    assert.deepEqual(listed(r.el), ["Chat 1", "Far 1"], "offline, with its last copy: still pinned");
    for (const [key, value, want] of [[S.CHATS_FILTER_KEY, "local", ["Chat 2", "Chat 1"]], [S.CHATS_FILTER_KEY, "s1", ["Far 1"]], ["byx.v2.sidebar.liveOnly", "1", ["Far 1", "Chat 1"]]]) {
      const one = await build(st([chat(1), chat(2, { alive: false }), far()], { sidebar }), { [key]: value });
      try { assert.deepEqual(listed(one.el), want, key + " " + value); assert.match(groups(one.el), /^Pinned 1/); } finally { one.bits.restore(); }
    }
  } finally { r.bits.restore(); restore(); }
});

test("sidebar: the old-chats button counts and archives no pinned chat; restoring a chat does not pin it again; new activity leaves the pin order", async () => {
  const restore = dom.install();
  const old = { alive: false, cstatus: "stopped", lastAt: NOW - 90 * 24 * 60 * MIN, started: NOW - 90 * 24 * 60 * MIN };
  const sessions = [chat(1, old), chat(2, old), chat(3, old)], sidebar = { collapsed: [], order: [], pinned: ["t3", "t2"] };
  const r = await build(baseState({ sessions, sidebar }), { "byx.v2.sidebar.closed": '{"archive":false}' });
  try {
    r.set(baseState({ sessions: [chat(1, old), chat(2, { ...old, lastAt: NOW }), chat(3, old)], sidebar }));
    assert.deepEqual(listed(r.el), ["Chat 3", "Chat 2", "Chat 1"], "the newest activity does not move a pin");
    const sweep = r.el.querySelector(".sb-sweep"); assert.match(sweep.textContent, /^Archive 1 old chat /);
    click(sweep); assert.deepEqual(r.saved().archived, ["t:t1"]); assert.deepEqual(r.saved().pinned, ["t3", "t2"]);
    r.set(baseState({ sessions, sidebar: { ...sidebar, archived: ["t:t3"], pinned: ["t2"] } }));
    click(r.el.querySelector(".sb-block--archive .srow .srow-x"));
    assert.deepEqual(r.saved().archived, []); assert.deepEqual(r.saved().pinned, ["t2"]);
  } finally { r.bits.restore(); restore(); }
});

test("sidebar: the search, the chips and Pinned: a pinned chat is filtered like the others and its line still says its status; a fold of Pinned is kept", async () => {
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1), chat(2, { cstatus: "running", running: true }), chat(3), chat(4, { cstatus: "running", running: true })], sidebar: { collapsed: [], order: [], pinned: ["t3", "t2", "gone"] } }));
  try {
    assert.deepEqual(heads(r.el), ["Pinned 2", "Running 1", "Recent 1"]); assert.deepEqual(listed(r.el), ["Chat 3", "Chat 2", "Chat 4", "Chat 1"]);
    assert.match(r.el.querySelectorAll(".sb-block--recent .srow")[1].querySelector(".srow-sub").textContent, /Running/);
    const search = r.el.querySelector(".sb-search"), type = (v) => { search.value = v; search.dispatchEvent(dom.makeEvent("input")); };
    search.dispatchEvent(dom.makeEvent("focus"));
    click(r.el.querySelectorAll(".sb-chip")[1]); assert.deepEqual(heads(r.el), ["Pinned 1", "Running 1"], "the Running chip finds the pinned running chat"); assert.deepEqual(listed(r.el), ["Chat 2", "Chat 4"]);
    click(r.el.querySelectorAll(".sb-chip")[0]); type("Chat 1"); assert.deepEqual(heads(r.el), ["Recent 1"], "no pinned match: no Pinned group");
    type("Chat 3"); assert.deepEqual(heads(r.el), ["Pinned 1"]);
    type(""); click(r.el.querySelector(".sb-ghead--pinned"));
    assert.deepEqual(listed(r.el), ["Chat 4", "Chat 1"]); assert.equal(r.bits.store["byx.v2.sidebar.chatGroupsClosed"], '["pinned"]');
  } finally { r.bits.restore(); restore(); }
});

test("sidebar: a chat open in a tab says so on its second line (not the accent edge); a group folds and the fold is kept; a search shows folded groups' matches", async () => {
  const restore = dom.install();
  const mux = { ids: ["t1", "t2"], groups: [{ u: "t1", chats: ["t1"], active: "t1" }, { u: "t2", chats: ["t2"], active: "t2" }], focus: "t1", tree: null, tabs: {} };
  const r = await build(baseState({ sessions: [chat(1), chat(2), chat(3)], mux }));
  try {
    const rows = r.el.querySelectorAll(".sb-block--recent .srow");
    assert.match(rows[0].querySelector(".srow-sub").textContent, / · in a tab$/, "t1 is open in a tab: said on its second line"); assert.equal(rows[0].querySelector(".srow-tab"), null, "no tab icon by the title");
    assert.ok(!/in a tab/.test(rows[2].querySelector(".srow-sub").textContent));
    assert.match(src("sidebar.css"), /\.srow--two\.srow--split \{ box-shadow: none; \}/, "the words replace the accent edge");
    click(r.el.querySelector(".sb-ghead--recent"));
    assert.deepEqual(listed(r.el), []); assert.equal(r.bits.store["byx.v2.sidebar.chatGroupsClosed"], '["recent"]');
    const search = r.el.querySelector(".sb-search"); search.dispatchEvent(dom.makeEvent("focus")); search.value = "Chat 3"; search.dispatchEvent(dom.makeEvent("input"));
    assert.deepEqual(listed(r.el), ["Chat 3"], "searching opens the folded group's matches");
  } finally { r.bits.restore(); restore(); }
});

test("sidebar: a chat open in a tab says so also when it is the only tab left", async () => {
  const restore = dom.install();
  const one = { ids: ["t1"], groups: [{ u: "t1", chats: ["t1"], active: "t1" }], focus: "t1", tree: null, tabs: {} };
  const r = await build(baseState({ sessions: [chat(1), chat(2)], mux: one }));
  try {
    const row = (n) => r.el.querySelectorAll(".sb-block--recent .srow").find((x) => x.querySelector(".srow-t").textContent === n);
    assert.match(row("Chat 1").querySelector(".srow-sub").textContent, / · in a tab$/, "the only tab"); assert.equal(row("Chat 1").querySelector(".srow-tab"), null, "no tab icon"); assert.equal(row("Chat 1").classList.contains("srow--split"), false, "no split edge");
    assert.ok(!/in a tab/.test(row("Chat 2").querySelector(".srow-sub").textContent));
  } finally { r.bits.restore(); restore(); }
});

test("sidebar: a search finds a chat by its folder's name too (a folder that is not a project), and a project with no chats yet keeps Projects on screen", async () => {
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1), chat(2, { cwd: "/w/scratch-area" })] }));
  try {
    const search = r.el.querySelector(".sb-search"), type = (v) => { search.value = v; search.dispatchEvent(dom.makeEvent("input")); };
    type("scratch-area"); assert.deepEqual(listed(r.el), ["Chat 2"], "the folder's name matches its chat");
    type("demo-app"); assert.deepEqual(listed(r.el), ["Chat 1"], "a project's name too");
    assert.equal(r.el.querySelector(".sb-block--projects"), null, "Projects steps aside: the matches are the list");
    type("notes"); assert.deepEqual(listed(r.el), []);
    const pj = r.el.querySelector(".sb-block--projects"); assert.ok(pj, "a project with no chats that the search names: Projects stays"); assert.match(pj.textContent, /notes/);
  } finally { r.bits.restore(); restore(); }
});

test("sidebar: Escape clears the text first; Escape in the empty box puts the chip back to All and hides the chips", async () => {
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1), chat(2, { cstatus: "running", running: true })] }));
  try {
    const area = r.el.querySelector(".sb-chips"), search = r.el.querySelector(".sb-search"), esc = () => { const e = dom.makeEvent("keydown"); e.key = "Escape"; search.dispatchEvent(e); };
    search.focus(); search.dispatchEvent(dom.makeEvent("focus"));
    click(r.el.querySelectorAll(".sb-chip")[1]); assert.deepEqual(listed(r.el), ["Chat 2"], "Running is on");
    search.value = "chat"; search.dispatchEvent(dom.makeEvent("input"));
    esc(); assert.equal(search.value, "", "the first Escape clears the text"); assert.equal(area.hidden, false, "the chips stay while a chip is on");
    esc(); await new Promise((res) => setTimeout(res, 5));
    assert.equal(area.hidden, true, "the second Escape hides the chips");
    assert.deepEqual(listed(r.el), ["Chat 2", "Chat 1"], "every chat shows again: the chip is back to All");
  } finally { r.bits.restore(); restore(); }
});

test("sidebar: Tab from the search box onto a chip keeps the chips up; they go when the focus leaves them (an empty box, All on)", async () => {
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1), chat(2, { cstatus: "running", running: true })] }));
  try {
    const area = r.el.querySelector(".sb-chips"), search = r.el.querySelector(".sb-search"), wait = () => new Promise((res) => setTimeout(res, 5));
    search.focus(); search.dispatchEvent(dom.makeEvent("focus")); assert.equal(area.hidden, false);
    const chip = r.el.querySelectorAll(".sb-chip")[0]; chip.focus();      // the keyboard moves on to a chip
    search.dispatchEvent(dom.makeEvent("blur")); await wait();
    assert.equal(area.hidden, false, "the focus is on a chip: the chips stay");
    r.el.querySelectorAll(".sb-chip")[0].blur(); area.dispatchEvent(dom.makeEvent("focusout", { bubbles: true })); await wait();
    assert.equal(area.hidden, true, "the focus is gone from the chips and the box: they go");
  } finally { r.bits.restore(); restore(); }
});

test("sidebar: the top keeps the lockup, New chat and the search box; the box in use shows the chips (All, Running, Needs you, one per project); a chip filters; leaving an empty box hides them", async () => {
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1), chat(2, { cstatus: "running", running: true }), chat(3, { cstatus: "needs_you" }), chat(4, { cwd: "/w/notes" })] }));
  try {
    const area = r.el.querySelector(".sb-chips"), search = r.el.querySelector(".sb-search");
    assert.equal(r.el.querySelector(".sb-searchbtn"), null, "no separate search button: the box is always there");
    assert.ok(r.el.querySelector(".sb-top .sb-new"), "New chat across the top, under the lockup"); assert.equal(r.el.querySelector(".sb-toprow .sb-new"), null, "not squeezed into the lockup's row"); assert.ok(r.el.querySelector(".sb-top .sb-toprow .sb-brand"), "the lockup");
    assert.ok(r.el.querySelector(".sb-top .sb-searchwrap .sb-search"), "the search box under New chat");
    assert.equal(area.hidden, true);
    search.dispatchEvent(dom.makeEvent("focus"));
    assert.equal(area.hidden, false, "the box in use shows the chips");
    const chips = () => r.el.querySelectorAll(".sb-chip");
    assert.deepEqual(chips().map((c) => c.textContent), ["All", "Running", "Needs you", "demo-app", "notes"]);
    assert.equal(chips()[0].getAttribute("aria-pressed"), "true");
    click(chips()[1]); assert.deepEqual(listed(r.el), ["Chat 2"]); assert.equal(chips()[1].getAttribute("aria-pressed"), "true");
    assert.equal(r.el.querySelector(".sb-block--projects"), null, "a chip on: Projects steps aside, the matches are the list");
    click(chips()[2]); assert.deepEqual(listed(r.el), ["Chat 3"]);
    click(chips()[4]); assert.deepEqual(listed(r.el), ["Chat 4"], "a project's chip");
    search.value = "nothing like it"; search.dispatchEvent(dom.makeEvent("input"));
    assert.match(r.el.querySelector(".sb-block--recent").textContent, /No chats match this filter\./);
    assert.equal(r.el.textContent.split("No chats match").length - 1, 1, "said once"); assert.doesNotMatch(r.el.textContent, /Nothing matches/, "not twice in other words");
    search.value = ""; search.dispatchEvent(dom.makeEvent("input"));
    click(chips()[0]);
    search.dispatchEvent(dom.makeEvent("blur")); await new Promise((res) => setTimeout(res, 5));
    assert.equal(area.hidden, true, "an empty box with All on: the chips go");
    assert.ok(r.el.querySelector(".sb-block--projects"), "Projects is back");
    assert.deepEqual(listed(r.el), ["Chat 2", "Chat 3", "Chat 1", "Chat 4"], "every chat again");
  } finally { r.bits.restore(); restore(); }
});

test("sidebar: the destinations are one row of icon tiles with a count badge; no handle under them", async () => {
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1, { cstatus: "running", running: true }), chat(2, { cstatus: "needs_you" })] }));
  try {
    const tiles = r.el.querySelectorAll(".sb-nav .nav-tile");
    assert.deepEqual(tiles.map((t) => t.querySelector(".nav-label").textContent), ["Fleet", "Library", "Memory"]);
    assert.ok(tiles.every((t) => t.querySelector(".nav-ic svg")), "each tile has its icon");
    const n = tiles[0].querySelector(".nav-n");
    assert.equal(n.textContent, "1"); assert.equal(n.getAttribute("data-kind"), "need", "a chat needs you: the amber count");
    assert.match(tiles[0].getAttribute("aria-label"), /^Fleet: 1 needs? you/);
    const nav = r.el.querySelector(".sb-nav"); assert.ok(nav.nextSibling.classList.contains("sb-scroll"), "the chat list right under the tiles: no handle");
  } finally { r.bits.restore(); restore(); }
});

test("phone tabs: the Open chats sheet and a tab's title say what runs; the chat header's pill says Running and what runs (source)", async (t) => {
  const restore = dom.install(); t.after(restore);
  const ce = document.createElement; document.createElement = (tag) => { const e = ce.call(document, tag); e.style.setProperty = function (k, v) { this[k] = v; }; return e; };
  const { createPhoneTabs } = await lib("ui/phoneTabs.js");
  const p = createPhoneTabs({ onSelect() {}, onClose() {}, onAdd() {} });
  const terms = [{ id: "t1", title: "Chat 1", status: "idle", cwd: "/w/p1", activity: { subagents: 1, background: 2, monitors: 0 } }, { id: "t2", title: "Chat 2", status: "idle", cwd: "/w/p2" }];
  const mux = { ids: ["t1", "t2"], groups: [{ u: "t1", chats: ["t1"], active: "t1" }, { u: "t2", chats: ["t2"], active: "t2" }], focus: "t2", tree: null, tabs: {} };
  p.update({ v2terms: terms, machines: [], mux }, "t2");
  const tabs = p.el.querySelectorAll("button.ptab");
  assert.equal(tabs[0].getAttribute("title"), `Chat 1 ${DOT} Running ${DOT} 1 sub-agent ${DOT} 2 background jobs`);
  p.el.querySelector("button.ptab-all").click();
  const subs = document.body.querySelectorAll(".pts-s").map((s) => s.textContent);
  assert.match(subs[0], new RegExp(`Running ${DOT} 1 sub-agent ${DOT} 2 background jobs$`)); assert.match(subs[1], /Idle$/);
  terms[0] = { ...terms[0], activity: null }; p.update({ v2terms: terms, machines: [], mux }, "t2");
  assert.equal(p.el.querySelectorAll("button.ptab")[0].getAttribute("title"), "Chat 1", "the work ended: the tab is redrawn");
  const head = src("ui/termHead.js");
  assert.ok(head.includes("runningText(act)") && head.includes("liveStatus(s)"), "the header's pill: Running and what runs, for an idle chat with work left too");
  assert.ok(head.includes("activityText(shownActivity(s))"), "and it is redrawn when the work changes");
});

test("sidebar: right click on a project offers New chat here (where a chat can start there), then its colours", () => {
  const s = require("fs").readFileSync(require("path").join(__dirname, "..", "web", "src", "ui", "sidebarGroups.js"), "utf8");
  assert.match(s, /\.\.\.\(startsHere\(g\) \? \[\{ label: "New chat here", value: "\+new", icon: "plus" \}\]/);
  assert.match(s, /\{ label: "Colour", value: "\+colour"/, "the colours are one item that opens them");
  assert.match(s, /it\.value === "\+new" \? sb\.newChat\(g\.path\)/);
});

test("sidebar: right click on the Spaces head offers New space (opens the same name box as its +)", () => {
  const s = require("fs").readFileSync(require("path").join(__dirname, "..", "web", "src", "ui", "sidebarSpaces.js"), "utf8");
  assert.match(s, /head\._menu = sb\.reorder\(\) \? \[\] : \[\{ label: "New space", icon: "plus", run: \(\) => \{ if \(!adding\) toggleAdding\(\); \} \}\]/);
  const sbs = require("fs").readFileSync(require("path").join(__dirname, "..", "web", "src", "ui", "sidebar.js"), "utf8");
  assert.match(sbs, /const own = Array\.isArray\(sec\._menu\) \? sec\._menu : \[\]/, "one section menu: the head's own actions, then Collapse all / Expand all");
  assert.match(sbs, /pjHead\._menu = \[\{ label: "New project"/);
});
