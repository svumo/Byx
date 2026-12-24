// The setup map's memory adopt (v2/setup-memory.js) and what it adds to the memory store (v2/claude-memory.js: hubFor, the alias table, adopt with keep, unadopt).
// Everything happens in one temp folder: made-up accounts a, b (claude) and cx (codex), a made-up home, a made-up memory store. A second temp folder is a decoy
// that must stay empty.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { execFileSync } = require("child_process");
const { EventEmitter } = require("events");
const { createSetupMemory } = require("../v2/setup-memory");
const { createClaudeMemoryStore, sha } = require("../v2/claude-memory");
const { createRoutes } = require("../server/http-kit");

let HAS_GIT = true; try { execFileSync("git", ["--version"], { stdio: "ignore", windowsHide: true }); } catch { HAS_GIT = false; }
const NO_GIT = HAS_GIT ? false : "git is not installed";
const g = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
const note = (name, description, body = "body") => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const canLink = (() => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "smem-link-")); try { fs.mkdirSync(path.join(d, "t")); fs.symlinkSync(path.join(d, "t"), path.join(d, "l"), process.platform === "win32" ? "junction" : "dir"); return true; } catch { return false; } finally { fs.rmSync(d, { recursive: true, force: true }); } })();

const HOME_SLUG = (root) => String(path.join(root, "home")).replace(/[^A-Za-z0-9]/g, "-");
const WIN_HUB = "C--Users-you-Documents-github-web-shop";      // the hub another PC's sessions made
// Every file under a folder with its hash and kind, so "left exactly as it was" is one comparison.
function tree(dir) {
  const out = {};
  const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) { const p = path.join(d, e.name), r = rel ? rel + "/" + e.name : e.name; if (e.isSymbolicLink()) out[r] = "link"; else if (e.isDirectory()) { out[r] = "dir"; walk(p, r); } else out[r] = sha(fs.readFileSync(p)); } };
  walk(dir, ""); return out;
}
function rig(t, { git = HAS_GIT, consent = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "smem-")), decoy = fs.mkdtempSync(path.join(os.tmpdir(), "smem-decoy-"));
  t.after(() => { assert.deepEqual(fs.readdirSync(decoy), [], "nothing was made outside the rig"); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(decoy, { recursive: true, force: true }); });
  const home = path.join(root, "home"), dataDir = path.join(root, "data"), mem = path.join(root, "byx-memory");
  const acc = [{ id: "a", kind: "claude", label: "Work", folder: path.join(home, ".claude-a") }, { id: "b", kind: "claude", label: "Home", folder: path.join(home, ".claude-b") }, { id: "cx", kind: "codex", label: "Codex", folder: path.join(home, ".codex") }];
  for (const a of acc) fs.mkdirSync(path.join(a.folder, "projects"), { recursive: true });
  fs.mkdirSync(path.join(mem, WIN_HUB), { recursive: true }); fs.mkdirSync(path.join(mem, "named-hub"));
  fs.writeFileSync(path.join(mem, WIN_HUB, "ship-flow.md"), note("Ship flow", "how to ship", "beta"));
  fs.writeFileSync(path.join(mem, WIN_HUB, "usage-guard.md"), note("Usage guard", "how the guard works", "alpha"));
  fs.writeFileSync(path.join(mem, WIN_HUB, "MEMORY.md"), "- [Ship flow](ship-flow.md) - how to ship\n- [Usage guard](usage-guard.md) - how the guard works\n");
  fs.writeFileSync(path.join(mem, "named-hub", "one.md"), note("One", "x"));
  fs.writeFileSync(path.join(mem, "hubs.json"), JSON.stringify({ hosts: { "win-pc": "C:\\Users\\you" }, note: "kept" }, null, 2) + "\n");
  if (git) { g(mem, "init", "-q", "-b", "main"); g(mem, "add", "-A"); g(mem, "commit", "-q", "-m", "seed"); }
  if (consent) { fs.mkdirSync(path.join(dataDir, "setup"), { recursive: true }); fs.writeFileSync(path.join(dataDir, "setup", "consent.json"), JSON.stringify({ v: 1, granted: true, at: 1, who: "you" })); }
  const audit = [], logs = [];
  const S = createSetupMemory({ home, dataDir, accounts: () => acc, memoryDir: mem, git, log: (l) => logs.push(String(l)), audit: (e) => audit.push(e), now: () => 1766534400000 });
  // an account's memory folder of one project
  const memOf = (id, slug) => path.join(acc.find((a) => a.id === id).folder, "projects", slug, "memory");
  const put = (id, slug, files) => { const d = memOf(id, slug); fs.mkdirSync(d, { recursive: true }); for (const [n, text] of Object.entries(files)) fs.writeFileSync(path.join(d, n), text); return d; };
  const slug = HOME_SLUG(root) + "-Documents-github-web-shop";      // the same project, as this machine names it
  const commits = () => (git ? +g(mem, "rev-list", "--count", "HEAD") : 0);
  return { root, decoy, home, dataDir, mem, acc, S, audit, logs, memOf, put, slug, commits, store: createClaudeMemoryStore({ dir: mem, git, home }) };
}
const SHOP = { "ship-flow.md": note("Ship flow", "another way to ship", "gamma"), "usage-guard.md": note("Usage guard", "how the guard works", "alpha"), "fresh.md": note("Fresh", "only this account knew"),
  "MEMORY.md": "- [Ship it my way](ship-flow.md) - another way to ship\n- [Usage guard](usage-guard.md) - how the guard works\n- [Fresh](fresh.md) - only this account knew\n" };

