"use strict";
// What shows now (web/src/lib/showing.js): the decisions the page's draw applies, as plain functions of the app state: the screen for a route or the
// step to take first, the details panel and its slide-over, and the browser tab's title.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

const term = (id, o = {}) => ({ id, status: "idle", title: "Chat " + id, cwd: "/w/demo", ...o });
async function kit() {
  const S = await lib("showing.js"), M = await lib("mux.js"), G = await lib("group.js"), MA = await lib("machines.js");
  const base = (hash, o = {}) => ({ route: G.parseRoute(hash), mux: M.emptyMux(), v2terms: [term("t1"), term("t2"), term("t3")], termsLoaded: true, switching: false, machines: [], machinesLoaded: false,
    panelTabs: { def: [], chats: {} }, panel: true, splitPanel: false, earlierChats: [], synced: { devices: [], records: [] }, ...o });
  const two = M.open(M.emptyMux(), "t2", "t1");      // two windows: t1 and t2, t2 focused
  const studio = MA.normalizeMachines([{ id: "studio", name: "Studio", baseUrl: "https://studio.example", status: "connected", level: 1, minLevel: 1, chats: [{ id: "t1", name: "Remote", status: "needs_you" }] }]);
  return { S, M, G, MA, base, two, studio };
}

test("the screen for each destination; a destination that moved replaces the address", async () => {
  const { S, base } = await kit();
  const key = (hash, o) => S.whatShows(base(hash, o)).key;
  assert.equal(key("#/new"), "fresh"); assert.equal(key("#/sessions/t1"), "term"); assert.equal(key("#/settings/general"), "settings"); assert.equal(key("#/changelog"), "changelog");
  assert.equal(key("#/fleet"), "fleet"); assert.equal(key("#/library"), "library"); assert.equal(key("#/memory"), "memory", "Memory is a screen of its own"); assert.equal(key("#/flows"), "flows");
  assert.equal(key("#/earlier/abc"), "earlier"); assert.equal(key("#/synced/abc"), "synced");
  assert.equal(S.whatShows({ ...base("#/new"), route: { dest: "srv", id: "studio", sub: "usage" } }).key, "srv"); assert.equal(S.whatShows({ ...base("#/new"), route: { dest: "nowhere", id: null } }).key, "soon");
  assert.deepEqual(S.whatShows(base("#/security")), { replace: "#/settings/approvals" }, "#/security is Settings, Approvals and audit: the address bar is replaced, then it draws again");
  const off = S.whatShows(base("#/fleet"));
  assert.deepEqual(off.onScreen, [], "no chat is on screen on another page"); assert.equal(off.phoneTabs, false); assert.equal(off.last, null); assert.equal(off.mux, undefined);
});

test("Sessions with no chat chosen: the one open last, else the first live one, else New chat; nothing is decided before the list arrived", async () => {
  const { S, base } = await kit();
  assert.deepEqual(S.whatShows(base("#/sessions"), { last: () => "t2" }), { replace: "#/sessions/t2" });
  assert.deepEqual(S.whatShows(base("#/sessions", { v2terms: [term("t1", { status: "stopped" }), term("t2")] }), { last: () => "gone" }), { replace: "#/sessions/t2" }, "the first that is not stopped");
  assert.deepEqual(S.whatShows(base("#/sessions", { v2terms: [term("t1", { status: "stopped" })] })), { replace: "#/sessions/t1" }, "only stopped ones: the first");
  assert.deepEqual(S.whatShows(base("#/sessions", { v2terms: [] })), { replace: "#/new" });
  assert.deepEqual(S.whatShows(base("#/sessions/old-bookmark")), { replace: "#/sessions/t1" }, "an id that is not a chat's");
  const early = S.whatShows(base("#/sessions", { termsLoaded: false, v2terms: [] }));
  assert.equal(early.replace, undefined); assert.equal(early.key, "term", "the chat screen waits for the list");
  let asked = 0; S.whatShows(base("#/sessions/t1"), { last: () => { asked++; return ""; } }); assert.equal(asked, 0, "the last chat is only read when it is needed");
});

