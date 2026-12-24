// R18 (spec 6.9, concept #prefs setSec = servers, security, approvals, usage, updates): Settings › Connections, Safety and About.
// The pure rules (lib/settingsNav.js, lib/group.js routes, lib/securityData.js counts and audit lines, ui/linkedServers.js steps) and the sections built in the
// mini DOM (test/helpers/mini-dom.js): #/security redirects to Approvals and audit, the sections per mode (spec 2), a Linked Server's private rows only with that
// Server's capability, the three Link a Server steps, the panic switch's two steps, and no private trace without the capability (test/helpers/private-gate.js).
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
const click = (n) => n.dispatchEvent(dom.makeEvent("click"));
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const NOW = Date.now();

// What the engine answers here: the shapes of v2/security.js, src/protocol.ts hello and v2/server-usage.js, with neutral data.
const SECURITY = {
  ok: true, unlock: { enabled: true, unlocked: true, until: NOW + 3600e3, methods: { totp: true, totpPending: false, passkey: true } },
  audit: [{ at: NOW - 60e3, kind: "unlock", what: "Unlocked with a code for 24 hours", who: "me@example.com", res: "ok" },
    { at: NOW - 120e3, kind: "access", what: "Sign-in from an unknown device or login", who: "100.9.9.9", res: "blocked" },
    { at: NOW - 180e3, kind: "run", what: "Workflow review started", who: "you", res: "ok" }],
  checklist: [{ id: "agents", title: "Terminals are stopped", note: "Done by the panic switch." }, { id: "network", title: "Take it off the network", note: "On the host." }],
  devices: { max: 10, pending: [{ id: "p1", name: "Laptop", os: "windows", code: "4F7-K2Q", tailnetDevice: "laptop" }], list: [{ id: "d1", name: "Desk PC", os: "linux", pairedAt: NOW - 86400e3, lastSeen: NOW - 60e3 }] },
  panicReady: true, about: { startedAt: NOW - 600e3 },
};
const DESKTOP_SECURITY = { ok: true, profile: "desktop", audit: SECURITY.audit.slice(0, 2), about: { startedAt: NOW - 600e3 } };
const USAGE = { ok: true, supported: true, now: NOW, caps: { disks: true, net: true }, history: { minute: [], live: [] },
  snapshot: { t: NOW, host: { name: "host", cores: 4, uptimeS: 3600 }, cpu: { pct: 23 }, mem: { used: 4e9, total: 16e9, avail: 12e9 }, disks: [{ mount: "/", fs: "ext4", used: 1e10, avail: 9e10, total: 1e11, pct: 10 }],
    net: { total: { rxBps: 1000, txBps: 500 }, ifaces: [] }, procs: { count: 100, running: 1, top: [{ pid: 1, comm: "node", user: "me", state: "S", cpu: 9, rss: 1e8 }] }, terminals: [{ id: "t1", name: "chat", cpu: 1, rss: 1e7, procs: 2 }] } };

let answers = { "/api/v2/security": SECURITY, "/api/hello": { ok: true, level: 2, minLevel: 1, version: "1.3.0", features: [] }, "/api/v2/server-usage": USAGE };
const posts = [];
function browserBits(saved = {}) {
  const store = { ...saved };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.fetch = async (url, init = {}) => {
    const p = String(url).replace(/^https?:\/\/[^/]+/, "").split("?")[0];
    if (init.method === "POST") { posts.push([p, init.body ? JSON.parse(init.body) : null]); return { ok: true, status: 200, json: async () => ({ ok: true, csrf: "c", actions: ["Every terminal was stopped"] }) }; }
    const a = answers[p];
    return a ? { ok: true, status: 200, json: async () => a } : { ok: false, status: 503, json: async () => ({}) };
  };
  patchDoc();
  return store;
}
// What the sections use beyond the mini DOM: replaceChildren, createElementNS (the sparklines, ui/spark.js) and style.setProperty (Server usage's tables).
function patchDoc() {
  const doc = globalThis.document; if (!doc || doc.__r18) return;
  doc.__r18 = true;
  const make = doc.createElement.bind(doc);
  doc.createElement = (tag) => { const el = make(tag); if (el.style && !el.style.setProperty) el.style.setProperty = function (k, v) { this[k] = v; }; return el; };
  if (!doc.createElementNS) doc.createElementNS = (_ns, tag) => doc.createElement(tag);
  const proto = Object.getPrototypeOf(make("div"));
  if (proto && !proto.replaceChildren) proto.replaceChildren = function (...kids) { while (this.childNodes.length) this.childNodes[0].remove(); this.append(...kids); };
}
const keepDoc = dom.install(); browserBits();
const opened = [];
test.after(async () => { for (const s of opened) s.hide(); await tick(50); keepDoc(); });