test("the factory refuses to start without a home, a data folder and a memory folder", () => {
  assert.throws(() => createSetupMemory({ dataDir: "x", memoryDir: "y" }), /needs home and dataDir/);
  assert.throws(() => createSetupMemory({ home: "x", memoryDir: "y" }), /needs home and dataDir/);
  assert.throws(() => createSetupMemory({ home: "x", dataDir: "y" }), /needs memoryDir/);
});

test("hubFor: an alias, the same name, the same project under another home folder, else a new hub; two candidates fall to new", (t) => {
  const r = rig(t, { git: false }), s = r.store;
  assert.deepEqual(s.hubFor(WIN_HUB), { hub: WIN_HUB, from: "same" });
  assert.deepEqual(s.hubFor(r.slug), { hub: WIN_HUB, from: "home" }, "this machine's name for the project lands in the hub the other PC made");
  assert.deepEqual(s.hubFor("-srv-app"), { hub: "-srv-app", from: "new" }, "not under a known home folder: its own hub");
  assert.deepEqual(s.hubFor(HOME_SLUG(r.root) + "-projects-other"), { hub: HOME_SLUG(r.root) + "-projects-other", from: "new" }, "no hub with the same rest");
  // a third machine has the same project too: two candidates, so no guess
  const j = JSON.parse(fs.readFileSync(path.join(r.mem, "hubs.json"), "utf8")); j.hosts["linux-box"] = "/home/you"; fs.writeFileSync(path.join(r.mem, "hubs.json"), JSON.stringify(j));
  assert.deepEqual(s.hubFor(r.slug), { hub: WIN_HUB, from: "home" }, "a known host without that hub changes nothing");
  fs.mkdirSync(path.join(r.mem, "-home-you-Documents-github-web-shop"));
  assert.deepEqual(s.hubFor(r.slug), { hub: r.slug, from: "new" }, "two hubs could be it: a new one, and the person picks");
  // the alias wins over all of them, but only while its hub exists
  j.aliases = { [r.slug]: "named-hub", "-srv-app": "gone-hub", "bad/slug": "named-hub", ok: 7 }; fs.writeFileSync(path.join(r.mem, "hubs.json"), JSON.stringify(j));
  assert.deepEqual(s.aliases(), { [r.slug]: "named-hub", "-srv-app": "gone-hub" }, "only well formed entries are listed");
  assert.deepEqual(s.hubFor(r.slug), { hub: "named-hub", from: "alias" });
  assert.deepEqual(s.hubFor("-srv-app"), { hub: "-srv-app", from: "new" }, "an alias to a hub that is not there is passed over");
  for (const bad of ["", "..", "a/b", "a\\b", "C:\\Users\\you", ".hidden", "x..y", "__proto__", "a".repeat(201)]) assert.throws(() => s.hubFor(bad), /bad project name/, JSON.stringify(bad));
});

