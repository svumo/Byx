// The "Scan my setup" step on New chat (web/src/lib/setupStep.js, ui/setupStep.js, placed by ui/firstRun.js): what it says before anything is read, the skip,
// consent then scan, what it found, a scan that fails. The pure parts and the step in the mini DOM run everywhere; the last tests draw it in a REAL headless Chrome
// (skipped when no Chrome or Edge is installed, or the console is not built) against the fake server with BYX_FAKE_SETUP_STEP=1, at the phone and desktop widths, light and dark.
// Nothing here reads a login folder: the engine is a stub (fetch) or the fake server's fixture (test/fixtures/v2-term/setup-step-fixture.js).
// BYX_SETUP_STEP_SHOTS=<folder> keeps the pictures the browser tests take.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), cp = require("child_process"), os = require("os"), net = require("net");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..");
const WEB = path.join(ROOT, "web", "src");
const load = (f) => import(pathToFileURL(path.join(WEB, f)).href);
const src = (f) => fs.readFileSync(path.join(WEB, f), "utf8");
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

test("the consent text: two short lines that name what is read, what is not, and that nothing changes", async () => {
  const S = await load("lib/setupStep.js");
  assert.equal(S.CONSENT_LINES.length, 2);
  assert.equal(S.CONSENT_TEXT, S.CONSENT_LINES.join(" "));
  assert.equal(S.CONSENT_TEXT, "Byx will look in each account's folder for skills, MCP servers, instructions, commands, agents and memory, and show them as one map. It does not read logins, and it never stores or shows a secret: only the names of the variables a server needs. Nothing changes until you press Adopt.");
  for (const word of ["skills", "MCP servers", "instructions", "commands", "agents", "memory"]) assert.ok(S.CONSENT_LINES[0].includes(word), word + " is named as read");
  assert.match(S.CONSENT_LINES[1], /does not read logins/);
  assert.match(S.CONSENT_LINES[1], /never stores or shows a secret/);
  assert.match(S.CONSENT_LINES[1], /Nothing changes until you press Adopt\.$/);
  for (const t of [...S.CONSENT_LINES, S.ROW_TEXT, S.SKIPPED_TEXT, S.failLine(""), S.failLine("read-only"), S.foundLine({}), S.foundLine({ skill: 1 })]) {
    assert.ok(!t.includes("\u2014"), "no em dash: " + t);
    assert.ok(t.length <= 160, "short: " + t);
  }
  assert.equal(S.MAP_ROUTE, "#/library/map");
  assert.equal(S.LATER, "byx.v2.setup.later");
});

test("stepState: nothing until the engine answers, ask while undecided, gone once allowed or after Not now, and each stage of a scan", async () => {
  const { stepState } = await load("lib/setupStep.js");
  const off = { granted: false }, on = { granted: true };
  assert.equal(stepState(), "hidden");
  assert.equal(stepState({ consent: null }), "hidden", "no answer yet (or an older engine): nothing is offered");
  assert.equal(stepState({ consent: off }), "ask");
  assert.equal(stepState({ consent: off, later: true }), "hidden", "Not now from an earlier visit");
  assert.equal(stepState({ consent: on }), "hidden", "already allowed: the Library's map is the way in");
  assert.equal(stepState({ consent: off, readOnly: true }), "hidden", "a Read only device cannot allow a scan");
  assert.equal(stepState({ consent: off, scanning: true }), "scanning");
  assert.equal(stepState({ consent: on, scanning: true }), "scanning");
  assert.equal(stepState({ consent: on, inventory: { counts: {} } }), "found", "the scan this step ran shows its result, though the consent is on now");
  assert.equal(stepState({ consent: on, failed: "The scan did not finish, and nothing was changed." }), "failed");
  assert.equal(stepState({ consent: off, failed: "x", later: true }), "failed");
  assert.equal(stepState({ consent: off, later: true, skipped: true }), "skipped", "Not now pressed just now");
  assert.equal(stepState({ consent: off, scanning: true, failed: "x", inventory: {} }), "scanning", "a retry shows as scanning");
});

