// The pure side of the "Earlier chats (pi)" screens (web/src/lib/piChats.js, parseRoute) and the files that carried the pi chat runtime being gone.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const root = path.join(__dirname, "..");

test("cleanPiChats keeps well-formed rows newest first; titles, filtering and the time text", async () => {
  const { cleanPiChats, piTitle, filterPiChats, piWhen, piHash, PI_ROUTE } = await lib("piChats.js");
  const rows = cleanPiChats([{ id: "a", name: "Old one", cwd: "C:\\w\\demo", at: 100 }, null, { name: "no id" }, { id: "b", name: "", cwd: "C:\\w\\other", at: 300, model: "sonnet" }, { id: "c", at: "x" }, "junk"]);
  assert.deepEqual(rows.map((r) => r.id), ["b", "a", "c"]); assert.equal(rows[0].model, "sonnet"); assert.equal(rows[2].at, 0);
  assert.deepEqual(cleanPiChats(undefined), []); assert.deepEqual(cleanPiChats({}), []);
  assert.equal(piTitle(rows[0]), "other", "no name: the folder"); assert.equal(piTitle({ name: "", cwd: "" }), "Earlier chat"); assert.equal(piTitle(null), "Earlier chat");
  assert.deepEqual(filterPiChats(rows, "OLD").map((r) => r.id), ["a"]); assert.deepEqual(filterPiChats(rows, "demo").map((r) => r.id), ["a"], "the folder name matches too"); assert.equal(filterPiChats(rows, "").length, 3); assert.equal(filterPiChats(rows, "zzz").length, 0);
  assert.equal(piWhen(0), ""); assert.match(piWhen(Date.UTC(2026, 10, 13, 12, 0)), /^1[23] Nov 2026, \d\d:\d\d$/);
  assert.equal(PI_ROUTE, "earlier"); assert.equal(piHash("2026-11-13T00-21-51-349Z_ab"), "#/earlier/2026-11-13T00-21-51-349Z_ab");
});

test("toolArgsView: an object, valid JSON text and clipped JSON text all give a readable label and an Input block, never raw JSON in the label", async () => {
  const { toolArgsView } = await lib("piChats.js");
  assert.deepEqual(toolArgsView({ command: "ls -la" }), { label: "ls -la", text: "{\n  \"command\": \"ls -la\"\n}" });
  assert.deepEqual(toolArgsView("{\"path\":\"/a/b.txt\",\"x\":1}"), { label: "/a/b.txt", text: "{\n  \"path\": \"/a/b.txt\",\n  \"x\": 1\n}" }, "JSON text is parsed back and pretty-printed");
  const clipped = "{\"command\":\"git log --oneline\",\"notes\":\"" + "n".repeat(40) + "\n[cut: 4200 more characters]";
  const c = toolArgsView(clipped); assert.equal(c.label, "git log --oneline"); assert.equal(c.text, clipped, "a clipped one is shown as it arrived, with the marker"); assert.match(c.text, /\[cut: 4200 more characters\]$/);
  const noKey = toolArgsView("{\"alpha\":\"" + "q".repeat(200) + "\n[cut: 9 more characters]"); assert.ok(noKey.label.length <= 70 && !/cut:/.test(noKey.label));
  assert.deepEqual(toolArgsView("just some words"), { label: "just some words", text: "just some words" });
  assert.deepEqual(toolArgsView({}), { label: "", text: "" }); assert.deepEqual(toolArgsView(null), { label: "", text: "" }); assert.deepEqual(toolArgsView("  "), { label: "", text: "" });
  assert.equal(toolArgsView({ command: "x".repeat(200) }).label.length, 70);
});

test("continue tracker: one request per earlier chat; it stays busy past the slow point; a late answer still settles it; a slow one ends when its terminal shows up in the list", async () => {
  const { createContinueTracker } = await lib("piContinue.js");
  const timers = []; const setT = (fn, ms) => { timers.push({ fn, ms, dead: false }); return timers.length; }, clearT = (id) => { if (timers[id - 1]) timers[id - 1].dead = true; };
  const fire = () => { for (const t of timers) if (!t.dead) { t.dead = true; t.fn(); } };
  const tr = createContinueTracker({ slowMs: 20500, setT, clearT }); let slowCalls = 0;
  const f = tr.begin({ piId: "A", rid: "r1", knownIds: ["t1"], name: "Fix it", onSlow: () => slowCalls++ }); assert.ok(f); assert.equal(timers[0].ms, 20500);
  assert.equal(tr.begin({ piId: "A", rid: "r2" }), null, "a second click while one is out starts nothing"); assert.ok(tr.busy("A")); assert.ok(!tr.busy("B"));
  assert.ok(tr.begin({ piId: "B", rid: "r3" }), "another earlier chat is independent"); tr.cancel(tr.reply("r3") || { piId: "B", timer: 0 });
  fire(); assert.equal(slowCalls, 1); assert.ok(tr.busy("A") && tr.slow("A"), "slow does NOT free the button (the old code did, and a second click made a duplicate)");
  assert.equal(tr.begin({ piId: "A", rid: "r4" }), null, "still busy when slow");
  assert.deepEqual(tr.appeared([{ id: "t1", name: "Fix it" }, { id: "t2", name: "Other" }]), [], "a terminal that was already there, or has another name, is not ours");
  const late = tr.reply("r1"); assert.equal(late.piId, "A", "a late answer is matched by its request id"); assert.ok(!tr.busy("A")); assert.equal(tr.reply("r1"), null, "an answer counts once");
  assert.ok(tr.begin({ piId: "A", rid: "r5", knownIds: ["t1"], name: "Fix it" }), "after the answer a new request is allowed");
  assert.deepEqual(tr.appeared([{ id: "t9", name: "Fix it" }]), [], "a request that is not slow yet waits for its answer instead");
  fire(); const got = tr.appeared([{ id: "t1", name: "Fix it" }, { id: "t9", name: "Fix it" }]); assert.equal(got.length, 1); assert.equal(got[0].terminal.id, "t9"); assert.ok(!tr.busy("A"));
  const g = tr.begin({ piId: "C", rid: "r6" }); tr.cancel(g); assert.ok(!tr.busy("C")); assert.ok(timers[timers.length - 1].dead, "a cancelled request clears its timer");
  assert.equal(tr.size(), 0);
});