const fakeWs = { send: () => true }, fakeBus = { on: () => {} };
/** Settings on a section, in a mode, with a gate ctx; waits for its data. -> { el, s } */
async function settingsOn(sec, ctx, { linked = false, terms = [], saved } = {}) {
  if (saved) browserBits(saved);
  patchDoc();
  const { createSettings } = await lib("ui/settings.js");
  const s = createSettings({ getAccent: () => "#2bd373", onAccent: () => {}, mode: ctx.mode, desktop: ctx.mode === "desktop", ws: fakeWs, bus: fakeBus, nav: () => {} });
  opened.push(s);
  const st = { route: { dest: "settings", id: null, sub: sec }, mode: ctx.mode, linked, features: ctx.features, termMax: 8, v2terms: terms, conn: "open" };
  s.update(st); await tick(); s.update(st); await tick();
  return { el: s.el, s, st };
}
const text = (el) => el.textContent.replace(/\s+/g, " ");

test("#/security redirects to Settings › Approvals and audit; every new section has its route", async () => {
  const G = await lib("lib/group.js"), N = await lib("lib/settingsNav.js");
  assert.deepEqual(G.parseRoute("#/security"), { dest: "settings", id: null, draft: false, project: "", sub: "approvals", redirect: "#/settings/approvals" });
  assert.deepEqual(G.parseRoute("#/security/anything"), G.parseRoute("#/security"));
  assert.deepEqual(N.MOVED, { security: "approvals" });
  for (const sec of ["servers", "usage", "security", "approvals", "updates"]) {
    const r = G.parseRoute("#/settings/" + sec);
    assert.equal(r.sub, sec); assert.equal(r.redirect, undefined); assert.equal(G.routeHash(r), "#/settings/" + sec);
  }
  const app = rd("web/src/app.js");
  assert.deepEqual((await lib("lib/showing.js")).whatShows({ route: G.parseRoute("#/security") }), { replace: "#/settings/approvals" }, "the draw's decision is to replace the address");
  assert.match(app, /if \(d\.replace\) \{ location\.replace\(d\.replace\); return; \}/, "the address bar is replaced, then it draws again");
  assert.doesNotMatch(app, /createSecurity|createUsage|"security" \? "security"/, "no Security or Server usage page of its own any more");
});

test("Security leaves the sidebar nav; Safety and About in the Settings nav with their notes", async () => {
  const { NAV } = await lib("ui/sidebarNav.js");
  assert.ok(!NAV.some((n) => n.dest === "security"), "no Security destination in the sidebar");
  const N = await lib("lib/settingsNav.js");
  const desk = N.settingsNav({ mode: "desktop", linkedCount: 0, version: "1.3.0" }), web = N.settingsNav({ mode: "server", version: "1.3.0" });
  const of = (nav, sec) => nav.flatMap((g) => g.items).find((i) => i.sec === sec);
  assert.deepEqual(desk.map((g) => g.group), ["This app", "Connections", "Safety", "About"]);
  assert.equal(of(desk, "security").note, "Server", "Desktop: sign-in lives on the Server");
  assert.equal(of(web, "security").note, "");
  assert.equal(of(web, "updates").note, "1.3.0");
  assert.equal(of(desk, "usage"), undefined, "Server usage only on the Web console");
  assert.equal(of(web, "servers"), undefined, "Servers only on Byx Desktop");
});

