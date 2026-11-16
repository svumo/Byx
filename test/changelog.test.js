// The "What's new" data path: scripts/gen-changelog.js (git log -> entries), v2/changelog.js (validated serving) and the page's merge rule.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { pathToFileURL } = require("url");
const { spawnSync } = require("child_process");
const { splitSubject, kindOf, parseLog, writeChangelog } = require("../scripts/gen-changelog");
const { createChangelog, clean } = require("../v2/changelog");
const { startServer, request, ID } = require("./helpers/server");

const US = "\x1f";
const git = (cwd, ...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd, encoding: "utf8" });

test("splitSubject takes the squash-merge PR number off the end and only the end", () => {
  assert.deepEqual(splitSubject("Sidebar: clicking a server (#52)"), { text: "Sidebar: clicking a server", pr: 52 });
  assert.deepEqual(splitSubject("Quick change: v2 (builds on #40: cancel) (#48)"), { text: "Quick change: v2 (builds on #40: cancel)", pr: 48 });
  assert.deepEqual(splitSubject("pi-web: initial commit"), { text: "pi-web: initial commit", pr: undefined });
  assert.deepEqual(splitSubject("mentions (#7) in the middle"), { text: "mentions (#7) in the middle", pr: undefined });
});

test("kindOf reads fixes and housekeeping from the subject prefix, everything else is new", () => {
  for (const t of ["fix(chrome): one profile", "Fix the race", "fix: x", "revert: y"]) assert.equal(kindOf(t), "fix", t);
  for (const t of ["test: the lock assertion", "refactor: modules", "chore: deps", "docs: readme"]) assert.equal(kindOf(t), "internal", t);
  for (const t of ["Sidebar: clicking a server", "Fixture loader", "Prefix handling"]) assert.equal(kindOf(t), "new", t);
});

test("parseLog skips blank and malformed lines, keeps order, and trims long subjects", () => {
  const long = "x".repeat(400);
  const out = parseLog(["2026-11-15" + US + "Add a thing (#9)", "", "not a date" + US + "nope", "2026-11-14" + US + "fix: broke", "2026-11-13" + US + long, "2026-11-12" + US].join("\r\n"));
  assert.deepEqual(out.map((e) => [e.date, e.kind, e.pr]), [["2026-11-15", "new", 9], ["2026-11-14", "fix", undefined], ["2026-11-13", "new", undefined]]);
  assert.ok(out[2].text.length <= 200);
  assert.ok(!("pr" in out[1]), "no pr key when there is no number");
});

test("writeChangelog reads a real repo's first-parent history, newest first", () => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "cl-repo-")), out = path.join(r, "out", "changelog.json");
  git(r, "init", "-q", "-b", "main");
  for (const [f, m] of [["a", "first"], ["b", "Add b (#1)"], ["c", "fix: c (#2)"]]) { fs.writeFileSync(path.join(r, f), f); git(r, "add", "-A"); git(r, "commit", "-q", "-m", m); }
  assert.equal(writeChangelog(r, out, () => 1234), 3);
  const j = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.equal(j.generatedAt, 1234);
  assert.deepEqual(j.entries.map((e) => [e.text, e.kind, e.pr]), [["fix: c", "fix", 2], ["Add b", "new", 1], ["first", "new", undefined]]);
  assert.throws(() => writeChangelog(path.join(r, "nope"), out), /git log failed/);
});

test("the served changelog is re-checked: bad rows are dropped, kinds are limited, and a missing or broken file is just empty", () => {
  assert.deepEqual(clean([{ date: "2026-11-15", kind: "weird", text: "  ok  ", pr: 5 }, { date: "yesterday", text: "x" }, { date: "2026-11-15", text: "" }, null, "str", { date: "2026-11-15", text: "t", pr: -3 }]),
    [{ date: "2026-11-15", kind: "new", text: "ok", pr: 5 }, { date: "2026-11-15", kind: "new", text: "t" }]);
  assert.equal(clean([{ date: "2026-11-15", text: "x".repeat(1000) }])[0].text.length, 240);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cl-srv-")), f = path.join(d, "changelog.json");
  const cl = createChangelog({ file: f });
  assert.deepEqual(cl.get(), { generatedAt: null, entries: [] }, "no file");
  fs.writeFileSync(f, "{ not json"); assert.deepEqual(cl.get().entries, [], "broken file");
  fs.writeFileSync(f, JSON.stringify({ generatedAt: 7, entries: [{ date: "2026-11-15", kind: "fix", text: "a", pr: 1 }] }));
  assert.deepEqual(cl.get(), { generatedAt: 7, entries: [{ date: "2026-11-15", kind: "fix", text: "a", pr: 1 }] }, "picked up after the file changed");
});

test("GET /api/v2/changelog is behind the identity gate, read-only, and serves what the deploy wrote", async (t) => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cl-http-")), "changelog.json");
  fs.writeFileSync(f, JSON.stringify({ generatedAt: 9, entries: [{ date: "2026-11-15", kind: "new", text: "Hello", pr: 3 }] }));
  const { port } = await startServer(t, { prefix: "piweb-cl-", env: { PI_CHANGELOG: f } });
  const get = (headers = ID, method = "GET") => request(port, method, "/api/v2/changelog", headers);
  const ok = await get(); assert.equal(ok.status, 200); assert.deepEqual(ok.json, { ok: true, generatedAt: 9, entries: [{ date: "2026-11-15", kind: "new", text: "Hello", pr: 3 }] });
  assert.equal((await get({})).status, 403, "no identity");
  assert.equal((await get({ ...ID, "x-pi-web": "1" }, "POST")).status, 405);
});

test("mergeChangelog: live entries win, this file's wording replaces a PR it describes, and no live entries means the built-in list", async () => {
  const { mergeChangelog, CHANGELOG } = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "changelog.js")).href);
  assert.equal(mergeChangelog(null), CHANGELOG); assert.equal(mergeChangelog([]), CHANGELOG);
  const bundled = [{ date: "2026-11-15", kind: "fix", pr: 5, text: "Polished" }];
  const live = [{ date: "2026-11-16", kind: "new", pr: 6, text: "Brand new PR" }, { date: "2026-11-15", kind: "new", pr: 5, text: "raw title" }, { date: "2026-11-14", kind: "new", text: "no pr" }];
  assert.deepEqual(mergeChangelog(live, bundled), [live[0], { date: "2026-11-15", kind: "fix", pr: 5, text: "Polished" }, live[2]]);
});