test("foundLine: the kinds found, singular and plural, empty kinds left out, odd counts read as none", async () => {
  const { foundLine, failLine } = await load("lib/setupStep.js");
  assert.equal(foundLine({ skill: 12, mcp: 5, memory: 3 }), "Found 12 skills, 5 MCP servers and 3 memory folders.");
  assert.equal(foundLine({ skill: 12, instructions: 2, command: 4, agent: 1, mcp: 5, memory: 3, folder: 9 }), "Found 12 skills, 5 MCP servers, 7 instruction and command files and 3 memory folders.");
  assert.equal(foundLine({ skill: 1, mcp: 1, memory: 1 }), "Found 1 skill, 1 MCP server and 1 memory folder.");
  assert.equal(foundLine({ skill: 0, mcp: 2 }), "Found 2 MCP servers.");
  assert.equal(foundLine({ command: 1 }), "Found 1 instruction or command file.");
  assert.equal(foundLine({ skill: 3, memory: 1 }), "Found 3 skills and 1 memory folder.");
  for (const none of [null, undefined, {}, { folder: 9 }, { skill: -1, mcp: "x", memory: NaN }, "12", []]) assert.equal(foundLine(none), "Found nothing to adopt in your accounts' folders.");
  assert.equal(foundLine({ skill: "<b>3</b>", mcp: 2.9 }), "Found 2 MCP servers.", "only numbers are written");
  assert.equal(failLine("read-only"), "This device can only read, so it cannot start a scan.");
  assert.equal(failLine("consent"), "The scan did not finish, and nothing was changed.");
  assert.equal(failLine(undefined), "The scan did not finish, and nothing was changed.");
});

test("Not now is remembered per browser, and a browser with no storage does not throw", async () => {
  const S = await load("lib/setupStep.js");
  const s = memStore();
  assert.equal(S.isLater(s), false);
  S.setLater(s);
  assert.equal(S.isLater(s), true);
  assert.equal(s.getItem("byx.v2.setup.later"), "1");
  assert.equal(S.isLater(memStore()), false);
  const denied = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
  assert.equal(S.isLater(denied), false); S.setLater(denied);
  assert.equal(S.isLater(null), false); S.setLater(null);
});

// ---- the step in the mini DOM: createSetupStep alone, then inside the first-run panel
/** A stub engine: GET /api/v2/setup answers `get`, each POST is recorded and answered by `post(body)`. */
function engine(t, { get, post }) {
  const { install } = require("./helpers/mini-dom");
  const restore = install(), real = globalThis.fetch, hadLs = Object.getOwnPropertyDescriptor(globalThis, "localStorage"), calls = [];
  const store = memStore();
  Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true, writable: true });
  globalThis.fetch = async (url, o) => {
    const p = String(url).replace(/^https?:\/\/[^/]+/, "").split("?")[0], isPost = !!(o && o.method === "POST");
    if (p !== "/api/v2/setup") {
      if (p === "/api/v2/clis") return { ok: true, status: 200, json: async () => ({ ok: true, os: "unix", clis: [{ kind: "claude", found: true, version: "2.4.1" }, { kind: "codex", found: false, version: null }, { kind: "copilot", found: false, version: null }] }) };
      if (p === "/api/stepup") return { ok: true, status: 200, json: async () => ({ ok: true, csrf: "c" }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, found: [], candidates: [], accounts: [], projects: [] }) };
    }
    if (!isPost) { calls.push("GET"); const a = typeof get === "function" ? get() : get; return { ok: !!a, status: a ? 200 : 404, json: async () => a }; }
    const body = JSON.parse(o.body); calls.push(body);
    assert.equal(o.headers["x-byx"], "1", "a POST carries the x-byx header");
    const [status, a] = await post(body);
    return { ok: status === 200, status, json: async () => a };
  };
  t.after(() => { globalThis.fetch = real; if (hadLs) Object.defineProperty(globalThis, "localStorage", hadLs); else delete globalThis.localStorage; restore(); });
  return { calls, store };
}
const OFF = { ok: true, consent: { granted: false, at: 0, who: "" }, scannedAt: 0, inventory: null };
const COUNTS = { skill: 12, instructions: 2, command: 4, agent: 1, mcp: 5, memory: 3, folder: 9 };
const scanOk = (b) => (b.op === "consent" ? [200, { ok: true, consent: { granted: true, at: 1, who: "you" } }] : [200, { ok: true, consent: { granted: true }, scannedAt: 2, inventory: { scannedAt: 2, counts: COUNTS, items: [{ id: "skill:<img src=x>", name: "<img src=x>" }] } }]);
/** The step drawn into a box, as the first-run panel does: view() again on every change. */
async function mounted(short, nav = () => {}) {
  const { createSetupStep } = await load("ui/setupStep.js");
  const box = document.createElement("div"); document.body.append(box);
  let step = null, draws = 0;
  const draw = () => { draws++; box.replaceChildren(...step.view(short)); };
  step = createSetupStep({ nav, onChange: draw });
  draw(); await tick();
  const btn = (s) => [...box.querySelectorAll("button")].find((b) => b.textContent === s);
  return { box, step, btn, text: () => box.textContent, draws: () => draws };
}

