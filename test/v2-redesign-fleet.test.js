// R14 (spec 6.6, concept #fleet): the redesigned Fleet. The pure shaping in web/src/lib/fleet.js (counts from the data, the three groupings, the machine cards,
// what an agent is doing now) and the page itself built in the mini DOM (test/helpers/mini-dom.js): the public fourth card, two-step Stop all and Kill, the Kill
// outside terminals dialog, the empty Fleet, and "Synced from devices" only on a Server's Web console. Neutral fixture data only.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const lib = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const rd = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const NOW = Date.now(), MIN = 60000;

const TERMS = [
  { id: "t1", name: "Checkout page copy", cwd: "/w/web-shop", account: "work", status: "busy", live: true, pid: 101, createdAt: NOW - 70 * MIN, lastActiveAt: NOW - MIN, turns: 3 },
  { id: "t2", name: "Fix broken links", cwd: "/w/docs-site", account: "personal", status: "idle", live: true, pid: 102, createdAt: NOW - 30 * MIN, lastActiveAt: NOW - 2 * MIN, needsInput: { message: "Allow Bash: npm test?" } },
  { id: "t3", name: "Sync notes offline", cwd: "/w/notes-app", account: "work", status: "idle", live: true, pid: 103, createdAt: NOW - 90 * MIN, lastActiveAt: NOW - 20 * MIN },
  { id: "t4", name: "Search page speed", cwd: "/w/web-shop", account: "personal", status: "stopped", live: false, createdAt: NOW - 900 * MIN, lastActiveAt: NOW - 600 * MIN, exitCode: 0 },
];
const OUTSIDE = [{ sid: "s9", name: "From a shell", cwd: "/w/notes-app", pid: 48211, startedAt: NOW - 120 * MIN }];
const PROJECTS = [{ name: "web-shop", path: "/w/web-shop" }, { name: "docs-site", path: "/w/docs-site" }, { name: "notes-app", path: "/w/notes-app" }];
const SYNCED = { accept: { on: true, env: false }, devices: [{ id: "dev-aaaaaaaa", name: "Desk PC", paired: true, used: 1400000, limit: 200000000, lastSync: NOW - 4 * MIN }],
  records: [{ deviceId: "dev-aaaaaaaa", cli: "claude", sid: "r1", title: "Window buttons", cwd: "/w/demo-app", bytes: 640000, lastActiveAt: NOW - 120 * MIN }] };
const state = (o = {}) => ({ route: { dest: "fleet" }, conn: "open", mode: "server", linked: false, features: [], projects: PROJECTS, servers: [], switching: false, machines: [],
  terms: { available: true, terminals: TERMS, outside: OUTSIDE, capacity: { running: 3, max: 8 } }, synced: { devices: [], records: [] }, ...o });

async function agentsFor(F) { return F.markReady(F.buildAgents({ terminals: TERMS, outside: OUTSIDE }), (id) => id === "t3"); }

test("the tab counts come from the data: live agents (and how many need you), terminals Byx runs plus the sessions outside it, running chats for Browsers", async () => {
  const F = await lib("lib/fleet.js");
  const a = await agentsFor(F);
  assert.deepEqual(F.fleetTabCounts(a, 3), { machines: 3, agents: 4, needs: 1, terminals: 5, browsers: 3 });
  assert.deepEqual(F.fleetTabCounts([], 1), { machines: 1, agents: 0, needs: 0, terminals: 0, browsers: 0 });
  assert.deepEqual(F.FLEET_TABS.map((t) => t[1]), ["Machines", "Agents", "Terminals", "Browsers"]);
});

test("the three groupings: by state (Needs you first), by project, by account", async () => {
  const F = await lib("lib/fleet.js");
  const a = await agentsFor(F);
  const st = F.groupFleet(a, "state", PROJECTS);
  assert.deepEqual(st.map((g) => g.label), ["Needs you", "Working", "Ready", "Stopped"]);
  assert.deepEqual(st[1].agents.map((x) => x.id).sort(), ["s9", "t1"], "an outside session is working too");
  const pr = F.groupFleet(a, "project", PROJECTS);
  assert.deepEqual(pr.map((g) => g.label), ["docs-site", "web-shop", "notes-app"], "the group whose first agent needs you comes first, then by state");
  assert.deepEqual(pr.find((g) => g.label === "web-shop").agents.map((x) => x.id), ["t1", "t4"], "inside a group: by state");
  const ac = F.groupFleet(a, "account", PROJECTS);
  assert.deepEqual(ac.map((g) => [g.label, g.agents.length]), [["personal", 2], ["work", 2], ["default", 1]]);
  assert.deepEqual(F.groupFleet(a, "nonsense", PROJECTS).map((g) => g.label), st.map((g) => g.label), "an unknown grouping is by state");
  assert.deepEqual(F.GROUPINGS.map((g) => g[1]), ["By state", "By project", "By account"]);
});

