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
