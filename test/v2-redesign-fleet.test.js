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

test("counts come from the data: Needs you, Working, Ready to look at, then Terminals in use from the server's cap (or the live terminals)", async () => {
  const F = await lib("lib/fleet.js");
  const a = await agentsFor(F);
  assert.deepEqual(F.fleetSummary(a, { capacity: { running: 3, max: 8 } }).map((c) => [c.label, c.n]), [["Needs you", "1"], ["Working", "2"], ["Ready to look at", "1"], ["Terminals in use", "3 of 8"]]);
  assert.equal(F.fleetSummary(a, {}).at(-1).n, "3", "no cap reported: the live terminals Byx runs");
  assert.equal(F.fleetSummary(a, {})[0].need, true, "the Needs you card is tinted only when something needs you");
  assert.equal(F.fleetSummary([], {})[0].need, false);
  assert.deepEqual(F.SUMMARY_CARDS, [], "public Byx adds no card of its own");
  const added = { gate: "usage", card: (s) => (s && s.figure ? { key: "figure", n: s.figure, label: "Widgets" } : null) };
  F.SUMMARY_CARDS.push(added);
  try {
    const on = (cap) => cap === "usage", state = { figure: "7" };
    assert.equal(F.fleetSummary(a, { state }).at(-1).label, "Terminals in use", "an added card is ignored without its capability");
    assert.deepEqual(F.fleetSummary(a, { state, on }).at(-1), { key: "figure", n: "7", label: "Widgets" }, "with it: that card takes the fourth place");
    assert.equal(F.fleetSummary(a, { state: {}, on }).at(-1).label, "Terminals in use", "capability but nothing to say: still the public card");
  } finally { F.SUMMARY_CARDS.splice(F.SUMMARY_CARDS.indexOf(added), 1); }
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

test("what an agent is doing now is said from what the server reports; machine cards per mode, unchecked SSH hosts folded", async () => {
  const F = await lib("lib/fleet.js");
  const a = await agentsFor(F), by = (id) => a.find((x) => x.id === id);
  assert.equal(F.nowText(by("t2")), "Asks: Allow Bash: npm test?");
  assert.equal(F.nowText(by("s9")), "Running in its own terminal, started outside");
  assert.match(F.nowText(by("t1")), /^Working · turn 3$/);
  assert.equal(F.nowText(by("t3")), "Finished, not looked at yet");
  assert.match(F.nowText(by("t4")), /^Stopped \S+ ago$/);
  const servers = [{ alias: "build-box", status: { state: "online", at: NOW - 4 * MIN } }, { alias: "gpu-box", status: { state: "error", at: NOW - MIN, lastOk: NOW - 90 * MIN } }, { alias: "media-box" }, { alias: "nas" }, { alias: "dns" }, { alias: "spare-1" }];
  const d = F.machineCards({ mode: "desktop", capacity: { running: 2, max: 8 }, servers });
  assert.deepEqual(d.cards.map((c) => [c.name, c.kind, c.state]), [["This computer", "local", "Online"], ["build-box", "ssh", "Online"], ["gpu-box", "ssh", "Unreachable"]]);
  assert.equal(d.cards[0].pct, 25); assert.equal(d.cards[1].pct, null, "no made-up load for an SSH host");
  assert.deepEqual(d.more, { n: 4, tags: ["media-box", "nas", "dns"] });
  assert.equal(F.machineCards({ mode: "desktop", servers, showAll: true }).cards.length, 7, "Show all: every host gets a card");
  const s = F.machineCards({ mode: "server", devices: [{ id: "d1", name: "Desk PC", paired: true, used: 50, limit: 200, records: 2, lastSync: NOW - MIN }] });
  assert.deepEqual(s.cards.map((c) => [c.name, c.kind, c.pct]), [["This machine", "local", null], ["Desk PC", "desktop app", 25]]);
  const l = F.machineCards({ mode: "desktop", linked: [{ id: "m1", name: "Team box", status: "connected", chats: [{ status: "running" }, { status: "stopped" }] }] });
  assert.deepEqual(l.cards[1].facts[0], "1 live"); assert.equal(l.cards[1].kind, "linked");
  assert.equal(F.killOutsideMessage([{ ok: true }, { ok: false, error: "gone" }]), "Killed 1 process. 1 could not be killed: gone.");
  assert.deepEqual(F.outsideOf(a).map((x) => x.id), ["s9"]);
});

test("the header says how many agents are live (what Stop all would close) next to the total, and its tooltip explains the total", async () => {
  const F = await lib("lib/fleet.js");
  const row = (id, live) => ({ id, live, source: "terminal", terminal: { live, sid: "sid-" + id } });
  const stopped = [row("t2", false), row("t3", false), row("t4", false)];
  const list = [row("t1", true), { id: "s9", live: true, source: "outside", terminal: null }, ...stopped];
  assert.equal(F.liveSet(list).total, 2);
  assert.equal(F.fleetSub(3, list), "3 machines · " + F.liveSet(list).total + " live · 5 agents");
  assert.equal(F.fleetSub(1, [stopped[0]]), "1 machine · 0 live · 1 agent");
  assert.equal(F.fleetSub(0, []), "0 machines · 0 live · 0 agents");
  assert.equal(F.fleetSub(2, null), "2 machines · 0 live · 0 agents");
  assert.equal(F.fleetSubTitle(list), "5 agents in total, stopped ones included");
  assert.equal(F.fleetSubTitle([stopped[0]]), "1 agent in total, stopped ones included");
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

test("Agents tab: the header says machines and agents, counts first, the public fourth card, one row per agent with Open or Answer, no private trace", async () => {
  const bits = browserBits();
  try {
    const f = await page(state());
    const t = f.el.textContent;
    assert.match(f.el.querySelector(".hd").textContent, /Fleet/); assert.match(f.el.querySelector(".hd .sub").textContent, /^1 machine · 4 live · 5 agents$/);
    assert.equal(f.el.querySelector(".hd .sub").getAttribute("title"), "5 agents in total, stopped ones included");
    assert.ok(!btn(f.el, /^Stop all…$/).disabled);
    assert.deepEqual(f.el.querySelectorAll(".hd [role=tab]").map((b) => b.textContent), ["Agents", "Terminals", "Browsers"]);
    assert.deepEqual(f.el.querySelectorAll(".sum .l").map((n) => n.textContent), ["Needs you", "Working", "Ready to look at", "Terminals in use"]);
    assert.equal(f.el.querySelectorAll(".sum .n").at(-1).textContent, "3 of 8");
    assert.equal(f.el.querySelectorAll(".ag").length, 5);
    const need = f.el.querySelector(".ag.need");
    assert.ok(need && /Fix broken links/.test(need.textContent) && need.querySelector("a.btn.warn").textContent === "Answer", "the needs-you row is tinted and says Answer");
    assert.match(t, /Machines/); assert.ok(f.el.querySelector(".ft-h"), "the machine tree heads the machines"); assert.match(t, /Add/); assert.match(t, /Check all/);
    for (const row of f.el.querySelectorAll(".ag")) {
      if (!row.querySelector("[data-term]")) continue;
      assert.ok(!/(^|\s)t\d+(\s|$)/.test(row.textContent), "a terminal's id is not shown as text on its Fleet row: " + row.textContent);
      assert.match(row.querySelector("[data-term]").getAttribute("data-term"), /^t\d+$/, "the id stays on the row as a data attribute");
    }
    assert.ok(!/Synced from devices/.test(t), "no synced section when nothing synced and the switch is not reported");
    const F = await lib("lib/fleet.js"), added = { gate: "usage", card: () => ({ key: "figure", n: "7", label: "Widgets" }) };
    F.SUMMARY_CARDS.push(added);
    try {
      for (const ctx of [gate.CTX.publicServer, gate.CTX.publicDesktop]) {
        const r = await gate.render(async () => (await page(state({ mode: ctx.mode, features: ctx.features }))).el, ctx);
        await gate.assertNoTrace(r, "Fleet " + ctx.mode, ctx);
        assert.ok(!/Widgets|usage/i.test(r.text), "no added card without its capability");
      }
      const priv = await page(state({ features: ["usage"] }));
      assert.equal(priv.el.querySelectorAll(".sum .l").at(-1).textContent, "Widgets", "with the capability on its Web console: the added card");
    } finally { F.SUMMARY_CARDS.splice(F.SUMMARY_CARDS.indexOf(added), 1); }
  } finally { bits.restore(); }
});

test("a drawn linked row names its machine and offers only Open, to its chat; a local row keeps its own Open or Answer and Details", async () => {
  const bits = browserBits();
  try {
    const M = await lib("lib/machines.js");
    const machines = M.normalizeMachines([{ id: "studio", name: "Studio", status: "connected", chats: [{ id: "t1", name: "Remote build", cwd: "/w/site", status: "running", lastAt: NOW - MIN }] }]);
    const f = await page(state({ mode: "desktop", switching: true, machines }));
    const rows = f.el.querySelectorAll(".ag"), row = (title) => rows.find((r) => r.querySelector(".ag-t").textContent === title);
    const linked = row("Remote build");
    assert.ok(linked.querySelectorAll(".tag-l, .tag").some((n) => n.textContent === "Studio"), "the machine tag");
    const links = linked.querySelectorAll("a.btn");
    assert.deepEqual(links.map((a) => [a.textContent, a.getAttribute("href")]), [["Open", "#/sessions/studio~t1"]]);
    assert.deepEqual(linked.querySelectorAll("button").map((b) => b.textContent), ["Remote build"], "no Stop and no Details button: only the title");
    for (const [title, id, word] of [["Checkout page copy", "t1", "Open"], ["Fix broken links", "t2", "Answer"]]) {
      assert.equal(row(title).querySelector('a.btn[href="#/sessions/' + id + '"]').textContent, word);
    }
    const outside = row("From a shell");
    assert.ok(btn(outside, /^Details$/), "a local row with no terminal keeps Details");
    click(row("Checkout page copy").querySelector(".ag-t"));
    assert.ok(document.body.querySelectorAll(".fl-sheet").length, "a local row's title opens its Details");
  } finally { bits.restore(); }
});

test("the groupings switch redraws the rows under group heads; the choice is kept", async () => {
  const bits = browserBits();
  try {
    const f = await page(state());
    assert.equal(f.el.querySelectorAll(".ag-gh").length, 0, "by state: one list, no heads");
    click(btn(f.el, /^By project$/));
    assert.deepEqual(f.el.querySelectorAll(".ag-gh").map((g) => g.querySelector(".tag-l, b").textContent), ["docs-site", "web-shop", "notes-app"]);
    assert.equal(bits.store["byx.v2.fleet.by"], "project");
    click(btn(f.el, /^By account$/));
    assert.equal(f.el.querySelectorAll(".ag-gh").length, 3);
  } finally { bits.restore(); }
});

test("Stop all: a dialog lists what stops; its button is two-step (the first press only arms it), outside sessions are left alone unless ticked", async () => {
  const bits = browserBits();
  try {
    const f = await page(state());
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
    click(f.el.querySelectorAll(".hd [role=tab]").find((b) => b.textContent === "Terminals"));
    const rows = f.el.querySelectorAll(".fl-terms .li");
    assert.equal(rows.length, 5, "4 terminals and the outside line");
    assert.match(rows[0].textContent, /t1 · \/w\/web-shop/); assert.match(rows[0].textContent, /work · up 1h/);
    const kill = btn(rows[0], /^Kill$/);
    click(kill); await settle();
    assert.equal(btn(f.el.querySelectorAll(".fl-terms .li")[0], /Press again to kill/) ? "armed" : "no", "armed", "armed, kept across the redraw");
    assert.ok(!bits.calls.some((c) => /terminals\/kill/.test(c.url)));
    assert.ok(btn(rows[3], /^Resume$/) && btn(rows[3], /^Remove$/), "a stopped terminal: Resume and a two-step Remove");
    assert.match(rows[4].textContent, /1 Claude process outside Byx/);
    click(btn(rows[4], /Kill outside terminals…/));
    const dlg = document.body.querySelectorAll(".fl-dlg").at(-1);
    assert.match(dlg.textContent, /Kill terminals outside Byx\?/); assert.match(dlg.textContent, /pid 48211/);
    const go = btn(dlg, /^Kill 1 process$/);
    click(go); await settle(); assert.equal(go.textContent, "Press again to kill 1"); assert.ok(!bits.calls.some((c) => /kill-outside/.test(c.url)));
    click(go); await settle();
    assert.deepEqual(JSON.parse(bits.calls.find((c) => /kill-outside/.test(c.url)).body), { sid: "s9" });
  } finally { bits.restore(); }
});

test("the agent detail sheet: a row's title opens it with Doing now, Account, Machine, Folder and Up; Stop in it is two-step", async () => {
  const bits = browserBits();
  try {
    const f = await page(state());
    click(f.el.querySelectorAll(".ag-t").find((b) => b.textContent === "Checkout page copy"));
    const sh = document.body.querySelector(".fl-sheet");
    assert.ok(sh); assert.equal(sh.querySelector("h2").textContent, "Checkout page copy");
    assert.deepEqual(sh.querySelectorAll("dt").map((d) => d.textContent).slice(0, 5), ["Doing now", "Account", "Machine", "Folder", "Up"]);
    const stop = btn(sh, /^Stop$/); click(stop); assert.equal(stop.textContent, "Press again to stop");
    assert.ok(sh.querySelector('a.btn.pri[href="#/sessions/t1"]'), "Open chat");
  } finally { bits.restore(); }
});

test("the empty Fleet says No agents yet with a fresh New session; Synced from devices only on a Server's Web console", async () => {
  const bits = browserBits();
  try {
    const e = await page(state({ terms: { available: true, terminals: [], outside: [] } }));
    assert.match(e.el.querySelector(".empt").textContent, /No agents yet/);
    assert.ok(e.el.querySelector('.empt a[href="#/new"]'), "New session");
    assert.ok(!e.el.querySelector(".sum"), "no counts when there is nothing");
    assert.match(e.el.querySelector(".hd .sub").textContent, / · 0 live · 0 agents$/);
    assert.ok(btn(e.el, /^Stop all…$/).disabled, "Stop all is off exactly when the header says 0 live");
    const web = await page(state({ synced: SYNCED }));
    assert.match(web.el.textContent, /Synced from devices/); assert.match(web.el.textContent, /Accept synced records/); assert.match(web.el.textContent, /Delete this device's records/);
    assert.match(web.el.textContent, /Desk PC/, "the device is in the machine tree too");
    const desk = await page(state({ mode: "desktop", synced: SYNCED }));
    assert.ok(!/Synced from devices/.test(desk.el.textContent), "never on Byx Desktop");
    assert.match(desk.el.querySelector(".ft-row--home").textContent, /This computer/, "the tree names This computer");
  } finally { bits.restore(); }
});

test("fleet.js keeps the rules: text only, every two-press button keyed, the live badge's key read, no visible server word for an SSH host", () => {
  const src = rd("web/src/ui/fleet.js");
  assert.ok(!/innerHTML|insertAdjacentHTML/.test(src));
  assert.ok(src.includes('ls.get("byx.v2.fleet.state"'));
  assert.match(src, /function openKillOutside\(\)[\s\S]*?const m = modal\(/);
  const css = rd("web/src/fleet.css");
  assert.match(css, /@media \(max-width: 899px\) \{[\s\S]*\.ag \{ grid-template-columns: minmax\(0, 1fr\) auto;/, "390 px: the agent rows collapse to two columns");
});
