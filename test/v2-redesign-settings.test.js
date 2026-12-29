// R17 (spec 6.9, concept #prefs): the Settings shell and its "This app" sections. The pure rules (lib/settingsNav.js, lib/group.js routes, lib/accent.js presets,
// lib/pushView.js choices) and Settings itself built in the mini DOM (test/helpers/mini-dom.js): the section list per mode, a route per section, the Link callout
// rule, the six accent presets and Custom, no <select> anywhere in Settings, and no private trace without the capability (test/helpers/private-gate.js).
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

// What Settings needs from a browser beyond the mini DOM: storage (the Link card's dismissal, the window-button side).
function browserBits(saved = {}) {
  const store = { ...saved }, prev = { localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });      // no server: every section shows its "could not load" state
  const doc = globalThis.document, proto = doc && Object.getPrototypeOf(doc.createElement("div"));
  if (proto && !proto.replaceChildren) proto.replaceChildren = function (...kids) { while (this.childNodes.length) this.childNodes[0].remove(); this.append(...kids); };      // the mini DOM has append and remove: enough for replaceChildren
  return { store, restore() { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } } };      // (the file-wide stubs below stay)
}

// The sections load their data after they are drawn (and redraw when it arrives, or does not): one document, storage and fetch stay in place for the whole file,
// so that late redraw has a page to draw on. Each render below still gets a fresh mini DOM (private-gate.js) or this one.
const keepDoc = dom.install(), keepBits = browserBits();
test.after(async () => { await new Promise((r) => setTimeout(r, 50)); keepBits.restore(); keepDoc(); });

/** Settings on a section, in a mode, with a gate ctx. -> its element. */
async function settingsOn(sec, ctx, { saved, accent = "#2bd373", linked = false } = {}) {
  const bits = browserBits(saved);
  try {
    const { createSettings } = await lib("ui/settings.js");
    const picked = [];
    const s = createSettings({ getAccent: () => accent, onAccent: (hex) => picked.push(hex), mode: ctx.mode, desktop: ctx.mode === "desktop" });
    s.update({ route: { dest: "settings", id: null, sub: sec }, mode: ctx.mode, linked, features: ctx.features, termMax: 8 });
    s.el.picked = picked;
    return s.el;
  } finally { bits.restore(); }
}
const navText = (el) => el.querySelectorAll(".snav a").map((a) => a.querySelector("span").textContent);

test("section list per mode: This app on both, Servers only on Byx Desktop, Server usage only on the Web console; groups in order, no empty group", async () => {
  const N = await lib("lib/settingsNav.js");
  const web = N.settingsNav({ mode: "server" }), desk = N.settingsNav({ mode: "desktop", linkedCount: 0 });
  assert.deepEqual(web.map((g) => g.group), ["This app", "Connections", "Safety", "About"], "R18 added Safety and About");
  assert.deepEqual(web[0].items.map((i) => i.label), ["General", "Accounts", "Project folders", "Shared setup", "Crosstalk", "Other providers", "Workflows", "Notifications", "Voice input"]);
  assert.deepEqual(web[1].items.map((i) => i.sec), ["usage"]);
  assert.deepEqual(desk[1].items.map((i) => [i.sec, i.note]), [["servers", "0 linked"]], "Desktop: Servers with the 0 linked note");
  assert.equal(N.settingsNav({ mode: "desktop", linkedCount: 1 })[1].items[0].note, "", "linked: no note (concept)");
  assert.deepEqual(N.sectionsFor("server"), ["general", "accounts", "projects", "shared", "crosstalk", "providers", "flows", "notify", "voice", "usage", "security", "approvals", "updates"]);
  assert.deepEqual(N.sectionsFor("desktop"), ["general", "accounts", "projects", "shared", "crosstalk", "providers", "flows", "notify", "voice", "servers", "security", "approvals", "updates"]);
  assert.deepEqual(N.sectionsFor("anything"), N.sectionsFor("server"), "an unknown mode is the Web console");
  for (const g of [...web, ...desk]) for (const i of g.items) assert.equal(i.href, "#/settings/" + i.sec);
});

