"use strict";
// The details panel redesign's pure parts and its wiring that is not drawing: lib/detailsView.js (chips, context card, limit tiles, Running now, Chats rows,
// changed-file counts, find, the diff parser), lib/panelActions.js (Compact now, Carry on, New chat in this folder, Copy) and the Files tab (ui/files.js:
// Changed in this folder, the diff view with Back and Use in chat, Find a file, and a server with no such route said plainly).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);
const text = (el) => gate.visibleText(el);
const tick = () => new Promise((r) => setTimeout(r, 0));

test("contextCard: the meter, and the full state from 90% (build choice)", async () => {
  const V = await imp("lib/detailsView.js");
  assert.equal(V.contextCard(null), null);
  assert.deepEqual(V.contextCard({ pct: 19, text: "19% · 38k of 200k" }), { full: false, pct: 19, used: "38k of 200k", tool: "Claude", compact: true, note: "Plenty of room." });
  assert.equal(V.contextCard({ pct: 80, text: "80% · 160k of 200k" }).note, "Getting full. Compact or carry on in a new chat soon.");
  const f = V.contextCard({ pct: 94, text: "94% · 188k of 200k" }); assert.equal(f.full, true); assert.equal(f.note, "Claude will compact soon. A new chat keeps a short summary of this one.");
  // the chat's own tool: its name, and Compact now only where that tool has a /compact (lib/slashCatalog.js)
  assert.match(V.contextCard({ pct: 94, text: "94%" }, "codex").note, /^Codex will compact soon/); assert.equal(V.contextCard({ pct: 94 }, "copilot").tool, "Copilot");
  for (const k of ["claude", "codex", "copilot"]) assert.equal(V.hasCompact(k), true, k + " lists /compact");
  assert.equal(V.CONTEXT_FULL, 90);
});

test("limitTiles: the usage rows as tiles with a plain title and the reset under the number", async () => {
  const V = await imp("lib/detailsView.js");
  assert.deepEqual(V.limitTiles([{ label: "5h", pct: 6, text: "6% · resets 23:40", title: "t" }, { label: "Weekly", pct: 55, text: "55% · resets Wed 19:00" }, { label: "2w", pct: 101, text: "100%" }]),
    [{ title: "5-hour limit", pct: 6, sub: "resets 23:40", hint: "t" }, { title: "Weekly limit", pct: 55, sub: "resets Wed 19:00", hint: "" }, { title: "2w limit", pct: 100, sub: "", hint: "" }]);
  assert.deepEqual(V.limitTiles(null), []);
});

test("runningNow and statusChip: the main turn, then sub-agents, background jobs and monitors from the server's activity counts", async () => {
  const V = await imp("lib/detailsView.js");
  assert.deepEqual(V.runningNow({ status: "idle" }).map((r) => [r.label, r.value]), [["Main turn", "Idle"], ["Sub-agents", "None"], ["Background jobs", "None"], ["Monitors", "None"]]);
  assert.deepEqual(V.runningNow({ status: "running", activity: { subagents: 2, background: 0, monitors: 1 } }).map((r) => r.value), ["Working", "2 running", "None", "1 watching"]);
  assert.deepEqual(V.runningNow({ status: "idle", activity: { subagents: 0, background: 2, monitors: 0 } }).map((r) => r.value), ["Idle", "None", "2 running", "None"]);
  assert.deepEqual(V.runningNow({ status: "needs_you", activity: { subagents: [1, 2], jobs: 3 } }).map((r) => r.value), ["Waiting for you", "2 running", "3 running", "None"]);
  assert.deepEqual(V.runningNow({ status: "running", alive: false }), [{ key: "main", label: "Main turn", value: "Stopped" }]);
  assert.deepEqual(V.runningNow(null), []);
  assert.deepEqual(V.statusChip({ status: "running", activity: { subagents: 1 } }), { kind: "run", text: "Running · 1 sub-agent" });
  assert.deepEqual(V.statusChip({ status: "idle", activity: { subagents: 1, background: 2, monitors: 0 } }), { kind: "run", text: "Running · 1 sub-agent · 2 background jobs" });
  const named = V.runningNow({ status: "idle", activity: { subagents: 1, background: 0, monitors: 0 }, work: [{ kind: "agent" }, { kind: "agent" }, { kind: "job" }] });      // the entries win, so the words agree with the list
  assert.deepEqual(named.map((r) => [r.value, !!r.list]), [["Idle", false], ["2 running", true], ["1 running", false], ["None", false]]);
  assert.equal(V.runningNow({ status: "idle", work: [] })[1].list, true, "the list opens also when none runs"); assert.equal(V.runningNow({ status: "idle" })[1].list, undefined, "an older Server: nothing to press");
  assert.deepEqual(V.statusChip({ status: "failed" }).kind, "err"); assert.deepEqual(V.statusChip({ status: "stopped" }), { kind: "idle", text: "Stopped" });
});