test("adopt: notes are copied through the alias table into one hub, the account's folder is left byte for byte, a differing note sits side by side, one commit; a second run copies nothing", { skip: NO_GIT }, async (t) => {
  const r = rig(t), src = r.put("a", r.slug, SHOP), before = tree(r.acc[0].folder), n0 = r.commits();
  const [x] = await r.S.adopt([{ account: "a", slug: r.slug }], "you@example.com");
  assert.equal(x.ok, true); assert.match(x.op, /^[0-9a-f]{12}$/);
  assert.deepEqual([x.hub, x.hubTitle, x.copied, x.same, x.renamed, x.index, x.blocked], [WIN_HUB, "web-shop", 1, 1, 1, 2, []]);
  assert.deepEqual(tree(r.acc[0].folder), before, "the account's folder is exactly as it was: nothing moved, removed or linked");
  assert.equal(fs.lstatSync(src).isDirectory(), true);
  const hub = path.join(r.mem, WIN_HUB);
  assert.deepEqual(fs.readdirSync(hub).sort(), ["MEMORY.md", "fresh.md", "ship-flow-a.md", "ship-flow.md", "usage-guard.md"]);
  assert.match(fs.readFileSync(path.join(hub, "ship-flow.md"), "utf8"), /beta/, "the hub's own note is not replaced");
  assert.match(fs.readFileSync(path.join(hub, "ship-flow-a.md"), "utf8"), /gamma/, "the account's differing note is beside it");
  assert.deepEqual(fs.readFileSync(path.join(hub, "MEMORY.md"), "utf8").split("\n"), ["- [Ship flow](ship-flow.md) - how to ship", "- [Usage guard](usage-guard.md) - how the guard works",
    "- [Ship it my way](ship-flow-a.md) - another way to ship", "- [Fresh](fresh.md) - only this account knew", ""]);
  assert.equal(fs.existsSync(path.join(r.mem, r.slug)), false, "no second hub for the second name");
  assert.equal(r.commits(), n0 + 1, "one commit"); assert.equal(g(r.mem, "status", "--porcelain"), "");
  assert.match(g(r.mem, "log", "-1", "--pretty=%s"), /^memory: adopt 2 notes into C--Users-you-Documents-github-web-shop from a by you@example.com$/);
  assert.deepEqual(g(r.mem, "show", "--name-only", "--pretty=", "HEAD").split("\n").sort(), [WIN_HUB + "/MEMORY.md", WIN_HUB + "/fresh.md", WIN_HUB + "/ship-flow-a.md", "hubs.json"]);
  const hj = JSON.parse(fs.readFileSync(path.join(r.mem, "hubs.json"), "utf8"));
  assert.deepEqual(hj, { hosts: { "win-pc": "C:\\Users\\you" }, note: "kept", aliases: { [r.slug]: WIN_HUB } }, "the alias is remembered and the other keys are kept");
  assert.equal(r.audit.length, 1); assert.equal(r.audit[0].kind, "setup"); assert.match(r.audit[0].what, /^Adopted the memory of web-shop from account Work: 2 notes copied, 1 kept side by side$/);
  // again: every note is the same, or equals its own -a copy
  const [y] = await r.S.adopt([{ account: "a", slug: r.slug }], "you@example.com");
  assert.deepEqual([y.ok, y.op, y.copied, y.same, y.renamed, y.index], [true, "", 0, 3, 0, 0]);
  assert.equal(r.commits(), n0 + 1, "no second commit"); assert.equal(g(r.mem, "status", "--porcelain"), ""); assert.equal(r.S.view().history.length, 1);
  assert.deepEqual(tree(r.acc[0].folder), before);
  // the second account has the same project under the same name: same bytes are counted, its own differing note gets its own name
  r.put("b", r.slug, { "ship-flow.md": note("Ship flow", "a third way", "delta"), "fresh.md": SHOP["fresh.md"] });
  const [z] = await r.S.adopt([{ account: "b", slug: r.slug }], "you@example.com");
  assert.deepEqual([z.hub, z.copied, z.same, z.renamed, z.index], [WIN_HUB, 0, 1, 1, 1]);
  assert.match(fs.readFileSync(path.join(hub, "ship-flow-b.md"), "utf8"), /delta/); assert.equal(r.commits(), n0 + 2);
  const v = r.S.view(); assert.deepEqual(v.history.map((h) => [h.account, h.status, h.undoable]), [["b", "done", true], ["a", "done", true]], "newest first");
  assert.equal(JSON.stringify(v).includes(r.root), false, "no path in what the page gets");
});

test("adopt: a folder holding something that is not a note is left whole and nothing is copied; blocked says why", async (t) => {
  const r = rig(t, { git: false }), src = r.put("a", "-srv-app", { "a.md": "one\n", "notes.txt": "not a note", "MEMORY.md": "- [A](a.md)\n" }); fs.mkdirSync(path.join(src, "sub"));
  const before = tree(src), [x] = await r.S.adopt([{ account: "a", slug: "-srv-app" }], "you");
  assert.deepEqual([x.ok, x.op, x.copied, x.blocked], [true, "", 0, ["a file that is not a note", "a folder"]]);
  assert.deepEqual(tree(src), before); assert.equal(fs.existsSync(path.join(r.mem, "-srv-app")), false, "no hub was made"); assert.equal(r.S.view().history.length, 0); assert.equal(r.audit.length, 0);
  fs.rmSync(path.join(src, "sub"), { recursive: true }); fs.rmSync(path.join(src, "notes.txt"));
  const [y] = await r.S.adopt([{ account: "a", slug: "-srv-app" }], "you");
  assert.deepEqual([y.hub, y.copied, y.index], ["-srv-app", 1, 1]); assert.deepEqual(fs.readdirSync(path.join(r.mem, "-srv-app")).sort(), ["MEMORY.md", "a.md"]);
  assert.deepEqual(r.store.aliases(), {}, "a hub under the slug's own name needs no alias");
});

test("adopt: a copy that fails half way takes back what it put in the hub", async (t) => {
  const r = rig(t, { git: false }), src = r.put("a", "-srv-app", { "a.md": "one\n", "b.md": "two\n", "c.md": "three\n" });
  const real = fs.copyFileSync; let n = 0;
  fs.copyFileSync = (...a) => { if (String(a[1]).startsWith(r.mem) && ++n === 3) throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); return real(...a); };
  let x; try { [x] = await r.S.adopt([{ account: "a", slug: "-srv-app" }], "you"); } finally { fs.copyFileSync = real; }
  assert.deepEqual([x.ok, x.code, x.status], [false, "failed", 500]); assert.match(x.error, /nothing was changed/);
  assert.equal(fs.existsSync(path.join(r.mem, "-srv-app")), false, "the two notes that were copied are gone again, and so is the hub made for them");
  assert.deepEqual(fs.readdirSync(src).sort(), ["a.md", "b.md", "c.md"]); assert.equal(r.S.view().history.length, 0);
  assert.equal(r.logs.some((l) => l.includes("ENOSPC")), true, "the reason is in the log only");
});

