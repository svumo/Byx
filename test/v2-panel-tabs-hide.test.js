"use strict";
// Hiding panel tabs (owner feedback on the Desktop test, 2026-11-29): per chat from the tab row's own menu (right click, long press, "⋯"), a default for new chats in
// Settings › General with the one-time "Apply to existing chats too?" question, Chat never hidden, a hidden open tab giving way, and the server keeping it per login.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");
const S = require("../v2/settings");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const src = (f) => fs.readFileSync(path.join(ROOT, "web", "src", f), "utf8");
const text = (el) => gate.visibleText(el);

function withDom(t) {
  const restore = dom.install(), had = Object.getOwnPropertyDescriptor(globalThis, "addEventListener");
  if (!had) globalThis.addEventListener = () => {};
  t.after(() => { if (!had) delete globalThis.addEventListener; restore(); });
}
// the app's prefs object (app.js tabPrefs) over a plain variable
function prefsBox(P, start) {
  let v = start || P.readPanelTabs(null); const calls = [];
  return { calls, get: () => v, set: (n) => { v = n; calls.push(["set"]); }, toggle: (id, tab, show) => { v = P.setChatTab(v, id, tab, show); calls.push(["toggle", id, tab, show]); },
    reset: (id) => { v = P.resetChat(v, id); calls.push(["reset", id]); }, openSettings: () => calls.push(["settings"]), setDefault: (def, mode, ids = ["t1", "t2"]) => { v = P.setDefault(v, def, mode, ids); calls.push(["default", def, mode]); } };
}

test("per chat: hiding a tab is that chat's own choice, other chats keep the default, and it survives a reload (the saved text)", async () => {
  const P = await imp("lib/panelTabs.js");
  let p = P.readPanelTabs(null);
  assert.deepEqual(p, { def: [], chats: {} });
  p = P.setChatTab(p, "t1", "files", false);
  p = P.setChatTab(p, "t1", "terminals", false);
  assert.deepEqual(P.hiddenFor(p, "t1"), ["terminals", "files"], "in the tab order");
  assert.deepEqual(P.hiddenFor(p, "t2"), [], "another chat is untouched");
  assert.equal(P.hasOwn(p, "t1"), true); assert.equal(P.hasOwn(p, "t2"), false);
  const back = P.readPanelTabs(P.savePanelTabs(p));
  assert.deepEqual(back, p, "the browser copy reads back the same");
  p = P.setChatTab(p, "t1", "files", true);
  assert.deepEqual(P.hiddenFor(p, "t1"), ["terminals"], "shown again");
  p = P.resetChat(p, "t1");
  assert.equal(P.hasOwn(p, "t1"), false, "Reset to default drops the chat's own choice");
  p = P.showAll(P.setChatTab(p, "t3", "web", false), "t3");
  assert.deepEqual(P.hiddenFor(p, "t3"), []);
  assert.deepEqual(P.readPanelTabs({ def: ["nope", "web", "web"], chats: { t1: ["chat", "files"], "bad id!": ["web"], t2: "x" } }), { def: ["web"], chats: { t1: ["files"] } }, "junk is dropped");
});

test("Chat can never be hidden: not in the list, refused by setChatTab and by the server, always visible, and the split row's menu greys it", async (t) => {
  const P = await imp("lib/panelTabs.js"), Mx = await imp("lib/mux.js");
  assert.ok(!P.HIDEABLE_IDS.includes("chat"));
  const p = P.readPanelTabs(null);
  assert.ok(P.setChatTab(p, "t1", "chat", false) === p, "the same value comes back");
  assert.deepEqual(P.visibleTabs(Mx.WIN_TABS, P.HIDEABLE_IDS.slice()).map((x) => x[0]), ["chat"], "every other tab hidden: Chat stays");
  assert.equal(S.validate({ panelTabs: { def: ["chat"] } }).ok, false);
  assert.equal(S.validate({ panelTabs: { chats: { t1: ["chat"] } } }).ok, false);
  withDom(t);
  const M = await imp("ui/panelTabsMenu.js");
  const items = M.panelTabsItems(P.setChatTab(p, "t1", "web", false), "t1", { withChat: true });
  const chat = items.find((i) => i.value === "chat");
  assert.equal(chat.check, true); assert.equal(chat.disabled, true);
  assert.deepEqual(items.filter((i) => i.act === "toggle").map((i) => [i.label, i.check]), [["Overview", true], ["Browser", false], ["Chats", true], ["Files", true]]);
  assert.equal(items.find((i) => i.act === "reset").disabled, false, "the chat has its own choice: Reset to default is offered");
  assert.equal(M.panelTabsItems(p, "t1").find((i) => i.act === "reset").disabled, true, "following the default: nothing to reset");
  assert.ok(!M.panelTabsItems(p, "t1").some((i) => i.value === "chat"), "the details panel has no Chat tab to list");
});

