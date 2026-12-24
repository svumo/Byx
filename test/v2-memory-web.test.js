// The pure side of the Memory screen (web/src/lib/memoryData.js), its route, its nav entry, and the rule that nothing it draws can inject markup.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");

const SRC = path.join(__dirname, "..", "web", "src");
const lib = (f) => import(pathToFileURL(path.join(SRC, "lib", f)).href);
const hub = (id, title, notes = 1, updatedAt = 1) => ({ id, title, notes, updatedAt });

test("groupHubs: the home folder is 'Everywhere', everything else 'Projects', filtered by title or id", async () => {
  const { groupHubs } = await lib("memoryData.js");
  const hubs = [hub("C--Users-you", "Home folder (sessions started in your home folder)"), hub("C--Users-you-Documents-github-myapp", "myapp"), hub("named-hub", "named-hub")];
  const g = groupHubs(hubs); assert.deepEqual(g.map((x) => [x.key, x.hubs.length]), [["everywhere", 1], ["projects", 2]]);
  assert.deepEqual(groupHubs(hubs, "MyApp").map((x) => x.hubs.map((y) => y.title)), [["myapp"]], "case-insensitive");
  assert.deepEqual(groupHubs(hubs, "documents-github").map((x) => x.hubs[0].id), ["C--Users-you-Documents-github-myapp"], "matches the id too");
  assert.deepEqual(groupHubs(hubs, "zzz"), []); assert.deepEqual(groupHubs(null), []); assert.deepEqual(groupHubs([hub("a", "alpha")]).map((x) => x.key), ["projects"], "no empty groups");
});

test("filterNotes keeps the index on top whatever the filter; matches name, description and file", async () => {
  const { filterNotes } = await lib("memoryData.js");
  const notes = [{ file: "MEMORY.md", name: "Index", description: "", index: true }, { file: "usage-guard.md", name: "Usage guard", description: "how the meter works", index: false }, { file: "ship.md", name: "Ship flow", description: "merge and deploy", index: false }];
  assert.deepEqual(filterNotes(notes, "").length, 3); assert.deepEqual(filterNotes(notes, "meter").map((n) => n.file), ["MEMORY.md", "usage-guard.md"]);
  assert.deepEqual(filterNotes(notes, "SHIP.MD").map((n) => n.file), ["MEMORY.md", "ship.md"]); assert.deepEqual(filterNotes(notes, "nothing").map((n) => n.file), ["MEMORY.md"]); assert.deepEqual(filterNotes(null), []);
});

test("slugFile makes only names the server accepts; newNoteText writes Claude's own front matter", async () => {
  const { slugFile, newNoteText } = await lib("memoryData.js"), { frontMatter } = require("../v2/claude-memory");
  const FILE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,120}\.md$/;
  for (const [title, want] of [["Usage guard", "usage-guard.md"], ["  Hello, World!  ", "hello-world.md"], ["Café – déjà vu", "cafe-deja-vu.md"], ["../../etc/passwd", "etc-passwd.md"], ["A".repeat(300), "a".repeat(80) + ".md"]]) { assert.equal(slugFile(title), want); assert.match(slugFile(title), FILE); }
  for (const empty of ["", "   ", "!!!", "../", null, undefined]) assert.equal(slugFile(empty), "");
  const text = newNoteText({ name: "My note\nwith newline", description: "when useful", type: "feedback" });
  assert.deepEqual(frontMatter(text), { name: "My note with newline", description: "when useful", type: "feedback" }, "the server's parser reads what the UI writes");
  assert.equal(frontMatter(newNoteText({ name: "x", description: "", type: "bogus" })).type, "reference", "unknown type falls back to reference");
});

test("small formatters: counts, sizes, dirty check, failure text, history line", async () => {
  const { noteCountText, sizeText, isDirty, failText, historyText, typeLabel } = await lib("memoryData.js");
  assert.equal(noteCountText(1), "1 note"); assert.equal(noteCountText(0), "0 notes"); assert.equal(noteCountText(41), "41 notes");
  assert.equal(sizeText(512), "512 B"); assert.equal(sizeText(2048), "2.0 KB"); assert.equal(sizeText(20480), "20 KB");
  assert.equal(isDirty("a", "a"), false); assert.equal(isDirty("a", "b"), true); assert.equal(isDirty(undefined, ""), true, "undefined is not the same as empty");
  assert.match(failText({ ok: false, error: "this note changed since you opened it", current: "AB" }), /Reload the note/); assert.equal(failText({ ok: false, error: "too long" }), "too long"); assert.match(failText(null), /Could not reach/);
  assert.equal(historyText({ at: 1, who: "me@example.com", subject: "memory: edit hub/file by me@example.com" }, () => "3h"), "3h · me@example.com · edit hub/file by me@example.com");
  assert.equal(typeLabel("feedback"), "How to work"); assert.equal(typeLabel(""), "Note"); assert.equal(typeLabel("x".repeat(40)).length, 20);
});

test("route and nav: #/memory is a real destination, with its own sidebar entry", async () => {
  const { parseRoute, routeHash } = await lib("group.js");
  assert.deepEqual(parseRoute("#/memory"), { dest: "memory", id: null, draft: false, project: "" }); assert.equal(routeHash(parseRoute("#/memory")), "#/memory");
  assert.equal(parseRoute("#/memoryx").dest, "sessions", "unknown destinations still fall back");
  assert.match(require("./helpers/web-src").viewSource("sidebar"), /\{ dest: "memory", label: "Memory", icon: "brain" \}/, "its tile in the row of destinations (the chat list redesign)");
  const app = fs.readFileSync(path.join(SRC, "app.js"), "utf8"); assert.match(app, /memory: createClaudeMemory\(/); assert.equal((await lib("showing.js")).whatShows({ route: parseRoute("#/memory") }).key, "memory", "the route draws the Memory screen");
  assert.match(fs.readFileSync(path.join(SRC, "main.js"), "utf8"), /import "\.\/memory\.css"/);
});

test("the Memory screen never writes server text as markup and never uses browser dialogs", () => {
  const src = fs.readFileSync(path.join(SRC, "ui", "claudeMemory.js"), "utf8");
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|outerHTML|document\.write/, "text only, through h() text nodes");
  assert.doesNotMatch(src, /\b(?:window\.)?(?:confirm|alert|prompt)\(/, "unsaved edits use an inline tap-again guard, not a dialog");
  assert.doesNotMatch(src, /—|–/, "no em or en dashes in UI text");
});

// A fresh machine has no store yet: that is a plain empty state with one button, not an error (owner, macOS VM, 2026-11-30).
test("the Memory screen with no store says what Memory is and offers Create the memory store (POST /create), not a not-found error", () => {
  const src = fs.readFileSync(path.join(SRC, "ui", "claudeMemory.js"), "utf8");
  assert.doesNotMatch(src, /was not found on this host|No memory store here/, "the old error is gone");
  assert.match(src, /if \(!available\) \{ put\(body, \.\.\.status, setupBody\(\)\); return; \}/);
  assert.match(src, /"Create the memory store"/); assert.match(src, /postJson\(url\("\/create"\), \{\}\)/);
  assert.match(src, /BYX_MEMORY/, "the folder override is still named");
});

test("every CSS custom property memory.css uses exists in tokens.css (no undefined variables)", () => {
  const css = fs.readFileSync(path.join(SRC, "memory.css"), "utf8"), tokens = fs.readFileSync(path.join(SRC, "tokens.css"), "utf8");
  const used = [...new Set([...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]))], defined = new Set([...tokens.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  assert.deepEqual(used.filter((v) => !defined.has(v)), []);
});