test("alias: set, used by the next adopt, removed; hubs.json keeps its other keys; a hub named in the request overrules and is remembered", { skip: NO_GIT }, async (t) => {
  const r = rig(t), n0 = r.commits();
  const a1 = await r.S.setAlias("-srv-app", "named-hub", "you");
  assert.deepEqual(a1, { ok: true, aliases: { "-srv-app": "named-hub" } }); assert.equal(r.commits(), n0 + 1);
  assert.match(g(r.mem, "log", "-1", "--pretty=%s"), /^memory: alias -srv-app to named-hub by you$/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.mem, "hubs.json"), "utf8")), { hosts: { "win-pc": "C:\\Users\\you" }, note: "kept", aliases: { "-srv-app": "named-hub" } });
  assert.deepEqual((await r.S.setAlias("-srv-app", "named-hub", "you")).aliases, { "-srv-app": "named-hub" }); assert.equal(r.commits(), n0 + 1, "setting it again changes nothing");
  r.put("a", "-srv-app", { "a.md": "one\n" });
  const [x] = await r.S.adopt([{ account: "a", slug: "-srv-app" }], "you");
  assert.deepEqual([x.hub, x.copied], ["named-hub", 1]); assert.equal(fs.existsSync(path.join(r.mem, "named-hub", "a.md")), true); assert.equal(fs.existsSync(path.join(r.mem, "-srv-app")), false);
  assert.deepEqual((await r.S.setAlias("-srv-app", "", "you")).aliases, {}); assert.equal("aliases" in JSON.parse(fs.readFileSync(path.join(r.mem, "hubs.json"), "utf8")), true);
  assert.deepEqual(r.store.hubFor("-srv-app"), { hub: "-srv-app", from: "new" });
  // overrule: the rule would say the other PC's hub, the request says named-hub
  r.put("b", r.slug, { "b.md": "two\n" });
  const [y] = await r.S.adopt([{ account: "b", slug: r.slug, hub: "named-hub" }], "you");
  assert.equal(y.hub, "named-hub"); assert.deepEqual(r.store.aliases(), { [r.slug]: "named-hub" }); assert.deepEqual(r.store.hubFor(r.slug), { hub: "named-hub", from: "alias" });
  // refusals: a hub that is not there, names that are not names
  await assert.rejects(r.S.setAlias("-srv-app", "no-such-hub", "you"), (e) => e.status === 400 && e.code === "bad");
  for (const bad of ["", "../x", "a/b", "C:\\x", "__proto__"]) await assert.rejects(r.S.setAlias(bad, "named-hub", "you"), (e) => e.status === 400 && e.code === "bad", JSON.stringify(bad));
  await assert.rejects(r.S.setAlias("-srv-app", "../named-hub", "you"), (e) => e.code === "bad");
  const [z] = await r.S.adopt([{ account: "b", slug: r.slug, hub: "no-such-hub" }], "you"); assert.deepEqual([z.ok, z.code], [false, "bad"]);
  // a hubs.json that cannot be read is never written over
  fs.writeFileSync(path.join(r.mem, "hubs.json"), "{ not json");
  await assert.rejects(r.S.setAlias("-srv-app", "named-hub", "you"), (e) => e.status === 409 && e.code === "busy");
  r.put("a", r.slug, { "c.md": "three\n" });
  const [w] = await r.S.adopt([{ account: "a", slug: r.slug, hub: "named-hub" }], "you"); assert.deepEqual([w.ok, w.code], [false, "busy"]);
  assert.equal(fs.readFileSync(path.join(r.mem, "hubs.json"), "utf8"), "{ not json"); assert.equal(fs.existsSync(path.join(r.mem, "named-hub", "c.md")), false, "and nothing was copied");
});

test("undo: the added notes, index lines and alias are gone in one commit; a note edited since is kept and reported; undo twice is refused", { skip: NO_GIT }, async (t) => {
  const r = rig(t); r.put("a", r.slug, SHOP);
  const hub = path.join(r.mem, WIN_HUB), hubBefore = tree(hub), hubsBefore = fs.readFileSync(path.join(r.mem, "hubs.json"), "utf8"), n0 = r.commits();
  const [x] = await r.S.adopt([{ account: "a", slug: r.slug }], "you");
  const u = await r.S.undo(x.op, "you");
  assert.deepEqual(u, { ok: true, undone: { id: x.op, removed: 2, kept: [], lines: 2, alias: true } });
  assert.deepEqual(tree(hub), hubBefore, "the hub is exactly as it was"); assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.mem, "hubs.json"), "utf8")), { ...JSON.parse(hubsBefore), aliases: {} });
  assert.equal(r.commits(), n0 + 2, "one more commit"); assert.equal(g(r.mem, "status", "--porcelain"), "");
  assert.match(g(r.mem, "log", "-1", "--pretty=%s"), /^memory: undo merge of 2 notes into .* from a by you$/);
  await assert.rejects(r.S.undo(x.op, "you"), (e) => e.status === 409 && e.code === "undone");
  await assert.rejects(r.S.undo("nope", "you"), (e) => e.status === 404 && e.code === "missing");
  assert.deepEqual(r.S.view().history.map((h) => [h.status, h.undoable]), [["undone", false]]);
  // adopt again, then the person edits one adopted note and adds a line of their own
  const [y] = await r.S.adopt([{ account: "a", slug: r.slug }], "you");
  fs.appendFileSync(path.join(hub, "fresh.md"), "edited in the hub\n"); fs.appendFileSync(path.join(hub, "MEMORY.md"), "- my own line\n");
  const u2 = await r.S.undo(y.op, "you");
  assert.deepEqual(u2.undone, { id: y.op, removed: 1, kept: ["fresh.md"], lines: 1, alias: true });
  assert.match(fs.readFileSync(path.join(hub, "fresh.md"), "utf8"), /edited in the hub/, "the edited note is kept");
  assert.equal(fs.existsSync(path.join(hub, "ship-flow-a.md")), false);
  assert.deepEqual(fs.readFileSync(path.join(hub, "MEMORY.md"), "utf8").split("\n"), ["- [Ship flow](ship-flow.md) - how to ship", "- [Usage guard](usage-guard.md) - how the guard works", "- [Fresh](fresh.md) - only this account knew", "- my own line", ""]);
  assert.deepEqual(r.S.view().history[0].kept, ["fresh.md"]); assert.match(r.audit[r.audit.length - 1].what, /1 note was kept$/);
  // an adopt that made the hub and its index: both notes go, the index goes with its last line, the empty hub folder stays
  const [z] = await r.S.adopt([{ account: "a", slug: "-srv-app" }].map((e) => (r.put("a", "-srv-app", { "only.md": "x\n", "MEMORY.md": "- [Only](only.md)\n" }), e)), "you");
  const srcBefore = tree(r.memOf("a", "-srv-app"));
  // undo checks the account's own folder, so it needs the consent like an adopt does
  const consent = path.join(r.dataDir, "setup", "consent.json"), was = fs.readFileSync(consent);
  fs.rmSync(consent); await assert.rejects(r.S.undo(z.op, "you"), (e) => e.status === 403 && e.code === "consent");
  assert.equal(fs.existsSync(path.join(r.mem, "-srv-app", "only.md")), true); assert.equal(r.S.view().history[0].status, "done", "a refused undo can be tried again");
  fs.writeFileSync(consent, was);
  const u3 = await r.S.undo(z.op, "you"); assert.deepEqual([u3.undone.removed, u3.undone.kept, u3.undone.lines], [1, [], 1]);
  assert.deepEqual(fs.readdirSync(path.join(r.mem, "-srv-app")), []); assert.deepEqual(tree(r.memOf("a", "-srv-app")), srcBefore, "undo never writes in the account's folder");
});

