"use strict";
// The open chat tabs shared by phone and desktop: the page-side rules (web/src/lib/tabsSync.js) and the server's copy (v2/settings.js tabs).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const { pathToFileURL } = require("url");
const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "tabsSync.js")).href);

function rig(S, local = '{"ids":[]}') {
  const sent = [], timers = [];
  let mine = local;
  const s = S.createTabsSync({ cid: "me", read: () => mine, apply: (raw) => { mine = raw; s.changed(); }, post: async (t) => { sent.push(t); return { ok: true, settings: { tabs: { ...t, at: 100 + sent.length } } }; },
    setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: (id) => { timers[id - 1] = null; } });
  const flush = async () => { const fns = timers.splice(0).filter(Boolean); for (const f of fns) f(); await new Promise((r) => setImmediate(r)); };
  return { s, sent, flush, get: () => mine, set: (v) => { mine = v; s.changed(); } };
}

test("tabsSync: nothing is sent before the server's copy was heard; an empty server is seeded with this page's tabs", async () => {
  const S = await lib(), r = rig(S, '{"ids":["t1"]}');
  r.set('{"ids":["t1","t2"]}'); await r.flush();
  assert.equal(r.sent.length, 0, "not heard yet");
  r.s.heard(null); await r.flush();
  assert.deepEqual(r.sent, [{ mux: '{"ids":["t1","t2"]}', cid: "me" }]);
});

test("tabsSync: the first copy heard from the server is applied once, and the server being empty sends nothing when this page has not changed", async () => {
  const S = await lib(), r = rig(S, '{"ids":["t1"]}');
  r.s.heard({ mux: '{"ids":["t8"]}', cid: "phone", at: 7 }); await r.flush();
  assert.equal(r.get(), '{"ids":["t8"]}'); assert.equal(r.sent.length, 0);
  r.s.heard({ mux: '{"ids":["t8"]}', cid: "phone", at: 7 }); await r.flush();
  assert.equal(r.sent.length, 0, "the same copy again is ignored");
});

test("tabsSync: a newer copy from another page is applied without an echo; its own echo and older copies are ignored", async () => {
  const S = await lib(), r = rig(S, '{"ids":["t1"]}');
  r.s.heard({ mux: '{"ids":["t5"]}', cid: "phone", at: 50 }); await r.flush();
  assert.equal(r.get(), '{"ids":["t5"]}'); assert.equal(r.sent.length, 0, "applying the server's copy sends nothing back");
  r.s.heard({ mux: '{"ids":["t9"]}', cid: "phone", at: 40 }); assert.equal(r.get(), '{"ids":["t5"]}', "older than the one heard");
  r.set('{"ids":["t5","t6"]}'); r.set('{"ids":["t5","t6","t7"]}'); await r.flush();
  assert.equal(r.sent.length, 1, "a burst is one request"); assert.equal(r.sent[0].mux, '{"ids":["t5","t6","t7"]}');
  r.s.heard({ mux: '{"ids":["t5","t6","t7"]}', cid: "me", at: 101 }); assert.equal(r.get(), '{"ids":["t5","t6","t7"]}');
  r.s.heard({ mux: '{"ids":["t2"]}', cid: "pc", at: 200 }); assert.equal(r.get(), '{"ids":["t2"]}', "the desktop changed them afterwards");
});

test("tabsSync: a change made on this page just now wins over another page's copy that arrives before it is sent (the newest change wins)", async () => {
  const S = await lib(), r = rig(S, '{"ids":[]}');
  r.s.heard({ mux: '{"ids":[]}', cid: "x", at: 1 });
  r.set('{"ids":["mine"]}');
  r.s.heard({ mux: '{"ids":["theirs"]}', cid: "pc", at: 5 }); await r.flush();
  assert.equal(r.get(), '{"ids":["mine"]}'); assert.deepEqual(r.sent.map((t) => t.mux), ['{"ids":["mine"]}'], "it goes out and becomes the newest copy");
});