test("one chat: it is on screen and remembered as the last one; one click on a sidebar row opens it in preview first", async () => {
  const { S, M, base } = await kit();
  const d = S.whatShows(base("#/sessions/t1"), { prevRouteId: "t1" });
  assert.deepEqual(d, { key: "term", last: "t1", onScreen: ["t1"], phoneTabs: false });
  const asked = [];
  const p = S.whatShows(base("#/sessions/t2"), { prevRouteId: "t1", takePreview: (id) => { asked.push(id); return true; } });
  assert.deepEqual(asked, ["t2"], "the mark is taken once, for the chat the route names");
  assert.equal(p.mux.preview, "t2"); assert.equal(p.to, "", "the windows change, the page stays"); assert.equal(p.last, "t2"); assert.equal(p.onScreen, undefined, "nothing is drawn before the windows changed");
  const again = S.whatShows(base("#/sessions/t2", { mux: p.mux }), { prevRouteId: "t2", takePreview: () => { throw new Error("the route did not change"); } });
  assert.equal(again.key, "term"); assert.equal(again.mux, undefined);
  const kept = S.whatShows(base("#/sessions/t3", { mux: M.soloPreview(M.emptyMux(), "t2", true) }), { prevRouteId: "t2" });
  assert.equal(kept.mux.preview, "", "opened another way: the preview mark of the chat before it goes");
});

test("two or more chats open: side by side from 600 px (key mux), one chat with the phone tabs under it", async () => {
  const { S, base, two } = await kit();
  const wide = S.whatShows(base("#/sessions/t2", { mux: two }), { prevRouteId: "t2" });
  assert.equal(wide.key, "mux"); assert.deepEqual(wide.onScreen, ["t1", "t2"], "the active tab of every window counts as viewed"); assert.equal(wide.phoneTabs, false);
  const phone = S.whatShows(base("#/sessions/t2", { mux: two }), { prevRouteId: "t2", phone: true });
  assert.equal(phone.key, "term", "the split view itself is wide-only"); assert.deepEqual(phone.onScreen, ["t2"]); assert.equal(phone.phoneTabs, true);
  assert.equal(S.whatShows(base("#/sessions/t1"), { prevRouteId: "t1", phone: true }).phoneTabs, false, "one chat open: no strip");
  assert.equal(S.whatShows(base("#/fleet", { mux: two }), { phone: true }).phoneTabs, false, "not on a page that is not a chat");
  assert.equal(S.whatShows(base("#/new", { mux: two }), { phone: true }).key, "fresh", "New chat is not a window");
});

test("the windows follow the route and a chat that is gone closes its window, on a phone too; the windows change before anything draws", async () => {
  const { S, M, base, two } = await kit();
  for (const phone of [false, true]) {
    const f = S.whatShows(base("#/sessions/t3", { mux: two }), { prevRouteId: "t2", phone });
    assert.ok(M.allIds(f.mux).includes("t3"), "a chat opened from the sidebar or a link joins the focused window"); assert.equal(f.mux.focus, "t3"); assert.equal(f.to, ""); assert.equal(f.onScreen, undefined);
    const gone = S.whatShows(base("#/sessions/t2", { mux: two, v2terms: [term("t1")] }), { prevRouteId: "t2", phone });
    assert.equal(M.isMulti(gone.mux), false, "its window closed and the split ended"); assert.equal(gone.to, "t1", "the page moves to the chat that is left");
  }
  const three = M.open(two, "t3", "t2"), some = S.whatShows(base("#/sessions/t3", { mux: three, v2terms: [term("t1"), term("t3")] }), { prevRouteId: "t3" });
  assert.deepEqual(M.allIds(some.mux), ["t1", "t3"]); assert.equal(some.to, "t3", "two are left: the split stays, and the page is on the chat that has the focus");
  const wait = S.whatShows(base("#/sessions/t2", { mux: two, v2terms: [], termsLoaded: false }), { prevRouteId: "t2" });
  assert.equal(wait.key, "mux", "nothing closes before the chat list arrived"); assert.equal(wait.mux, undefined);
  const hid = S.whatShows(base("#/sessions/t2", { mux: M.openPanel(two, "t1", "files", "t2", "r"), panelTabs: { def: [], chats: { t1: ["files"] } } }), { prevRouteId: "t2" });
  assert.deepEqual(M.allIds(hid.mux), ["t1", "t2"], "a panel window of a tab just hidden closes");
});

