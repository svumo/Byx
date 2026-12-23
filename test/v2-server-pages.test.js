"use strict";
// A Linked Server's own pages in Byx Desktop (lib/serverPages.js, ui/serverPage.js, the switch in Settings › Servers, the sidebar's entries, a chat's actions).
// The owner's rule (spec 4): with no Server linked, with a Server that offers none of these, or with that Server's switch off, nothing of them shows and nothing is asked;
// linked to a Server that offers them and its switch on, they show with the Server's own words and open as that Server's page in a frame.
// The frame's hand-off: only that frame and that Server's origin get the device's token. Public Byx's own code names no private feature (the words come from the Server).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const rd = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const text = (el) => gate.visibleText(el);
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const ORIGIN = "https://home.example.ts.net";
const storage = (init = {}) => { const s = { ...init }; return { getItem: (k) => (k in s ? s[k] : null), setItem: (k, v) => { s[k] = String(v); }, removeItem: (k) => { delete s[k]; }, s }; };
const ALL = ["pairing", "workflows", "tasks", "move", "usage"];
// A lib/machines.js machine (baseUrl, status; no origin / state) and the provider's shape (origin, state)
const machine = (o = {}) => ({ id: "home", name: "home", baseUrl: ORIGIN, status: "connected", features: ALL, chats: [], ...o });
// What a private Server answers at GET /api/v2/server-pages (neutral data; the words are the Server's)
const ANSWER = {
  pages: [
    { id: "tasks", label: "Tasks", hash: "#/tasks", gate: "tasks", icon: "tasks", badge: { text: "2 need you", kind: "need", hash: "#/needs" } },
    { id: "workflows", label: "Workflows", hash: "#/workflows", gate: "workflows" },
    { id: "usage", label: "Usage", hash: "#/settings/accounts", gate: "usage", badge: { text: "5h 41%" } },
  ],
  actions: [{ id: "move", label: "Move to another account", hash: "#/sessions/{term}?move=1", gate: "move" }],
};

// What the screens use beyond the mini DOM: replaceChildren (Settings › Servers), getComputedStyle (the sidebar's destinations).
function domExtras() {
  const proto = Object.getPrototypeOf(globalThis.document.createElement("div"));
  if (proto && !proto.replaceChildren) proto.replaceChildren = function (...kids) { while (this.childNodes.length) this.childNodes[0].remove(); this.append(...kids); };
  if (!globalThis.getComputedStyle) globalThis.getComputedStyle = () => ({ paddingTop: "0" });
}
function withDom(t) {
  const restore = dom.install(); domExtras();
  const hadWin = "window" in globalThis, win = globalThis.window;
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  t.after(() => { restore(); if (hadWin) globalThis.window = win; else delete globalThis.window; });
}
const fakeWin = () => { const ls = []; return { addEventListener: (t, f) => ls.push(f), removeEventListener: (t, f) => { const i = ls.indexOf(f); if (i >= 0) ls.splice(i, 1); }, fire: (e) => ls.slice().forEach((f) => f(e)), count: () => ls.length }; };

test("the per-Server switch: off by default, one per Server, kept in this browser; offersPrivate and serverGate read the Server's own hello", async () => {
  const F = await imp("lib/features.js");
  const s = storage();
  assert.equal(F.serverSwitchOn(s, ORIGIN), false, "off by default");
  F.setServerSwitch(s, ORIGIN, true);
  assert.equal(F.serverSwitchOn(s, ORIGIN), true); assert.equal(F.serverSwitchOn(s, "https://other.example.ts.net"), false, "one switch per Server");
  F.setServerSwitch(s, ORIGIN, false); assert.equal(F.serverSwitchOn(s, ORIGIN), false);
  assert.equal(F.serverSwitchOn(storage({ [F.SERVER_SWITCH_KEY]: "{bad" }), ORIGIN), false, "a broken value is off");
  assert.equal(F.serverSwitchOn(null, ORIGIN), false);
  assert.equal(F.offersPrivate(["pairing", "sync"]), false, "a public Server offers none");
  assert.equal(F.offersPrivate(["pairing", "tasks"]), true);
  assert.equal(F.offersPrivate("workflows"), false);
  assert.deepEqual(F.serverGate(machine(), storage()), { features: ALL, mode: "desktop", linked: true, switchOn: false });
  assert.equal(F.serverGate(machine({ status: "revoked" }), storage({ [F.SERVER_SWITCH_KEY]: JSON.stringify([ORIGIN]) })).linked, false, "a removed device is not linked");
  assert.equal(F.serverGate({ origin: ORIGIN, state: "pending", features: ALL }, storage()).linked, false, "a request waiting is not linked");
});

