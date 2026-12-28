"use strict";
// The settings kept on the server per login (web/src/lib/syncedSettings.js): the accent, the theme, the sidebar layout and each chat's panel tabs.
// Driven through its interface with a plain storage, page and app state: what is cached, what shows, and what is sent to the server.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

// a page: the root element's attributes and style properties, the theme-color meta, the system theme (dark, with its change listeners)
function rig(saved = {}, { dark = true } = {}) {
  const mem = { ...saved }, storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } };
  const root = { attrs: {}, props: {}, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, setAttribute(k, v) { this.attrs[k] = v; }, style: { setProperty: (k, v) => { root.props[k] = v; } } };
  const meta = { content: "" }, doc = { documentElement: root, querySelector: () => meta };
  const mq = { matches: dark, fns: [], addEventListener(t, f) { this.fns.push(f); }, removeEventListener() {} }, win = { matchMedia: () => mq };
  const posts = [], sets = [], looks = [];
  let st = null;
  const state = { get: () => st, set: (p) => { sets.push(p); st = { ...st, ...p }; } };
  return { mem, storage, root, meta, mq, posts, sets, looks, state, doc, win, get st() { return st; }, start(S) { const s = S.createSyncedSettings({ storage, post: (p) => posts.push(p), state, win, doc, onLook: () => looks.push(1) }); st = s.cached(); return s; } };
}

test("first paint: the cached accent is on the page before anything draws, and the app state starts from the cached sidebar and panel tabs", async () => {
  const S = await lib("syncedSettings.js"), A = await lib("accent.js");
  const r = rig({ "byx.v2.accent": "#3a5bd0", "byx.v2.theme": "light", "byx.v2.sidebar": JSON.stringify({ collapsed: ["/w/a", 7], order: ["/w/b"], machineOrder: ["s3", "s1"], pinned: ["srv/t1", 4, "t2"], width: 5000, hidden: true, junk: 1 }), "byx.v2.panelTabs": JSON.stringify({ def: ["web"], chats: { t1: ["files"] } }) });
  r.root.attrs["data-theme"] = "light";      // main.js applied the stored theme before the app started
  const s = r.start(S);
  assert.equal(r.root.props["--acc"], A.tok("#3a5bd0", "light").acc, "tinted for the theme that shows");
  assert.equal(s.accent(), "#3a5bd0"); assert.equal(s.theme(), "light"); assert.equal(s.resolved(), "light");
  const c = s.cached();
  assert.deepEqual(c.sidebar.collapsed, ["/w/a"], "only strings are kept"); assert.deepEqual(c.sidebar.order, ["/w/b"]);
  assert.deepEqual(c.sidebar.machineOrder, ["s3", "s1"], "the Linked Server order is read back");
  assert.deepEqual(c.sidebar.pinned, ["srv/t1", "t2"], "the pinned chats are there on first paint");
  assert.equal(c.sidebar.width, 420, "a saved width is clamped"); assert.equal(c.sidebar.hidden, true); assert.equal("junk" in c.sidebar, false); assert.equal("panelWidth" in c.sidebar, false, "a size that was never saved is left out");
  assert.deepEqual(c.panelTabs, { def: ["web"], chats: { t1: ["files"] } });
  assert.deepEqual(r.posts, [], "reading the cache sends nothing"); assert.deepEqual(r.sets, []);
});

test("first paint with no storage, or a broken one: the defaults, and nothing throws", async () => {
  const S = await lib("syncedSettings.js"), A = await lib("accent.js");
  const r = rig({ "byx.v2.sidebar": "{not json", "byx.v2.panelTabs": "[]" });
  const s = r.start(S);
  assert.equal(s.accent(), A.DEFAULT_ACCENT); assert.equal(s.theme(), "dark"); assert.equal(s.resolved(), "dark");
  assert.deepEqual(s.cached().sidebar.collapsed, []); assert.deepEqual(s.cached().panelTabs, { def: [], chats: {} });
  const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  let st = null; const posts = [];
  const b = S.createSyncedSettings({ storage: broken, post: (p) => posts.push(p), state: { get: () => st, set: (p) => { st = { ...st, ...p }; } }, win: r.win, doc: r.doc });
  st = b.cached(); assert.deepEqual(st.sidebar.order, []);
  b.setSidebar({ ...st.sidebar, order: ["/w/a"] }, true);
  assert.deepEqual(st.sidebar.order, ["/w/a"], "the change still shows"); assert.deepEqual(posts, [{ sidebar: { order: ["/w/a"] } }], "and is still sent");
});

test("the sidebar: a change here is cached, put in the app state and sent with only the keys that changed; the same layout again does nothing", async () => {
  const S = await lib("syncedSettings.js"), r = rig({ "byx.v2.sidebar": JSON.stringify({ order: ["/w/a", "/w/b"], collapsed: ["/w/a"] }) }), s = r.start(S);
  s.setSidebar({ ...r.st.sidebar, order: ["/w/b", "/w/a"], width: 300 }, true);
  assert.deepEqual(r.posts, [{ sidebar: { order: ["/w/b", "/w/a"], width: 300 } }], "collapsed did not change: not sent, so another device's newer copy of it is not overwritten");
  assert.deepEqual(r.st.sidebar.order, ["/w/b", "/w/a"]); assert.deepEqual(JSON.parse(r.mem["byx.v2.sidebar"]).order, ["/w/b", "/w/a"], "cached for the next first paint");
  const n = r.sets.length;
  s.setSidebar({ ...r.st.sidebar }, true);
  assert.equal(r.sets.length, n, "an equal layout draws nothing"); assert.equal(r.posts.length, 1, "and sends nothing");
});