test("routes: #/settings/<sec> per section, routeHash round-trips it, #/settings and an unknown or other-mode section show General", async () => {
  const G = await lib("lib/group.js"), N = await lib("lib/settingsNav.js");
  assert.deepEqual([...G.SETTINGS_SUBS].sort(), N.SECTIONS.map((s) => s.sec).sort(), "every section has a route");
  for (const sec of G.SETTINGS_SUBS) {
    const r = G.parseRoute("#/settings/" + sec);
    assert.deepEqual(r, { dest: "settings", id: null, draft: false, project: "", sub: sec });
    assert.equal(G.routeHash(r), "#/settings/" + sec);
  }
  assert.equal(G.parseRoute("#/settings").sub, undefined);
  assert.equal(N.settingsSection(undefined, "server"), "general");
  assert.equal(N.settingsSection("accounts", "desktop"), "accounts");
  assert.equal(N.settingsSection("servers", "server"), "general", "the Web console has no Servers section");
  assert.equal(N.settingsSection("usage", "desktop"), "general", "Byx Desktop has no Server usage");
  assert.equal(N.settingsSection("__proto__", "server"), "general");
  assert.match(rd("web/src/app.js"), /nav\("#\/settings\/servers"\)/, "Link a Server opens Settings › Servers");
});

test("the Link card in Settings: Byx Desktop, nothing linked, not dismissed, under General only; its own dismiss is the sidebar card's", async () => {
  const N = await lib("lib/settingsNav.js");
  assert.equal(N.showLinkCallout({ mode: "desktop", linked: false, dismissed: false, sec: "general" }), true);
  assert.equal(N.showLinkCallout({ mode: "desktop", linked: false, dismissed: false, sec: "servers" }), false);
  assert.equal(N.showLinkCallout({ mode: "desktop", linked: false, dismissed: false, sec: "accounts" }), false, "not on every section: it crowded them");
  assert.equal(N.showLinkCallout({ mode: "desktop", linked: true, dismissed: false, sec: "general" }), false);
  assert.equal(N.showLinkCallout({ mode: "desktop", linked: false, dismissed: true, sec: "general" }), false);
  assert.equal(N.showLinkCallout({ mode: "server", linked: false, dismissed: false, sec: "general" }), false);
  const restore = dom.install();
  try {
    assert.equal((await settingsOn("accounts", gate.CTX.publicDesktop)).querySelectorAll(".set-link").length, 0, "not on Accounts");
    const desk = await settingsOn("general", gate.CTX.publicDesktop);
    const card = desk.querySelector(".set-linkslot .set-link");
    assert.ok(card, "on General");
    assert.ok([...desk.querySelector(".set-main").childNodes].pop() === desk.querySelector(".set-linkslot"), "under the section, not on top of it");
    assert.equal(card.querySelector("a.btn--primary").getAttribute("href"), "#/settings/servers");
    assert.match(card.textContent, /Settings \u203a Connections \u203a Servers/, "says where it lives once hidden");
    assert.deepEqual(card.querySelectorAll("button").map((b) => b.getAttribute("aria-label") || b.textContent), ["Dismiss", "Not now"]);
    const gone = await settingsOn("general", gate.CTX.publicDesktop, { saved: { "byx.v2.sidebar.linkHidden": "1" } });
    assert.equal(gone.querySelectorAll(".set-link").length, 0, "dismissed on the sidebar card: gone here too");
    assert.equal((await settingsOn("general", gate.CTX.publicServer)).querySelectorAll(".callout").length, 0, "never on the Web console");
  } finally { restore(); }
});