test("a Linked Server's chat: its own screen while Server switching is on; its window waits for the Server only until the first push", async () => {
  const { S, M, base, studio } = await kit();
  const remote = S.whatShows(base("#/sessions/studio~t1", { switching: true, machines: studio, machinesLoaded: true }), { prevRouteId: "studio~t1" });
  assert.equal(remote.key, "remote"); assert.equal(remote.last, null, "only a chat of this computer is remembered as the last one open"); assert.deepEqual(remote.onScreen, ["studio~t1"]);
  const inSplit = S.whatShows(base("#/sessions/studio~t1", { switching: true, machines: studio, machinesLoaded: true, mux: M.open(M.emptyMux(), "studio~t1", "t1") }), { prevRouteId: "studio~t1" });
  assert.equal(inSplit.key, "mux"); assert.equal(inSplit.last, null, "in the split view too");
  assert.deepEqual(S.whatShows(base("#/sessions/studio~t1")), { replace: "#/sessions/t1" }, "switching off: not a chat here");
  const mux = M.open(M.emptyMux(), "studio~t1", "t1");
  const st = (o) => base("#/sessions/t1", { mux: { ...mux, focus: "t1" }, switching: true, ...o });
  const before = S.whatShows(st({ machines: [], machinesLoaded: false }), { prevRouteId: "t1" });
  assert.equal(before.key, "mux", "before the provider's first push the window waits"); assert.equal(before.mux, undefined);
  const listed = S.whatShows(st({ machines: studio, machinesLoaded: true }), { prevRouteId: "t1" });
  assert.equal(listed.key, "mux", "its Server lists it: it stays");
  const after = S.whatShows(st({ machines: [], machinesLoaded: true }), { prevRouteId: "t1" });
  assert.equal(M.isMulti(after.mux), false, "after the first push a Server that is not listed is gone, and so is its window"); assert.equal(after.to, "t1");
});

test("the details panel: the chat on screen, the split view's focused chat (its own switch), or a Linked Server chat's own data", async () => {
  const { S, M, base, two } = await kit();
  const one = S.panelShows(base("#/sessions/t1"), { key: "term", id: "t1" });
  assert.equal(one.data.session.id, "t1"); assert.equal(one.show, true); assert.equal(one.chat, "");
  assert.equal(S.panelShows(base("#/sessions/t1", { panel: false }), { key: "term", id: "t1" }).show, false, "the remembered switch is off");
  assert.equal(S.panelShows(base("#/sessions/t9"), { key: "term", id: "t9" }).data, null, "a chat that is not in the list has no panel");
  assert.deepEqual(S.panelShows(base("#/fleet"), { key: "fleet", id: null }), { data: null, chat: "", show: false, sheet: { open: false, for: null, on: false } });
  const st = base("#/sessions/t1", { mux: M.openPanel(two, "t1", "files", "t2", "r"), splitPanel: true });      // the focused window is t1's Files
  const split = S.panelShows(st, { key: "mux", id: "t1" });
  assert.equal(split.chat, "t1", "a panel window counts as its chat"); assert.equal(split.data.session.id, "t1"); assert.equal(split.show, true);
  assert.equal(S.panelShows({ ...st, splitPanel: false }, { key: "mux", id: "t1" }).show, false, "the split view has its own switch, off until turned on there");
  const td = { session: { id: "t5" } }, remote = S.panelShows(base("#/sessions/studio~t5"), { key: "remote", id: "studio~t5", remote: { td } });
  assert.equal(remote.data, td); assert.equal(remote.show, true);
  assert.equal(S.panelShows(base("#/sessions/studio~t5"), { key: "remote", id: "studio~t5", remote: null }).data, null, "not connected: no panel");
});