test("overviewChips and shortModel: kind · model, the account, and a red chip for bypass", async () => {
  const V = await imp("lib/detailsView.js");
  assert.deepEqual(["claude-opus-5-5", "claude-sonnet-5-5", "opus", "claude-opus-5", "claude-fable-5-2[1m]", ""].map(V.shortModel), ["Opus 5.5", "Sonnet 5.5", "Opus", "Opus 5", "Fable 5.2", ""]);
  const c = V.overviewChips({ status: "idle", account: "x", acc: "x", model: "claude-opus-5-5", mode: "bypassPermissions" });
  assert.deepEqual(c.map((x) => x.key), ["status", "kind", "account", "mode"]);
  assert.match(c[1].text, / · Opus 5\.5$/); assert.deepEqual([c[3].text, c[3].tone], ["Bypass perms", "err"]);
});

test("otherChatRow, changeCounts, matchesFind", async () => {
  const V = await imp("lib/detailsView.js");
  assert.deepEqual(V.otherChatRow({ status: "running", account: "a" }), { dot: "running", tone: "run", sub: "Running · a" });
  assert.deepEqual(V.otherChatRow({ status: "needs_you" }), { dot: "needs", tone: "need", sub: "Needs you" });
  assert.deepEqual(V.otherChatRow({ status: "stopped", account: "a" }).sub, "Stopped · a");
  assert.deepEqual([{ add: 212, del: 88 }, { add: 6, del: 0 }, { add: 0, del: 3 }, { add: null, del: null }].map(V.changeCounts), ["+212 -88", "+6", "-3", "binary"]);
  assert.equal(V.matchesFind("web/src/ui/Panel.js", "ui panel"), true); assert.equal(V.matchesFind("web/src/app.js", "panel"), false); assert.equal(V.matchesFind("x", ""), true);
});

test("parseDiff: hunks, adds and removes with their line numbers, context, the no-newline note; headers left out", async () => {
  const V = await imp("lib/detailsView.js");
  const rows = V.parseDiff("diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -3,3 +3,3 @@ fn\n keep\n-old\n+new\n same\n\\ No newline at end of file\n");
  assert.deepEqual(rows.map((r) => [r.kind, r.text, r.a, r.b]), [["hunk", "@@ -3,3 +3,3 @@ fn", null, null], ["ctx", "keep", 3, 3], ["del", "old", 4, null], ["add", "new", null, 4], ["ctx", "same", 5, 5], ["note", "No newline at end of file", null, null]]);
  assert.deepEqual(V.parseDiff("Binary files a/p.png and b/p.png differ\n").map((r) => r.kind), ["meta"]);
  assert.deepEqual(V.parseDiff(""), []);
});

function fakeSocket() {
  const sent = [], on = {}, calls = [];
  return { sent, calls, ws: { send: (m) => { sent.push(m); return true; }, call: async (m) => { calls.push(m); return { type: "v2_term_ack", ok: true }; } }, bus: { on: (t, fn) => { on[t] = fn; } }, emit: (t, m) => on[t](m) };
}
test("panelActions: Carry on and New chat here settle with an error when the server's answer never comes (no button stuck on Starting...)", async () => {
  const { createPanelActions } = await imp("lib/panelActions.js");
  const navs = [], a = createPanelActions({ ws: { send: () => true, call: async () => null }, bus: { on() {} }, nav: (x) => navs.push(x), waitMs: 30 });
  const r = await Promise.race([a.newChat({ id: "t1", cwd: "/p", account: "" }), new Promise((res) => setTimeout(() => res("still waiting"), 500))]);
  assert.equal(r.ok, false); assert.match(r.error, /did not answer/);
  const c = await Promise.race([a.carryOn({ id: "t1", account: "" }), new Promise((res) => setTimeout(() => res("still waiting"), 500))]);
  assert.equal(c.ok, false); assert.deepEqual(navs, []);
});