// Undo never removes what may be the only copy: a note goes only while the account's own folder still holds it as a real file with the same bytes.
for (const git of HAS_GIT ? [true, false] : [false]) {
  test("undo after the folder was merged into the hub and linked to it keeps every note (" + (git ? "git" : "no git") + ")", async (t) => {
    const r = rig(t, { git }), files = { "only.md": "the only copy\n", "two.md": "second\n", "MEMORY.md": "- [Only](only.md)\n- [Two](two.md)\n" };
    const src = r.put("a", "-srv-app", files), hub = path.join(r.mem, "-srv-app");
    const [x] = await r.S.adopt([{ account: "a", slug: "-srv-app" }], "you"); assert.deepEqual([x.copied, x.hub], [2, "-srv-app"]);
    // "Merge into shared" of Share my setup: the move adopt drops the account's copies (the hub has the same bytes) and removes the folder; then the folder is a link to the hub
    const m = await r.store.adopt("-srv-app", src, "a"); assert.deepEqual([m.dropped, m.removed], [2, true]); assert.equal(fs.existsSync(src), false);
    if (canLink) fs.symlinkSync(hub, src, process.platform === "win32" ? "junction" : "dir");
    const before = tree(hub), u = await r.S.undo(x.op, "you");
    assert.deepEqual([u.undone.removed, u.undone.kept.sort(), u.undone.lines], [0, ["only.md", "two.md"], 0]);
    assert.deepEqual(tree(hub), before, "the hub still holds the notes and their index lines"); assert.equal(fs.readFileSync(path.join(hub, "only.md"), "utf8"), "the only copy\n");
    if (canLink) assert.deepEqual(fs.readdirSync(src).sort(), ["MEMORY.md", "only.md", "two.md"], "nothing was removed through the link");
    assert.deepEqual(r.S.view().history[0].kept.sort(), ["only.md", "two.md"]); assert.match(r.audit[r.audit.length - 1].what, /2 notes were kept$/);
  });
}

test("undo keeps a note the account's folder no longer holds, holds under other bytes, or holds as something that is not a file; and every note when the account is gone", async (t) => {
  const r = rig(t, { git: false }); r.put("a", "-srv-app", { "gone.md": "1\n", "changed.md": "2\n", "dir.md": "3\n", "still.md": "4\n" });
  const hub = path.join(r.mem, "-srv-app"), [x] = await r.S.adopt([{ account: "a", slug: "-srv-app" }], "you"); assert.equal(x.copied, 4);
  const src = r.memOf("a", "-srv-app"); fs.rmSync(path.join(src, "gone.md")); fs.writeFileSync(path.join(src, "changed.md"), "other\n"); fs.rmSync(path.join(src, "dir.md")); fs.mkdirSync(path.join(src, "dir.md"));
  const u = await r.S.undo(x.op, "you"); assert.deepEqual([u.undone.removed, u.undone.kept.sort()], [1, ["changed.md", "dir.md", "gone.md"]]);
  assert.deepEqual(fs.readdirSync(hub).sort(), ["changed.md", "dir.md", "gone.md"]);
  // a side-by-side note is looked up under the name it has in the account's folder
  r.put("b", "named-hub", { "one.md": "b's own\n" });
  const [y] = await r.S.adopt([{ account: "b", slug: "named-hub" }], "you"); assert.equal(y.renamed, 1);
  const [w] = await r.S.adopt([{ account: "a", slug: "-srv-two" }].map((e) => (r.put("a", "-srv-two", { "n.md": "n\n" }), e)), "you");
  assert.deepEqual((await r.S.undo(y.op, "you")).undone.removed, 1); assert.equal(fs.existsSync(path.join(r.mem, "named-hub", "one-b.md")), false);
  // the account is no longer in the table: nothing can be checked, so everything stays
  r.acc.splice(0, 1);
  const u2 = await r.S.undo(w.op, "you"); assert.deepEqual([u2.undone.removed, u2.undone.kept], [0, ["n.md"]]); assert.equal(fs.existsSync(path.join(r.mem, "-srv-two", "n.md")), true);
});