test("what an agent is doing now is said from what the server reports; an SSH host in words", async () => {
  const F = await lib("lib/fleet.js");
  const a = await agentsFor(F), by = (id) => a.find((x) => x.id === id);
  assert.equal(F.nowText(by("t2")), "Asks: Allow Bash: npm test?");
  assert.equal(F.nowText(by("s9")), "Running in its own terminal, started outside");
  assert.match(F.nowText(by("t1")), /^Working · turn 3$/);
  assert.equal(F.nowText(by("t3")), "Finished, not looked at yet");
  assert.match(F.nowText(by("t4")), /^Stopped \S+ ago$/);
  const v = (status) => F.machineView({ key: "ssh:x", kind: "ssh", name: "x", s: { alias: "x", status } }, { now: NOW });
  assert.deepEqual([v({ state: "online", os: "linux", at: NOW - 4 * MIN }).note, v({ state: "offline", at: NOW - MIN }).note, v(null).note], ["Reachable", "Not reached", "Not checked"]);
  assert.equal(v({ state: "online", at: NOW - 4 * MIN }).sub, "ssh · 4m ago", "no made-up system when the check did not say");
  assert.equal(F.killOutsideMessage([{ ok: true }, { ok: false, error: "gone" }]), "Killed 1 process. 1 could not be killed: gone.");
  assert.deepEqual(F.outsideOf(a).map((x) => x.id), ["s9"]);
});

test("the header pill says how many chats run now and how many machines are up", async () => {
  const F = await lib("lib/fleet.js");
  const row = (id, live) => ({ id, live, source: "terminal", terminal: { live, sid: "sid-" + id } });
  const list = [row("t1", true), { id: "s9", live: true, source: "outside", terminal: null }, row("t2", false)];
  const views = new Map([["home", { state: "up" }], ["ssh:a", { state: "down" }], ["ssh:b", { state: "unknown" }]]);
  assert.equal(F.fleetPill(list, views), "2 running · 1 of 3 machines up");
  assert.equal(F.fleetPill([], new Map([["home", { state: "up" }]])), "0 running · 1 of 1 machine up");
});

test("topbar(): subTitle is the sub line's tooltip; without it there is no title attribute", async () => {
  const C = await lib("components.js");
  assert.equal(C.topbar({ title: "Fleet", sub: "1 machine", subTitle: "In total" }).querySelector(".sub").getAttribute("title"), "In total");
  assert.ok(!C.topbar({ title: "Settings", sub: "General" }).querySelector(".sub").getAttribute("title"));
});

// ---- the page in the mini DOM: one document for the whole file (an armed button re-labels itself when its few seconds run out, after its test has ended)
dom.install();
function browserBits() {
  const store = {}, calls = [];
  const prev = { localStorage: globalThis.localStorage, fetch: globalThis.fetch, location: globalThis.location };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.fetch = async (url, o) => { calls.push({ url: String(url), body: o && o.body }); return { ok: true, status: 200, json: async () => ({ ok: true, token: "x", csrf: "x" }), headers: { get: () => "" } }; };
  globalThis.location = { hash: "#/fleet", href: "http://localhost/v2/#/fleet", origin: "http://localhost", pathname: "/v2/" };
  return { store, calls, restore() { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } } };
}
const click = (n) => n.dispatchEvent(dom.makeEvent("click"));
const btn = (root, re) => root.querySelectorAll("button").find((b) => re.test(b.textContent));
async function page(st) {
  const { createFleet } = await lib("ui/fleet.js");
  const f = createFleet({ ws: null, getState: () => st, nav() {}, refreshTerms: async () => true, refreshLists() {}, refreshSynced() {} });
  f.update(st);
  return f;
}
const settle = () => new Promise((r) => setTimeout(r, 20));

const tabBtn = (f, name) => f.el.querySelectorAll(".fl-tabs [role=tab]").find((b) => b.firstChild && b.firstChild.textContent === name);
async function agentsTab(st) { const f = await page(st); click(tabBtn(f, "Agents")); return f; }