test("settings: tabs are kept per login with the server's time, sent whole, validated, and survive a restart", (tc) => {
  const { createSettings, validate } = require("../v2/settings.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-tabs-")); tc.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "settings.json");
  let t = 1000; const S = createSettings({ file, now: () => t });
  const r = S.set("a@example.com", { tabs: { mux: '{"ids":["t1","t2"]}', cid: "phone1" } });
  assert.ok(r.ok); assert.deepEqual(r.settings.tabs, { mux: '{"ids":["t1","t2"]}', cid: "phone1", at: 1000 });
  assert.equal(S.set("a@example.com", { tabs: { mux: '{"ids":[]}', cid: "pc" } }).settings.tabs.at, 1001, "never the same time twice");
  assert.equal(S.get("b@example.com").tabs, undefined, "another login has its own");
  assert.deepEqual(createSettings({ file }).get("a@example.com").tabs, { mux: '{"ids":[]}', cid: "pc", at: 1001 });
  for (const bad of [{ mux: 5 }, { mux: "nope" }, { mux: "[1]" }, { mux: "{}", cid: "a b" }, { mux: "{}", extra: 1 }, { mux: "{" + '"a":"' + "x".repeat(20000) + '"}' }, "x"]) assert.equal(validate({ tabs: bad }).ok, false, JSON.stringify(bad).slice(0, 60));
});
function http(t) {
  const { createV2 } = require("../v2");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tabs-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const told = [];
  const v2 = createV2({ dataDir: path.join(dir, "data"), home: dir, projScan: () => [], sessions: new Map(), bcast: () => {}, bcastLogin: (login, m) => { told.push({ login, m }); return 1; }, write: () => {}, sendJson: (res, code, o) => { res.code = code; res.body = o; return res; },
    writeAllowed: (req) => req.headers["x-byx"] === "1", log: () => {} });
  const call = (method, url, body, login = "me@example.com") => new Promise((resolve) => {
    const req = new EventEmitter(); req.method = method; req.headers = { "x-byx": "1", "tailscale-user-login": login }; req.destroy = () => {}; const res = {};
    Promise.resolve(v2.handleApi(req, res, new URL(url, "http://x"))).then(() => resolve(res));
    process.nextTick(() => { if (body !== undefined) req.emit("data", JSON.stringify(body)); req.emit("end"); });
  });
  return { call, told };
}

test("HTTP: a tabs POST is stored with a rising server time, shown on reload, and told to that login's sockets only; a bad value is refused and tells nobody", async (t) => {
  const h = http(t);
  let r = await h.call("POST", "/api/v2/settings", { tabs: { mux: '{"ids":["t1"]}', cid: "phone1" } });
  assert.equal(r.code, 200); assert.equal(r.body.ok, true); const at1 = r.body.settings.tabs.at; assert.ok(at1 > 0);
  assert.equal(h.told.length, 1); assert.equal(h.told[0].login, "me@example.com"); assert.equal(h.told[0].m.type, "v2_tabs"); assert.deepEqual(h.told[0].m.tabs, { mux: '{"ids":["t1"]}', cid: "phone1", at: at1 });
  r = await h.call("POST", "/api/v2/settings", { tabs: { mux: '{"ids":["t2"]}', cid: "pc" } });
  assert.ok(r.body.settings.tabs.at > at1, "strictly later, even inside the same millisecond");
  assert.deepEqual((await h.call("GET", "/api/v2/settings")).body.settings.tabs, r.body.settings.tabs, "a reload sees it");
  assert.equal((await h.call("GET", "/api/v2/settings", undefined, "other@example.com")).body.settings.tabs, undefined, "another login has none");
  const n = h.told.length;
  r = await h.call("POST", "/api/v2/settings", { tabs: { mux: '{"a":"' + "x".repeat(17000) + '"}', cid: "pc" } }); assert.equal(r.code, 400); assert.equal(r.body.ok, false);
  r = await h.call("POST", "/api/v2/settings", { tabs: "x" }); assert.equal(r.code, 400);
  r = await h.call("POST", "/api/v2/settings", { tabs: { mux: "{}", cid: "x".repeat(41) } }); assert.equal(r.code, 400);
  r = await h.call("POST", "/api/v2/settings", { theme: "dark" }); assert.equal(r.code, 200);
  assert.equal(h.told.length, n, "refused values and other settings tell nothing");
  await h.call("POST", "/api/v2/settings", { tabs: { mux: '{"ids":[]}', cid: "z" } }, "other@example.com");
  assert.deepEqual(h.told.slice(n).map((x) => x.login), ["other@example.com"], "told to the login that changed them, not the other one");
});

const muxLib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "mux.js")).href);

test("mux: the shared text leaves out window sizes, and a copy from another browser keeps our sizes when the windows are laid out the same", async () => {
  const M = await muxLib();
  const raw = (s) => JSON.stringify({ groups: [{ u: "a", chats: ["t1"], active: "t1" }, { u: "b", chats: ["t2"], active: "t2" }], focus: "t1", tree: { d: "r", k: ["a", "b"], s: s }, tabs: {}, preview: "" });
  const wide = M.readMux(raw([3, 1])), even = M.readMux(raw([1, 1]));
  assert.notEqual(M.saveMux(wide), M.saveMux(even), "saved per browser: sizes differ");
  assert.equal(M.shareMux(wide), M.shareMux(even), "shared: sizes do not count");
  assert.equal(JSON.parse(M.shareMux(wide)).tree.s, undefined);
  assert.deepEqual(M.adoptShared(wide, M.shareMux(even)).tree, wide.tree, "same layout: our sizes stay");
  const stacked = M.readMux(JSON.stringify({ groups: [{ u: "a", chats: ["t1"], active: "t1" }, { u: "b", chats: ["t2"], active: "t2" }], focus: "t1", tree: { d: "c", k: ["a", "b"], s: [1, 1] } }));
  assert.equal(M.adoptShared(wide, M.shareMux(stacked)).tree.d, "c", "another layout is taken");
  assert.deepEqual(M.adoptShared(wide, M.shareMux(M.readMux('{"ids":["t9"]}'))).ids, ["t9"], "other chats are taken");
});