test("undo keeps a note another account's adopt counted as the same, until that adopt is undone too", async (t) => {
  const r = rig(t, { git: false }); r.put("a", "-srv-app", { "shared.md": "both know\n", "mine.md": "a only\n" }); r.put("b", "-srv-app", { "shared.md": "both know\n" });
  const hub = path.join(r.mem, "-srv-app");
  const [x] = await r.S.adopt([{ account: "a", slug: "-srv-app" }], "you"), [y] = await r.S.adopt([{ account: "b", slug: "-srv-app" }], "you");
  assert.deepEqual([y.copied, y.same], [0, 1]); assert.match(y.op, /^[0-9a-f]{12}$/, "written down, so a's Undo knows b counts on the note");
  const [y2] = await r.S.adopt([{ account: "b", slug: "-srv-app" }], "you"); assert.equal(y2.op, "", "once only"); assert.equal(r.S.view().history.length, 2);
  const u = await r.S.undo(x.op, "you"); assert.deepEqual([u.undone.removed, u.undone.kept], [1, ["shared.md"]]); assert.deepEqual(fs.readdirSync(hub), ["shared.md"]);
  assert.deepEqual((await r.S.undo(y.op, "you")).undone, { id: y.op, removed: 0, kept: [], lines: 0, alias: false });
});

test("a hub that is a link is never written through: adopt, alias and undo refuse it", { skip: canLink ? false : "this PC does not allow links" }, async (t) => {
  const r = rig(t, { git: false }), type = process.platform === "win32" ? "junction" : "dir"; r.put("a", "-srv-app", { "a.md": "one\n" });
  const other = path.join(r.acc[1].folder, "projects", "-srv-b", "memory"); fs.mkdirSync(other, { recursive: true });
  fs.symlinkSync(r.decoy, path.join(r.mem, "linkhub"), type); fs.symlinkSync(other, path.join(r.mem, "-srv-app"), type);
  const [x, y] = await r.S.adopt([{ account: "a", slug: "-srv-app", hub: "linkhub" }, { account: "a", slug: "-srv-app" }], "you");
  assert.deepEqual([x.ok, x.code, x.error], [false, "bad", "That hub is not in the memory store."]); assert.deepEqual([y.ok, y.code, y.error], [false, "bad", "That hub is not in the memory store."]);
  await assert.rejects(r.S.setAlias("-srv-app", "linkhub", "you"), (e) => e.status === 400 && e.code === "bad");
  assert.deepEqual(fs.readdirSync(other), [], "nothing went into the other account's folder"); assert.deepEqual(r.store.hubFor("linkhub"), { hub: "linkhub", from: "new" }, "a link is not a hub");
  // a hub that becomes a link after an adopt: undo refuses, and removes nothing through it
  const [z] = await r.S.adopt([{ account: "a", slug: "-srv-z" }].map((e) => (r.put("a", "-srv-z", { "z.md": "z\n" }), e)), "you"); assert.equal(z.copied, 1);
  const real = path.join(r.root, "moved"); fs.renameSync(path.join(r.mem, "-srv-z"), real); fs.symlinkSync(real, path.join(r.mem, "-srv-z"), type);
  await assert.rejects(r.S.undo(z.op, "you"), (e) => e.status === 400 && e.code === "bad"); assert.equal(fs.existsSync(path.join(real, "z.md")), true);
  fs.rmSync(path.join(r.mem, "linkhub"), { recursive: false, force: true });
});

test("names the store keeps for itself are not project or hub names", async (t) => {
  const r = rig(t, { git: false }); fs.rmSync(path.join(r.mem, "hubs.json"));
  for (const slug of ["hubs.json", "HUBS.JSON", "MEMORY.md", "memory.md", "__proto__"]) {
    r.put("a", slug, { "a.md": "one\n" });
    const [x] = await r.S.adopt([{ account: "a", slug }], "you"); assert.deepEqual([x.ok, x.code, x.status], [false, "bad", 400], slug);
    const [y] = await r.S.adopt([{ account: "a", slug: "-srv-app", hub: slug }].map((e) => (r.put("a", "-srv-app", { "a.md": "one\n" }), e)), "you"); assert.deepEqual([y.ok, y.code], [false, "bad"], "hub " + slug);
    await assert.rejects(r.S.setAlias(slug, "named-hub", "you"), (e) => e.status === 400 && e.code === "bad");
  }
  assert.equal(fs.existsSync(path.join(r.mem, "hubs.json")), false, "no folder named hubs.json was made");
  assert.deepEqual((await r.S.setAlias("-srv-app", "named-hub", "you")).aliases, { "-srv-app": "named-hub" }, "the alias table still works");
});