test("panelActions: New chat here starts on the default of the account's own list, not on a built-in row it lacks or cannot use", async () => {
  const { createPanelActions } = await imp("lib/panelActions.js"), L = await imp("lib/modelList.js"), A = await imp("lib/accounts.js"), f = fakeSocket(), a = createPanelActions({ ws: f.ws, bus: f.bus, nav() {} });
  A.setAccounts([{ id: "work", kind: "claude" }, { id: "ds", kind: "api", models: { sonnet: "b-big" }, modelList: ["b-big"] }]);
  try {
    a.newChat({ id: "t1", account: "ds", cwd: "/home/demo/app" }); assert.equal(f.sent[0].model, "b-big", "a provider's own model");
    L.putList("", { type: "v2_models", account: "work", source: "tool", fetchedAt: 1, defaults: [{ id: "sonnet", label: "Sonnet", disabled: true, why: "x" }, { id: "opus", label: "Opus 5.6" }], models: [] });
    a.newChat({ id: "t1", account: "work", cwd: "/home/demo/app" }); assert.equal(f.sent[1].model, "opus");
    for (const m of f.sent) f.emit("v2_term_error", { rid: m.rid, error: "x" });
  } finally { L.forgetLists(); A.setAccounts([]); }
});

test("panelActions: Compact now sends /compact; Carry on and New chat here send one message each and open the chat the server answers with", async () => {
  const { createPanelActions } = await imp("lib/panelActions.js");
  const f = fakeSocket(), went = [], copied = [];
  const a = createPanelActions({ ws: f.ws, bus: f.bus, nav: (h) => went.push(h), clipboard: { writeText: async (t) => { copied.push(t); } } });
  assert.deepEqual(await a.compact("t1"), { ok: true }); assert.deepEqual(f.calls[0], { type: "v2_term_send", id: "t1", text: "/compact" });
  const c = a.carryOn({ id: "t1", account: "work" });
  assert.equal(f.sent[0].type, "v2_term_carry_on"); assert.equal(f.sent[0].id, "t1"); assert.equal(f.sent[0].account, "work");
  f.emit("v2_term_created", { rid: "someone-else", terminal: { id: "t8" } }); f.emit("v2_term_created", { rid: f.sent[0].rid, terminal: { id: "t9" } });
  assert.deepEqual(await c, { ok: true, id: "t9" }); assert.deepEqual(went, ["#/sessions/t9"]);
  const n = a.newChat({ id: "t1", account: "work", cwd: "/home/demo/app" });
  assert.equal(f.sent[1].type, "v2_term_create"); assert.equal(f.sent[1].cwd, "/home/demo/app"); assert.equal(f.sent[1].account, "work");
  f.emit("v2_term_error", { rid: f.sent[1].rid, error: "at capacity" });
  assert.deepEqual(await n, { ok: false, error: "at capacity" });
  assert.equal((await a.newChat({ id: "t1" })).ok, false, "no folder, no new chat");
  assert.deepEqual(await a.copy("/x"), { ok: true }); assert.deepEqual(copied, ["/x"]);
  const off = createPanelActions({ ws: { send: () => false, call: async () => null }, bus: null, nav: () => {} });
  assert.match((await off.carryOn({ id: "t1" })).error, /Not connected/);
});