test("per-mode sections: Sign-in and security (Web console: factors, Lock now, linked desktop apps; Desktop: the explanation only)", async () => {
  answers["/api/v2/security"] = SECURITY;
  const { el } = await settingsOn("security", gate.CTX.publicServer);
  const t = text(el.querySelector(".set-slot"));
  for (const w of ["Passkeys", "Authenticator app", "Lock now", "Linked desktop apps", "Desk PC", "wants to link"]) assert.ok(t.includes(w), w);
  assert.ok(el.querySelectorAll(".set-slot a").some((a) => a.getAttribute("href") === "/2fa"), "passkeys and the authenticator are managed on /2fa");
  const approve = el.querySelectorAll(".set-slot button").find((b) => b.textContent === "Approve");
  assert.equal(approve.disabled, false, "Approve is always enabled: the server checks the code, the page never knows it");
  const revoke = el.querySelectorAll(".set-slot button").find((b) => b.textContent === "Revoke");
  click(revoke);
  assert.ok(el.querySelectorAll(".set-slot button").some((b) => b.textContent === "Revoke now"), "Revoke asks a second time");
  const desk = await settingsOn("security", gate.CTX.publicDesktop);
  const dt = text(desk.el.querySelector(".set-slot"));
  assert.match(dt, /no sign-in of its own/);
  for (const w of ["Lock now", "Manage on the Server", "Linked desktop apps"]) assert.ok(!dt.includes(w), "Desktop, not linked: no " + w);
  assert.equal(desk.el.querySelectorAll(".set-slot .li").length, 0, "no rows: the explanation only");
  assert.ok(!desk.el.querySelectorAll(".set-slot a").some((a) => a.getAttribute("href") === "/2fa"));
});

// a stand-in for the rule a build adds for its own audit lines (lib/securityData.js AUDIT_GATED)
async function withAuditRule() {
  const { AUDIT_GATED } = await lib("lib/securityData.js");
  if (!AUDIT_GATED.length) AUDIT_GATED.push({ gate: "workflows", test: (l) => !!l && (l.kind === "workflow" || /\bworkflow\b/i.test(String(l.what))) });
}

test("the public build hides no audit line", async () => {
  const S = await lib("lib/securityData.js");
  assert.deepEqual(S.AUDIT_GATED, []);
  assert.deepEqual(S.auditLines(SECURITY.audit).map((l) => l.what), SECURITY.audit.map((l) => l.what));
});

