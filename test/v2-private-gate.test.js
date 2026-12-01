"use strict";
// The private capability gate (spec 4, R4): web/src/lib/features.js featureOn(name, ctx) is the one place that decides whether Workflows, Tasks, /btw,
// Move-to-account and usage meters show. Truth table in both modes, linked or not, switch on or off; the test helper (test/helpers/private-gate.js)
// on a sample screen; and no private entry point in the built bundle. Screen tickets add their own gate cases in their test files with the helper.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const PRIVATE = ["workflows", "tasks", "move", "usage"];

test("featureOn truth table: workflows, tasks, move, usage need the capability; on Desktop also linked and the switch on; /btw is always on", async () => {
  const { featureOn } = await gate.features();
  for (const name of [...PRIVATE, "btw"]) {
    for (const cap of [false, true]) for (const mode of ["server", "desktop"]) for (const linked of [false, true]) for (const switchOn of [false, true]) {
      const ctx = { features: cap ? [name] : [], mode, linked, switchOn };
      const want = name === "btw" ? true : cap && (mode === "server" || (linked && switchOn));
      assert.equal(featureOn(name, ctx), want, name + " " + JSON.stringify(ctx));
    }
  }
});

test("featureOn: each capability is its own (workflows does not open tasks), unknown names and bad input are off", async () => {
  const { featureOn, gateCtx, PRIVATE_FEATURES, PUBLIC_FEATURES } = await gate.features();
  assert.deepEqual([...PRIVATE_FEATURES].sort(), [...PRIVATE].sort()); assert.deepEqual([...PUBLIC_FEATURES], ["btw"]);
  const wf = { features: ["workflows"], mode: "server" };
  assert.equal(featureOn("workflows", wf), true);
  for (const n of ["tasks", "move", "usage"]) assert.equal(featureOn(n, wf), false, n + " stays off with only workflows reported");
  for (const n of ["", "Workflows", "pairing", "__proto__", "toString"]) assert.equal(featureOn(n, { features: [n, "workflows"], mode: "server" }), false, JSON.stringify(n));
  for (const bad of [undefined, null, {}, { features: "workflows" }, { features: [1, null] }, { features: ["workflows"], mode: "desktop", linked: "yes", switchOn: 1 }])
    assert.equal(featureOn("workflows", /** @type {any} */ (bad)), false, JSON.stringify(bad));
  assert.equal(featureOn("btw", undefined), true, "/btw needs no ctx");
  assert.deepEqual(gateCtx({ features: ["usage", 3], mode: "app", linked: true }), { features: ["usage"], mode: "server", linked: true, switchOn: false }, "unknown mode reads as server");
});

// A sample screen built the way every screen should: the nav asks featureOn and draws nothing at all for a feature that is off.
async function sampleScreen(_ctx, on) {
  const { h } = await import(require("url").pathToFileURL(path.join(ROOT, "web", "src", "lib", "dom.js")).href);
  const { button, sec } = await import(require("url").pathToFileURL(path.join(ROOT, "web", "src", "components.js")).href);
  const nav = h("nav", { "aria-label": "Destinations" }, h("a", { href: "#/fleet" }, "Fleet"), h("a", { href: "#/library" }, "Library"),
    on("tasks") ? h("a", { href: "#/tasks" }, "Tasks") : null, on("workflows") ? h("a", { href: "#/workflows" }, "Workflows") : null);
  return h("div", null, nav, on("workflows") ? sec("Automated") : null, on("usage") ? h("span", { title: "5h usage" }, "41%") : null,
    on("move") ? button("Move to another account") : null, on("btw") ? button("/btw") : null, h("span", { hidden: true }, "Workflows (hidden parts do not count)"));
}

test("private-gate helper: with no capability the sample screen shows no trace; with it (and on Desktop linked + switch on) each one appears", async () => {
  const rows = await gate.matrix(sampleScreen);
  assert.equal(rows.length, Object.keys(gate.CTX).length);
  for (const r of rows) {
    await gate.assertNoTrace(r, r.name, r.ctx);
    assert.deepEqual([...r.traces].sort(), [...r.allowed].sort(), r.name + ": shows exactly what featureOn allows");
    assert.ok(r.nav.includes("Fleet") && r.nav.includes("/btw"), r.name + ": public entries always there");
  }
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  for (const n of ["publicServer", "publicDesktop", "publicDesktopLinkedOn", "privateDesktopUnlinked", "privateDesktopLinkedOff"]) assert.deepEqual(by[n].traces, [], n);
  for (const n of ["privateServer", "privateDesktopLinkedOn"]) assert.deepEqual([...by[n].traces].sort(), [...PRIVATE].sort(), n);
  assert.ok(by.privateServer.nav.includes("Tasks") && by.privateServer.nav.includes("Workflows"));
  assert.ok(!by.publicServer.text.includes("hidden parts"), "hidden parts are not visible text");
});