function fakeNet(routes) {
  const asked = [];
  return { asked, net: { remote: false, request: async (url) => { asked.push(url); const u = new URL("http://x" + url), r = routes(u.pathname, u.searchParams); return { status: r ? r[0] : 404, json: async () => { if (!r || typeof r[1] === "string") throw new Error("not json"); return r[1]; } }; }, mediaSrc() {} } };
}
test("Files tab: Changed in this folder above the tree, a changed file opens its diff (Back, Use in chat), Find a file filters both", async (t) => {
  const restore = dom.install(); t.after(restore);
  const { createFiles } = await imp("ui/files.js");
  const used = [];
  const { net } = fakeNet((p, q) => {
    if (p.endsWith("/files")) return [200, { ok: true, root: "app", entries: [{ name: "src", type: "dir" }, { name: "README.md", type: "file", size: 10 }, { name: "panel.js", type: "file", size: 20 }] }];
    if (p.endsWith("/changes")) return [200, { ok: true, git: true, branch: "main", files: [{ path: "src/a.js", status: "M", add: 2, del: 1 }, { path: "new.txt", status: "A", add: 1, del: 0 }] }];
    if (p.endsWith("/diff")) return [200, { ok: true, path: q.get("path"), status: "M", text: "@@ -1,2 +1,2 @@\n keep\n-old\n+new\n", truncated: false }];
    return null;
  });
  const f = createFiles({ useFile: (r) => used.push(r), net });
  document.body.append(f.el); f.show("t1"); await tick(); await tick(); await tick();
  const s = text(f.el);
  for (const k of ["Changed in this folder", "src/a.js", "+2 -1", "new.txt", "All files", "README.md", "app", "main"]) assert.ok(s.includes(k), "has " + k);
  assert.ok(s.indexOf("Changed in this folder") < s.indexOf("All files"), "the changes come first");
  const find = f.el.querySelector("input.ffind-in"); find.value = "panel"; find.dispatchEvent(dom.makeEvent("input"));
  assert.deepEqual(f.el.querySelectorAll(".ftree .frow-n").map(text), ["panel.js"], "the tree shows only matches"); assert.match(text(f.el), /No changed file matches/);
  find.value = ""; find.dispatchEvent(dom.makeEvent("input"));
  f.el.querySelectorAll("button.fchg")[0].click(); await tick(); await tick();
  assert.deepEqual(f.el.querySelectorAll(".fdl").map((r) => r.className.replace("fdl fdl--", "")), ["hunk", "ctx", "del", "add"]);
  assert.equal(f.el.querySelector(".ffind").hidden, true, "the find box steps aside for the diff");
  f.el.querySelectorAll("button").find((b) => text(b) === "Use in chat").click(); assert.deepEqual(used, ["src/a.js"]);
  f.el.querySelectorAll("button").find((b) => text(b) === "Files").click();
  assert.ok(text(f.el).includes("All files"), "Back returns to the list");
});

test("Files tab: a server with no such route (its JSON 404 with no code, or a plain 404) is said plainly, and an older server without /changes shows no changes section", async (t) => {
  const restore = dom.install(); t.after(restore);
  const { createFiles, fetchJson } = await imp("ui/files.js");
  assert.deepEqual(await fetchJson("/x", fakeNet(() => null).net), { ok: false, code: "no_route", error: "This server cannot show this." }, "a plain 404");
  const { net } = fakeNet(() => [404, { ok: false, error: "not found" }]);      // what an older server's router answers for a route it does not have
  assert.deepEqual(await fetchJson("/api/v2/term/t1/files", net), { ok: false, code: "no_route", error: "This server cannot show this." });
  const f = createFiles({ net }); document.body.append(f.el); f.show("t1"); await tick(); await tick(); await tick();
  const s = text(f.el);
  assert.doesNotMatch(s, /something unexpected/); assert.doesNotMatch(s, /Changed in this folder/); assert.match(s, /This server cannot show this\./); assert.doesNotMatch(s, /not found/);
});