test("first run: the card says the two lines before anything is asked of the engine, then consent, then the scan, then what it found and the way to the map", async (t) => {
  const S = await load("lib/setupStep.js");
  const gate = {}; gate.wait = new Promise((r) => { gate.go = r; });
  const e = engine(t, { get: OFF, post: async (b) => { if (b.op === "scan") await gate.wait; return scanOk(b); } });
  const went = [], m = await mounted(false, (h) => went.push(h));
  assert.deepEqual(e.calls, ["GET"], "only the kept state is read: no consent, no scan, until the button is pressed");
  assert.equal(m.step.state(), "ask");
  for (const l of S.CONSENT_LINES) assert.ok(m.text().includes(l), l);
  assert.equal(m.box.querySelectorAll("p").length, 2, "two lines");
  assert.ok(m.text().includes("Your setup"));
  assert.ok(m.btn("Scan my setup").className.includes("btn--primary"), "the one primary action");
  assert.ok(m.btn("Not now"), "a clear skip beside it");
  m.btn("Scan my setup").click(); await tick();
  assert.equal(m.step.state(), "scanning");
  assert.equal(m.btn("Scanning").disabled, true); assert.equal(m.btn("Not now").disabled, true);
  assert.equal(m.btn("Scan my setup"), undefined);
  assert.deepEqual(e.calls, ["GET", { op: "consent", granted: true }, { op: "scan" }], "consent first, then the scan");
  gate.go(); await tick();
  assert.equal(m.step.state(), "found");
  assert.ok(m.text().includes("Found 12 skills, 5 MCP servers, 7 instruction and command files and 3 memory folders."));
  assert.equal(m.box.querySelector('[role="status"]').textContent, "Found 12 skills, 5 MCP servers, 7 instruction and command files and 3 memory folders.");
  assert.equal(m.box.querySelectorAll("img").length, 0, "nothing of the inventory is drawn as markup");
  assert.equal(document.activeElement, m.btn("Open the map"), "the focus lands on the next step");
  assert.equal(m.btn("Not now"), undefined); assert.equal(m.btn("Scan my setup"), undefined);
  m.btn("Open the map").click();
  assert.deepEqual(went, ["#/library/map"]);
  assert.equal(e.calls.length, 3, "opening the map asks nothing more");
  assert.equal(e.store.getItem("byx.v2.setup.later"), null);
});

test("Not now: nothing is posted, the card says it was skipped, the choice is kept for this browser and the next load shows nothing", async (t) => {
  const e = engine(t, { get: OFF, post: async () => { throw new Error("no POST expected"); } });
  const m = await mounted(false);
  m.btn("Not now").click(); await tick();
  assert.deepEqual(e.calls, ["GET"]);
  assert.equal(m.step.state(), "skipped");
  assert.ok(m.text().includes("Skipped. You can scan any time from the Library."));
  assert.equal(m.box.querySelectorAll("button").length, 0);
  assert.equal(e.store.getItem("byx.v2.setup.later"), "1");
  const again = await mounted(false);
  assert.equal(again.step.state(), "hidden"); assert.equal(again.box.childNodes.length, 0);
  const row = await mounted(true);
  assert.equal(row.box.childNodes.length, 0, "the short list's row stays away too");
});

test("a scan that fails says so in one sentence with Try again, shows none of the engine's own text, and a retry runs it again", async (t) => {
  let fail = true;
  const e = engine(t, { get: OFF, post: async (b) => (b.op === "scan" && fail ? [500, { ok: false, error: "EACCES: /home/you/.claude-work/skills" }] : scanOk(b)) });
  const m = await mounted(false);
  m.btn("Scan my setup").click(); await tick();
  assert.equal(m.step.state(), "failed");
  assert.equal(m.box.querySelector('[role="alert"]').textContent, "The scan did not finish, and nothing was changed.");
  assert.ok(!m.text().includes("EACCES") && !m.text().includes("/home/you"), "the engine's text (it may name a path) is not shown");
  assert.equal(document.activeElement, m.btn("Try again"));
  assert.ok(m.btn("Not now"), "still skippable");
  fail = false;
  m.btn("Try again").click(); await tick();
  assert.equal(m.step.state(), "found");
  assert.deepEqual(e.calls.filter((c) => c !== "GET").map((c) => c.op), ["consent", "scan", "consent", "scan"]);
});