test("readPages: the Server's answer is checked; framedUrl and actionHash only make a Linked Server's page address", async () => {
  const P = await imp("lib/serverPages.js");
  const got = P.readPages(ANSWER);
  assert.deepEqual(got.pages.map((p) => p.id), ["tasks", "workflows", "usage"]);
  assert.deepEqual(got.pages[0].badge, { text: "2 need you", kind: "need", hash: "#/needs" });
  assert.deepEqual(got.pages[2].badge, { text: "5h 41%", kind: "", hash: "" });
  assert.deepEqual(got.pages.map((p) => p.icon), ["tasks", "", ""], "the Server's icon name, or none");
  assert.equal(P.readPages({ pages: [{ id: "x", label: "X", hash: "#/x", gate: "tasks", icon: "<svg onload=1>" }] }).pages[0].icon, "", "only a plain name");
  assert.deepEqual(got.actions, [{ id: "move", label: "Move to another account", hash: "#/sessions/{term}?move=1", gate: "move" }]);
  const bad = P.readPages({ pages: [{ id: "Bad Id", label: "x", hash: "#/x", gate: "tasks" }, { id: "js", label: "x", hash: "javascript:alert(1)", gate: "tasks" }, { id: "nogate", label: "x", hash: "#/x" },
    { id: "nolabel", label: "\u0007", hash: "#/x", gate: "tasks" }, { id: "dup", label: "a", hash: "#/a", gate: "tasks" }, { id: "dup", label: "b", hash: "#/b", gate: "tasks" }, { id: "brace", label: "x", hash: "#/x/{term}", gate: "tasks" }],
    actions: [{ id: "noterm", label: "x", hash: "#/x", gate: "move" }] });
  assert.deepEqual(bad.pages.map((p) => p.id), ["dup"]); assert.equal(bad.pages[0].label, "a"); assert.deepEqual(bad.actions, []);
  assert.deepEqual(P.readPages(null), { pages: [], actions: [] }); assert.deepEqual(P.readPages({ pages: "x" }), { pages: [], actions: [] });
  assert.equal(P.readPages({ pages: Array.from({ length: 20 }, (_, i) => ({ id: "p" + i, label: "P", hash: "#/p", gate: "tasks" })) }).pages.length, 8, "at most 8 pages");
  assert.equal(P.framedUrl(ORIGIN, "#/tasks"), ORIGIN + "/framed#/tasks");
  for (const [o, hsh] of [["https://evil.example.com", "#/tasks"], ["http://home.example.ts.net", "#/tasks"], [ORIGIN, "javascript:x"], [ORIGIN, "#/x/{term}"], [ORIGIN, "/tasks"]]) assert.equal(P.framedUrl(o, hsh), "", o + " " + hsh);
  assert.equal(P.actionHash(got.actions[0], "t12"), "#/sessions/t12?move=1");
  assert.equal(P.actionHash(got.actions[0], "../x"), "");
  const { parseRoute } = await imp("lib/group.js");
  assert.deepEqual(parseRoute("#/srv/home/tasks"), { dest: "srv", id: "home", draft: false, project: "", sub: "tasks" });
  assert.equal(parseRoute("#/srv/home/tasks?to=%23%2Fneeds").to, "#/needs");
});