test("Files tab: the changes are read again when the tab comes into view and when a turn ends; an older answer never replaces a newer one; a git that could not answer in full is said", async (t) => {
  const restore = dom.install(); t.after(restore);
  const { createFiles } = await imp("ui/files.js");
  let n = 0, hold = null, partial = "";
  const { net, asked } = fakeNet((p) => {
    if (p.endsWith("/files")) return [200, { ok: true, root: "app", entries: [] }];
    if (p.endsWith("/changes")) { n++; return [200, { ok: true, git: true, branch: "main", files: [{ path: "v" + n + ".txt", status: "A", add: 1, del: 0 }], ...(partial ? { error: partial } : {}) }]; }
    return null;
  });
  const slowNet = { ...net, request: async (url) => { const r = await net.request(url); if (hold && url.includes("/changes")) await hold; return r; } };
  const f = createFiles({ net: slowNet }); document.body.append(f.el);
  const count = () => asked.filter((u) => u.includes("/changes")).length;
  f.show("t1", { status: "running", fresh: true }); for (let i = 0; i < 4; i++) await tick();
  assert.equal(count(), 1); assert.match(text(f.el), /v1\.txt/);
  f.show("t1", { status: "running" }); await tick(); assert.equal(count(), 1, "a redraw alone reads nothing");
  f.show("t1", { status: "idle" }); for (let i = 0; i < 4; i++) await tick();
  assert.equal(count(), 2, "the turn ended"); assert.match(text(f.el), /v2\.txt/);
  f.show("t1", { status: "idle", fresh: true }); for (let i = 0; i < 4; i++) await tick();
  assert.equal(count(), 3, "the tab came into view"); assert.match(text(f.el), /v3\.txt/);
  // a slow git: a read while one is out asks for one more after it, not a second read at once (and not one per redraw)
  let release; hold = new Promise((r) => { release = r; });
  f.show("t1", { fresh: true }); await tick();
  hold = null; f.show("t1", { fresh: true }); f.show("t1", { fresh: true }); for (let i = 0; i < 4; i++) await tick();
  assert.equal(count(), 4, "one read at a time"); release(); for (let i = 0; i < 6; i++) await tick();
  assert.equal(count(), 5, "then one more"); assert.match(text(f.el), /v5\.txt/);
  // another chat comes on screen while a read is out: the first chat's answer is dropped
  hold = new Promise((r) => { release = r; });
  f.show("t1", { fresh: true }); await tick(); hold = null;
  f.show("t2", { status: "idle" }); for (let i = 0; i < 4; i++) await tick();
  assert.match(text(f.el), /v7\.txt/); release(); for (let i = 0; i < 4; i++) await tick();
  assert.match(text(f.el), /v7\.txt/, "the older answer (v6) did not replace it"); assert.doesNotMatch(text(f.el), /v6\.txt/);
  partial = "timeout"; f.show("t2", { fresh: true }); for (let i = 0; i < 4; i++) await tick();
  assert.match(text(f.el), /Git took too long to answer, so this list may be incomplete\./);
});

test("Files tab in split panes: each pane or window body keeps its own last tab, so Files in one and another tab in the next read the changes once; Files again after another tab, or after a gap (the panel closed), reads again", async (t) => {
  const restore = dom.install(); t.after(restore);
  const { createTabContent } = await imp("ui/tabContent.js");
  const { net, asked } = fakeNet((p) => {
    if (p.endsWith("/files")) return [200, { ok: true, root: "app", entries: [] }];
    if (p.endsWith("/changes")) return [200, { ok: true, git: true, branch: "main", files: [] }];
    return null;
  });
  let clock = 1000;
  const tc = createTabContent({ net, now: () => clock });
  const count = () => asked.filter((u) => u.includes("/changes")).length;
  const s = { id: "t1", status: "idle", cwd: "/w/app" }, st = { conn: "open" }, td = { folder: [] };
  const a = document.createElement("div"), b = document.createElement("div");
  const draw = async (tab, body) => { body.textContent = ""; tc.renderTab(tab, body, st, s, td); clock += 1000; for (let i = 0; i < 4; i++) await tick(); };
  await draw("files", a); assert.equal(count(), 1);
  for (let i = 0; i < 5; i++) { await draw("files", a); await draw("terminals", b); }
  assert.equal(count(), 1, "the once-a-second redraws of both panes read nothing more");
  await draw("terminals", a); await draw("files", a); assert.equal(count(), 2, "Files came back into view in pane a");
  clock += 60e3; await draw("files", a); assert.equal(count(), 3, "a pane away for a while (a window on its chat, the panel closed) reads again");
});