test("the header: Fleet, its note, the pill (running · machines up) and + Add machine; tabs with counts replace the number cards; no private trace", async () => {
  const bits = browserBits();
  try {
    const f = await page(state());
    assert.match(f.el.querySelector(".hd h2").textContent, /^Fleet$/);
    assert.equal(f.el.querySelector(".hd .sub").textContent, "Every machine Byx knows and the agents running on them");
    assert.equal(f.el.querySelector(".fl-sum").textContent, "4 running · 1 of 1 machine up");
    assert.ok(f.el.querySelector(".fl-add"), "+ Add machine");
    assert.deepEqual(f.el.querySelectorAll(".fl-tabs [role=tab]").map((b) => b.textContent), ["Machines1", "Agents41", "Terminals5", "Browsers3"], "counts, and the amber needs-you badge on Agents");
    assert.equal(f.el.querySelector(".fl-tabs .tab-n--warn").textContent, "1");
    assert.ok(!f.el.querySelector(".sum"), "no number cards");
    assert.equal(bits.store["byx.v2.fleet.view"], undefined, "Machines is the first view");
    for (const ctx of [gate.CTX.publicServer, gate.CTX.publicDesktop]) {
      const r = await gate.render(async () => (await page(state({ mode: ctx.mode, features: ctx.features }))).el, ctx);
      await gate.assertNoTrace(r, "Fleet " + ctx.mode, ctx);
      assert.ok(!/usage/i.test(r.text), "no account pills without the usage capability");
    }
  } finally { bits.restore(); }
});

test("Agents tab: grouped by state (Stopped folded), one row per agent opening its chat, the needs-you row tinted, Details for the sheet", async () => {
  const bits = browserBits();
  try {
    const f = await agentsTab(state());
    assert.equal(bits.store["byx.v2.fleet.view"], "agents", "the tab is kept");
    assert.deepEqual(f.el.querySelectorAll(".fl-list .tk-ghead").map((g) => g.textContent), ["Needs you1", "Working2", "Idle1", "Stopped1"]);
    assert.equal(f.el.querySelectorAll(".fl-arow").length, 4, "the Stopped group starts folded");
    const need = f.el.querySelector(".fl-arow.need");
    assert.ok(need && /Fix broken links/.test(need.textContent) && need.querySelector("a.fl-arow-main").getAttribute("href") === "#/sessions/t2", "the needs-you row is tinted and opens its chat");
    const outside = f.el.querySelectorAll(".fl-arow").find((r) => /From a shell/.test(r.textContent));
    assert.ok(outside.querySelector("button.fl-arow-main"), "a session outside Byx has no chat here: its row opens Details");
    click(f.el.querySelectorAll(".tk-ghead").find((g) => /^Stopped/.test(g.textContent)));
    assert.equal(f.el.querySelectorAll(".fl-arow").length, 5, "Stopped unfolds");
    assert.equal(JSON.parse(bits.store["byx.v2.fleet.agentFolds"])["s:stopped"], false, "and stays open");
    click(btn(f.el, /^Live only$/));
    assert.equal(bits.store["byx.v2.fleet.state"], "live");
    assert.ok(!/Search page speed/.test(f.el.querySelector(".fl-list").textContent), "Live only leaves the stopped one out");
  } finally { bits.restore(); }
});

test("a drawn linked row names its machine and opens its chat with no Details; a local row keeps Details", async () => {
  const bits = browserBits();
  try {
    const M = await lib("lib/machines.js");
    const machines = M.normalizeMachines([{ id: "studio", name: "Studio", status: "connected", chats: [{ id: "t1", name: "Remote build", cwd: "/w/site", status: "running", lastAt: NOW - MIN }] }]);
    const f = await agentsTab(state({ mode: "desktop", switching: true, machines }));
    const rows = f.el.querySelectorAll(".fl-arow"), row = (title) => rows.find((r) => r.querySelector(".fl-mname").textContent === title);
    const linked = row("Remote build");
    assert.match(linked.querySelector(".fl-msub").textContent, /^Studio · /, "the machine first");
    assert.equal(linked.querySelector("a.fl-arow-main").getAttribute("href"), "#/sessions/studio~t1");
    assert.equal(linked.querySelectorAll("button").length, 0, "no Stop and no Details");
    click(row("Checkout page copy").querySelector(".fl-ainfo"));
    assert.ok(document.body.querySelectorAll(".fl-sheet").length, "a local row's Details opens the sheet");
  } finally { bits.restore(); }
});