test("sidebarEmptyNote: the earlier chats count after the search, so a search that matches nothing says so even when pi chats exist", async () => {
  const { sidebarEmptyNote, filterPiChats } = await lib("piChats.js");
  const earlier = [{ id: "a", name: "Garden", cwd: "" }];
  assert.equal(sidebarEmptyNote({ q: "zzz", heads: 0, others: 0, earlier: filterPiChats(earlier, "zzz").length }), "Nothing matches zzz");
  assert.equal(sidebarEmptyNote({ q: "gar", heads: 0, others: 0, earlier: filterPiChats(earlier, "gar").length }), "", "an earlier chat that matches is on screen");
  assert.equal(sidebarEmptyNote({ q: "", heads: 0, others: 0, earlier: earlier.length }), "");
  assert.equal(sidebarEmptyNote({ q: "", heads: 0, others: 0, earlier: 0 }), "No chats yet. Start one with New session.");
  assert.equal(sidebarEmptyNote({ q: "x", heads: 1 }), "");
});

test("continueNote only speaks when the folder could not be used", async () => {
  const { continueNote } = await lib("piChats.js");
  assert.equal(continueNote({ folderFellBack: false }), ""); assert.equal(continueNote(null), ""); assert.equal(continueNote(undefined), "");
  assert.match(continueNote({ folderFellBack: true, cwd: "C:\\x" }), /started in your home folder/);
});

test("the route #/earlier/<id> parses to the read-only view; a bad escape gives no chat; other routes are unchanged", async () => {
  const { parseRoute, routeHash } = await lib("group.js");
  assert.deepEqual(parseRoute("#/earlier/abc_1.2-3"), { dest: "earlier", id: "abc_1.2-3", draft: false, project: "" });
  assert.equal(parseRoute("#/earlier").id, null); assert.equal(parseRoute("#/earlier/%E0%A4%A").id, null);
  assert.equal(routeHash(parseRoute("#/earlier/abc")), "#/earlier/abc");
  assert.deepEqual(parseRoute("#/sessions/t3"), { dest: "sessions", id: "t3", draft: false, project: "" }); assert.equal(parseRoute("#/new").draft, true);
});

test("the pi chat runtime is gone: no sessions.js, no pi chat view, nothing in the server or the page speaks the old ws messages, and nothing reads ~/.pi for usage", () => {
  for (const f of ["sessions.js", "session-accounts.js", "web/src/ui/sessionView.js", "test/fixtures/fake-pi.js"]) assert.equal(fs.existsSync(path.join(root, f)), false, f + " is deleted");
  const server = fs.readFileSync(path.join(root, "server.js"), "utf8"), v2 = fs.readFileSync(path.join(root, "v2", "index.js"), "utf8");
  assert.doesNotMatch(server, /require\("\.\/sessions"\)|SESS\b|createSessions|attachBridge|chatUsage|case "set_model"|case "abort"/);
  assert.doesNotMatch(v2, /sessions\.on\(|onSettled|beforeSend|\bonCreate\b/);
  for (const f of ["web/src/app.js", "web/src/ui/piChat.js", "web/src/ui/fleet.js", "web/src/ui/termView.js", "web/src/ui/newChat.js"]) {
    const src = fs.readFileSync(path.join(root, f), "utf8");
    assert.doesNotMatch(src, /type: "(create|abort|close|set_model|models|usage|open|send)"/, f + " sends no pi chat message");
  }
  assert.ok(fs.existsSync(path.join(root, "workflow", "pisession.js")), "workflow/pisession.js stays for runtime pi steps");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")); assert.doesNotMatch(JSON.stringify(pkg.scripts), /sessions|fake-pi/);
});