test("app.js wiring: setMux tells tabsSync only when the shared tabs changed; both settings and v2_tabs are heard; applying goes through setMux", async () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "web", "src", "app.js"), "utf8");
  // setMux is lib/splitNav.js's: its onShared is tabsSync.changed
  assert.match(src, /createSplitNav\(\{[^\n]*onShared: \(\) => tabsSync\.changed\(\)/);
  const web = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href), N = await web("splitNav.js"), M = await web("mux.js");
  const mem = {}; let told = 0, st = { mux: { ...M.open(M.emptyMux(), "t2", "t1"), tree: { d: "r", k: ["t1", "t2"], s: [1, 1] } }, route: { dest: "sessions", id: "t2" } };
  const nav = N.createSplitNav({ state: { get: () => st, set: (p) => { st = { ...st, ...p }; } }, storage: { getItem: (k) => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; } }, location: {}, onShared: () => told++ });
  nav.setMux({ ...st.mux, tree: { d: "r", k: ["t1", "t2"], s: [1.5, 0.5] } });
  assert.equal(told, 0, "changed() only when the shared text differs: a window size is not shared");
  assert.deepEqual(M.readMux(mem["byx.v2.mux"]).tree.s, [1.5, 0.5], "the whole state, sizes too, is still kept per browser");
  nav.setMux(M.activate(st.mux, "t1")); assert.equal(told, 1, "another chat in front is shared");
  assert.match(src, /createTabsSync\(\{ read: \(\) => shareMux\(store\.get\(\)\.mux\), apply: \(raw\) => setMux\(adoptShared\(store\.get\(\)\.mux, raw\)\)/, "apply goes through setMux, read gives the shared text");
  assert.match(src, /m\.type === "v2_settings"[\s\S]*?tabsSync\.heard\(m\.settings\.tabs \|\| null\)/, "the server's copy on connect");
  assert.match(src, /m\.type === "v2_tabs"\) \{\s*tabsSync\.heard\(m\.tabs \|\| null\)/, "a change from another browser");
});

test("tabsSync: two pages changing at once end up on the server's copy, even when the other page's older change arrives before this page's answer", async () => {
  const S = await lib(), timers = [];
  let mine = '{"ids":[]}', answer;
  const s = S.createTabsSync({ cid: "a", read: () => mine, apply: (raw) => { mine = raw; s.changed(); }, post: (t) => new Promise((res) => { answer = () => res({ ok: true, settings: { tabs: { ...t, at: 10 } } }); }),
    setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: (id) => { timers[id - 1] = null; } });
  const flush = async () => { const fns = timers.splice(0).filter(Boolean); for (const f of fns) f(); await new Promise((r) => setImmediate(r)); };
  s.heard({ mux: '{"ids":[]}', cid: "b", at: 1 });
  mine = '{"ids":["mine"]}'; s.changed(); await flush();       // A's POST is out (the server will stamp it 10)
  s.heard({ mux: '{"ids":["theirs"]}', cid: "b", at: 9 });     // B's earlier change reaches A first
  assert.equal(mine, '{"ids":["theirs"]}');
  answer(); await new Promise((r) => setImmediate(r));
  assert.equal(mine, '{"ids":["mine"]}', "the server holds A's copy (10): A shows it again");
  s.heard({ mux: '{"ids":["mine"]}', cid: "a", at: 10 }); assert.equal(mine, '{"ids":["mine"]}', "A's own v2_tabs changes nothing");
});

test("tabsSync: a change that could not be sent is tried again, and sent on the next connect instead of taking the server's older copy", async () => {
  const S = await lib(), timers = [], sent = [];
  let mine = '{"ids":[]}', up = false;
  const s = S.createTabsSync({ cid: "a", read: () => mine, apply: (raw) => { mine = raw; }, post: async (t) => { sent.push(t.mux); if (!up) throw new Error("offline"); return { ok: true, settings: { tabs: { ...t, at: 50 } } }; },
    retryMs: [1, 1], setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: (id) => { timers[id - 1] = null; } });
  const flush = async () => { for (let k = 0; k < 4; k++) { const fns = timers.splice(0).filter(Boolean); for (const f of fns) f(); await new Promise((r) => setImmediate(r)); } };
  s.heard({ mux: '{"ids":[]}', cid: "b", at: 5 });
  mine = '{"ids":["new"]}'; s.changed(); await flush();
  assert.equal(sent.length, 3, "the first try and two retries");
  up = true;
  s.heard({ mux: '{"ids":[]}', cid: "b", at: 5 }); await flush();      // the reconnect's v2_settings: the same old copy
  assert.equal(mine, '{"ids":["new"]}', "the unsent change is kept"); assert.equal(sent.at(-1), '{"ids":["new"]}'); assert.equal(sent.length, 4);
});