test("the consent that is refused starts no scan; a Read only device, an engine without the route and an allowed scan show no step", async (t) => {
  const e = engine(t, { get: OFF, post: async () => [403, { ok: false, error: "This device can only read.", code: "read-only" }] });
  const m = await mounted(false);
  m.btn("Scan my setup").click(); await tick();
  assert.deepEqual(e.calls.filter((c) => c !== "GET").map((c) => c.op), ["consent", "consent"], "refused with 403: asked once more with a fresh token (lib/socket.js), and the scan is never asked for");
  assert.equal(m.box.querySelector('[role="alert"]').textContent, "This device can only read, so it cannot start a scan.");
});
for (const [name, get] of [["a Read only device", { ok: true, device: true, access: "read", consent: { granted: false }, scannedAt: 0, counts: null }], ["an engine without the scan", null], ["a scan already allowed", { ok: true, consent: { granted: true, at: 1, who: "you" }, scannedAt: 0, inventory: null }], ["an odd answer", { ok: true }]]) {
  test("no step for " + name + ", as a card or as a row", async (t) => {
    const e = engine(t, { get, post: async () => { throw new Error("no POST expected"); } });
    for (const short of [false, true]) { const m = await mounted(short); assert.equal(m.step.state(), "hidden"); assert.equal(m.box.childNodes.length, 0); }
    assert.deepEqual(e.calls, ["GET", "GET"]);
  });
}

test("the short list's row: one row, its button opens the two lines in place (nothing is allowed yet), then the same consent, scan and result", async (t) => {
  const S = await load("lib/setupStep.js");
  const e = engine(t, { get: OFF, post: async (b) => scanOk(b) });
  const went = [], m = await mounted(true, (h) => went.push(h));
  assert.equal(m.box.querySelectorAll(".li").length, 1);
  assert.equal(m.box.querySelector(".li b").textContent, "Your setup");
  assert.equal(m.box.querySelector(".li small").textContent, "Find the skills, servers and memory your accounts already have.");
  assert.equal(m.btn("Scan my setup").getAttribute("aria-expanded"), "false");
  assert.ok(!m.text().includes(S.CONSENT_LINES[0]), "closed: the row only");
  m.btn("Scan my setup").click(); await tick();
  assert.deepEqual(e.calls, ["GET"], "opening the row allows nothing");
  for (const l of S.CONSENT_LINES) assert.ok(m.text().includes(l), l);
  assert.equal(m.box.querySelectorAll("button").length, 2, "open: Scan my setup and Not now, no second button of the same name");
  assert.equal(document.activeElement, m.btn("Scan my setup"));
  assert.ok(m.btn("Scan my setup").className.includes("btn--primary"));
  m.btn("Scan my setup").click(); await tick();
  assert.deepEqual(e.calls.slice(1), [{ op: "consent", granted: true }, { op: "scan" }]);
  assert.equal(m.box.querySelectorAll(".li").length, 1);
  assert.equal(m.box.querySelector(".li small").textContent, "Found 12 skills, 5 MCP servers, 7 instruction and command files and 3 memory folders.");
  assert.ok(!m.text().includes(S.CONSENT_LINES[0]));
  m.btn("Open the map").click();
  assert.deepEqual(went, ["#/library/map"]);
});

test("Not now after a scan that failed takes back the consent this step turned on, and leaves alone one that was on before", async (t) => {
  const e = engine(t, { get: OFF, post: async (b) => (b.op === "scan" ? [500, { ok: false, error: "internal error" }] : [200, { ok: true, consent: { granted: b.granted, at: 1, who: "you" } }]) });
  const m = await mounted(false);
  m.btn("Scan my setup").click(); await tick();
  assert.equal(m.step.state(), "failed");
  m.btn("Not now").click(); await tick();
  assert.deepEqual(e.calls, ["GET", { op: "consent", granted: true }, { op: "scan" }, { op: "consent", granted: false }], "the person said no: the consent goes off again");
  assert.equal(m.step.state(), "skipped");
  assert.equal(e.store.getItem("byx.v2.setup.later"), "1");
});

