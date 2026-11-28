// The chat composer's / menu and / guard (web/src/lib/slashData.js) and the catalogue it reads.
"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path"), { pathToFileURL } = require("url");
const load = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
let ROWS, slashAt, slashRows, filterSlash, checkSlash, toolOfKind, badgeOf, catalogue;
test.before(async () => { ({ ROWS } = await load("slashCatalog.js")); ({ slashAt, slashRows, filterSlash, checkSlash, toolOfKind, badgeOf, catalogue } = await load("slashData.js")); });

test("catalogue: every row is well formed and each tool has its common commands", () => {
  for (const r of ROWS) { assert.equal(r.length, 10); assert.match(r[1], /^\/[\w:.-]+$/); assert.ok(["pass", "passArg", "native", "block", "hide"].includes(r[6]), r[1]); }
  for (const n of ["/model", "/compact", "/clear", "/context", "/login", "/exit"]) assert.ok(catalogue("claude").some((r) => r.name === n), "claude " + n);
  for (const n of ["/compact", "/model", "/review", "/logout"]) assert.ok(catalogue("codex").some((r) => r.name === n), "codex " + n);
  for (const n of ["/compact", "/model", "/init", "/login"]) assert.ok(catalogue("copilot").some((r) => r.name === n), "copilot " + n);
  assert.ok(catalogue("claude").length > 100); assert.ok(catalogue("codex").length > 30); assert.ok(catalogue("copilot").length > 20);
});

test("catalogue: the entries that belong to the private app are absent, and no note points at its screens", () => {
  for (const tool of ["claude", "codex", "copilot"]) {
    for (const r of catalogue(tool)) {
      for (const n of ["/btw", "/workflows", "/workflow-authoring", "/rate-limit-options"]) assert.ok(r.name !== n && !r.aliases.includes(n), tool + " " + n);
    }
  }
  const text = ROWS.map((r) => r.join(" ")).join("\n");
  assert.doesNotMatch(text, /usage view|account chip|docs\/design/);
  assert.match(catalogue("claude").find((r) => r.name === "/login").note, /Terminal tab/); assert.match(catalogue("claude").find((r) => r.name === "/logout").note, /Settings > Accounts/);
});

test("slashAt opens only for / at the very start, while the caret is in the first word", () => {
  assert.deepEqual(slashAt("/mo", 3), { query: "mo" }); assert.deepEqual(slashAt("/", 1), { query: "" });
  assert.equal(slashAt("hi /mo", 6), null); assert.equal(slashAt("/model opus", 9), null, "past the name: the argument is being typed");
});

test("filter: prefix and alias first, hidden rows never offered, skills added for Claude", () => {
  const rows = slashRows("claude", [{ name: "tidy-notes", description: "Tidy the notes" }, { name: "bad name" }]);
  assert.equal(filterSlash(rows, "comp")[0].name, "/compact");
  assert.ok(filterSlash(rows, "reset").some((r) => r.name === "/clear"), "an alias finds its command");
  assert.ok(!rows.some((r) => r.name === "/login" || r.name === "/exit"), "hidden");
  const skill = rows.find((r) => r.name === "/tidy-notes"); assert.ok(skill && skill.skill); assert.equal(badgeOf(skill).text, "Skill");
  assert.ok(!rows.some((r) => r.name === "/bad name")); assert.ok(!slashRows("codex", [{ name: "tidy-notes" }]).some((r) => r.name === "/tidy-notes"));
});

test("guard: sign-out and exit are refused with a reason, full-screen commands point to the Terminal tab, a bare picker asks for its argument", () => {
  for (const c of ["/logout", "/exit", "/login"]) { const r = checkSlash("claude", c); assert.equal(r.ok, false, c); assert.ok(r.why && r.why.length > 5, c); }
  const ch = checkSlash("claude", "/chrome"); assert.equal(ch.ok, false); assert.equal(ch.terminal, true);
  const bare = checkSlash("claude", "/model"); assert.equal(bare.ok, false, "bare /model opens a picker"); assert.match(bare.why, /needs an argument/);
  assert.equal(checkSlash("claude", "/model opus").ok, true); assert.equal(checkSlash("claude", "/compact").ok, true);
  assert.equal(checkSlash("claude", "/add-dir").ok, false, "needs its path"); assert.equal(checkSlash("claude", "/add-dir ../x").ok, true);
  assert.equal(checkSlash("claude", "/my-own-skill do it").ok, true); assert.equal(checkSlash("claude", "fix /etc/hosts").ok, true); assert.equal(checkSlash("claude", "/etc/hosts is wrong").ok, true);
});

test("guard: pictures never ride with a command, but a plain message may carry them", () => {
  const r = checkSlash("claude", "/compact", { images: 1 }); assert.equal(r.ok, false); assert.match(r.why, /cannot carry pictures/);
  assert.equal(checkSlash("claude", "/my-own-skill x", { images: 2 }).ok, false, "even an unknown command");
  assert.equal(checkSlash("claude", "what is this?", { images: 1 }).ok, true);
});

test("the side-question commands of Codex and Copilot are passed through like any other command", () => {
  assert.equal(checkSlash("codex", "/side what is this").ok, true); assert.equal(checkSlash("copilot", "/ask what is this").ok, true);
});

test("toolOfKind", () => { assert.equal(toolOfKind("codex"), "codex"); assert.equal(toolOfKind("copilot-x"), "copilot"); assert.equal(toolOfKind("glm"), "claude"); assert.equal(toolOfKind(""), "claude"); });