test("dismissing the Link card in Settings writes the sidebar card's key and hides it", async () => {
  const restore = dom.install(), bits = browserBits();
  try {
    const { createSettings } = await lib("ui/settings.js");
    const s = createSettings({ getAccent: () => "#2bd373", onAccent: () => {}, mode: "desktop", desktop: true });
    s.update({ route: { dest: "settings", id: null, sub: "general" }, mode: "desktop", linked: false, features: [], termMax: 8 });
    click(s.el.querySelector(".set-link-x"));
    assert.equal(s.el.querySelector(".set-link"), null, "gone at once");
    assert.equal(bits.store["byx.v2.sidebar.linkHidden"], "1", "the same key as the sidebar card");
    s.update({ route: { dest: "settings", id: null, sub: "general" }, mode: "desktop", linked: false, features: [], termMax: 8 });
    assert.equal(s.el.querySelector(".set-link"), null, "and stays gone");
    delete bits.store["byx.v2.sidebar.linkHidden"];
    const s2 = createSettings({ getAccent: () => "#2bd373", onAccent: () => {}, mode: "desktop", desktop: true });
    s2.update({ route: { dest: "settings", id: null, sub: "general" }, mode: "desktop", linked: false, features: [], termMax: 8 });
    click(s2.el.querySelector(".set-link .btn--ghost"));
    assert.equal(s2.el.querySelector(".set-link"), null, "Not now dismisses too");
  } finally { bits.restore(); restore(); }
});

test("the shell: the nav marks the open section (aria-current), group labels, the section from the route; Web console and Desktop lists", async () => {
  const restore = dom.install();
  try {
    const web = await settingsOn("providers", gate.CTX.publicServer);
    assert.deepEqual(navText(web), ["General", "Accounts", "Project folders", "Shared setup", "Crosstalk", "Other providers", "Workflows", "Notifications", "Voice input", "Server usage", "Sign-in and security", "Approvals and audit", "Updates"]);
    assert.deepEqual(web.querySelectorAll(".snav .g").map((g) => g.textContent), ["This app", "Connections", "Safety", "About"]);
    const on = web.querySelectorAll(".snav a.on");
    assert.equal(on.length, 1); assert.equal(on[0].getAttribute("aria-current"), "page"); assert.equal(on[0].dataset.sec, "providers");
    assert.equal(web.querySelector(".set-slot").dataset.sec, "providers");
    assert.equal(web.querySelector(".set-slot h3").textContent, "Other providers");
    const desk = await settingsOn("general", gate.CTX.publicDesktop);
    assert.deepEqual(navText(desk), ["General", "Accounts", "Project folders", "Shared setup", "Crosstalk", "Other providers", "Workflows", "Notifications", "Voice input", "Servers", "Sign-in and security", "Approvals and audit", "Updates"]);
    const plain = await settingsOn(undefined, gate.CTX.publicServer);
    assert.equal(plain.querySelector(".snav a.on").dataset.sec, "general", "#/settings is General");
    assert.match(rd("web/src/settings.css"), /@media \(max-width: 899px\)[^@]*\.snav \{[^}]*grid-auto-flow: column[^}]*overflow-x: auto/, "899 px and below: a horizontal row of tabs");
    assert.match(rd("web/src/settings.css"), /\.snav \.g \{ display: none; \}/, "without the group labels");
    assert.match(rd("web/src/settings.css"), /\.snav a \{ white-space: nowrap; min-height: 44px/, "44 px tabs");
  } finally { restore(); }
});