test("refusals: consent off, no store, an account that is not a Claude account in the table, names that are not names, a link, a folder that leads outside", async (t) => {
  const off = rig(t, { git: false, consent: false }); off.put("a", "-srv-app", { "a.md": "one\n" });
  await assert.rejects(off.S.adopt([{ account: "a", slug: "-srv-app" }], "you"), (e) => e.status === 403 && e.code === "consent");
  assert.equal(fs.existsSync(path.join(off.mem, "-srv-app")), false);
  fs.mkdirSync(path.join(off.dataDir, "setup"), { recursive: true }); fs.writeFileSync(path.join(off.dataDir, "setup", "consent.json"), JSON.stringify({ v: 1, granted: false }));
  await assert.rejects(off.S.adopt([{ account: "a", slug: "-srv-app" }], "you"), (e) => e.code === "consent", "granted: false is off");
  fs.writeFileSync(path.join(off.dataDir, "setup", "consent.json"), "{ broken"); await assert.rejects(off.S.adopt([{ account: "a", slug: "-srv-app" }], "you"), (e) => e.code === "consent", "a file that does not parse is off");

  const r = rig(t, { git: false }); r.put("a", "-srv-app", { "a.md": "one\n" });
  const one = async (e) => (await r.S.adopt([e], "you"))[0];
  for (const account of ["cx", "nope", "", "../a", undefined, 7, { id: "a" }]) assert.deepEqual([(await one({ account, slug: "-srv-app" })).code], ["bad"], "account " + JSON.stringify(account));
  for (const slug of ["", "..", "../../x", "a/b", "a\\b", "C:\\Users\\you", "..\\..\\x", ".git", "x..y", "a b", "a".repeat(201), undefined, 7, ["-srv-app"]]) assert.deepEqual([(await one({ account: "a", slug })).code], ["bad"], "slug " + JSON.stringify(slug));
  assert.deepEqual([(await one({ account: "a", slug: "-srv-other" })).code, (await one({ account: "a", slug: "-srv-other" })).status], ["missing", 404], "no such memory folder");
  for (const bad of [null, [], "x", new Array(201).fill({ account: "a", slug: "-srv-app" })]) await assert.rejects(r.S.adopt(bad, "you"), (e) => e.status === 400 && e.code === "bad");
  assert.equal(fs.existsSync(path.join(r.mem, "-srv-app")), false, "none of these copied anything");
  // no store: 404, and it is not made from here
  const none = createSetupMemory({ home: r.home, dataDir: r.dataDir, accounts: () => r.acc, memoryDir: path.join(r.root, "no-store"), git: false });
  await assert.rejects(none.adopt([{ account: "a", slug: "-srv-app" }], "you"), (e) => e.status === 404 && e.code === "missing");
  await assert.rejects(none.setAlias("-srv-app", "named-hub", "you"), (e) => e.status === 404 && e.code === "missing");
  assert.equal(fs.existsSync(path.join(r.root, "no-store")), false); assert.deepEqual(none.view(), { ok: true, available: false, aliases: {}, history: [] });
});

test("links: a memory folder that is a link is not adopted, and a project folder that leads out of the account is refused", { skip: canLink ? false : "this PC does not allow links" }, async (t) => {
  const r = rig(t, { git: false }), type = process.platform === "win32" ? "junction" : "dir";
  const outside = path.join(r.root, "elsewhere"); fs.mkdirSync(path.join(outside, "memory"), { recursive: true }); fs.writeFileSync(path.join(outside, "memory", "secret.md"), "not this account's\n");
  fs.mkdirSync(path.join(r.acc[0].folder, "projects", "-srv-linked")); fs.symlinkSync(path.join(r.mem, "named-hub"), r.memOf("a", "-srv-linked"), type);
  fs.symlinkSync(outside, path.join(r.acc[0].folder, "projects", "-srv-out"), type);
  const [x, y] = await r.S.adopt([{ account: "a", slug: "-srv-linked" }, { account: "a", slug: "-srv-out" }], "you");
  assert.deepEqual([x.ok, x.code], [false, "bad"]); assert.match(x.error, /a link already/);
  assert.deepEqual([y.ok, y.code], [false, "bad"]); assert.match(y.error, /not inside the account's folder/);
  assert.equal(fs.existsSync(path.join(r.mem, "-srv-out")), false); assert.deepEqual(fs.readdirSync(path.join(r.mem, "named-hub")), ["one.md"]);
});

test("adopt-all: one op and one commit per entry, and an entry that fails stops no other", { skip: NO_GIT }, async (t) => {
  const r = rig(t), n0 = r.commits(); r.put("a", r.slug, { "a.md": "one\n" }); r.put("b", "-srv-app", { "b.md": "two\n" });
  const out = await r.S.adopt([{ account: "a", slug: r.slug }, { account: "cx", slug: r.slug }, { account: "b", slug: "-srv-app" }], "you");
  assert.deepEqual(out.map((x) => [x.ok, x.hub || x.code]), [[true, WIN_HUB], [false, "bad"], [true, "-srv-app"]]);
  assert.equal(r.commits(), n0 + 2); assert.equal(r.S.view().history.length, 2);
  const j = JSON.parse(fs.readFileSync(path.join(r.dataDir, "setup", "memory.json"), "utf8")); assert.equal(j.v, 1); assert.equal(j.ops.length, 2);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(r.dataDir, "setup", "memory.json")).mode & 0o077, 0, "the history file is the owner's only");
});