test("serverNav: nothing when unlinked, linked to a public Server, or the switch is off; the Server's own pages when it offers them and the switch is on", async () => {
  const P = await imp("lib/serverPages.js"), F = await imp("lib/features.js");
  const got = { [ORIGIN]: P.readPages(ANSWER) }, on = storage({ [F.SERVER_SWITCH_KEY]: JSON.stringify([ORIGIN]) });
  assert.deepEqual(P.serverNav([], got, on), [], "no Server linked");
  assert.deepEqual(P.serverNav([machine({ features: ["pairing", "sync"] })], got, on), [], "a public Server (its hello names none), even with pages and the switch on");
  assert.deepEqual(P.serverNav([machine()], got, storage()), [], "switch off (the default)");
  assert.deepEqual(P.serverNav([machine({ status: "revoked" })], got, on), [], "this device was removed");
  assert.deepEqual(P.serverNav([machine()], {}, on), [], "no answer from the Server yet");
  const nav = P.serverNav([machine()], got, on);
  assert.deepEqual(nav.map((x) => [x.label, x.sub, x.href]), [["Tasks", "home", "#/srv/home/tasks"], ["Workflows", "home", "#/srv/home/workflows"], ["Usage", "home", "#/srv/home/usage"]]);
  assert.deepEqual(nav.map((x) => x.icon), ["tasks", "", ""], "the Server's icon name goes with it");
  const { hasIcon } = await imp("lib/icons.js");
  assert.ok(hasIcon("tasks")); for (const n of ["", undefined, "nope", "constructor"]) assert.equal(hasIcon(n), false, "no such icon (the tile then shows the server icon): " + n);
  assert.deepEqual(nav[0].badge, { text: "2 need you", kind: "need", hash: "#/needs" }); assert.equal(nav[0].badgeHref, "#/srv/home/tasks?to=%23%2Fneeds");
  assert.deepEqual(P.serverNav([machine({ features: ["pairing", "tasks"] })], got, on).map((x) => x.label), ["Tasks"], "each page needs its own capability in the Server's hello");
  assert.equal(P.serverNav([machine({ status: "reconnecting" })], got, on)[0].badge, null, "no badge while not connected");
  // a chat's actions: the same rule
  assert.deepEqual(P.chatActions(machine(), got, storage()), []); assert.deepEqual(P.chatActions(machine({ features: ["pairing"] }), got, on), []);
  assert.deepEqual(P.chatActions(machine(), got, on).map((a) => a.label), ["Move to another account"]);
  // the page the route names
  const st = (route, o = {}) => ({ route, machines: [machine(o)], serverPages: got });
  assert.equal(P.pageOf(st({ dest: "srv", id: "home", sub: "tasks" }), storage()), null, "switch off: no page");
  assert.equal(P.pageOf(st({ dest: "srv", id: "home", sub: "tasks" }, { features: ["pairing"] }), on), null, "public Server: no page");
  assert.equal(P.pageOf(st({ dest: "srv", id: "home", sub: "tasks" }), on).hash, "#/tasks");
  assert.equal(P.pageOf(st({ dest: "srv", id: "home", sub: "tasks", to: "#/needs" }), on).hash, "#/needs", "the badge's own page");
  assert.equal(P.pageOf(st({ dest: "srv", id: "home", sub: "tasks", to: "#/settings/security" }), on).hash, "#/tasks", "?to= opens only the badge's page");
});

test("createServerPages asks only a switched-on, connected Server that offers them, drops its pages when switched off, and asks again on refresh", async () => {
  const P = await imp("lib/serverPages.js"), F = await imp("lib/features.js");
  const s = storage(), asked = [], timers = [];
  const sessionOf = (id) => ({ net: { getJson: async (p) => { asked.push(id + " " + p); return ANSWER; } } });
  let got = {};
  const sp = P.createServerPages({ sessionOf, storage: s, onChange: (g) => { got = g; }, setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => {} });
  sp.update([machine()]); await tick();
  assert.deepEqual(asked, [], "switch off: nothing is asked"); assert.deepEqual(got, {});
  F.setServerSwitch(s, ORIGIN, true);
  sp.update([machine({ features: ["pairing", "sync"] })]); await tick();
  assert.deepEqual(asked, [], "a public Server is never asked");
  sp.update([machine({ status: "reconnecting" })]); await tick();
  assert.deepEqual(asked, [], "not connected: not asked yet");
  sp.update([machine()]); await tick();
  assert.deepEqual(asked, ["home " + P.PAGES_PATH]); assert.deepEqual(Object.keys(got), [ORIGIN]);
  assert.equal(got[ORIGIN].pages.length, 3);
  sp.refresh(ORIGIN); await tick(); assert.equal(asked.length, 2, "a page said it changed something: asked again");
  timers[0](); await tick(); assert.equal(asked.length, 3, "and on the timer");
  F.setServerSwitch(s, ORIGIN, false); sp.update([machine()]); await tick();
  assert.deepEqual(got, {}, "switched off: its pages are gone at once");
  F.setServerSwitch(s, ORIGIN, true); sp.update([machine()]); await tick();
  sp.update([]); await tick(); assert.deepEqual(got, {}, "unlinked: gone");
});