test("private-gate helper: assertNoTrace fails on a screen that leaks a private entry point", async () => {
  const { h } = await import(require("url").pathToFileURL(path.join(ROOT, "web", "src", "lib", "dom.js")).href);
  const r = await gate.render(() => h("div", null, h("button", { "aria-label": "Open the Needs you inbox" }, "")), gate.CTX.publicServer);
  assert.deepEqual(r.traces, ["tasks"]);
  await assert.rejects(gate.assertNoTrace(r, "leaky", gate.CTX.publicServer), /trace of tasks/);
});

test("featureOn is the only decider: no screen reads a private capability name from the engine's features itself", () => {
  const SRC = path.join(ROOT, "web", "src");
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".js") ? [path.join(d, e.name)] : []));
  for (const f of walk(SRC)) {
    if (f.endsWith(path.join("lib", "features.js"))) continue;
    const s = fs.readFileSync(f, "utf8");
    assert.ok(!/features\??\.includes\(\s*["'](workflows|tasks|move|usage)["']/.test(s), path.relative(SRC, f) + " checks a private capability itself: use featureOn()");
  }
});

test("the built bundle ships no private entry point: no Automated section, Needs you inbox, Show workflows switch or Move to another account", () => {
  const js = gate.bundleSource();
  for (const w of ["Needs you inbox", "Show workflows", "Move to another account", "Move this chat to another account", "Workflows run on your Server"]) assert.ok(!js.includes(w), "public/v2 contains " + JSON.stringify(w));
  assert.ok(!/["`]Automated["`]/.test(js), "no Automated sidebar section label");
  // Known before R4 and data-driven: lib/ticks.js names the "Workflows" kind of an attach item, shown only when the engine sends workflow items (public never does).
  // Library and attach tickets put it behind featureOn; until then it is the only "Workflows" string allowed.
  const hits = (js.match(/Workflows/g) || []).length;
  assert.ok(hits <= 1, "public/v2 has " + hits + " \"Workflows\" strings; only lib/ticks.js TYPE_LABEL is known");
});

// ---- R21: the sweep over every screen and the built bundle's strings (spec 4, both modes)

// Every screen app.js builds (its ui/*.js module) and the test file that renders it in every gate case of test/helpers/private-gate.js CTX (both modes, linked or
// not, switch on or off) and checks it with assertNoTrace, plus its private entry where featureOn allows it. A new screen in app.js fails here until it has one.
const SCREENS = {
  sidebar: ["v2-redesign-sidebar.test.js"],          // no Tasks / Workflows / Automated without the capability; Tasks only through featureOn
  newChat: ["v2-redesign-newchat.test.js"],
  termView: ["v2-redesign-chat.test.js"],             // the chat header: no Move, no limit meter
  panel: ["v2-redesign-details.test.js"],             // the Attached Workflows row only with the capability
  mux: ["v2-redesign-split.test.js"], quickNew: ["v2-redesign-split.test.js"],
  composer: ["v2-redesign-composer.test.js"], mention: ["v2-redesign-composer.test.js"], attachPicker: ["v2-redesign-composer.test.js"],      // the @ menu's and Attach sheet's Workflows group
  fleet: ["v2-redesign-fleet.test.js", "v2-redesign-empty.test.js"],      // no usage card without the capability; the empty Fleet
  library: ["v2-redesign-library.test.js"],          // the Workflows tab only with the capability
  claudeMemory: ["v2-redesign-memory.test.js"],      // the Workflow memory tab only with the capability
  settings: ["v2-redesign-settings.test.js", "v2-redesign-settings-server.test.js"],      // every section; notification choices for workflow runs only with it
  pages: ["v2-redesign-pages.test.js"], earlierChat: ["v2-redesign-pages.test.js"], syncedChat: ["v2-redesign-pages.test.js"],      // What's new hides private entries
  remoteChat: ["v2-redesign-states.test.js"], machineToasts: ["v2-redesign-states.test.js"],
  connBar: ["v2-redesign-empty.test.js"],            // the socket-lost banner
  phoneTabs: ["v2-phone-tabs.test.js"],              // the phone's row of open chats (under 600 px)
  linkBar: ["v2-link-polish.test.js"],               // a Byx Desktop waits to link (the Web console's banner)
  serverPage: ["v2-server-pages.test.js"],           // Byx Desktop: a Linked Server's own page, only when it offers it and its switch is on
};
const NO_TEXT = ["resizer"];      // a drag handle with no words

test("sweep: every screen app.js builds has a gate test that renders it in the gate cases and checks it with assertNoTrace", () => {
  const app = fs.readFileSync(path.join(ROOT, "web", "src", "app.js"), "utf8");
  const mods = [...app.matchAll(/from "\.\/ui\/(\w+)\.js"/g)].map((m) => m[1]);
  assert.ok(mods.length >= 18, "app.js imports its screens");
  for (const m of mods) {
    if (NO_TEXT.includes(m)) continue;
    assert.ok(SCREENS[m], "ui/" + m + ".js is a screen app.js builds: give it a gate test and list it in SCREENS");
    for (const f of SCREENS[m]) {
      const s = fs.readFileSync(path.join(__dirname, f), "utf8");
      assert.ok(s.includes('require("./helpers/private-gate.js")'), f + " uses the gate helper");
      assert.ok(s.includes("ui/" + m + ".js"), f + " builds ui/" + m + ".js");
      assert.match(s, /assertNoTrace|tracesIn|gate\.matrix|Object\.entries\(gate\.CTX\)|"Workflow", "Tasks"/, f + " checks for traces");
    }
  }
  for (const m of Object.keys(SCREENS)) assert.ok(mods.includes(m), "SCREENS lists ui/" + m + ".js, which app.js no longer builds");
});

// The quoted strings of the committed build that name a private feature (TRACES). Data keys ("workflow", "workflows") and the helper's own patterns are not text.
function bundleTraceStrings() {
  const js = gate.bundleSource(), out = new Set();
  const re = /"((?:[^"\\\n]|\\.){2,240})"|'((?:[^'\\\n]|\\.){2,240})'/g;
  let m;
  while ((m = re.exec(js))) { const s = m[1] ?? m[2]; if (/^[a-z_]+$/.test(s)) continue; if (gate.tracesIn([s]).length) out.add(s); }
  return [...out].sort();
}
// Each private string the bundle may hold, and the source that draws it only behind featureOn (it is data for a private Server's screens, never drawn in public).
const GATED_STRINGS = {
  "Workflows": ["lib/ticks.js", ["ui/tabContent.js", "ui/library.js", "ui/attachPicker.js", "lib/mentionData.js"]],      // TYPE_LABEL.workflow: the Attached row, the Library tab, the Attach and @ group
  "No workflows yet.": ["ui/attachPicker.js", ["ui/attachPicker.js"]],
  "Workflow memory": ["ui/claudeMemory.js", ["ui/claudeMemory.js"]],
  "What this Server's workflows have learned lives with each workflow. Open a workflow to read or change it.": ["ui/claudeMemory.js", ["ui/claudeMemory.js"]],
};

test("sweep: the built bundle's private strings are exactly the known gated ones, and each sits behind featureOn where it is drawn", () => {
  const found = bundleTraceStrings();
  const unknown = found.filter((s) => !(s in GATED_STRINGS));
  assert.deepEqual(unknown, [], "public/v2 ships a private string no gate is known for: draw it only behind featureOn and list it here");
  const SRC = path.join(ROOT, "web", "src");
  for (const [s, [home, users]] of Object.entries(GATED_STRINGS)) {
    assert.ok(fs.readFileSync(path.join(SRC, home), "utf8").includes(JSON.stringify(s)), home + " holds " + JSON.stringify(s));
    for (const u of users) assert.match(fs.readFileSync(path.join(SRC, u), "utf8"), /featureOn\(\s*"workflows"/, u + " draws " + JSON.stringify(s) + " only behind featureOn(\"workflows\")");
  }
  for (const w of ["Tasks", "Needs you inbox", "New task", "Project settings", "Move to account", "5h usage", "7d usage", "5h limit", "7d limit", "usage meter"])
    assert.ok(!found.some((s) => s.includes(w)), "public/v2 ships " + JSON.stringify(w) + " (Tasks, Move and usage meters have no UI in public)");
});

test("sweep: with no capability no screen of the empty and error states shows a trace in either mode; with each capability only that one may show", async () => {
  const { createConnBar } = await import(require("url").pathToFileURL(path.join(ROOT, "web", "src", "ui", "connBar.js")).href);
  const { sidebarEmptyNote } = await import(require("url").pathToFileURL(path.join(ROOT, "web", "src", "lib", "earlierChats.js")).href);
  const { sbEmpty } = await import(require("url").pathToFileURL(path.join(ROOT, "web", "src", "components.js")).href);
  const { h } = await import(require("url").pathToFileURL(path.join(ROOT, "web", "src", "lib", "dom.js")).href);
  const build = () => { const c = createConnBar(); c.update({ connLost: true }); return h("div", null, c.el, sbEmpty(sidebarEmptyNote({})), sbEmpty(sidebarEmptyNote({ q: "invoice" }))); };
  for (const r of await gate.matrix(build)) { await gate.assertNoTrace(r, r.name, r.ctx); assert.deepEqual(r.traces, [], r.name); }
  // each capability alone opens only itself (both modes): the sample screen of this file with one capability at a time
  const { featureOn } = await gate.features();
  for (const name of PRIVATE) for (const mode of ["server", "desktop"]) {
    const ctx = { features: [name], mode, linked: true, switchOn: true };
    const r = await gate.render(sampleScreen, ctx);
    assert.deepEqual(r.traces, featureOn(name, ctx) ? [name] : [], name + " in " + mode);
    await gate.assertNoTrace(r, name + " in " + mode, ctx);
  }
});