test("fallback: a hidden tab that was open gives way (split window: to Chat; details panel: to the first tab left)", async (t) => {
  const P = await imp("lib/panelTabs.js");
  assert.equal(P.shownTab("files", ["files"]), "chat");
  assert.equal(P.shownTab("files", ["web"]), "files");
  assert.equal(P.shownTab("", []), "chat");
  const mx = src("ui/mux.js");
  assert.match(mx, /shownTab\(tabOf\(mux, id\), hidden\)/, "the window draws the shown tab, not the stored one");
  assert.match(mx, /visibleTabs\(WIN_TABS, hidden\)/, "and only the visible tabs");
  assert.match(mx, /visibleTabs\(WIN_TABS, hiddenOf\(w\.id\)\)/, "arrows, Home and End skip hidden tabs");
  assert.match(mx, /hiddenOf = \(id\) => \(tabPrefs \? hiddenFor\(tabPrefs\.get\(\), id\)/, "keyed by chat id, so the choice follows the chat into any window");
  {
    const N = await imp("lib/splitNav.js"), X = await imp("lib/mux.js");
    let st = { mux: X.setTab(X.open(X.emptyMux(), "t2", "t1"), "t1", "files"), route: { dest: "sessions", id: "t1" } }, prefs = P.readPanelTabs(null);
    const nav = N.createSplitNav({ state: { get: () => st, set: (p) => { st = { ...st, ...p }; } }, storage: { getItem: () => null, setItem() {} }, location: {}, hidden: (id) => P.hiddenFor(prefs, id) });
    prefs = P.setChatTab(prefs, "t1", "files", false); nav.tabHidden("t1", "files");
    assert.equal(X.tabOf(st.mux, "t1"), "chat", "hiding the tab a window shows moves that window to Chat");
    assert.match(src("app.js"), /if \(!show\) split\.tabHidden\(id, tab\);/, "the prefs' toggle tells the split view");
  }
  // the details panel
  withDom(t);
  const P2 = await imp("lib/panelTabs.js");
  const { createPanel } = await imp("ui/panel.js"), { terminalPanelData } = await imp("lib/termPanel.js");
  const box = prefsBox(P2);
  const st = { v2terms: [{ id: "t1", status: "idle", title: "Demo", cwd: "/home/demo/app", account: "work", pid: 7 }], projects: [], attach: null, conn: "open", features: [], mode: "server" };
  const td = terminalPanelData(st, "t1");
  const pn = createPanel({ openAttach: () => {}, tabPrefs: box }); document.body.append(pn.el);
  pn.draw(st, td.session, td);
  const tabs = () => pn.el.querySelectorAll('.pane--tl [role="tab"]');
  tabs()[1].click();      // Files
  assert.equal(tabs()[1].getAttribute("aria-selected"), "true");
  box.toggle("t1", "files", false); pn.draw(st, td.session, td);
  assert.deepEqual(tabs().map(text), ["Overview", "Browser", "Chats"], "Files is gone from this chat's row");
  assert.equal(tabs()[0].getAttribute("aria-selected"), "true", "the open tab was hidden: the first one left shows");
  for (const id of ["context", "web", "terminals"]) box.toggle("t1", id, false);
  pn.draw(st, td.session, td);
  const none = pn.el.querySelector(".panel-none");
  assert.equal(none.hidden, false, "every tab hidden: the note shows"); assert.equal(tabs().length, 0);
  none.querySelector("button").click(); pn.draw(st, td.session, td);
  assert.equal(tabs().length, 4, "Show all tabs brings them back"); assert.equal(none.hidden, true);
});

test("the tab row's own menu: a right click opens it (the WebView menu is prevented there only), checks flip in place, Reset and Change default", async (t) => {
  withDom(t);
  const P = await imp("lib/panelTabs.js");
  const { createPanel } = await imp("ui/panel.js"), { terminalPanelData } = await imp("lib/termPanel.js");
  const box = prefsBox(P);
  const st = { v2terms: [{ id: "t1", status: "idle", title: "Demo", cwd: "/home/demo/app", account: "work", pid: 7 }], projects: [], attach: null, conn: "open", features: [], mode: "server" };
  const td = terminalPanelData(st, "t1");
  const pn = createPanel({ openAttach: () => {}, tabPrefs: box }); document.body.append(pn.el);
  pn.draw(st, td.session, td);
  const row = pn.el.querySelector('.pane--tl [role="tablist"]');
  const ev = dom.makeEvent("contextmenu", { clientX: 40, clientY: 30 });
  row.dispatchEvent(ev);
  assert.equal(ev.defaultPrevented, true, "the native menu does not show on the tab row");
  const m = document.body.querySelector(".menu");
  assert.ok(m, "the app menu opened");
  const cks = m.querySelectorAll('[role="menuitemcheckbox"]');
  assert.deepEqual(cks.map((b) => [text(b), b.getAttribute("aria-checked")]), [["Overview", "true"], ["Browser", "true"], ["Chats", "true"], ["Files", "true"]]);
  assert.ok(cks[3].querySelector(".menu-ck svg"), "the picker's check mark");
  cks[3].click();
  assert.deepEqual(box.calls.at(-1), ["toggle", "t1", "files", false]);
  assert.equal(cks[3].getAttribute("aria-checked"), "false", "flipped in place");
  assert.ok(document.body.querySelector(".menu") === m, "and the menu stays open for the next one");
  const pick = (label) => m.querySelectorAll('[role="menuitem"]').find((b) => text(b).startsWith(label));
  assert.ok(pick("Move this tab to") === undefined, "headings are not items");
  pick("Change default for new chats").click();
  assert.deepEqual(box.calls.at(-1), ["settings"]);
  assert.equal(document.body.querySelector(".menu"), null, "a plain item closes the menu");
  // the pane button opens the same menu (the keyboard way in), with the move rows first
  pn.draw(st, td.session, td);
  pn.el.querySelector(".pane--tl .pane-mv").click();
  const m2 = document.body.querySelector(".menu");
  assert.ok(text(m2).includes("Move this tab to") && text(m2).includes("Show in this chat"));
  m2.querySelectorAll('[role="menuitem"]').find((b) => text(b).startsWith("Reset to default")).click();
  assert.deepEqual(box.calls.at(-1), ["reset", "t1"]);
  assert.equal(P.hasOwn(box.get(), "t1"), false);
  // long press and the split row are wired the same way
  assert.match(src("ui/panelTabsMenu.js"), /touchstart[\s\S]*550/); assert.match(src("ui/mux.js"), /wireRowMenu\(w\.tabsEl/); assert.match(src("ui/mux.js"), /mwin-tmore/);
  assert.doesNotMatch(src("app.js"), /addEventListener\("contextmenu"/, "not killed app-wide");
});

test("the default for new chats: a chat with no choice of its own follows it", async () => {
  const P = await imp("lib/panelTabs.js");
  let p = P.setDefault(P.readPanelTabs(null), ["web", "terminals"], "new", []);
  assert.deepEqual(P.hiddenFor(p, "t50"), ["web", "terminals"], "a new chat");
  assert.deepEqual(P.visibleTabs((await imp("lib/mux.js")).WIN_TABS, P.hiddenFor(p, "t50")).map((x) => x[1]), ["Chat", "Overview", "Files"]);
  p = P.setChatTab(p, "t50", "web", true);
  assert.deepEqual(P.hiddenFor(p, "t50"), ["terminals"], "its own change starts from the default");
});

test("apply to existing chats: Only new chats keeps every chat as it was, All chats moves every chat (own choices too); asked only when it matters", async () => {
  const P = await imp("lib/panelTabs.js");
  let p = P.setChatTab(P.readPanelTabs(null), "t2", "terminals", false);      // t1 follows the default, t2 has its own choice
  assert.equal(P.askApply(p, [], ["t1", "t2"]), false, "the default did not change");
  assert.equal(P.askApply(P.readPanelTabs(null), ["files"], []), false, "no chats at all: nothing to ask");
  assert.equal(P.askApply(p, ["files"], ["t1", "t2"]), true);
  const onlyNew = P.setDefault(p, ["files"], "new", ["t1", "t2"]);
  assert.deepEqual(P.hiddenFor(onlyNew, "t1"), [], "t1 keeps the old default");
  assert.deepEqual(P.hiddenFor(onlyNew, "t2"), ["terminals"], "t2 keeps its own choice");
  assert.deepEqual(P.hiddenFor(onlyNew, "t9"), ["files"], "a new chat gets the new default");
  const all = P.setDefault(p, ["files"], "all", ["t1", "t2"]);
  assert.deepEqual([P.hiddenFor(all, "t1"), P.hiddenFor(all, "t2"), P.hiddenFor(all, "t9")], [["files"], ["files"], ["files"]]);
  assert.deepEqual(all.chats, {});
  // the cap: the oldest own choices go first
  let big = P.readPanelTabs(null);
  for (let i = 0; i < P.CHATS_MAX + 5; i++) big = P.setChatTab(big, "t" + i, "web", false);
  assert.equal(Object.keys(big.chats).length, P.CHATS_MAX); assert.equal(P.hasOwn(big, "t0"), false); assert.equal(P.hasOwn(big, "t" + (P.CHATS_MAX + 4)), true);
  assert.ok(Buffer.byteLength(JSON.stringify({ panelTabs: big })) < 65536, "fits the settings POST");
});

test("Settings › General › Panel tabs: switches make a draft, Save asks once (Only new chats is the suggested answer), Escape saves nothing", async (t) => {
  withDom(t);
  const P = await imp("lib/panelTabs.js"), { createPanelTabsSettings, APPLY_COPY } = await imp("ui/settingsPanelTabs.js");
  const box = prefsBox(P, P.setChatTab(P.readPanelTabs(null), "t2", "web", false));
  const asked = []; let answer = "new";
  const s = createPanelTabsSettings({ tp: box, existing: () => ["t1", "t2"], ask: async (c) => { asked.push(c); return answer; } });
  document.body.append(s.el); s.update();
  assert.ok(text(s.el).includes("Panel tabs"));
  const sws = () => s.el.querySelectorAll(".switch");
  assert.equal(sws().length, 5, "Chat and the four tabs");
  assert.equal(sws()[0].disabled, true, "Chat's switch is on and cannot be turned off"); assert.equal(sws()[0].getAttribute("aria-checked"), "true");
  const acts = s.el.querySelector(".set-ptabs-acts");
  assert.equal(acts.hidden, true, "nothing changed yet");
  sws()[4].click();      // Files off
  assert.equal(acts.hidden, false);
  const btn = (l) => acts.querySelectorAll("button").find((b) => text(b) === l);
  answer = null; btn("Save").click(); await new Promise((r) => setImmediate(r));
  assert.equal(asked.length, 1); assert.deepEqual(box.get().def, [], "Escape: nothing saved"); assert.equal(acts.hidden, false, "the draft stays");
  answer = "new"; btn("Save").click(); await new Promise((r) => setImmediate(r));
  assert.ok(asked[1] === APPLY_COPY);
  assert.deepEqual(box.get().def, ["files"]);
  assert.deepEqual(P.hiddenFor(box.get(), "t1"), [], "Only new chats: t1 keeps what it showed");
  assert.equal(acts.hidden, true);
  sws()[1].click(); answer = "all"; btn("Save").click(); await new Promise((r) => setImmediate(r));
  assert.deepEqual(box.get(), { def: ["context", "files"], chats: {} }, "All chats: every chat follows");
  // the dialog itself: Only new chats first and primary
  const { askDialog } = await imp("ui/settingsPanelTabs.js");
  const pr = askDialog();
  const dlg = document.body.querySelector(".ndlg");
  assert.equal(text(dlg.querySelector(".ndt-t")), "Apply to existing chats too?");
  const bs = dlg.querySelectorAll(".ndf button");
  assert.deepEqual(bs.map(text), ["Only new chats", "All chats"]); assert.ok(bs[0].classList.contains("btn--primary"));
  assert.ok(document.activeElement === bs[0], "the suggested answer has focus");
  bs[1].click(); assert.equal(await pr, "all");
});

test("server: panelTabs is checked strictly, kept per login and read back from the file; its tab list matches the web's", async () => {
  const P = await imp("lib/panelTabs.js");
  assert.deepEqual(S.PANEL_TAB_IDS, [...P.HIDEABLE_IDS]);
  assert.deepEqual(S.validate({ panelTabs: { def: ["files", "web"], chats: { t1: ["terminals"] } } }), { ok: true, value: { panelTabs: { def: ["web", "files"], chats: { t1: ["terminals"] } } } });
  assert.deepEqual(S.validate({ panelTabs: { def: ["process", "web"] } }), { ok: true, value: { panelTabs: { def: ["web"], chats: {} } } }, "a saved Process tab (now the end of the Overview) is dropped, not refused");
  for (const bad of [{ panelTabs: [] }, { panelTabs: { def: "web" } }, { panelTabs: { extra: 1 } }, { panelTabs: { chats: { "a b": [] } } }, { panelTabs: { chats: JSON.parse('{"__proto__":["web"]}') } }, { panelTabs: { chats: { t1: ["chat"] } } }])
    assert.equal(S.validate(bad).ok, false, JSON.stringify(bad));
  const many = {}; for (let i = 0; i < 501; i++) many["t" + i] = [];
  assert.equal(S.validate({ panelTabs: { chats: many } }).ok, false, "at most 500 chats");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ptabs-")), file = path.join(dir, "settings.json");
  try {
    const s = S.createSettings({ file });
    assert.equal(s.get("demo@example.com").panelTabs, undefined, "nothing until set");
    assert.equal(s.set("demo@example.com", { panelTabs: { def: ["terminals"], chats: { t4: ["web"] } } }).ok, true);
    assert.deepEqual(S.createSettings({ file }).get("demo@example.com").panelTabs, { def: ["terminals"], chats: { t4: ["web"] } });
    assert.equal(S.createSettings({ file }).get("other@example.com").panelTabs, undefined, "another login is unaffected");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("wiring: the panel, the split windows and Settings get the same prefs; saved on the server like the sidebar, cached for the first paint", async () => {
  const app = src("app.js");
  assert.match(app, /createPanel\(\{[^\n]*tabPrefs, actions: panelActions, refreshAttach \}\)/);
  assert.match(app, /createMux\(\{[^\n]*tabPrefs, actions: panelActions, refreshAttach,/);
  assert.match(app, /panelTabs: \{ tp: tabPrefs, existing:/);
  // saved, loaded and cached by lib/syncedSettings.js (test/v2-synced-settings.test.js drives it)
  const S = await imp("lib/syncedSettings.js"), P = await imp("lib/panelTabs.js");
  const mem = {}, posts = [], root = { getAttribute: () => null, setAttribute() {}, style: { setProperty() {} } };
  let st = { panelTabs: P.readPanelTabs(null), sidebar: {} };
  const s = S.createSyncedSettings({ storage: { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = v; } }, post: (p) => posts.push(p), state: { get: () => st, set: (p) => { st = { ...st, ...p }; } }, win: {}, doc: { documentElement: root, querySelector: () => null } });
  s.setPanelTabs(P.setChatTab(st.panelTabs, "t1", "web", false), true);
  assert.deepEqual(posts, [{ panelTabs: { def: [], chats: { t1: ["web"] } } }], "saved on the server"); assert.equal(mem[P.CACHE_KEY], P.savePanelTabs(st.panelTabs), "cached for the first paint");
  s.heard({ panelTabs: { def: ["files"], chats: {} } });
  assert.deepEqual(st.panelTabs, { def: ["files"], chats: {} }, "the server's copy is taken"); assert.equal(posts.length, 1, "and not sent back"); assert.deepEqual(s.cached().panelTabs, st.panelTabs);
  assert.match(app, /post: \(patch\) => postJson\("\/api\/v2\/settings", patch\)/);
  assert.match(app, /getJson\("\/api\/v2\/settings"\)\.then\(\(j\) => synced\.heard\(j && j\.settings\)\)/, "loaded from the server");
  assert.match(app, /m\.type === "v2_settings"\) \{\s*synced\.heard\(m\.settings\);/, "and from v2_settings");
  assert.match(app, /panelTabs: firstPaint\.panelTabs,/, "the app state starts from the cached copy");
  assert.doesNotMatch(src("ui/panelTabsMenu.js") + src("ui/settingsPanelTabs.js"), /"[^"]*\bByx\b[^"]*"/, "no bare Byx in what shows");
});