// ---- the screens, in the gate cases (test/helpers/private-gate.js): the Desktop's own gate is the public one; the cases are the Linked Server's
const CASES = { unlinked: { machines: [], on: true }, publicServer: { machines: [machine({ features: ["pairing", "sync"] })], on: true }, switchOff: { machines: [machine()], on: false }, privateOn: { machines: [machine()], on: true } };
async function navFor(c, sessions = [], more = {}) {
  const P = await imp("lib/serverPages.js"), F = await imp("lib/features.js"), { createSidebarNav } = await imp("ui/sidebarNav.js");
  const s = storage(c.on ? { [F.SERVER_SWITCH_KEY]: JSON.stringify([ORIGIN]) } : {});
  const got = c.machines.some((m) => F.offersPrivate(m.features)) ? { [ORIGIN]: P.readPages(ANSWER) } : {};
  domExtras(); const n = createSidebarNav({});
  n.draw({ ...more, sessions, gate: gate.CTX.publicDesktop, serverNav: P.serverNav(c.machines, got, s) }, { dest: "srv", id: "home", sub: "tasks" });
  return n.navEl;
}

test("sidebar: this computer's own Workflows and a Linked Server's show apart, in all four combinations", async () => {
  for (const own of [false, true]) for (const server of [false, true]) {
    const r = await gate.render(() => navFor(server ? CASES.privateOn : CASES.switchOff, [], { flowsOn: own }), gate.CTX.publicDesktop);
    const links = r.el.querySelectorAll("a").map((a) => a.getAttribute("href")), at = "own " + own + ", Server " + server;
    assert.equal(links.includes("#/flows"), own, at); assert.equal(links.includes("#/srv/home/workflows"), server, at);
    if (server) assert.match(r.el.querySelectorAll(".nav-item--srv")[1].getAttribute("aria-label"), /^Workflows \(home\)/, "the Server's carries its name, " + at);
  }
});

test("sidebar (ui/sidebarNav.js): no trace when unlinked, linked to a public Server or the switch is off; the Server's pages with its badge when on", async () => {
  for (const [name, c] of Object.entries(CASES)) {
    const r = await gate.render(() => navFor(c), gate.CTX.publicDesktop);
    assert.deepEqual(r.nav.slice(-3), ["Fleet", "Library", "Memory"], name + ": the public destinations always, after a Server's own pages (the order that Server shows them in)");
    if (name !== "privateOn") { await gate.assertNoTrace(r, "sidebar, " + name, gate.CTX.publicDesktop); assert.equal(r.el.querySelectorAll(".nav-item--srv").length, 0, name); continue; }
    assert.deepEqual([...r.traces].sort(), ["tasks", "workflows"], "on: the Server's Tasks and Workflows show");
    assert.deepEqual(r.el.querySelectorAll(".nav-item--srv").map((a) => a.getAttribute("href")), ["#/srv/home/tasks", "#/srv/home/workflows", "#/srv/home/usage"]);
    const cur = r.el.querySelectorAll(".nav-item--srv")[0];
    assert.equal(cur.getAttribute("aria-current"), "page"); assert.match(cur.getAttribute("aria-label"), /^Tasks \(home\)/, "with the Server's name");
    // the redesign's tiles: one link per destination, its count in a badge on the tile (amber for need), the words in its label
    const badge = cur.querySelector('.nav-n[data-kind="need"]');
    assert.ok(badge, "the needs-you badge"); assert.equal(badge.textContent, "2"); assert.match(cur.getAttribute("aria-label"), /2 need you$/);
  }
  const live = await gate.render(() => navFor(CASES.privateOn, [{ id: "t1", name: "a chat", alive: true, cstatus: "running", running: true }]), gate.CTX.publicDesktop);
  const fleet = live.el.querySelector('.nav-tile[data-dest="fleet"]');
  assert.equal(fleet.querySelector(".nav-n").textContent, "1", "Fleet's tile counts the chat working"); assert.equal(fleet.querySelector(".nav-n").getAttribute("data-kind"), "live");
});