test("the groupings switch redraws the rows under group heads; the choice is kept", async () => {
  const bits = browserBits();
  try {
    const f = await agentsTab(state());
    click(btn(f.el, /^By project$/));
    assert.deepEqual(f.el.querySelectorAll(".fl-list .tk-ghead").map((g) => g.textContent.replace(/\d+$/, "")), ["docs-site", "web-shop", "notes-app"]);
    assert.equal(bits.store["byx.v2.fleet.by"], "project");
    click(btn(f.el, /^By account$/));
    assert.equal(f.el.querySelectorAll(".fl-list .tk-ghead").length, 3);
  } finally { bits.restore(); }
});

test("Stop all: a dialog lists what stops; its button is two-step (the first press only arms it), outside sessions are left alone unless ticked", async () => {
  const bits = browserBits();
  try {
    const f = await agentsTab(state());
    click(btn(f.el, /^Stop all…$/));
    const dlg = document.body.querySelector(".fl-dlg");
    assert.ok(dlg, "the dialog is on the body, outside the page render() redraws");
    assert.match(dlg.textContent, /Stop all running chats\?/);
    assert.equal(dlg.querySelectorAll(".li").length, 3, "the three running terminals Byx runs");
    const go = btn(dlg, /^Stop all 3$/);
    click(go); await settle();
    assert.equal(go.textContent, "Press again to stop all 3"); assert.ok(!bits.calls.some((c) => /kill-all/.test(c.url)), "nothing stopped on the first press");
    click(go); await settle();
    const call = bits.calls.find((c) => /kill-all/.test(c.url));
    assert.ok(call, "the second press stops"); assert.deepEqual(JSON.parse(call.body), { outside: false });
  } finally { bits.restore(); }
});

test("Terminals tab: one row per terminal with Open and a two-step Kill; Kill outside terminals lists what it kills, then asks again", async () => {
  const bits = browserBits();
  try {
    const f = await page(state());
    click(tabBtn(f, "Terminals"));
    const rows = f.el.querySelectorAll(".fl-trow");
    assert.equal(rows.length, 5, "the outside line and 4 terminals");
    assert.match(rows[0].textContent, /1 Claude process outside Byx/);
    const t1 = rows.find((r) => /t1 · \/w\/web-shop/.test(r.textContent));
    assert.match(t1.textContent, /work · up 1h/);
    const kill = btn(t1, /^Kill$/);
    click(kill); await settle();
    assert.ok(btn(f.el.querySelectorAll(".fl-trow").find((r) => /t1 · /.test(r.textContent)), /Press again to kill/), "armed, kept across the redraw");
    assert.ok(!bits.calls.some((c) => /terminals\/kill/.test(c.url)));
    const t4 = rows.find((r) => /t4 · /.test(r.textContent));
    assert.ok(btn(t4, /^Resume$/) && btn(t4, /^Remove$/), "a stopped terminal: Resume and a two-step Remove");
    click(btn(rows[0], /Kill outside terminals…/));
    const dlg = document.body.querySelectorAll(".fl-dlg").at(-1);
    assert.match(dlg.textContent, /Kill terminals outside Byx\?/); assert.match(dlg.textContent, /pid 48211/);
    const go = btn(dlg, /^Kill 1 process$/);
    click(go); await settle(); assert.equal(go.textContent, "Press again to kill 1"); assert.ok(!bits.calls.some((c) => /kill-outside/.test(c.url)));
    click(go); await settle();
    assert.deepEqual(JSON.parse(bits.calls.find((c) => /kill-outside/.test(c.url)).body), { sid: "s9" });
  } finally { bits.restore(); }
});

test("the agent detail sheet: a row's Details opens it with Doing now, Account, Machine, Folder and Up; Stop in it is two-step", async () => {
  const bits = browserBits();
  try {
    const f = await agentsTab(state());
    click(f.el.querySelectorAll(".fl-ainfo").find((b) => b.getAttribute("aria-label") === "Details for Checkout page copy"));
    const sh = document.body.querySelectorAll(".fl-sheet").at(-1);
    assert.ok(sh); assert.equal(sh.querySelector("h2").textContent, "Checkout page copy");
    assert.deepEqual(sh.querySelectorAll("dt").map((d) => d.textContent).slice(0, 5), ["Doing now", "Account", "Machine", "Folder", "Up"]);
    const stop = btn(sh, /^Stop$/); click(stop); assert.equal(stop.textContent, "Press again to stop");
    assert.ok(sh.querySelector('a.btn.pri[href="#/sessions/t1"]'), "Open chat");
  } finally { bits.restore(); }
});