test("Not now after the engine refused the consent itself takes nothing back", async (t) => {
  const refused = engine(t, { get: OFF, post: async () => [500, { ok: false, error: "internal error" }] });
  const r = await mounted(false);
  r.btn("Scan my setup").click(); await tick();
  r.btn("Not now").click(); await tick();
  assert.deepEqual(refused.calls.filter((c) => c !== "GET"), [{ op: "consent", granted: true }], "the consent was never on, so nothing is taken back");
});

test("a first read that got no answer is asked again when New chat is shown again (reload), not only on a page reload", async (t) => {
  let up = false;
  const e = engine(t, { get: () => (up ? OFF : null), post: async (b) => scanOk(b) });
  const m = await mounted(false);
  assert.equal(m.step.state(), "hidden"); assert.equal(m.box.childNodes.length, 0);
  assert.deepEqual(e.calls, ["GET"], "no answer: asked once, not in a loop");
  up = true;
  await m.step.reload(); await tick();
  assert.equal(m.step.state(), "ask");
  assert.ok(m.btn("Scan my setup"));
  assert.deepEqual(e.calls, ["GET", "GET"]);
  assert.match(src("ui/firstRun.js"), /function reopen\(\) \{ load\(false\); setup\.reload\(\);/, "the panel asks again when it is shown again");
});

test("the short list's row: Not now takes the row away at once", async (t) => {
  const e = engine(t, { get: OFF, post: async () => { throw new Error("no POST expected"); } });
  const m = await mounted(true);
  m.btn("Scan my setup").click(); await tick();
  m.btn("Not now").click(); await tick();
  assert.equal(m.box.childNodes.length, 0);
  assert.equal(e.store.getItem("byx.v2.setup.later"), "1");
  assert.deepEqual(e.calls, ["GET"]);
});

test("in the first-run panel: the card comes after Projects on this computer on Byx Desktop's first run, and is the last row of the short list on a Server", async (t) => {
  engine(t, { get: OFF, post: async (b) => scanOk(b) });
  const { createFirstRun } = await load("ui/firstRun.js");
  const first = createFirstRun({ compact: () => false }); document.body.append(first.el); await tick(40);
  const kids = [...first.el.children].map((c) => c.className);
  assert.ok(kids.includes("fr-setup"), "the card is on the first run: " + kids.join(" | "));
  assert.equal(kids.indexOf("fr-setup"), kids.indexOf("fr-projects") + 1, "directly after the projects block");
  assert.ok(first.el.textContent.includes("Scan my setup"));
  assert.ok(!first.el.textContent.includes("null"), "no bare null is appended");
  const short = createFirstRun({ compact: () => true, where: "this Server", loaded: () => true }); document.body.append(short.el); await tick(40);
  const rows = [...short.el.querySelectorAll(".card.list .li")];
  assert.equal(rows.length, 4, "three CLIs and the setup row");
  assert.equal(rows[3].querySelector("b").textContent, "Your setup");
  assert.equal(short.el.querySelectorAll(".fr-setup").length, 0, "no card in the short list");
  [...short.el.querySelectorAll("button")].find((b) => b.textContent === "Scan my setup").click(); await tick();
  assert.ok(short.el.querySelector(".card.list .fr-setup-ask"), "the two lines open inside the list");
  [...short.el.querySelectorAll("button")].find((b) => b.textContent === "Not now").click(); await tick();
  assert.equal(short.el.querySelectorAll(".card.list .li").length, 3, "the row is gone");
});

// ---- source guards (as test/v2-first-run-web.test.js keeps for the panel)
test("the step's source: text goes in as text, no em dash, every class it uses has a rule, it never imports the map, and the panel still makes one write of its own", () => {
  const ui = src("ui/setupStep.js"), lib = src("lib/setupStep.js"), fr = src("ui/firstRun.js");
  for (const [f, s] of [["ui/setupStep.js", ui], ["lib/setupStep.js", lib], ["newchat.css", src("newchat.css")]]) assert.ok(!s.includes("\u2014"), f + ": no em dash");
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write/.test(ui + lib), "text only");
  assert.ok(!/setupMap|libraryEditor|ui\/library/.test(ui + lib), "the step navigates to the map, it never imports it");
  assert.deepEqual([...ui.matchAll(/postJson\(([^)]*)\)/g)].map((m) => m[1]), ['URL_, { op: "consent", granted: true }', 'URL_, { op: "scan" }', 'URL_, { op: "consent", granted: false }'], "its writes: the consent, then the scan, and the consent taken back by Not now after a failed scan. No adopt, no link, no move.");
  assert.ok(ui.indexOf('op: "consent"') < ui.indexOf('op: "scan"'));
  assert.ok(!/\/api\/v2\/setup\/|use-store|adopt-all/.test(ui), "no adopt, store or MCP route is called from here");
  assert.deepEqual([...new Set([...ui.matchAll(/op: "([\w-]+)"/g)].map((m) => m[1]))], ["consent", "scan"]);
  const css = ["newchat.css", "components.css"].map(src).join("\n");
  const classes = new Set([...ui.matchAll(/class: "([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)).concat([...ui.matchAll(/classList\.add\("([^"]+)"\)/g)].map((m) => m[1])));
  assert.ok(classes.size >= 6, "the classes were found: " + [...classes].join(" "));
  for (const c of classes) assert.ok(new RegExp("\\." + c + "(?![\\w-])").test(css), "." + c + " has a rule in newchat.css or components.css");
  assert.match(fr, /import \{ createSetupStep \} from "\.\/setupStep\.js";/);
  assert.match(fr, /\.\.\.list\.flatMap\(row\)\.filter\(Boolean\), \.\.\.setup\.view\(true\)\)/, "the last row of the short list");
  assert.match(fr, /projects\.el\),\r?\n\s+\.\.\.\(short \? \[\] : setup\.view\(false\)\),/, "after the projects block on the first run");
  assert.deepEqual([...fr.matchAll(/postJson\(/g)].length, 1, "the panel's own one write is unchanged");
  const fake = fs.readFileSync(path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), "utf8");
  assert.match(fake, /if \(process\.env\.BYX_FAKE_SETUP_STEP && require\("\.\/setup-step-fixture\.js"\)\.handle\(req, res, p, u, json\)\) return;/, "the fixture is off unless asked for");
});