test("the page (ui/serverPage.js): nothing of it without the switch; on, the Server's page in a sandboxed frame on its origin", async (t) => {
  withDom(t);
  const P = await imp("lib/serverPages.js"), F = await imp("lib/features.js"), { createServerPage } = await imp("ui/serverPage.js");
  for (const [name, c] of Object.entries(CASES)) {
    const s = storage(c.on ? { [F.SERVER_SWITCH_KEY]: JSON.stringify([ORIGIN]) } : {}), win = fakeWin();
    const st = { route: { dest: "srv", id: "home", sub: "workflows" }, machines: c.machines, serverPages: c.machines.length ? { [ORIGIN]: P.readPages(ANSWER) } : {} };
    const r = await gate.render(() => { const v = createServerPage({ getState: () => st, tokenFor: async () => ({ token: "byxd1.x" }), storage: s, win }); v.update(st); return v.el; }, gate.CTX.publicDesktop);
    const frame = r.el.querySelector("iframe");
    if (name !== "privateOn") {
      await gate.assertNoTrace(r, "server page, " + name, gate.CTX.publicDesktop);
      assert.equal(frame, null, name + ": no frame"); assert.match(r.text, /not available/); assert.equal(win.count(), 0, name + ": no message listener");
      continue;
    }
    assert.ok(frame, "on: the frame");
    assert.equal(frame.getAttribute("src"), ORIGIN + "/framed#/workflows");
    assert.equal(frame.getAttribute("title"), "Workflows on home");
    const sb = frame.getAttribute("sandbox").split(" ");
    assert.ok(sb.includes("allow-scripts") && sb.includes("allow-same-origin"));
    assert.ok(!sb.some((x) => /top-navigation|popups/.test(x)), "it never moves this window or opens one");
    assert.equal(frame.getAttribute("referrerpolicy"), "no-referrer");
    assert.match(r.text, /Workflows/); assert.equal(win.count(), 1);
    assert.ok(frame.classList.contains("srvpage-frame--loading"), "not shown while its page loads (an empty frame is white)");
    frame.dispatchEvent(dom.makeEvent("load")); assert.ok(!frame.classList.contains("srvpage-frame--loading"), "shown once it has loaded");
  }
});