test("the slide-over below 1100 px: it belongs to the chat it was opened on; another chat or another page closes it; a wide window does not show it", async () => {
  const { S, base } = await kit();
  const opened = S.panelShows(base("#/sessions/t1"), { key: "term", id: "t1", sheet: { open: true, for: null }, narrow: true });
  assert.deepEqual(opened.sheet, { open: true, for: "t1", on: true }, "opened on this chat");
  assert.deepEqual(S.panelShows(base("#/sessions/t1"), { key: "term", id: "t1", sheet: opened.sheet, narrow: true }).sheet, { open: true, for: "t1", on: true }, "it stays through redraws");
  assert.deepEqual(S.panelShows(base("#/sessions/t2"), { key: "term", id: "t2", sheet: opened.sheet, narrow: true }).sheet, { open: false, for: null, on: false }, "another chat closes it");
  assert.deepEqual(S.panelShows(base("#/fleet"), { key: "fleet", id: null, sheet: opened.sheet, narrow: true }).sheet, { open: false, for: null, on: false }, "another page closes it");
  assert.deepEqual(S.panelShows(base("#/sessions/t1"), { key: "term", id: "t1", sheet: opened.sheet, narrow: false }).sheet, { open: true, for: "t1", on: false }, "a wide window draws the panel beside the chat instead");
  assert.equal(S.panelShows(base("#/sessions/t1", { panel: false }), { key: "term", id: "t1", sheet: opened.sheet, narrow: true }).show, false, "the slide-over is not the remembered switch");
});

test("the tab title: how many chats wait for you (ready and needing an answer, here and on Linked Servers), then the chat's name", async () => {
  const { S, base, studio } = await kit();
  assert.equal(S.titleOf(base("#/fleet"), { key: "fleet", id: null }), "", "the draw adds the app's name after it");
  assert.match(require("fs").readFileSync(path.join(__dirname, "..", "web", "src", "app.js"), "utf8"), /document\.title = titleOf\(st, \{ key, id: r\.id, ready: seen\.count\([^\n]*\) \}\) \+ "Byx";/, "app.js sets the title as this text and then the name");
  assert.equal(S.titleOf(base("#/sessions/t1"), { key: "term", id: "t1" }), "Chat t1 \u00b7 ");
  assert.equal(S.titleOf(base("#/sessions/t1", { v2terms: [{ id: "t1", name: "probe" }] }), { key: "term", id: "t1" }), "probe \u00b7 "); assert.equal(S.titleOf(base("#/sessions/t1", { v2terms: [{ id: "t1" }] }), { key: "term", id: "t1" }), "Terminal \u00b7 ");
  assert.equal(S.titleOf(base("#/sessions/t1", { v2terms: [term("t1", { status: "needs_you" }), term("t2", { status: "needs_you" })] }), { key: "mux", id: "t1", ready: 1 }), "(3) Chat t1 \u00b7 ");
  const sw = base("#/sessions/studio~t1", { switching: true, machines: studio });
  assert.equal(S.titleOf(sw, { key: "remote", id: "studio~t1" }), "(1) Remote \u00b7 Studio \u00b7 ", "a Linked Server's chat that needs you counts, and its Server is named");
  assert.equal(S.titleOf({ ...sw, switching: false }, { key: "fleet", id: null }), "", "switching off: its chats do not count");
  assert.equal(S.titleOf(base("#/earlier/e1", { earlierChats: [{ id: "e1", name: "Old one" }, { id: "e2" }] }), { key: "earlier", id: "e1" }), "Old one (read-only) \u00b7 ");
  assert.equal(S.titleOf(base("#/earlier/e2", { earlierChats: [{ id: "e2" }] }), { key: "earlier", id: "e2" }), "Earlier chat (read-only) \u00b7 ");
  const sid = "0123abcd-0123-4abc-8abc-0123456789ab", id = (await lib("syncedChats.js")).syncedId({ deviceId: "device-a1", cli: "claude", sid });
  assert.equal(S.titleOf(base("#/fleet", { synced: { devices: [], records: [{ deviceId: "device-a1", cli: "claude", sid, title: "From the laptop" }] } }), { key: "synced", id }), "From the laptop (synced, read-only) \u00b7 ");
});