test("per-mode sections: Approvals and audit (counts, audit log, the panic switch in two steps with its result block; Desktop: the audit list only)", async () => {
  await withAuditRule();
  answers["/api/v2/security"] = SECURITY;
  const terms = [{ id: "a", status: "needs_you" }, { id: "b", status: "running" }, { id: "c", status: "running" }];
  const { el } = await settingsOn("approvals", gate.CTX.publicServer, { terms });
  const nums = el.querySelectorAll(".sc-sum .card").map((c) => [c.querySelector(".l").textContent, c.querySelector(".n").textContent]);
  assert.deepEqual(nums, [["Waiting for you", "1"], ["Decided today", "2"], ["Running on this Server", "2"]]);
  assert.ok(el.querySelector(".sc-sum .card.need"), "a chat waiting: the amber card");
  assert.equal(el.querySelectorAll(".sc-audit .sc-line").length, 2, "the workflow line is not shown without the capability");
  assert.doesNotMatch(text(el.querySelector(".sc-audit")), /workflow/i);
  const cut = el.querySelectorAll("button").find((b) => b.textContent === "Cut off access…");
  assert.ok(cut, "step one: the callout's button"); assert.ok(el.querySelector(".callout.w"));
  click(cut);
  const go = el.querySelectorAll("button").find((b) => b.textContent === "Cut off access now");
  assert.ok(go, "step two: the words and a fresh code"); assert.equal(go.disabled, true, "not before both are typed");
  const [words, code] = el.querySelectorAll(".sc-ask input");
  words.value = "cut off access"; words.dispatchEvent(dom.makeEvent("input")); code.value = "123456"; code.dispatchEvent(dom.makeEvent("input"));
  assert.equal(go.disabled, false);
  click(go); await tick(40);
  assert.ok(posts.some(([p, b]) => p === "/api/v2/security/panic" && b.confirm === "cut off access" && b.code === "123456"));
  const done = el.querySelector(".sc-done");
  assert.ok(done, "the result block"); assert.match(text(done), /Access cut off\./); assert.match(text(done), /Terminals are stopped/, "with the checklist");
  answers["/api/v2/security"] = DESKTOP_SECURITY;
  const desk = await settingsOn("approvals", gate.CTX.publicDesktop, { terms });
  assert.equal(desk.el.querySelectorAll(".sc-audit .sc-line").length, 2);
  assert.ok(!desk.el.querySelectorAll("button").some((b) => /Cut off access/.test(b.textContent)), "Desktop: no panic switch");
  assert.match(text(desk.el.querySelector(".sc-sum")), /Running here/);
  answers["/api/v2/security"] = SECURITY;
});