test("the hand-off: only that frame and that Server's origin get the token; open-chat opens the chat here; changed asks for the pages again", async (t) => {
  withDom(t);
  const P = await imp("lib/serverPages.js"), F = await imp("lib/features.js"), { createServerPage, frameLink } = await imp("ui/serverPage.js");
  const posts = [], fw = { postMessage: (m, o) => posts.push([m, o]) }, frame = { contentWindow: fw }, win = fakeWin(), asked = [], other = [];
  frameLink({ frame, origin: ORIGIN, win, tokenFor: async (o, fresh) => { asked.push([o, fresh]); return { token: "byxd1.abc", expiresAt: 5 }; }, on: (d) => other.push(d.type), theme: () => "light", accent: () => "#2bd373" });
  const msg = (data, o = {}) => win.fire({ source: fw, origin: ORIGIN, data, ...o });
  msg({ channel: P.FRAME_MSG, type: "ready" }, { origin: "https://evil.example.ts.net" });
  msg({ channel: P.FRAME_MSG, type: "ready" }, { source: {} });
  msg({ type: "ready" }); msg("ready");
  await tick(); assert.deepEqual(asked, [], "another origin, another window or a message that is not the hand-off: no token");
  msg({ channel: P.FRAME_MSG, type: "ready" }); await tick();
  assert.deepEqual(asked, [[ORIGIN, false]]);
  assert.deepEqual(posts, [[{ channel: P.FRAME_MSG, type: "token", token: "byxd1.abc", expiresAt: 5, theme: "light", accent: "#2bd373" }, ORIGIN]], "posted to that origin only");
  msg({ channel: P.FRAME_MSG, type: "need-token", fresh: true }); await tick(); assert.deepEqual(asked[1], [ORIGIN, true], "a refused token: a fresh one");
  msg({ channel: P.FRAME_MSG, type: "changed" }); assert.deepEqual(other, ["changed"]);
  // in the page view: open-chat opens that Server's chat in this app's chat view; changed asks the Server for its pages again
  const s = storage({ [F.SERVER_SWITCH_KEY]: JSON.stringify([ORIGIN]) }), navs = [], changed = [], w2 = fakeWin();
  const st = { route: { dest: "srv", id: "home", sub: "tasks" }, machines: [machine()], serverPages: { [ORIGIN]: P.readPages(ANSWER) } };
  const v = createServerPage({ getState: () => st, tokenFor: async () => ({ token: "byxd1.x" }), storage: s, win: w2, nav: (x) => navs.push(x), onChanged: (o) => changed.push(o) });
  v.update(st);
  const fr = v.el.querySelector("iframe"); fr.contentWindow = { postMessage() {} };
  w2.fire({ source: fr.contentWindow, origin: ORIGIN, data: { channel: P.FRAME_MSG, type: "open-chat", term: "t7" } });
  w2.fire({ source: fr.contentWindow, origin: ORIGIN, data: { channel: P.FRAME_MSG, type: "open-chat", term: "../x" } });
  w2.fire({ source: fr.contentWindow, origin: ORIGIN, data: { channel: P.FRAME_MSG, type: "changed" } });
  assert.deepEqual(navs, ["#/sessions/home~t7"]); assert.deepEqual(changed, [ORIGIN]);
  v.hide(); assert.equal(w2.count(), 0, "leaving the page stops listening");
});