// ---- the step in a real browser: the card on Byx Desktop's first run and the row on a Server's console, at the phone and desktop widths, light and dark
const { findBrowser } = require("../v2/livebrowser");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");
const { removeProfile } = require("./helpers/remove-profile");
const { connect } = require("../v2/cdp");
const CHROME = findBrowser(), BUILT = fs.existsSync(path.join(ROOT, "public", "v2", "index.html"));
const SKIP = !CHROME ? "no Chrome or Edge here" : !BUILT ? "the console is not built (npm run web:build)" : false;
const SHOTS = process.env.BYX_SETUP_STEP_SHOTS || "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const WIDTHS = [390, 1280, 1600], THEMES = ["light", "dark"];

let fake, browser, cdp, origin, profile;
test.before(async () => {
  if (SKIP) return;
  const port = await free();
  // BYX_FAKE_EMPTY=1: no chats, so Byx Desktop shows its first run and a Server's console the short list (not the one line of a set up console)
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: "1795600000000", BYX_FAKE_EMPTY: "1", BYX_FAKE_SETUP_STEP: "1", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "setup-step") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-setup-step-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
});
test.after(async () => {
  try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ }
  await removeProfile(profile, browser);
});
const fixture = async (q) => (await fetch(origin + "/fake/setup-step" + (q ? "?" + q : ""))).json();
// Byx Desktop's shell as a stub the page gets before it loads (the pattern of test/v2-update-notice-browser.test.js); every tab starts with "Not now" forgotten
const FRESH = "try { if (!sessionStorage.getItem('__seeded')) localStorage.removeItem('byx.v2.setup.later'); sessionStorage.setItem('__seeded', '1'); } catch (e) {}";
const shellStub = () => "window.__BYX_DESKTOP__ = { baseUrl: " + JSON.stringify(origin) + ", headers: { 'X-Byx-Launch': 'k'.repeat(40) } };" +
  "window.__TAURI_INTERNALS__ = { invoke(cmd) { if (cmd === 'update_status') return Promise.resolve({ auto: true, version: null, notes: '', phase: 'idle', percent: null, error: null });" +
  "if (cmd === 'server_links') return Promise.resolve({ servers: [], deviceName: 'device-a', os: 'linux' }); if (cmd === 'start_at_login') return Promise.resolve(false);" +
  "return Promise.reject({ code: 'failed', error: 'not in the stub shell: ' + cmd }); }, transformCallback() { return 0; } };";