test("General: Theme, the seven accent presets (Black last) and Custom, the Desktop rows only on Desktop, Terminals at once when the engine has a cap", async () => {
  const A = await lib("lib/accent.js");
  assert.deepEqual(A.PRESETS.map((p) => p.name), ["Green", "Blue", "Violet", "Orange", "Teal", "Rose", "Black"]);
  assert.equal(A.presetName("#18181b"), "Black");
  assert.equal(A.presetName("#3a5bd0"), "Blue"); assert.equal(A.presetName("#123456"), "Custom"); assert.equal(A.presetName("nope"), "Custom");
  const restore = dom.install();
  try {
    const el = await settingsOn("general", gate.CTX.publicServer);
    const sw = el.querySelectorAll(".swatches [role=radio]");
    assert.equal(sw.length, 8, "seven presets and Custom");
    assert.deepEqual(sw.slice(0, 7).map((b) => b.getAttribute("aria-label")), A.PRESETS.map((p) => p.name));
    assert.equal(sw[7].textContent.includes("Custom"), true);
    assert.deepEqual(sw.map((b) => b.getAttribute("aria-checked")), ["true", "false", "false", "false", "false", "false", "false", "false"], "the green preset is chosen");
    click(sw[4]); assert.deepEqual(el.picked, ["#178f84"], "a preset click sets that accent");
    const well = el.querySelector(".swatch--custom input");
    assert.equal(well.getAttribute("type"), "color");
    well.value = "#aa3311"; well.dispatchEvent(dom.makeEvent("change")); assert.deepEqual(el.picked, ["#178f84", "#aa3311"], "Custom picks any colour");
    const custom = await settingsOn("general", gate.CTX.publicServer, { accent: "#123456" });
    const csw = custom.querySelectorAll(".swatches [role=radio]");
    assert.deepEqual(csw.map((b) => b.getAttribute("aria-checked")).lastIndexOf("true"), 7, "a saved colour that is no preset shows as Custom");
    assert.match(custom.querySelector(".set-slot").textContent, /Custom #123456/);
    const titles = (x) => x.querySelectorAll(".set-slot .li-t b").map((b) => b.textContent);
    assert.deepEqual(titles(el), ["Theme", "Accent colour", "Terminals at once"]);
    const desk = await settingsOn("general", gate.CTX.publicDesktop);
    assert.deepEqual(titles(desk), ["Theme", "Accent colour", "Window buttons", "Start at login, in the tray", "Quit Byx", "Terminals at once"]);
    assert.deepEqual(desk.querySelectorAll(".set-slot .seg").map((s) => s.getAttribute("aria-label")), ["Theme", "Window buttons"]);
  } finally { restore(); }
  assert.match(rd("web/src/ui/desktopApp.js"), /setButtonSide\(v\)/);
});

test("no <select> left in Settings: no section builds one, and none of their modules makes one", async () => {
  const restore = dom.install();
  try {
    for (const ctx of [gate.CTX.publicServer, gate.CTX.publicDesktop]) for (const sec of ["general", "accounts", "projects", "shared", "crosstalk", "providers", "flows", "notify", "servers"]) {
      const el = await settingsOn(sec, ctx);
      assert.equal(el.querySelectorAll("select").length, 0, ctx.mode + " " + sec);
    }
  } finally { restore(); }
  for (const f of ["settings.js", "settingsGeneral.js", "settingsProjects.js", "logins.js", "sharedSetup.js", "providers.js", "notifyControl.js", "desktopApp.js", "linkedServers.js"])
    assert.doesNotMatch(rd("web/src/ui/" + f), /h\(\s*["']select["']|createElement\(\s*["']select/, f);
  assert.match(rd("web/src/ui/providers.js"), /picker\(\{/, "the provider choice is the menu picker (components.js)");
});

test("Notifications: the concept's words; 'A task is ready for review' only with the tasks capability; no workflow choice in public", async () => {
  const P = await lib("lib/pushView.js"), F = await lib("lib/features.js");
  const pub = P.notifyPrefsFor((g) => F.featureOn(g, gate.CTX.publicServer)).map((p) => p.label);
  assert.deepEqual(pub, ["A chat needs you", "A chat fails", "A chat finished"]);
  assert.ok(P.notifyPrefsFor((g) => F.featureOn(g, gate.CTX.privateServer)).some((p) => p.key === "review"));
  assert.ok(!P.NOTIFY_PREFS.some((p) => /workflow/i.test(p.label)), "no engine key for a workflow choice in public");
  assert.deepEqual(Object.keys(P.NOTIFY_DEFAULTS).sort(), P.NOTIFY_PREFS.map((p) => p.key).sort(), "every choice is one the server stores");
  const nc = rd("web/src/ui/notifyControl.js");
  assert.match(nc, /"System notifications" : "Push to this browser"/, "the first row per mode");
  assert.match(nc, /"Send test"/);
});

test("private gate: no Settings section shows Workflows, Tasks, Move or usage meters without the capability", async () => {
  for (const sec of ["general", "accounts", "projects", "shared", "crosstalk", "providers", "flows", "notify", "servers"]) {
    for (const c of await gate.matrix((ctx) => settingsOn(sec, ctx))) await gate.assertNoTrace(c, "Settings › " + sec + " (" + c.name + ")", c.ctx);
  }
  for (const f of ["settings.js", "settingsGeneral.js", "logins.js"]) assert.doesNotMatch(rd("web/src/ui/" + f), /meter\(|5 ?h|7 ?d/, f + ": no usage meters in public (spec 1.1)");
});