test("the empty Fleet says No agents yet with a fresh New chat; Synced from devices only on a Server's Web console", async () => {
  const bits = browserBits();
  try {
    const e = await agentsTab(state({ terms: { available: true, terminals: [], outside: [] } }));
    assert.match(e.el.querySelector(".empt").textContent, /No agents yet/);
    assert.ok(e.el.querySelector('.empt a[href="#/new"]'), "New chat");
    assert.match(e.el.querySelector(".fl-sum").textContent, /^0 running · /);
    const web = await agentsTab(state({ synced: SYNCED }));
    assert.match(web.el.textContent, /Synced from devices/); assert.match(web.el.textContent, /Accept synced records/); assert.match(web.el.textContent, /Delete this device's records/);
    click(tabBtn(web, "Machines"));
    assert.match(web.el.querySelector(".fl-machines").textContent, /Desk PC/, "the device is a machine too");
    const desk = await agentsTab(state({ mode: "desktop", synced: SYNCED }));
    assert.ok(!/Synced from devices/.test(desk.el.textContent), "never on Byx Desktop");
    click(tabBtn(desk, "Machines"));
    assert.match(desk.el.querySelector('.fl-mrow[data-key="home"]').textContent, /This computer/, "the list names This computer");
  } finally { bits.restore(); }
});

test("fleet.js keeps the rules: text only, every two-press button keyed, the live badge's key read; the phone tabs fit and every Fleet control is 44 px there", () => {
  const src = rd("web/src/ui/fleet.js");
  assert.ok(!/innerHTML|insertAdjacentHTML/.test(src));
  assert.ok(src.includes('state: "byx.v2.fleet.state"'), "the state filter key the sidebar's live badge sets");
  assert.match(src, /function openKillOutside\(\)[\s\S]*?const m = modal\(/);
  for (const m of src.matchAll(/armedButton\(\{[^}]*\}/g)) assert.match(m[0], /arms, armKey:/, "keyed: " + m[0].slice(0, 80));
  const css = rd("web/src/fleet.css");
  assert.match(css, /@media \(max-width: 899px\) \{[\s\S]*\.fl-checkall, \.fl-treemore, \.fl-gmore, \.fl-ainfo, \.fl-hmore \{ min-height: 44px; min-width: 44px; \}/);
  assert.match(css, /@media \(max-width: 599px\) \{[\s\S]*\.fl-tabs \.tab \{ flex: 1 1 auto;/);
});

test("a removed host picked from Show removed hosts still has its detail (not 'Not here any more')", async () => {
  const bits = browserBits();
  try {
    const st = state({ servers: [{ alias: "nas", status: "up" }], sidebar: { machineTree: ["h\tssh:nas"] }, route: { dest: "fleet", id: "ssh%3Anas" } });
    const f = await page(st);
    const pane = f.el.querySelector(".fl-detail, .tk-detail");
    assert.ok(pane, "a detail pane");
    assert.doesNotMatch(pane.textContent, /Not here any more/, "the removed host still reads");
    assert.match(pane.textContent, /nas/);
  } finally { bits.restore(); }
});

test("this computer's Stop all here stops the terminals Byx runs and leaves a session running outside Byx alone", async () => {
  const bits = browserBits();
  try {
    const f = await page(state({ route: { dest: "fleet", id: "home" } }));
    const stop = btn(f.el, /^Stop all here/);
    assert.ok(stop, "the button is there");
    assert.match(f.el.textContent, /1 running outside Byx is not stopped here/);
    click(stop); await settle();
    const armed = btn(f.el, /Tap again to stop/); assert.ok(armed, "two presses");
    assert.match(armed.textContent, /stop 3$/, "the three terminals Byx runs, not the one outside");
    click(armed); await settle(); await settle();
    const kills = bits.calls.filter((c) => /\/api\/terminals\//.test(c.url)).map((c) => c.url.replace(/^.*\/api\/terminals\//, "") + " " + c.body);
    assert.equal(kills.filter((k) => /^kill /.test(k)).length, 3, "three terminals stopped: " + kills);
    assert.ok(!kills.some((k) => /kill-outside/.test(k)), "nothing outside was closed: " + kills);
  } finally { bits.restore(); }
});