/** A fresh tab on New chat at width w. shell: Byx Desktop's console (its first run); else a Server's. */
async function page(w, shell) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
  await S("Page.addScriptToEvaluateOnNewDocument", { source: FRESH + (shell ? shellStub() : "") });
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; await sleep(1200); };
  await load(() => S("Page.navigate", { url: origin + "/v2/#/new" }));
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const waitFor = async (expr, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(expr); if (v) return v; await sleep(100); } return v; };
  const press = (name) => ev("document.querySelector('[data-setup=\"" + name + "\"]').click(); true");
  /** The layout checks of one state, in both themes (and a picture of each when BYX_SETUP_STEP_SHOTS is set). root: the selector of what must be on screen. */
  async function look(name, root) {
    for (const theme of THEMES) {
      await ev("document.documentElement.setAttribute('data-theme', " + JSON.stringify(theme) + "); document.querySelector(" + JSON.stringify(root) + ").scrollIntoView({ block: 'center' }); true");
      await sleep(150);
      const m = await ev("(() => { const r = document.querySelector(" + JSON.stringify(root) + "), box = r.getBoundingClientRect(), cs = (e) => getComputedStyle(e);" +
        "const btns = [...document.querySelectorAll('[data-setup]')].map((b) => { const q = b.getBoundingClientRect(); return { name: b.dataset.setup, h: Math.round(q.height), left: q.left, right: q.right, text: b.textContent }; });" +
        "const texts = [...r.querySelectorAll('p, small, b')].map((e) => ({ t: e.textContent.slice(0, 30), cut: e.scrollWidth > e.clientWidth + 1, color: cs(e).color, w: e.getBoundingClientRect().width }));" +
        "return { vw: window.innerWidth, sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, left: box.left, right: box.right, width: box.width, btns, texts, bg: cs(document.body).backgroundColor, em: document.body.textContent.includes('\\u2014') }; })()");
      const at = name + " at " + w + " " + theme;
      assert.ok(m.sw <= m.vw && m.bw <= m.vw, at + ": no sideways scroll (" + m.sw + " > " + m.vw + ")");
      assert.ok(m.left >= 0 && m.right <= m.vw + 0.5 && m.width > 200, at + ": the step is on screen");
      assert.ok(m.btns.length >= 1, at + ": it has a button");
      for (const b of m.btns) { assert.ok(b.h >= (w < 900 ? 44 : 28), at + ": " + b.text + " is " + b.h + " px high"); assert.ok(b.left >= 0 && b.right <= m.vw + 0.5, at + ": " + b.text + " is on screen"); }
      for (const t of m.texts) assert.equal(t.cut, false, at + ": the text is not cut: " + t.t);
      assert.equal(m.em, false, at + ": no em dash on the screen");
      if (SHOTS) { const r = await S("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(SHOTS, (shell ? "card" : "row") + "-" + name + "-" + w + "-" + theme + ".png"), Buffer.from(r.data, "base64")); }
    }
  }
  return { ev, waitFor, press, look, reload: () => load(() => S("Page.reload")), close: () => cdp.send("Target.closeTarget", { targetId }) };
}

test("Byx Desktop's first run in a real browser: the card, scanning, what it found, a failed scan; phone and desktop, light and dark", { skip: SKIP, timeout: 150000 }, async () => {
  for (const w of WIDTHS) {
    await fixture("reset=1");
    const p = await page(w, true);
    try {
      assert.ok(await p.waitFor("!!document.querySelector('.fr-setup [data-setup=\"scan\"]')"), "the card shows on the first run at " + w);
      assert.equal(await p.ev("(() => { const k = [...document.querySelector('.frw').children]; return k.indexOf(document.querySelector('.fr-setup')) - k.indexOf(document.querySelector('.fr-projects')); })()"), 1, "directly after Projects on this computer");
      assert.deepEqual(await p.ev("[...document.querySelectorAll('.fr-setup-c p')].map((e) => e.textContent)"), (await load("lib/setupStep.js")).CONSENT_LINES);
      assert.deepEqual((await fixture()).posts, [], "showing the card allows nothing");
      await p.look("ask", ".fr-setup");
      await fixture("hold=1");
      await p.press("scan");
      assert.ok(await p.waitFor("(() => { const b = document.querySelector('[data-setup=\"scan\"]'); return !!b && b.disabled && b.textContent === 'Scanning'; })()"));
      await p.look("scanning", ".fr-setup");
      await fixture("hold=0");
      assert.ok(await p.waitFor("!!document.querySelector('[data-setup=\"map\"]')"));
      assert.equal(await p.ev("document.querySelector('.fr-setup [role=\"status\"]').textContent"), "Found 12 skills, 5 MCP servers, 7 instruction and command files and 3 memory folders.");
      assert.equal(await p.ev("document.activeElement === document.querySelector('[data-setup=\"map\"]')"), true, "the focus is on Open the map");
      assert.deepEqual((await fixture()).posts, [{ op: "consent", granted: true }, { op: "scan" }]);
      await p.look("found", ".fr-setup");
      await p.press("map");
      assert.equal(await p.waitFor("location.hash === '#/library/map'"), true, "Open the map goes to the Library's map");
      // a scan that fails
      await fixture("reset=1"); await fixture("fail=1");
      await p.ev("location.hash = '#/new'; true"); await p.reload();
      assert.ok(await p.waitFor("!!document.querySelector('.fr-setup [data-setup=\"scan\"]')"));
      await p.press("scan");
      assert.ok(await p.waitFor("!!document.querySelector('[data-setup=\"retry\"]')"));
      assert.equal(await p.ev("document.querySelector('.fr-setup [role=\"alert\"]').textContent"), "The scan did not finish, and nothing was changed.");
      await p.look("failed", ".fr-setup");
    } finally { await p.close(); }
  }
});

test("a Server's console in a real browser: the row in the short list, opened in place, the result, and Not now for good; phone and desktop, light and dark", { skip: SKIP, timeout: 150000 }, async () => {
  for (const w of WIDTHS) {
    await fixture("reset=1");
    const p = await page(w, false);
    try {
      assert.ok(await p.waitFor("!!document.querySelector('.fr-short .card.list .fr-setup-li [data-setup=\"open\"]')"), "the row shows in the short list at " + w);
      assert.equal(await p.ev("(() => { const li = [...document.querySelectorAll('.fr-short .card.list .li')]; return li.indexOf(document.querySelector('.fr-setup-li')) === li.length - 1; })()"), true, "the last row");
      assert.equal(await p.ev("document.querySelectorAll('.fr-setup').length"), 0, "no first-run card on a Server");
      await p.look("closed", ".fr-short .card.list");
      await p.press("open");
      assert.ok(await p.waitFor("!!document.querySelector('.fr-setup-ask [data-setup=\"scan\"]')"));
      assert.deepEqual((await fixture()).posts, [], "opening the row allows nothing");
      await p.look("open", ".fr-short .card.list");
      await p.press("scan");
      assert.ok(await p.waitFor("!!document.querySelector('.fr-setup-li [data-setup=\"map\"]')"));
      assert.deepEqual((await fixture()).posts, [{ op: "consent", granted: true }, { op: "scan" }]);
      await p.look("found", ".fr-short .card.list");
      // allowed now: a reload shows no row
      await p.reload();
      assert.ok(await p.waitFor("document.querySelectorAll('.fr-short .card.list .li').length >= 3"));
      assert.equal(await p.ev("document.querySelectorAll('.fr-setup-li').length"), 0, "once allowed the row is gone");
      // Not now: gone, kept across a reload, nothing posted
      await fixture("reset=1");
      await p.ev("localStorage.removeItem('byx.v2.setup.later'); true"); await p.reload();
      assert.ok(await p.waitFor("!!document.querySelector('[data-setup=\"open\"]')"));
      await p.press("open"); await p.waitFor("!!document.querySelector('[data-setup=\"later\"]')"); await p.press("later");
      assert.equal(await p.waitFor("document.querySelectorAll('.fr-setup-li').length === 0"), true);
      await p.reload();
      assert.ok(await p.waitFor("document.querySelectorAll('.fr-short .card.list .li').length >= 3"));
      assert.equal(await p.ev("document.querySelectorAll('.fr-setup-li').length"), 0, "Not now is remembered");
      assert.deepEqual((await fixture()).posts, []);
      await p.ev("localStorage.removeItem('byx.v2.setup.later'); true");
    } finally { await p.close(); }
  }
});