test("the panel tabs: a change here is cached and sent whole; an equal value does nothing", async () => {
  const S = await lib("syncedSettings.js"), P = await lib("panelTabs.js"), r = rig(), s = r.start(S);
  const next = P.setChatTab(r.st.panelTabs, "t1", "files", false);
  s.setPanelTabs(next, true);
  assert.deepEqual(r.posts, [{ panelTabs: { def: [], chats: { t1: ["files"] } } }]);
  assert.deepEqual(r.st.panelTabs, next); assert.equal(r.mem[P.CACHE_KEY], P.savePanelTabs(next));
  s.setPanelTabs(P.readPanelTabs(P.savePanelTabs(next)), true);
  assert.equal(r.posts.length, 1); assert.equal(r.sets.length, 1);
});

test("the accent and the theme: a change here is cached, shown and sent, and Settings is told to draw its pickers again", async () => {
  const S = await lib("syncedSettings.js"), A = await lib("accent.js"), T = await lib("theme.js"), r = rig(), s = r.start(S);
  s.setAccent("#9b59d0", true);
  assert.equal(s.accent(), "#9b59d0"); assert.equal(r.mem["byx.v2.accent"], "#9b59d0"); assert.equal(r.root.props["--acc"], A.tok("#9b59d0", "dark").acc);
  s.setTheme("light", true);
  assert.equal(s.theme(), "light"); assert.equal(r.mem["byx.v2.theme"], "light"); assert.equal(r.root.attrs["data-theme"], "light"); assert.equal(r.meta.content, T.CHROME.light);
  assert.equal(r.root.props["--acc"], A.tok("#9b59d0", "light").acc, "the accent's tints follow the theme");
  assert.deepEqual(r.posts, [{ accent: "#9b59d0" }, { theme: "light" }]); assert.equal(r.looks.length, 2);
  s.setTheme("purple", true);
  assert.equal(s.theme(), "dark", "a bad value is dark"); assert.deepEqual(r.posts.at(-1), { theme: "dark" });
});

test("the theme System follows the computer: the page and the accent's tints change when the system theme flips, and nothing is sent", async () => {
  const S = await lib("syncedSettings.js"), A = await lib("accent.js"), r = rig({ "byx.v2.theme": "system" }), s = r.start(S);
  assert.equal(r.mq.fns.length, 1, "the system theme is followed from the start");
  r.mq.matches = false; for (const f of r.mq.fns) f();
  assert.equal(r.root.attrs["data-theme"], "light"); assert.equal(r.root.props["--acc"], A.tok(s.accent(), "light").acc);
  assert.deepEqual(r.posts, []);
  s.setTheme("dark", false); r.mq.matches = true; r.root.attrs["data-theme"] = "x"; for (const f of r.mq.fns) f();
  assert.equal(r.root.attrs["data-theme"], "x", "an explicit choice does not follow it");
});

test("heard: the server's copy is cached and shown and never sent back; what already shows is left alone", async () => {
  const S = await lib("syncedSettings.js"), P = await lib("panelTabs.js");
  const r = rig({ "byx.v2.accent": "#3a5bd0", "byx.v2.sidebar": JSON.stringify({ order: ["/w/a"], collapsed: ["/w/a"] }) }), s = r.start(S);
  s.heard({ accent: "#3A5BD0", theme: "dark" });
  assert.equal(r.looks.length, 0, "the same accent in another case and the same theme: nothing happens"); assert.equal(s.accent(), "#3a5bd0");
  s.heard({ accent: "#c23b7a", theme: "light", sidebar: { order: ["/w/b", "/w/a"], names: { t1: "Mine" } }, panelTabs: { def: ["web"], chats: {} } });
  assert.equal(s.accent(), "#c23b7a"); assert.equal(r.mem["byx.v2.accent"], "#c23b7a"); assert.equal(s.theme(), "light"); assert.equal(r.root.attrs["data-theme"], "light");
  assert.deepEqual(r.st.sidebar.order, ["/w/b", "/w/a"]); assert.deepEqual(r.st.sidebar.collapsed, ["/w/a"], "a key the server did not send keeps this page's value");
  assert.deepEqual(r.st.sidebar.names, { t1: "Mine" }, "a key only the server has is taken"); assert.deepEqual(JSON.parse(r.mem["byx.v2.sidebar"]).order, ["/w/b", "/w/a"]);
  assert.deepEqual(r.st.panelTabs, { def: ["web"], chats: {} }); assert.equal(r.mem[P.CACHE_KEY], P.savePanelTabs(r.st.panelTabs));
  assert.deepEqual(r.posts, [], "the server's own copy is never sent back");
  const n = r.sets.length, looks = r.looks.length;
  s.heard({ accent: "#c23b7a", theme: "light", sidebar: { order: ["/w/b", "/w/a"] }, panelTabs: { def: ["web"], chats: {} } });
  assert.equal(r.sets.length, n, "the same copy again (every reconnect sends it) draws nothing"); assert.equal(r.looks.length, looks);
  for (const none of [null, undefined, {}]) s.heard(none);
  assert.equal(r.sets.length, n, "no answer, or no settings yet: nothing changes"); assert.deepEqual(r.posts, []);
  s.setSidebar({ ...r.st.sidebar, collapsed: [] }, true);
  assert.deepEqual(r.posts, [{ sidebar: { collapsed: [] } }], "a change made here after it is sent as before");
});