test("Settings › Servers: the switch shows only for a Server that offers extra features, is off by default, names none of them while off", async (t) => {
  withDom(t);
  const L = await imp("ui/linkedServers.js"), F = await imp("lib/features.js");
  const srv = (o = {}) => ({ id: "home", name: "home", origin: ORIGIN, state: "linked", status: "connected", version: "1.3.0", features: ["pairing"], sync: { on: false, images: true, state: "off" }, ...o });
  const links = (list) => ({ shell: { links: async () => ({ servers: list.map((m) => ({ origin: m.origin, name: m.name, state: m.state })), deviceName: "This PC" }), linkStart: async () => ({}), linkStatus: async () => ({ state: "pending" }), unlink: async () => {} },
    provider: { machines: () => list, entries: () => list.map((m) => ({ origin: m.origin, name: m.name, state: m.state })), watch: () => {}, refresh: () => {}, polling: () => {}, setSync: () => {}, unlink: async () => {}, reconfirm: async () => {} } });
  const s = storage(), changes = [];
  const extras = { storage: s, changed: (o, on) => changes.push([o, on]), shown: () => ["Tasks", "Workflows"], sidebarOn: () => true };
  const pub = L.createLinkedServers({ ...links([srv()]), extras }); await tick();
  assert.doesNotMatch(text(pub.el), /extra features/, "a public Server: no switch");
  const r = await gate.render(async () => { domExtras(); const x = L.createLinkedServers({ ...links([srv({ features: ALL })]), extras }); await tick(); return x.el; }, gate.CTX.publicDesktop);
  await gate.assertNoTrace(r, "Settings › Servers, switch off", gate.CTX.publicDesktop);
  assert.match(r.text, /Show this Server's extra features/);
  assert.match(r.text, /Off \(the default\): nothing of them shows here/);
  const sw = r.el.querySelectorAll("[role=switch]").find((b) => /extra features/.test(b.getAttribute("aria-label")));
  assert.ok(sw); assert.equal(sw.getAttribute("aria-checked"), "false", "off by default");
  assert.equal(sw.getAttribute("aria-label"), "Show home's extra features in this app");
  const restore = dom.install(); t.after(restore); domExtras();
  const x = L.createLinkedServers({ ...links([srv({ features: ALL })]), extras }); await tick();
  x.el.querySelectorAll("[role=switch]").find((b) => /extra features/.test(b.getAttribute("aria-label"))).dispatchEvent(dom.makeEvent("click"));
  assert.equal(F.serverSwitchOn(s, ORIGIN), true); assert.deepEqual(changes, [[ORIGIN, true]]);
  assert.match(text(x.el), /On\. Showing Tasks, Workflows from home\./, "on: the Server's own names");
  assert.match(rd("web/src/app.js"), /extras: switchingAvailable\(transportMode\(\)\)/, "Byx Desktop passes the switch (app.js)");
});

test("a chat on that Server (ui/remoteChat.js): its actions only through chatActions, in the Server's words; none with the switch off", async (t) => {
  withDom(t);
  const { createRemoteChat } = await imp("ui/remoteChat.js"), P = await imp("lib/serverPages.js"), F = await imp("lib/features.js");
  const net = { remote: true, getJson: async () => null, postJson: async () => ({ ok: true }), request: async () => ({ ok: false }), upload: () => ({ done: Promise.resolve({ status: 0, json: null }), abort() {} }), openSocket: () => () => {}, mediaSrc() {}, getCsrf: () => "", setCsrf() {}, refreshCsrf: async () => "" };
  const sess = { id: "home", origin: ORIGIN, name: "home", open: () => true, ws: { send: () => true, call: async () => ({ ok: true }) }, on: () => () => {}, access: () => "full", net,
    terms: () => [{ id: "t4", name: "A chat", title: "", status: "idle", cwd: "/home/demo/x", project: "x", account: "", createdAt: 1, lastActiveAt: 2 }], accounts: () => [], modes: () => [] };
  const mm = { ...machine(), chats: [{ id: "home~t4", term: "t4", name: "A chat", status: "idle", cwd: "/home/demo/x", project: "x" }] };
  const got = { [ORIGIN]: P.readPages(ANSWER) };
  for (const on of [false, true]) {
    const s = storage(on ? { [F.SERVER_SWITCH_KEY]: JSON.stringify([ORIGIN]) } : {}), ran = [];
    const st = { route: { id: "home~t4" }, machines: [mm], projects: [] };
    const rc = createRemoteChat({ getState: () => st, sessionOf: () => sess, chatActions: () => P.chatActions(mm, got, s).map((a) => ({ id: a.id, label: a.label, run: (term) => ran.push([a.id, term]) })) });
    rc.update(st);
    const acts = rc.el.querySelectorAll(".rchat-act");
    if (!on) { assert.equal(acts.length, 0); assert.deepEqual(gate.tracesIn([text(rc.el.querySelector(".rchat-lead"))]), [], "off: no trace in the strip"); continue; }
    assert.deepEqual(acts.map((b) => text(b)), ["Move to another account"]);
    acts[0].dispatchEvent(dom.makeEvent("click")); assert.deepEqual(ran, [["move", "t4"]], "with the Server's terminal id");
  }
});

test("a chat action's sheet (openServerSheet): the Server's page for that chat in a frame; done closes it, open-chat opens the moved chat here", async (t) => {
  withDom(t);
  const P = await imp("lib/serverPages.js"), { openServerSheet } = await imp("ui/serverPage.js");
  const win = fakeWin(), navs = [], changed = [];
  const a = P.readPages(ANSWER).actions[0];
  openServerSheet({ machine: machine(), action: a, term: "t4", tokenFor: async () => ({ token: "byxd1.x" }), win, nav: (x) => navs.push(x), onChanged: (o) => changed.push(o) });
  const fr = globalThis.document.body.querySelector("iframe");
  assert.ok(fr); assert.equal(fr.getAttribute("src"), ORIGIN + "/framed#/sessions/t4?move=1");
  fr.contentWindow = { postMessage() {} };
  win.fire({ source: fr.contentWindow, origin: ORIGIN, data: { channel: P.FRAME_MSG, type: "open-chat", term: "t9" } });
  assert.deepEqual(navs, ["#/sessions/home~t9"]); assert.equal(win.count(), 0, "closed: no listener left"); assert.deepEqual(changed, [ORIGIN]);
  assert.equal(openServerSheet({ machine: machine(), action: a, term: "bad", tokenFor: async () => ({}), win }).close(), undefined, "a bad chat id opens nothing");
});

test("public Byx names no private feature in this code: the words come from the Server; the built bundle has no workflow messages", () => {
  for (const f of ["web/src/lib/serverPages.js", "web/src/ui/serverPage.js"]) {
    const src = rd(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    assert.deepEqual(gate.tracesIn([...src.matchAll(/"([^"\n]*)"/g)].map((m) => m[1])), [], f + " draws no private word of its own");
    assert.doesNotMatch(src, /wf_/, f);
  }
  const ls = rd("web/src/ui/linkedServers.js");
  const row = ls.slice(ls.indexOf("the Server's extra features (its hello"), ls.indexOf("a private build's rows: the Server's own capability"));
  assert.deepEqual(gate.tracesIn([...row.matchAll(/"([^"\n]*)"/g)].map((m) => m[1])), [], "the switch's words name no feature");
  const js = gate.bundleSource();
  assert.doesNotMatch(js, /wf_[a-z]/, "public/v2 has no workflow message");
  assert.ok(js.includes("/framed"), "the bundle is built with the Server page frame");
});

test("a Linked Server page's badge is a count bubble only when it is a count: \"5h 41%\" is not 5", async () => {
  const { badgeCount } = await import(require("url").pathToFileURL(require("path").join(__dirname, "..", "web", "src", "ui", "sidebarNav.js")).href);
  assert.equal(badgeCount("2 need you"), 2); assert.equal(badgeCount("3"), 3);
  for (const t of ["5h 41%", "41%", "1.5k", "", null, "need you"]) assert.equal(badgeCount(t), 0, String(t));
});

test("sidebar (ui/sidebarNav.js): a Linked Server page's tile draws the icon that Server names, and the server icon for a name this build does not have", async (t) => {
  const restore = dom.install(); t.after(restore); domExtras();
  // mini-dom keeps only the <svg> tag of an icon, so note the markup each one was built from (lib/dom.js svgEl sets it on a <template>)
  const made = new WeakMap(), create = document.createElement.bind(document);
  document.createElement = (tag) => {
    const e = create(tag); if (tag !== "template") return e;
    return new Proxy(e, { set(o, k, v) { o[k] = v; if (k === "innerHTML" && o.content.firstChild) made.set(o.content.firstChild, String(v)); return true; }, get: (o, k) => o[k] });
  };
  t.after(() => { document.createElement = create; });
  const { createSidebarNav } = await imp("ui/sidebarNav.js"), { icon } = await imp("lib/icons.js");
  const want = (name) => made.get(icon(name, 20));
  assert.ok(want("tasks") && want("server") && want("tasks") !== want("server"), "two different drawings");
  const page = (id, ic) => ({ dest: "srv/home/" + id, href: "#/srv/home/" + id, label: id, icon: ic, sub: "home", title: id + " on home", machine: "home", page: id, badge: null });
  const n = createSidebarNav({});
  n.draw({ sessions: [], gate: gate.CTX.publicDesktop, serverNav: [page("a", "tasks"), page("b", "nope"), page("c", ""), page("d", "constructor"), page("e", undefined)] }, { dest: "fleet" });
  const tiles = n.navEl.querySelectorAll(".nav-item--srv"), drawn = tiles.map((a) => { const svgs = a.querySelectorAll(".nav-ic svg"); assert.equal(svgs.length, 1, "one icon a tile"); return made.get(svgs[0]); });
  assert.equal(tiles.length, 5);
  assert.equal(drawn[0], want("tasks"), "the icon the Server named");
  for (const i of [1, 2, 3, 4]) assert.equal(drawn[i], want("server"), "an unknown, empty or missing name: the server icon (" + tiles[i].getAttribute("aria-label") + ")");
});