test("per-mode sections: Server usage only on the Web console (summary cards, Fleet link), Updates in both modes", async () => {
  const { el } = await settingsOn("usage", gate.CTX.publicServer);
  assert.equal(el.querySelector(".set-slot").dataset.sec, "usage");
  assert.deepEqual(el.querySelectorAll(".us-lc b").map((b) => b.textContent), ["CPU", "Memory", "Network"]);
  assert.equal(el.querySelectorAll(".us-lc svg").length, 3, "a sparkline each");
  assert.ok(el.querySelectorAll(".set-slot a").some((a) => a.getAttribute("href") === "#/fleet"), "Terminals with a Fleet link");
  assert.match(text(el), /Disk \//); assert.match(text(el), /Busiest programs/);
  const desk = await settingsOn("usage", gate.CTX.publicDesktop);
  assert.equal(desk.el.querySelector(".set-slot").dataset.sec, "general", "no Server usage on Byx Desktop");
  const up = await settingsOn("updates", gate.CTX.publicServer);
  assert.match(text(up.el.querySelector(".set-slot")), /Byx Server 1\.3\.0/);
  assert.ok(up.el.querySelectorAll(".set-slot a").some((a) => a.getAttribute("href") === "#/changelog"), "What's new");
  const U = await lib("ui/settingsUpdates.js");
  assert.deepEqual([U.updateRow("desktop", "1.3.0").product, U.updateRow("server", "").version], ["Desktop", ""]);
  assert.match(U.updateRow("desktop", "1.3.0").sub, /Check for updates in the tray menu/);
});

test("approval counts and audit lines (pure)", async () => {
  const S = await lib("lib/securityData.js");
  await withAuditRule();
  const day = new Date(2026, 10, 29, 12).getTime();
  const audit = [{ at: day - 3600e3, res: "ok", what: "a" }, { at: day - 7200e3, res: "info", what: "b" }, { at: day - 86400e3 * 2, res: "blocked", what: "c" }];
  assert.deepEqual(S.approvalCounts([{ status: "needs_you" }, { status: "running" }, { status: "idle" }], audit, day), { waiting: 1, decided: 1, running: 1 });
  assert.deepEqual(S.approvalCounts(null, null, day), { waiting: 0, decided: 0, running: 0 });
  const lines = [{ what: "Workflow PR review started" }, { what: "Unlocked" }, { kind: "workflow", what: "x" }];
  assert.deepEqual(S.auditLines(lines).map((l) => l.what), ["Unlocked"], "no on(): a gated line is hidden");
  assert.deepEqual(S.auditLines(lines, (g) => g === "tasks").map((l) => l.what), ["Unlocked"]);
  assert.equal(S.auditLines(lines, (g) => g === "workflows").length, 3);
  assert.deepEqual(S.factorRows({ methods: { passkey: false, totp: true } }).map((r) => [r.title, r.sub]), [["Passkeys", "None yet"], ["Authenticator app", "On"]]);
});

// ---- Settings › Servers (Byx Desktop): a fake shell and provider
function fakeLinks(list) {
  const shell = { links: async () => ({ servers: list.map((m) => ({ origin: m.origin, name: m.name, state: m.state })), deviceName: "This PC" }), linkStart: async () => ({ code: "K7Q-4MD", name: "This PC" }), linkStatus: async () => ({ state: "pending" }), unlink: async () => {} };
  const synced = [];
  const provider = { machines: () => list.filter((m) => m.state !== "pending"), entries: () => list.map((m) => ({ origin: m.origin, name: m.name, state: m.state })), watch: () => {}, refresh: () => {}, polling: () => {},
    setSync: (id, on) => synced.push([id, on]), unlink: async () => {}, reconfirm: async () => {} };
  return { shell, provider, synced };
}
const server = (o = {}) => ({ id: "home", name: "home", origin: "https://home.example.ts.net", state: "linked", status: "connected", version: "1.3.0", features: ["pairing"], sync: { on: false, images: true, state: "off" }, ...o });

test("Link a Server: three step cards, the first one current; the code step shows the code and the time left", async () => {
  const L = await lib("ui/linkedServers.js");
  assert.equal(L.linkStepNo(null), 1); assert.equal(L.linkStepNo({ step: "checking" }), 1); assert.equal(L.linkStepNo({ step: "code" }), 2); assert.equal(L.linkStepNo({ step: "linked" }), 3); assert.equal(L.linkStepNo({ step: "denied" }), 1);
  assert.equal(L.timeLeft(252000), "4:12 left"); assert.equal(L.timeLeft(-5), "0:00 left");
  const f = fakeLinks([]);
  const ls = L.createLinkedServers(f);
  await tick();
  const steps = ls.el.querySelectorAll(".ls-step");
  assert.equal(steps.length, 3);
  assert.deepEqual(steps.map((s) => s.querySelector("h4").textContent), ["Pick your Server", "Check the code", "Approve on the Server"]);
  assert.deepEqual(steps.map((s) => s.className.includes("current")), [true, false, false]);
  assert.match(text(ls.el), /Step 1 of 3/);
  assert.ok(ls.el.querySelector("input[name=ls-address]"));
  assert.match(rd("web/src/ui/linkedServers.js"), /h\("div", \{ class: "ls-bigcode mono", "aria-label": "Pairing code" \}, step\.code/, "step 2: the code in large mono");
});

test("Linked: a row per Server with Unlink, the Sync switch; private rows only when that Server reports the capability, none in public", async () => {
  const L = await lib("ui/linkedServers.js");
  const row = { gate: "workflows", row: (m) => { const d = globalThis.document.createElement("div"); d.className = "li"; d.textContent = "Private row for " + m.name; return d; } };
  const plain = fakeLinks([server()]);
  const a = L.createLinkedServers({ ...plain, serverRows: [row] }); await tick();
  assert.match(text(a.el), /home/); assert.match(text(a.el), /Unlink/); assert.match(text(a.el), /Sync Local chats to it/);
  assert.doesNotMatch(text(a.el), /Private row/, "the Server does not report the capability");
  assert.equal(a.el.querySelectorAll(".ls-step").length, 0, "linked: no steps until Link another Server");
  const priv = fakeLinks([server({ features: ["pairing", "workflows"] })]);
  const b = L.createLinkedServers({ ...priv, serverRows: [row] }); await tick();
  assert.match(text(b.el), /Private row for home/, "the Server reports it: the row shows");
  const pub = L.createLinkedServers(fakeLinks([server({ features: ["pairing", "workflows"] })])); await tick();
  assert.doesNotMatch(text(pub.el), /workflow/i, "public Byx passes no rows: no trace even when the Server has the capability");
  const sw = a.el.querySelectorAll("[role=switch]")[0];
  click(sw);
  assert.equal(plain.synced.length, 0, "switching Sync on asks first (today's rule)");
  const off = fakeLinks([server({ sync: { on: true, images: true, state: "ok" } })]);
  const c = L.createLinkedServers(off); await tick();
  click(c.el.querySelectorAll("[role=switch]")[0]);
  assert.deepEqual(off.synced, [["home", false]], "switching it off does not ask");
  assert.doesNotMatch(rd("web/src/ui/linkedServers.js"), /Show workflows/, "the switch itself comes from a private build");
});

test("Servers page never shows null or undefined", async () => {
  const L = await lib("ui/linkedServers.js");
  const clean = (el, state) => {
    // node by node, spaced: textContent glues a stray "null" to the next word, where a word match would miss it
    assert.doesNotMatch(el.childNodes.map(text).join(" "), /\bnull\b|\bundefined\b/, state);
    assert.deepEqual(el.childNodes.map((n) => n.nodeType), el.childNodes.map(() => 1), state + ": only elements at the top");
  };
  const none = L.createLinkedServers(fakeLinks([])); await tick();
  clean(none.el, "no Server linked");
  const one = L.createLinkedServers(fakeLinks([server()])); await tick();
  clean(one.el, "linked, steps hidden");
  const more = one.el.querySelectorAll("button").find((b) => b.textContent === "Link another Server");
  click(more);
  assert.equal(one.el.querySelectorAll(".ls-step").length, 3);
  clean(one.el, "adding");
  // a link step: the Server's hello is fine and its approval is still awaited
  const hello = answers["/api/hello"];
  answers["/api/hello"] = { ...hello, features: ["pairing"] };
  const f = fakeLinks([server()]);
  let unlinked = 0;
  f.shell.unlink = async () => { unlinked++; };
  const pending = L.createLinkedServers(f); await tick();
  click(pending.el.querySelectorAll("button").find((b) => b.textContent === "Link another Server"));
  const address = pending.el.querySelector("input[name=ls-address]");
  address.value = "other.example.ts.net"; address.dispatchEvent(dom.makeEvent("input"));
  click(pending.el.querySelectorAll("button").find((b) => b.textContent === "Next"));
  await tick(40);
  assert.ok(pending.el.querySelector(".ls-bigcode"), "the code step is on screen");
  clean(pending.el, "waiting for approval");
  click(pending.el.querySelectorAll(".ls-step button").find((b) => b.textContent === "Cancel"));      // stop the wait
  await tick();
  assert.equal(unlinked, 1);
  clean(pending.el, "after Cancel");
  answers["/api/hello"] = hello;
});

test("no <select> and no private trace in the new sections, in every gate case", async () => {
  for (const sec of ["usage", "security", "approvals", "updates"]) {
    for (const c of await gate.matrix(async (ctx) => (await settingsOn(sec, ctx)).el)) {
      if (!c.ctx.features.length) await gate.assertNoTrace(c, "Settings › " + sec + " (" + c.name + ")", c.ctx);
      assert.equal(c.el.querySelectorAll("select").length, 0, sec);
    }
  }
  for (const f of ["security.js", "usage.js", "linkedServers.js", "settingsUpdates.js"]) assert.doesNotMatch(rd("web/src/ui/" + f), /h\(\s*["']select["']/, f);
});