test("routes: GET and POST, the write gate, a Read only device gets counts only, errors are a sentence and a code, never a path", { skip: NO_GIT }, async (t) => {
  const r = rig(t); r.put("a", r.slug, SHOP);
  let scope = "";
  const sendJson = (res, code, b) => { res.code = code; res.body = b; return res; };
  const needPost = (req, res) => { if (req.method !== "POST") { sendJson(res, 405, { ok: false }); return false; } if (req.headers["x-byx"] !== "1") { sendJson(res, 403, { ok: false, error: "forbidden" }); return false; } return true; };
  const readJson = (req) => new Promise((resolve, reject) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch { reject(Object.assign(new Error("bad json"), { code: "bad_json" })); } }); });
  const api = r.S.routes(createRoutes({ send: sendJson, needPost }), { readJson, sendJson, loginOf: () => "you@example.com", deviceScope: () => scope });
  const call = (method, body, headers = { "x-byx": "1" }) => new Promise((resolve) => { const req = new EventEmitter(); req.method = method; req.headers = headers; req.destroy = () => {}; const res = {}; Promise.resolve(api.handle(req, res, new URL("/api/v2/setup/memory", "http://x"))).then(() => resolve(res)); process.nextTick(() => { if (body !== undefined) req.emit("data", typeof body === "string" ? body : JSON.stringify(body)); req.emit("end"); }); });
  assert.deepEqual((await call("GET")).body, { ok: true, available: true, aliases: {}, history: [] });
  assert.equal((await call("POST", { op: "adopt", account: "a", slug: r.slug }, {})).code, 403, "a POST without the write guard is refused");
  assert.equal((await call("PUT")).code, 405);
  assert.equal(fs.existsSync(path.join(r.mem, WIN_HUB, "fresh.md")), false);
  const a = await call("POST", { op: "adopt", account: "a", slug: r.slug }); assert.equal(a.code, 200);
  assert.deepEqual([a.body.ok, a.body.hub, a.body.copied, a.body.same, a.body.renamed, a.body.index], [true, WIN_HUB, 1, 1, 1, 2]);
  const v = (await call("GET")).body; assert.deepEqual(v.aliases, { [r.slug]: WIN_HUB }); assert.equal(v.history[0].id, a.body.op); assert.equal(v.history[0].who, "you@example.com");
  scope = "read";
  assert.deepEqual((await call("GET")).body, { ok: true, device: true, access: "read", available: true, counts: { aliases: 1, history: 1 } });
  const ro = await call("POST", { op: "undo", id: a.body.op }); assert.deepEqual([ro.code, ro.body.code], [403, "read-only"]);
  scope = "";
  for (const [body, code, c] of [[{ op: "nope" }, 400, "bad"], [{ op: "adopt", account: "a", slug: "../x" }, 400, "bad"], [{ op: "adopt", account: "a", slug: "-srv-none" }, 404, "missing"], [{ op: "undo", id: "nope" }, 404, "missing"], [{ op: "alias", slug: "-srv-app", hub: "no-hub" }, 400, "bad"], ["{ not json", 400, "bad"], [{ op: "adopt-all", entries: "x" }, 400, "bad"]]) {
    const x = await call("POST", body); assert.deepEqual([x.code, x.body.ok, x.body.code], [code, false, c], JSON.stringify(body)); assert.equal(typeof x.body.error, "string"); assert.equal(JSON.stringify(x.body).includes(r.root), false);
  }
  const all = await call("POST", { op: "adopt-all", entries: [{ account: "a", slug: r.slug }, { account: "b", slug: r.slug }] }); assert.equal(all.code, 200);
  assert.deepEqual(all.body.results.map((x) => [x.ok, x.code || "", "status" in x]), [[true, "", false], [false, "missing", false]]);
  const al = await call("POST", { op: "alias", slug: "-srv-app", hub: "named-hub" }); assert.deepEqual(al.body, { ok: true, aliases: { [r.slug]: WIN_HUB, "-srv-app": "named-hub" } });
  const u = await call("POST", { op: "undo", id: a.body.op }); assert.equal(u.code, 200); assert.deepEqual([u.body.undone.removed, u.body.undone.alias], [2, true]);
  fs.rmSync(path.join(r.dataDir, "setup", "consent.json"));
  const c = await call("POST", { op: "adopt", account: "a", slug: r.slug }); assert.deepEqual([c.code, c.body.code], [403, "consent"]);
  assert.equal(r.audit.every((e) => e.kind === "setup" && typeof e.what === "string" && !e.what.includes(r.root)), true);
});

test("without git the notes are still copied and Undo still takes them back", async (t) => {
  const r = rig(t, { git: false }); r.put("a", r.slug, SHOP);
  const hubBefore = tree(path.join(r.mem, WIN_HUB)), [x] = await r.S.adopt([{ account: "a", slug: r.slug }], "you");
  assert.deepEqual([x.copied, x.renamed], [1, 1]); assert.equal(fs.existsSync(path.join(r.mem, ".git")), false);
  await r.S.undo(x.op, "you"); assert.deepEqual(tree(path.join(r.mem, WIN_HUB)), hubBefore);
});
