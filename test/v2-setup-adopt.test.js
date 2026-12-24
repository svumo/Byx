// The setup store and Adopt (v2/setup-adopt.js): adopt, adopt all, side by side, pick, undo, recovery, save with 409, use an existing folder.
// Everything happens in one temp folder per rig, with made-up accounts; a decoy HOME must stay empty.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const { createSetupAdopt, chosenStore, contentHash, parseItem } = require("../v2/setup-adopt");
const { createSharedSetup } = require("../v2/shared-setup");
const { createRoutes } = require("../server/http-kit");

const tmp = (p = "sad-") => fs.mkdtempSync(path.join(os.tmpdir(), p));
const DECOY = tmp("sad-decoy-");
const hasGit = (() => { try { cp.execFileSync("git", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const canLink = (() => { const d = tmp(); try { fs.mkdirSync(path.join(d, "a")); fs.symlinkSync(path.join(d, "a"), path.join(d, "l"), process.platform === "win32" ? "junction" : "dir"); fs.writeFileSync(path.join(d, "x"), "1"); try { fs.symlinkSync(path.join(d, "x"), path.join(d, "f"), "file"); } catch { fs.linkSync(path.join(d, "x"), path.join(d, "f")); } return true; } catch { return false; } finally { fs.rmSync(d, { recursive: true, force: true }); } })();
const SKIP = !canLink ? "this PC does not allow links" : !hasGit ? "git is not installed here" : false;
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^BYX_/i.test(k) && !/^GIT_/i.test(k)));
const NOCFG = path.join(tmp("sad-cfg-"), "empty.cfg"); fs.writeFileSync(NOCFG, "");      // the tests' own git calls read no global config either (Git for Windows cannot open the null device)
const put = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const hash = (p) => contentHash(p).hash;
const isLink = (p) => { const st = fs.lstatSync(p); return st.isSymbolicLink() || (st.isFile() && st.nlink > 1); };
const isReal = (p) => { const st = fs.lstatSync(p); return !st.isSymbolicLink() && !(st.isFile() && st.nlink > 1); };
// every path under a folder with its kind, size and mode: "byte for byte as before" also means no extra file, no lost empty folder
const shape = (d) => { const out = []; const walk = (p, rel) => { const st = fs.lstatSync(p); out.push(rel + "|" + (st.isSymbolicLink() ? "l:" + fs.readlinkSync(p) : st.isDirectory() ? "d" : "f:" + st.size + ":" + fs.readFileSync(p).toString("hex")) + "|" + (st.mode & 0o777)); if (st.isDirectory() && !st.isSymbolicLink()) for (const n of fs.readdirSync(p).sort()) walk(path.join(p, n), rel + "/" + n); }; walk(d, ""); return out.join("\n"); };

function rig(extra = {}) {
  const root = tmp(), store = path.join(root, "store"), dataDir = path.join(root, "data");
  const acc = (id, kind, sub) => ({ id, label: id, kind, folder: path.join(root, sub) });
  const accounts = [acc("work", "claude", "ca"), acc("home", "claude", "cb"), acc("cx", "codex", "cdx"), { id: "p", label: "p", kind: "api", folder: "" }];
  for (const a of accounts) if (a.folder) fs.mkdirSync(a.folder, { recursive: true });
  const [A, B, CX] = accounts.map((a) => a.folder);
  put(path.join(A, "skills", "release-notes", "SKILL.md"), "---\nname: release-notes\n---\nWrite the notes.\n");
  put(path.join(A, "skills", "release-notes", "lib", "fmt.txt"), "format\n");
  fs.mkdirSync(path.join(A, "skills", "release-notes", "empty"));
  put(path.join(A, "CLAUDE.md"), "be brief\n");
  put(path.join(A, "commands", "git", "tidy.md"), "tidy the branch\n");
  put(path.join(A, "agents", "reviewer.md"), "review it\n");
  put(path.join(CX, "AGENTS.md"), "be brief\n");
  put(path.join(CX, "skills", "release-notes", "SKILL.md"), "---\nname: release-notes\n---\nWrite the notes.\n");
  put(path.join(CX, "skills", "release-notes", "lib", "fmt.txt"), "format\n");
  const state = { consent: true }, audits = [], logs = [], faults = {};
  let t = 1766534400000;
  const opts = { home: root, dataDir, accounts: () => accounts, defaultStore: () => store, env: { ...ENV, HOME: DECOY, USERPROFILE: DECOY }, consent: () => state.consent, log: (m) => logs.push(m), audit: (e) => audits.push(e), now: () => ++t, faults, ...extra };
  const make = () => createSetupAdopt(opts);
  const git = (...args) => cp.execFileSync("git", ["-C", store, ...args], { encoding: "utf8", env: { ...ENV, GIT_CONFIG_GLOBAL: NOCFG } }).trim();
  return { root, store, dataDir, accounts, A, B, CX, state, audits, logs, faults, s: make(), again: make, git, commits: () => Number(git("rev-list", "--count", "HEAD")), journal: () => JSON.parse(fs.readFileSync(path.join(dataDir, "setup", "adopt.json"), "utf8")), rm: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const SK = "skill:release-notes";
const rejects = async (p, status, code) => { let e = null; try { await p; } catch (x) { e = x; } assert.ok(e, "it should have been refused"); assert.equal(e.status, status, e.message); if (code) assert.equal(e.code, code); return e; };

test("the factory needs home and dataDir, so it can never fall back to the real home", () => {
  assert.throws(() => createSetupAdopt({ dataDir: "x" }), /home and dataDir/);
  assert.throws(() => createSetupAdopt({ home: "x" }), /home and dataDir/);
});

test("item ids: only a kind and safe names, never a path", () => {
  for (const bad of ["", "skill:", "skill:..", "skill:../x", "skill:a/b", "skill:a\\b", "skill:.git", "skill:C:x", "command:../x.md", "command:a/../b.md", "command:a/b/c/d.md", "command:/etc/x.md", "command:x", "agent:x.txt", "agent:sub/x.md", "instructions:CLAUDE.md", "instructions:../instructions", "mcp:x", "memory:x", "nope:x", "skill:a b", "skill:" + "x".repeat(121)]) assert.throws(() => parseItem(bad), (e) => e.status === 400 && e.code === "bad", bad);
  assert.equal(parseItem("skill:release-notes").rel, "skills/release-notes");
  assert.equal(parseItem("command:git/tidy.md").rel, "commands/git/tidy.md");
  assert.equal(parseItem("agent:reviewer.md").rel, "agents/reviewer.md");
  assert.equal(parseItem("instructions:instructions").rel, "instructions.md");
});

test("adopt a skill folder, the instructions, a nested command and an agent: copied, backed up, linked, one commit each", { skip: SKIP }, async () => {
  const r = rig(); try {
    const cases = [[SK, path.join(r.A, "skills", "release-notes"), "skills/release-notes"], ["instructions:instructions", path.join(r.A, "CLAUDE.md"), "instructions.md"], ["command:git/tidy.md", path.join(r.A, "commands", "git", "tidy.md"), "commands/git/tidy.md"], ["agent:reviewer.md", path.join(r.A, "agents", "reviewer.md"), "agents/reviewer.md"]];
    let n = 0;
    for (const [item, dest, rel] of cases) {
      const h0 = hash(dest), before = shape(dest);
      const out = await r.s.adopt([{ item, account: "work" }], "you");
      assert.deepEqual(out.problems, [], item);
      assert.deepEqual(out.result, [{ item, account: "work", outcome: "adopted" }]);
      const inStore = path.join(r.store, ...rel.split("/"));
      assert.equal(hash(inStore), h0, "the store's copy equals the original");
      assert.ok(isLink(dest), "the original path is a link now");
      assert.equal(fs.realpathSync(dest), fs.realpathSync(inStore));
      const op = r.journal().ops.find((o) => o.op === out.op);
      assert.equal(op.status, "done"); assert.equal(op.steps[0].stage, "done");
      assert.equal(shape(op.steps[0].backup), before, "the backup holds the original as it was");
      assert.equal(r.commits(), ++n, "exactly one commit");
      assert.equal(out.history[0].op, out.op); assert.equal(out.history[0].undoable, true); assert.deepEqual(out.history[0].items, [item]);
    }
    assert.match(r.git("log", "-1", "--format=%an <%ae> %s"), /^byx-setup <byx-setup@localhost> setup: adopt agent reviewer\.md from work$/);
    assert.equal(r.git("status", "--porcelain"), "");
    assert.ok(r.audits.every((e) => e.kind === "setup" && e.who === "you") && r.audits.length === 4);
    const v = await r.s.view();
    assert.equal(v.store.git, true); assert.equal(v.store.exists, true); assert.ok(v.store.head); assert.equal(v.recovery, null);
    assert.deepEqual(v.items.map((i) => i.id).sort(), ["agent:reviewer.md", "command:git/tidy.md", "instructions:instructions", SK]);
    assert.deepEqual(v.items.find((i) => i.id === SK).links, ["work"]);
    if (process.platform !== "win32") assert.equal(fs.statSync(path.join(r.dataDir, "setup", "adopt.json")).mode & 0o077, 0, "the journal is the owner's only");
  } finally { r.rm(); }
});

test("a Codex account: its skill has the same bytes, so it is linked to the one copy; AGENTS.md links to instructions.md", { skip: SKIP }, async () => {
  const r = rig(); try {
    await r.s.adopt([{ item: SK, account: "work" }]);
    const out = await r.s.adopt([{ item: SK, account: "cx" }]);
    assert.deepEqual(out.result, [{ item: SK, account: "cx", outcome: "linked" }]);
    assert.deepEqual(fs.readdirSync(path.join(r.store, "skills")), ["release-notes"], "no second copy");
    assert.equal(r.commits(), 1, "nothing new to commit");
    assert.equal(fs.realpathSync(path.join(r.CX, "skills", "release-notes")), fs.realpathSync(path.join(r.store, "skills", "release-notes")));
    await r.s.adopt([{ item: "instructions:instructions", account: "cx" }]);
    assert.equal(fs.readFileSync(path.join(r.CX, "AGENTS.md"), "utf8"), "be brief\n"); assert.ok(isLink(path.join(r.CX, "AGENTS.md")));
    assert.deepEqual((await r.s.adopt([{ item: SK, account: "cx" }])).result, [{ item: SK, account: "cx", outcome: "already" }]);
    assert.match((await r.s.adopt([{ item: "agent:reviewer.md", account: "cx" }])).problems[0].error, /no agent/);
  } finally { r.rm(); }
});

test("different bytes in a second account: kept side by side, each account still reads its own; adopt all skips it; pick repoints, undo of pick puts it back", { skip: SKIP }, async () => {
  const r = rig(); try {
    put(path.join(r.B, "skills", "release-notes", "SKILL.md"), "---\nname: release-notes\n---\nA different text.\n");
    put(path.join(r.B, "agents", "reviewer.md"), "review it\n");
    await r.s.adopt([{ item: SK, account: "work" }]);
    const all = await r.s.adopt([{ item: SK, account: "home" }, { item: "agent:reviewer.md", account: "work" }, { item: "agent:reviewer.md", account: "home" }, { item: "agent:reviewer.md", account: "home" }], "you", { all: true });
    assert.deepEqual(all.result.map((x) => x.account + " " + x.outcome).sort(), ["home linked", "home skipped", "work adopted"]);
    assert.ok(isReal(path.join(r.B, "skills", "release-notes")), "the differing copy waits for the person");
    assert.equal(r.commits(), 2, "adopt all is one commit");
    assert.equal(r.journal().ops.length, 2, "and one op with one Undo");
    const one = await r.s.adopt([{ item: SK, account: "home" }]);
    assert.deepEqual(one.result, [{ item: SK, account: "home", outcome: "side-by-side" }]);
    assert.deepEqual(fs.readdirSync(path.join(r.store, "skills")).sort(), ["release-notes", "release-notes-home"]);
    assert.match(fs.readFileSync(path.join(r.A, "skills", "release-notes", "SKILL.md"), "utf8"), /Write the notes/);
    assert.match(fs.readFileSync(path.join(r.B, "skills", "release-notes", "SKILL.md"), "utf8"), /A different text/);
    let item = (await r.s.view()).items.find((i) => i.id === SK);
    assert.deepEqual(item.variants, ["release-notes-home"]); assert.deepEqual(item.links.sort(), ["home", "work"]);
    assert.equal((await r.s.view()).items.some((i) => i.id === "skill:release-notes-home"), false, "a side-by-side copy is listed under its item");
    await rejects(r.s.pick(SK, "nope"), 404, "missing");
    const p = await r.s.pick(SK, "release-notes-home", "you");
    assert.deepEqual(p.result, [{ item: SK, account: "work", outcome: "linked" }]);
    for (const f of [r.A, r.B]) assert.match(fs.readFileSync(path.join(f, "skills", "release-notes", "SKILL.md"), "utf8"), /A different text/);
    assert.ok(fs.existsSync(path.join(r.store, "skills", "release-notes", "SKILL.md")), "the other copy is kept, not used");
  } finally { r.rm(); }
});

test("pick and its undo", { skip: SKIP }, async () => {
  const r = rig(); try {
    put(path.join(r.B, "CLAUDE.md"), "be long\n");
    const a = await r.s.adopt([{ item: "instructions:instructions", account: "work" }]);
    const b = await r.s.adopt([{ item: "instructions:instructions", account: "home" }]);
    assert.equal(b.result[0].outcome, "side-by-side");
    assert.ok(fs.existsSync(path.join(r.store, "instructions-home.md")));
    const p = await r.s.pick("instructions:instructions", "instructions", "you");
    assert.deepEqual(p.result.map((x) => x.account), ["home"]);
    assert.equal(fs.readFileSync(path.join(r.B, "CLAUDE.md"), "utf8"), "be brief\n");
    assert.equal(fs.readFileSync(path.join(r.store, "instructions-home.md"), "utf8"), "be long\n", "nothing is deleted");
    const e = await rejects(r.s.undo(b.op), 409, "later-change");
    assert.match(e.message, /Undo the later change first: Use instructions for instructions instructions/);
    assert.equal((await r.s.view()).history.find((h) => h.op === b.op).undoable, false);
    const u = await r.s.undo(p.op, "you");
    assert.deepEqual(u.problems, []);
    assert.equal(fs.readFileSync(path.join(r.B, "CLAUDE.md"), "utf8"), "be long\n");
    assert.equal(u.history.find((h) => h.op === p.op).status, "undone");
    await r.s.undo(b.op); await r.s.undo(a.op);
    assert.ok(isReal(path.join(r.B, "CLAUDE.md"))); assert.equal(fs.readFileSync(path.join(r.B, "CLAUDE.md"), "utf8"), "be long\n");
    assert.deepEqual(fs.readdirSync(r.store).filter((n) => n !== ".git"), [], "both copies are gone from the store again");
  } finally { r.rm(); }
});

test("undo adopt: the account folder is byte for byte what it was; the store copy goes when unused and stays when another account links it", { skip: SKIP }, async () => {
  const r = rig(); try {
    const before = shape(r.A), beforeCx = shape(r.CX);
    const a = await r.s.adopt([{ item: SK, account: "work" }, { item: "instructions:instructions", account: "work" }, { item: "command:git/tidy.md", account: "work" }, { item: "agent:reviewer.md", account: "work" }], "you", { all: true });
    assert.equal(a.result.length, 4); assert.notEqual(shape(r.A), before);
    const c = await r.s.adopt([{ item: SK, account: "cx" }]);
    const u = await r.s.undo(a.op, "you");
    assert.deepEqual(u.problems, []); assert.equal(u.undone, a.op);
    assert.equal(shape(r.A), before, "byte for byte, empty folder and modes included");
    assert.ok(fs.existsSync(path.join(r.store, "skills", "release-notes", "SKILL.md")), "kept: the Codex account links it");
    for (const gone of ["instructions.md", "commands/git/tidy.md", "agents/reviewer.md"]) assert.equal(fs.existsSync(path.join(r.store, gone)), false, gone);
    assert.equal(r.commits(), 2, "one more commit"); assert.match(r.git("log", "-1", "--format=%s"), /^setup: undo adopt of 3 items$/);
    assert.equal(fs.existsSync(path.join(r.dataDir, "setup", "backups", a.op)), false, "the emptied backup folders are gone");
    await rejects(r.s.undo(a.op), 400, "bad");
    await rejects(r.s.undo("nope"), 404, "missing");
    await r.s.undo(c.op);
    assert.equal(shape(r.CX), beforeCx);
    assert.ok(fs.existsSync(path.join(r.store, "skills", "release-notes")), "work's op made that copy and is undone already, so cx's undo leaves it: nothing it made");
  } finally { r.rm(); }
});

test("undo keeps a link the person changed, and says so; a store copy edited since stays in the store", { skip: SKIP }, async () => {
  const r = rig(); try {
    const a = await r.s.adopt([{ item: SK, account: "work" }, { item: "agent:reviewer.md", account: "work" }], "you", { all: true });
    const dest = path.join(r.A, "skills", "release-notes"), other = path.join(r.root, "elsewhere"); fs.mkdirSync(other);
    try { fs.unlinkSync(dest); } catch { fs.rmdirSync(dest); }
    fs.symlinkSync(other, dest, process.platform === "win32" ? "junction" : "dir");
    fs.writeFileSync(path.join(r.store, "agents", "reviewer.md"), "review it twice\n");      // through the link, as a chat would
    const u = await r.s.undo(a.op);
    assert.equal(u.problems.length, 2); assert.match(u.problems[0].error, /points somewhere else now/); assert.equal(u.problems[0].item, SK);
    assert.equal(u.problems[1].item, "agent:reviewer.md"); assert.match(u.problems[1].error, /changed copy was kept in the store/);
    assert.equal(fs.realpathSync(dest), fs.realpathSync(other), "the person's link is untouched");
    assert.equal(fs.readFileSync(path.join(r.A, "agents", "reviewer.md"), "utf8"), "review it\n", "the agent is back as it was backed up");
    assert.ok(isReal(path.join(r.A, "agents", "reviewer.md")));
    assert.equal(fs.readFileSync(path.join(r.store, "agents", "reviewer.md"), "utf8"), "review it twice\n", "the edited copy is kept in the store");
    assert.match(r.git("log", "--format=%s"), /setup: changed outside Byx/);
    const h = u.history.find((x) => x.op === a.op); assert.equal(h.status, "done"); assert.match(h.why, /points somewhere else/);
    assert.ok(fs.existsSync(r.journal().ops[0].steps[0].backup), "the backup of the kept step is still there");
  } finally { r.rm(); }
});

for (const f of ["afterCopy", "commitFails", "afterCommit", "afterBackup", "afterLink", "linkFails"]) test("a failure half way (" + f + "): the account ends untouched and nothing blocks the next change", { skip: SKIP }, async () => {
  const r = rig(); try {
    const before = shape(r.A);
    r.faults[f] = true;
    const out = await r.s.adopt([{ item: SK, account: "work" }, { item: "agent:reviewer.md", account: "work" }], "you", { all: true });
    assert.equal(out.result.length, 0); assert.equal(out.problems.length, 2);
    assert.equal(shape(r.A), before);
    if (f === "commitFails") assert.match(out.problems[0].error, /the store could not record this, so nothing was changed/);
    if (f === "linkFails") assert.match(out.problems[0].error, /Windows did not allow a link here/);
    for (const p of out.problems) assert.doesNotMatch(p.error, new RegExp(r.root.replace(/[\\.]/g, ".")), "no path in a sentence for the page");
    assert.equal(out.history[0].status, "rolled-back"); assert.equal(out.history[0].undoable, false);
    assert.equal(fs.existsSync(path.join(r.dataDir, "setup", "backups", out.op)), false, "no backup is left behind");
    if (f === "afterCopy" || f === "commitFails") assert.equal(fs.existsSync(path.join(r.store, "skills", "release-notes")), false, "the uncommitted copy is gone");
    delete r.faults[f];
    const ok = await r.s.adopt([{ item: SK, account: "work" }]);
    assert.deepEqual(ok.problems, []); assert.ok(isLink(path.join(r.A, "skills", "release-notes")));
  } finally { r.rm(); }
});

for (const f of ["afterCopy", "afterCommit", "afterBackup", "afterLink"]) test("a kill at " + f + ": recovery goes by what is on disk, and until then every change answers 409 busy", { skip: SKIP }, async () => {
  const r = rig(); try {
    const before = shape(r.A);
    r.faults[f] = "crash";
    await assert.rejects(r.s.adopt([{ item: SK, account: "work" }, { item: "agent:reviewer.md", account: "work" }], "you", { all: true }), /crash at/);
    delete r.faults[f];
    assert.equal(r.journal().ops[0].status, "started");
    const s2 = r.again();      // Byx starts again
    assert.equal((await s2.view()).recovery.what, "Adopt 2 items");
    r.faults.recoverFails = true;
    await rejects(s2.adopt([{ item: "instructions:instructions", account: "work" }]), 409, "busy");
    await rejects(s2.save("agent:reviewer.md", "", "x", "y"), 409, "busy");
    await rejects(s2.recover(), 409, "busy");
    delete r.faults.recoverFails;
    const ids = await s2.recover();
    assert.equal(ids.length, 1);
    const op = r.journal().ops[0];
    if (f === "afterLink") {      // the skill was linked and holds: finished; the agent was never touched
      assert.equal(op.status, "done"); assert.ok(isLink(path.join(r.A, "skills", "release-notes"))); assert.ok(isReal(path.join(r.A, "agents", "reviewer.md")));
      await s2.undo(op.op);
    } else assert.equal(op.status, "rolled-back");
    assert.equal(shape(r.A), before, "the account is as it was");
    if (f === "afterCopy") assert.equal(fs.existsSync(path.join(r.store, "skills", "release-notes")), false, "the uncommitted copy went");
    assert.equal((await s2.view()).recovery, null);
    assert.deepEqual((await s2.adopt([{ item: SK, account: "work" }])).problems, [], "the next change works");
  } finally { r.rm(); }
});

test("recovery when a kill came between the copy and the remove of a cross-drive backup: the whole original keeps its place", { skip: SKIP }, async () => {
  const r = rig(); try {
    const before = shape(r.A);
    r.faults.afterBackup = "crash";
    await assert.rejects(r.s.adopt([{ item: SK, account: "work" }]), /crash/);
    delete r.faults.afterBackup;
    const st = r.journal().ops[0].steps[0];
    const cpTree = (a, b) => { fs.mkdirSync(b); for (const e of fs.readdirSync(a, { withFileTypes: true })) { if (e.isDirectory()) cpTree(path.join(a, e.name), path.join(b, e.name)); else fs.copyFileSync(path.join(a, e.name), path.join(b, e.name)); } };
    cpTree(st.backup, st.dest);      // as if the original had not been removed yet
    await r.again().recover();
    assert.equal(shape(r.A), before); assert.equal(fs.existsSync(st.backup), false, "the spare copy went, because it was the same");
  } finally { r.rm(); }
});

test("recovery never removes something the person put at the place since: it stays, and the backup is kept", { skip: SKIP }, async () => {
  const r = rig(); try {
    r.faults.afterBackup = "crash";
    await assert.rejects(r.s.adopt([{ item: SK, account: "work" }, { item: "agent:reviewer.md", account: "work" }], "", { all: true }), /crash/);
    delete r.faults.afterBackup;
    const [st] = r.journal().ops[0].steps, other = path.join(r.root, "elsewhere"); fs.mkdirSync(other);
    put(path.join(st.dest, "SKILL.md"), "a new skill the person wrote\n");
    const s2 = r.again(); await s2.recover();
    assert.equal(fs.readFileSync(path.join(st.dest, "SKILL.md"), "utf8"), "a new skill the person wrote\n");
    assert.ok(fs.existsSync(path.join(st.backup, "lib", "fmt.txt")), "the backup is kept");
    const op = r.journal().ops[0]; assert.equal(op.status, "rolled-back"); assert.match(op.steps[0].error, /something else is at its place now/);
    assert.equal(fs.readFileSync(path.join(r.A, "agents", "reviewer.md"), "utf8"), "review it\n");
  } finally { r.rm(); }
});

test("a cross-drive backup whose remove of the original fails half way: the checked backup goes back, nothing is lost", { skip: SKIP }, async () => {
  const r = rig(); try {
    const before = shape(r.A), dest = path.join(r.A, "skills", "release-notes"), rmS = fs.rmSync; let once = true;
    r.faults.exdev = true;
    fs.rmSync = (p, o) => { if (p === dest && once) { once = false; rmS(path.join(dest, "lib"), o); throw Object.assign(new Error("EBUSY"), { code: "EBUSY" }); } return rmS(p, o); };
    let out; try { out = await r.s.adopt([{ item: SK, account: "work" }]); } finally { fs.rmSync = rmS; }
    assert.match(out.problems[0].error, /could not be backed up, so it was left as it is/);
    assert.equal(shape(r.A).replace(/\|\d+$/gm, ""), before.replace(/\|\d+$/gm, ""));
    assert.equal(out.history[0].status, "rolled-back");
  } finally { r.rm(); }
});

test("a backup that has to cross drives (EXDEV): copy, check, remove, and the same on the way back", { skip: SKIP }, async () => {
  const r = rig(); try {
    const before = shape(r.A);
    r.faults.exdev = true;
    const a = await r.s.adopt([{ item: SK, account: "work" }, { item: "instructions:instructions", account: "work" }], "", { all: true });
    assert.deepEqual(a.problems, []);
    assert.ok(isLink(path.join(r.A, "skills", "release-notes"))); assert.ok(isLink(path.join(r.A, "CLAUDE.md")));
    assert.equal(hash(r.journal().ops[0].steps[0].backup), hash(path.join(r.store, "skills", "release-notes")));
    await r.s.undo(a.op);
    assert.equal(shape(r.A).replace(/\|\d+$/gm, ""), before.replace(/\|\d+$/gm, ""));
  } finally { r.rm(); }
});

test("an original that changes while Byx is looking is left as it is, and the copy made for it goes again", { skip: SKIP }, async () => {
  const r = rig(); try {
    const dest = path.join(r.A, "agents", "reviewer.md"), cps = fs.copyFileSync;
    fs.copyFileSync = (a, b, m) => { cps(a, b, m); if (a === dest) fs.writeFileSync(dest, "changed meanwhile\n"); };      // it changes right after the store took its copy
    try {
      const out = await r.s.adopt([{ item: "agent:reviewer.md", account: "work" }]);
      assert.match(out.problems[0].error, /changed while Byx was looking/); assert.equal(out.history[0].status, "rolled-back");
    } finally { fs.copyFileSync = cps; }
    assert.equal(fs.readFileSync(dest, "utf8"), "changed meanwhile\n"); assert.ok(isReal(dest));
    assert.equal(fs.existsSync(path.join(r.store, "agents", "reviewer.md")), false);
    assert.equal(r.git("status", "--porcelain"), "");
  } finally { r.rm(); }
});

test("save: 409 with the current hash on a stale base, LF line ends, NUL refused, an outside edit shows as stale, and Undo", { skip: SKIP }, async () => {
  const r = rig(); try {
    await r.s.adopt([{ item: SK, account: "work" }, { item: "agent:reviewer.md", account: "work" }], "", { all: true });
    const first = r.s.read(SK);
    assert.equal(first.file, "SKILL.md"); assert.equal(first.editable, true); assert.match(first.text, /Write the notes/);
    assert.deepEqual(first.files.map((f) => f.file), ["SKILL.md", "lib/fmt.txt"]);
    const e = await rejects(r.s.save(SK, "SKILL.md", "new", "0000"), 409, "stale");
    assert.equal(e.current, first.hash);
    await rejects(r.s.save(SK, "SKILL.md", "new", ""), 409, "stale");
    await rejects(r.s.save(SK, "SKILL.md", "a\u0000b", first.hash), 400, "bad");
    await rejects(r.s.save(SK, "SKILL.md", 5, first.hash), 400, "bad");
    await rejects(r.s.save(SK, "SKILL.md", "x".repeat(200 * 1024 + 1), first.hash), 400, "bad");
    const n = r.commits();
    const out = await r.s.save(SK, "SKILL.md", "one\r\ntwo", first.hash, "you");
    assert.equal(fs.readFileSync(path.join(r.A, "skills", "release-notes", "SKILL.md"), "utf8"), "one\ntwo\n", "the account reads the edit through its link");
    assert.equal(out.hash, r.s.read(SK).hash); assert.equal(r.commits(), n + 1, "one commit per save");
    assert.match(r.git("log", "-1", "--format=%s"), /^setup: edit skill release-notes \(SKILL\.md\)$/);
    assert.equal((await r.s.save(SK, "SKILL.md", "one\ntwo\n", out.hash)).op, "", "the same text is no change");
    // a chat edits the file through its link: committed first, and the editor's base is stale
    fs.writeFileSync(path.join(r.A, "skills", "release-notes", "SKILL.md"), "the chat wrote this\n");
    const e2 = await rejects(r.s.save(SK, "SKILL.md", "mine", out.hash), 409, "stale");
    assert.match(r.git("log", "-1", "--format=%s"), /^setup: changed outside Byx$/);
    assert.equal(fs.readFileSync(path.join(r.store, "skills", "release-notes", "SKILL.md"), "utf8"), "the chat wrote this\n", "never overwritten silently");
    await rejects(r.s.undo(out.op), 409, "stale");      // the file is not what the edit left
    const again = await r.s.save(SK, "SKILL.md", "mine", e2.current);
    const lib = r.s.read(SK, "lib/fmt.txt"); const libSave = await r.s.save(SK, "lib/fmt.txt", "other format", lib.hash);
    await r.s.undo(again.op, "you");
    assert.equal(fs.readFileSync(path.join(r.store, "skills", "release-notes", "SKILL.md"), "utf8"), "the chat wrote this\n");
    assert.match(r.git("log", "-1", "--format=%s"), /^setup: undo edit skill release-notes$/);
    assert.equal(fs.readFileSync(path.join(r.store, "skills", "release-notes", "lib", "fmt.txt"), "utf8"), "other format\n", "another file's edit is not in the way");
    await r.s.undo(libSave.op);
    assert.equal(r.git("status", "--porcelain"), "");
  } finally { r.rm(); }
});

test("save writes in place: an account file that is a hard link to the store's file stays the same file", { skip: SKIP }, async () => {
  const r = rig(); try {
    await r.s.adopt([{ item: "agent:reviewer.md", account: "work" }]);
    const inStore = path.join(r.store, "agents", "reviewer.md"), hard = path.join(r.B, "agents", "reviewer.md");
    fs.mkdirSync(path.dirname(hard), { recursive: true }); fs.linkSync(inStore, hard);      // what an account gets where Windows refuses a symbolic link
    const ino = fs.statSync(inStore).ino;
    const v = (await r.s.view()).items.find((i) => i.id === "agent:reviewer.md");
    assert.deepEqual(v.links.sort(), ["home", "work"], "the hard link counts as a link");
    assert.deepEqual((await r.s.adopt([{ item: "agent:reviewer.md", account: "home" }])).result[0].outcome, "already");
    const cur = r.s.read("agent:reviewer.md");
    const out = await r.s.save("agent:reviewer.md", "", "a much longer text than before\n", cur.hash);
    assert.equal(fs.statSync(inStore).ino, ino, "the same inode after the save");
    assert.equal(fs.readFileSync(hard, "utf8"), "a much longer text than before\n");
    await r.s.save("agent:reviewer.md", "reviewer.md", "short\n", out.hash);
    assert.equal(fs.readFileSync(hard, "utf8"), "short\n", "a shorter text leaves no tail");
    assert.equal(fs.statSync(hard).ino, ino);
    await r.s.undo(r.journal().ops.at(-1).op);
    assert.equal(fs.readFileSync(hard, "utf8"), "a much longer text than before\n"); assert.equal(fs.statSync(hard).ino, ino, "undo writes in place too");
  } finally { r.rm(); }
});

test("where Windows refuses a symbolic link for a file, the account gets a hard link: adopt, already, save, pick, recovery and undo all know it", { skip: SKIP }, async () => {
  const r = rig(); r.faults.noFileSymlink = true; try {
    const before = shape(r.A), dest = path.join(r.A, "CLAUDE.md"), inStore = path.join(r.store, "instructions.md");
    put(path.join(r.B, "CLAUDE.md"), "be long\n");
    const a = await r.s.adopt([{ item: "instructions:instructions", account: "work" }, { item: SK, account: "work" }], "", { all: true });
    assert.deepEqual(a.problems, []);
    const st = fs.lstatSync(dest);
    assert.ok(st.isFile() && !st.isSymbolicLink() && st.nlink === 2 && st.ino === fs.statSync(inStore).ino, "the same file under two names");
    assert.ok(fs.lstatSync(path.join(r.A, "skills", "release-notes")).isSymbolicLink(), "a folder still gets a folder link");
    assert.deepEqual(r.journal().ops[0].steps[0].made, { hard: true });
    assert.equal((await r.s.adopt([{ item: "instructions:instructions", account: "work" }])).result[0].outcome, "already");
    const cur = r.s.read("instructions:instructions"), sv = await r.s.save("instructions:instructions", "", "be very brief\n", cur.hash);
    assert.equal(fs.readFileSync(dest, "utf8"), "be very brief\n", "the account reads the edit: the save was in place");
    await r.s.undo(sv.op);
    assert.equal(fs.readFileSync(dest, "utf8"), "be brief\n");
    const b = await r.s.adopt([{ item: "instructions:instructions", account: "home" }]);
    assert.equal(b.result[0].outcome, "side-by-side");
    const p = await r.s.pick("instructions:instructions", "instructions-home");
    assert.deepEqual(p.result.map((x) => x.account), ["work"]); assert.equal(fs.readFileSync(dest, "utf8"), "be long\n");
    assert.equal(fs.statSync(dest).ino, fs.statSync(path.join(r.store, "instructions-home.md")).ino);
    assert.equal(fs.readFileSync(inStore, "utf8"), "be brief\n", "the copy it left is untouched");
    await r.s.undo(p.op);
    assert.equal(fs.statSync(dest).ino, fs.statSync(inStore).ino);
    await r.s.undo(b.op);
    assert.equal(fs.readFileSync(path.join(r.B, "CLAUDE.md"), "utf8"), "be long\n"); assert.equal(fs.statSync(path.join(r.B, "CLAUDE.md")).nlink, 1);
    await r.s.undo(a.op);
    assert.equal(shape(r.A), before); assert.equal(fs.statSync(dest).nlink, 1); assert.equal(fs.existsSync(inStore), false);
    // a kill right after the hard link was made: recovery sees the same file under both names and finishes
    r.faults.afterLink = "crash";
    await assert.rejects(r.s.adopt([{ item: "agent:reviewer.md", account: "work" }]), /crash/);
    delete r.faults.afterLink;
    const s2 = r.again(); await s2.recover();
    const op = r.journal().ops.at(-1); assert.equal(op.status, "done"); assert.deepEqual(op.steps[0].made, { hard: true });
    await s2.undo(op.op); assert.equal(shape(r.A), before);
    // and when the account is on another drive, no link can be made at all: the original is put back and the sentence says why
    const lk = fs.linkSync; fs.linkSync = () => { throw Object.assign(new Error("EXDEV"), { code: "EXDEV" }); };
    try { const x = await s2.adopt([{ item: "agent:reviewer.md", account: "work" }]); assert.match(x.problems[0].error, /on another drive, so a file cannot be shared with it/); } finally { fs.linkSync = lk; }
    assert.equal(shape(r.A), before);
  } finally { r.rm(); }
});

test("read and save reach only files of a store item: no traversal, no link followed, nothing outside the store", { skip: SKIP }, async () => {
  const r = rig(); try {
    put(path.join(r.root, "secret.txt"), "MARKER-outside\n");
    let fileLinks = true; try { fs.symlinkSync(path.join(r.root, "secret.txt"), path.join(r.A, "skills", "release-notes", "leak.md"), "file"); } catch { fileLinks = false; }      // Windows without Developer Mode makes none: nothing to leak through then
    fs.symlinkSync(r.root, path.join(r.A, "skills", "release-notes", "up"), process.platform === "win32" ? "junction" : "dir");
    const before = shape(r.A);
    const win = createSetupAdopt({ home: r.root, dataDir: path.join(r.root, "d-win"), accounts: () => r.accounts, storeDir: path.join(r.root, "store-win"), env: ENV, consent: () => true, platform: "win32" });
    assert.match((await win.adopt([{ item: SK, account: "work" }])).problems[0].error, /it holds a link, and on Windows/);
    assert.equal(shape(r.A), before, "refused on Windows, where git would walk into the link: nothing changed");
    if (process.platform === "win32") return;
    const out = await r.s.adopt([{ item: SK, account: "work" }]);
    assert.deepEqual(out.problems, [], "links inside a skill are copied as links");
    if (fileLinks) assert.ok(fs.lstatSync(path.join(r.store, "skills", "release-notes", "leak.md")).isSymbolicLink());
    assert.ok(fs.lstatSync(path.join(r.store, "skills", "release-notes", "up")).isSymbolicLink(), "a folder link that points above the skill is copied as a link, not walked into");
    for (const f of ["../../secret.txt", "..", "lib/../../x", "/etc/passwd", "lib\\fmt.txt", ".git/config", "C:/x", "a/b/c/d/e/f/g/h/i"]) assert.throws(() => r.s.read(SK, f), (e) => e.status === 400 && e.code === "bad", f);
    for (const f of [...(fileLinks ? ["leak.md"] : []), "up/secret.txt", "nope.md", "lib"]) assert.throws(() => r.s.read(SK, f), (e) => e.status === 404 && e.code === "missing", f);
    await rejects(r.s.save(SK, "leak.md", "x", "y"), 404, "missing");
    await rejects(r.s.save(SK, "up/secret.txt", "x", "y"), 404, "missing");
    assert.equal(fs.readFileSync(path.join(r.root, "secret.txt"), "utf8"), "MARKER-outside\n");
    assert.doesNotMatch(JSON.stringify(r.s.read(SK)), /MARKER-outside/);
    assert.throws(() => r.s.read("skill:from-a-plugin"), (e) => e.status === 404 && e.code === "missing", "an item the store does not hold (a plugin's, a project's) cannot be read here");
    await rejects(r.s.save("skill:from-a-plugin", "SKILL.md", "x", "y"), 404, "missing");
    await rejects(r.s.save("agent:reviewer.md", "other.md", "x", "y"), 404);
    assert.throws(() => r.s.read("skill:../ca"), (e) => e.status === 400);
  } finally { r.rm(); }
});

test("refusals change nothing: consent off, an account that is not in the table, a linked parent folder, a link, a file that is too big, no SKILL.md", { skip: SKIP }, async () => {
  const r = rig(); try {
    const before = shape(r.root);
    r.state.consent = false;
    await rejects(r.s.adopt([{ item: SK, account: "work" }]), 403, "consent");
    assert.equal(shape(r.root), before, "not even the store folder is made");
    r.state.consent = true;
    await rejects(r.s.adopt([{ item: SK, account: "nobody" }]), 400, "bad");
    await rejects(r.s.adopt([{ item: SK, account: "p" }]), 400, "bad");
    await rejects(r.s.adopt([{ item: "skill:../../ca", account: "work" }]), 400, "bad");
    await rejects(r.s.adopt([{ item: "skill:release-notes-home", account: "work" }, { item: 5 }].slice(1)), 400, "bad");
    await rejects(r.s.adopt([]), 400, "bad");
    await rejects(r.s.adopt(Array.from({ length: 501 }, (_, i) => ({ item: "skill:s" + i, account: "work" }))), 400, "bad");
    const shared = path.join(r.root, "dotfiles"); put(path.join(shared, "skills", "x", "SKILL.md"), "x\n"); put(path.join(shared, "one.md"), "1\n");
    fs.symlinkSync(path.join(shared, "skills"), path.join(r.B, "skills"), process.platform === "win32" ? "junction" : "dir");
    try { fs.symlinkSync(path.join(shared, "one.md"), path.join(r.B, "CLAUDE.md"), "file"); } catch { fs.linkSync(path.join(shared, "one.md"), path.join(r.B, "CLAUDE.md")); }
    put(path.join(r.A, "agents", "big.md"), "x".repeat(64 * 1024 + 1));
    fs.mkdirSync(path.join(r.A, "skills", "bare")); put(path.join(r.A, "skills", "bare", "notes.txt"), "x");
    put(path.join(r.A, "skills", "repo", "SKILL.md"), "x"); fs.mkdirSync(path.join(r.A, "skills", "repo", ".git"));
    put(path.join(r.A, "skills", "huge", "SKILL.md"), "x"); for (let i = 0; i < 5001; i++) fs.writeFileSync(path.join(r.A, "skills", "huge", "f" + i), "");      // one file over what adopt takes
    const state = shape(r.A) + shape(r.B) + shape(shared);
    const out = await r.s.adopt([{ item: "skill:x", account: "home" }, { item: "instructions:instructions", account: "home" }, { item: "agent:big.md", account: "work" }, { item: "skill:bare", account: "work" }, { item: "skill:repo", account: "work" }, { item: "skill:huge", account: "work" }, { item: "skill:absent", account: "work" }, { item: "command:git", account: "work" }, { item: "skill:SKILL.md", account: "nobody" }], "", { all: true });
    assert.deepEqual(out.result, []);
    const why = out.problems.map((p) => p.error);
    assert.match(why[0], /skills folder is a link to another folder: use that folder as the store, or unlink it/);
    if (fs.lstatSync(path.join(r.B, "CLAUDE.md")).isSymbolicLink()) assert.match(why[1], /a link to somewhere else already/);
    assert.match(why[2], /too big to adopt \(over 64 KB\)/); assert.match(why[3], /no SKILL\.md/); assert.match(why[4], /git repository of its own/); assert.match(why[5], /too big to adopt \(over 5,000 files or 200 MB\)/); assert.match(why[6], /not in this account/); assert.match(why[7], /bad item/); assert.match(why[8], /no such account/);
    assert.equal(shape(r.A) + shape(r.B) + shape(shared), state);
    assert.equal(fs.existsSync(path.join(r.dataDir, "setup", "adopt.json")), false, "no op was written for refusals");
  } finally { r.rm(); }
});

test("the store's own repo only: a store inside another git repo gets its own .git, and the outer repo sees no commit", { skip: SKIP }, async () => {
  const r = rig(); try {
    const outer = path.join(r.root, "outer"), store = path.join(outer, "nested", "store"); fs.mkdirSync(outer);
    const g = (...a) => cp.execFileSync("git", ["-C", outer, ...a], { encoding: "utf8", env: { ...ENV, GIT_CONFIG_GLOBAL: NOCFG } }).trim();
    g("init", "-q"); put(path.join(outer, "f"), "1"); g("add", "f"); g("-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "-q", "-m", "one");
    const s = createSetupAdopt({ home: r.root, dataDir: r.dataDir, accounts: () => r.accounts, storeDir: store, env: { ...ENV, HOME: DECOY }, consent: () => true });
    assert.equal(s.storeDir(), store);
    await s.adopt([{ item: SK, account: "work" }]);
    assert.ok(fs.existsSync(path.join(store, ".git")));
    assert.equal(g("rev-list", "--count", "HEAD"), "1", "the outer repo has no new commit");
    assert.doesNotMatch(g("status", "--porcelain", "--", "f"), /./);
    // a hook in the store's repo is never run, and what a person staged there is not swept into a commit
    put(path.join(store, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n"); fs.chmodSync(path.join(store, ".git", "hooks", "pre-commit"), 0o755);
    put(path.join(store, "notes.txt"), "mine"); cp.execFileSync("git", ["-C", store, "add", "notes.txt"], { env: { ...ENV, GIT_CONFIG_GLOBAL: NOCFG } });
    const out = await s.adopt([{ item: "agent:reviewer.md", account: "work" }]);
    assert.deepEqual(out.problems, []);
    assert.match(cp.execFileSync("git", ["-C", store, "status", "--porcelain"], { encoding: "utf8", env: { ...ENV, GIT_CONFIG_GLOBAL: NOCFG } }), /^A  notes\.txt\n$/, "only the managed names are committed");
    // a store that is a login folder, or holds one, is refused
    const bad = createSetupAdopt({ home: r.root, dataDir: path.join(r.root, "d2"), accounts: () => r.accounts, storeDir: path.join(r.A, "shared"), env: ENV, consent: () => true });
    await rejects(bad.adopt([{ item: "agent:reviewer.md", account: "home" }]), 400, "bad");
    const bad2 = createSetupAdopt({ home: r.root, dataDir: path.join(r.root, "d3"), accounts: () => r.accounts, storeDir: r.root, env: ENV, consent: () => true });
    await rejects(bad2.adopt([{ item: "agent:reviewer.md", account: "home" }]), 400, "bad");
  } finally { r.rm(); }
});

test("without git (git: false) adopt and undo still work, with no history", { skip: !canLink && "this PC does not allow links" }, async () => {
  const r = rig({ git: false }); try {
    const before = shape(r.A);
    const a = await r.s.adopt([{ item: SK, account: "work" }]);
    assert.deepEqual(a.problems, []); assert.equal(fs.existsSync(path.join(r.store, ".git")), false);
    const cur = r.s.read(SK); const sv = await r.s.save(SK, "", "x\n", cur.hash);
    await rejects(r.s.undo(sv.op), 409, "stale");
    // an edit that can never be undone (no history) does not hold the adopt: the original goes back and the edited copy stays in the store
    const un = await r.s.undo(a.op);
    assert.equal(shape(r.A), before); assert.equal(fs.readFileSync(path.join(r.store, "skills", "release-notes", "SKILL.md"), "utf8"), "x\n");
    assert.match(un.problems[0].error, /changed copy was kept in the store/);
  } finally { r.rm(); }
});

test("use an existing shared folder as the store: offered, chosen, read by Share my setup, and undone", { skip: SKIP }, async () => {
  const r = rig(); try {
    const dot = path.join(r.root, "dotfiles", "claude"); put(path.join(dot, "skills", "x", "SKILL.md"), "x\n"); put(path.join(dot, "commands", "c.md"), "c\n"); put(path.join(dot, "private.txt"), "not managed\n");
    const dirLink = (t, d) => { fs.rmSync(d, { recursive: true, force: true }); fs.symlinkSync(t, d, process.platform === "win32" ? "junction" : "dir"); };
    dirLink(path.join(dot, "skills"), path.join(r.A, "skills"));
    assert.deepEqual((await r.s.view()).candidates, [], "one account linking there is not a shared folder");
    dirLink(path.join(dot, "skills"), path.join(r.B, "skills")); dirLink(path.join(dot, "commands"), path.join(r.B, "commands"));
    const [c] = (await r.s.view()).candidates;
    assert.match(c.key, /^[0-9a-f]{12}$/); assert.equal(c.dir, dot); assert.deepEqual(c.accounts, ["home", "work"]); assert.deepEqual(c.names, ["commands", "skills"]); assert.equal(c.usable, true);
    await rejects(r.s.useStore("000000000000"), 404, "missing");
    assert.equal(chosenStore(r.dataDir), ""); assert.equal((await r.s.view()).store.chosen, false, "the app's own folder is the store until the person chooses another");
    const out = await r.s.useStore(c.key, "you");
    assert.equal(out.store.dir, dot); assert.equal(out.store.git, true); assert.equal((await r.s.view()).store.chosen, true);
    assert.equal(r.journal().storeDir, dot); assert.equal(chosenStore(r.dataDir), dot); assert.equal(r.s.storeDir(), dot);
    const g = (...a) => cp.execFileSync("git", ["-C", dot, ...a], { encoding: "utf8", env: { ...ENV, GIT_CONFIG_GLOBAL: NOCFG } });
    assert.deepEqual(g("ls-files").trim().split("\n").sort(), ["commands/c.md", "skills/x/SKILL.md"], "the first commit holds the managed names only");
    // Share my setup takes the folder from a function now, and reads the accounts' existing links as shared
    const shared = createSharedSetup({ file: path.join(r.root, "data", "shared-setup.json"), dir: () => chosenStore(r.dataDir) || r.store, home: r.root, accounts: () => r.accounts, env: {}, dataDir: path.join(r.root, "terms") });
    assert.equal(shared.dir(), dot);
    shared.set({ enabled: true });
    assert.equal(shared.view().accounts.find((a) => a.id === "home").rows.find((x) => x.item === "skills").state, "shared");
    assert.deepEqual((await r.s.view()).candidates, [], "the store itself is not offered again");
    assert.deepEqual((await r.s.view()).items.find((i) => i.id === "skill:x").links.sort(), ["home", "work"], "read through the linked folder");
    // an adopt into it, then the choice cannot be undone before that adopt is
    const a = await r.s.adopt([{ item: "agent:reviewer.md", account: "work" }]);
    assert.ok(fs.existsSync(path.join(dot, "agents", "reviewer.md")));
    await rejects(r.s.undo(out.op), 409, "later-change");
    await r.s.undo(a.op);
    const u = await r.s.undo(out.op, "you");
    assert.match(u.note, /stays there/); assert.equal(chosenStore(r.dataDir), ""); assert.equal(r.s.storeDir(), r.store); assert.equal((await r.s.view()).store.chosen, false); assert.ok(fs.existsSync(path.join(dot, ".git")), "the .git made there stays");
    assert.equal(fs.readFileSync(path.join(dot, "private.txt"), "utf8"), "not managed\n");
  } finally { r.rm(); }
});

test("use-store is refused: BYX_SHARED set, the store already holds items, the folder is inside another repo, or it is a login folder", { skip: SKIP }, async () => {
  const r = rig(); try {
    const dirLink = (t, d) => { fs.rmSync(d, { recursive: true, force: true }); fs.symlinkSync(t, d, process.platform === "win32" ? "junction" : "dir"); };
    const repo = path.join(r.root, "repo"), dot = path.join(repo, "claude"); put(path.join(dot, "skills", "x", "SKILL.md"), "x\n"); fs.mkdirSync(path.join(repo, ".git"));
    for (const f of [r.A, r.B]) dirLink(path.join(dot, "skills"), path.join(f, "skills"));
    let [c] = (await r.s.view()).candidates;
    assert.equal(c.usable, false); assert.equal(c.why, "in-repo");
    await rejects(r.s.useStore(c.key), 400, "bad");
    assert.equal(fs.existsSync(path.join(dot, ".git")), false, "no .git was made there");
    fs.rmSync(path.join(repo, ".git"), { recursive: true });
    put(path.join(r.store, "agents", "mine.md"), "x\n");
    [c] = (await r.s.view()).candidates; assert.equal(c.why, "store-has-items");
    await rejects(r.s.useStore(c.key), 409, "exists");
    fs.rmSync(r.store, { recursive: true });
    const fixed = createSetupAdopt({ home: r.root, dataDir: r.dataDir, accounts: () => r.accounts, defaultStore: () => r.store, env: { ...ENV, BYX_SHARED: path.join(r.root, "fixed") }, consent: () => true });
    const v = await fixed.view(); assert.equal(v.store.fixedByEnv, true); assert.equal(v.store.dir, path.join(r.root, "fixed")); assert.equal(v.candidates[0].why, "env");
    await rejects(fixed.useStore(c.key), 400, "bad");
    // two accounts linking into a third account's folder: that is a login folder, never the store
    for (const f of [r.A, r.B]) dirLink(path.join(r.CX, "skills"), path.join(f, "skills"));
    [c] = (await r.s.view()).candidates; assert.equal(c.dir, r.CX); assert.equal(c.why, "login-folder");
    await rejects(r.s.useStore(c.key), 400, "bad");
    assert.equal(chosenStore(r.dataDir), ""); assert.equal(fs.existsSync(path.join(r.CX, ".git")), false);
    // a chosen folder that is gone reads as none
    put(path.join(r.dataDir, "setup", "adopt.json"), JSON.stringify({ v: 1, storeDir: path.join(r.root, "gone"), ops: [] })); assert.equal(chosenStore(r.dataDir), "");
    put(path.join(r.dataDir, "setup", "adopt.json"), JSON.stringify({ v: 1, storeDir: "relative/path", ops: [] }) + " "); assert.equal(chosenStore(r.dataDir), "");
    assert.equal(chosenStore(path.join(r.root, "no-such-data")), "");
  } finally { r.rm(); }
});

// ---- routes, through the same route table v2/index.js uses
function http(r, { write = true, scope = "" } = {}) {
  const sent = (res) => (code, o) => { res.code = code; res.body = JSON.parse(JSON.stringify(o)); };
  const sendJson = (res, code, o) => sent(res)(code, o);
  const api = createRoutes({ send: sendJson, needPost: (req, res) => { if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return false; } if (!write) { sendJson(res, 403, { ok: false, error: "forbidden" }); return false; } return true; } });
  r.s.routes(api, { readJson: async (req) => { if (req.tooLarge) throw Object.assign(new Error("too large"), { code: "too_large" }); return req.body || {}; }, sendJson, loginOf: () => "you@example.com", deviceScope: () => scope });
  return async (method, url, body, extra = {}) => { const res = {}, u = new URL(url, "http://127.0.0.1"); const hit = await api.handle({ method, body, headers: {}, ...extra }, res, u); return { hit, code: res.code, body: res.body }; };
}

test("routes: shapes, status codes and gates", { skip: SKIP }, async () => {
  const r = rig(); try {
    const call = http(r), A = "/api/v2/setup/adopt";
    let x = await call("GET", A);
    assert.equal(x.code, 200); assert.deepEqual(Object.keys(x.body).sort(), ["candidates", "history", "items", "ok", "recovery", "store"]);
    assert.deepEqual(x.body.store, { dir: r.store, exists: false, git: false, head: "", fixedByEnv: false, chosen: false });
    assert.equal(fs.existsSync(r.store), false, "a GET makes nothing");
    assert.equal((await call("PUT", A)).code, 405);
    assert.equal((await call("POST", "/api/v2/setup/item")).code, 405);
    assert.equal((await http(r, { write: false })("POST", A, { op: "adopt", item: SK, account: "work" })).code, 403);
    r.state.consent = false;
    x = await call("POST", A, { op: "adopt", item: SK, account: "work" });
    assert.equal(x.code, 403); assert.deepEqual(x.body, { ok: false, error: "Press Scan my setup first.", code: "consent" });
    r.state.consent = true;
    x = await call("POST", A, { op: "nope" }); assert.equal(x.code, 400); assert.equal(x.body.code, "bad");
    x = await call("POST", A, { op: "adopt", item: "skill:../x", account: "work" }); assert.equal(x.code, 400); assert.equal(x.body.code, "bad");
    x = await call("POST", A, { op: "adopt", item: SK, account: "nobody" }); assert.equal(x.code, 400);
    x = await call("POST", A, { op: "adopt-all", entries: "x" }); assert.equal(x.code, 400);
    x = await call("POST", A, {}, { tooLarge: true }); assert.equal(x.code, 413);
    x = await call("POST", A, { op: "adopt", item: SK, account: "work" });
    assert.equal(x.code, 200); assert.deepEqual(Object.keys(x.body).sort(), ["history", "ok", "op", "problems", "result", "store"]);
    assert.equal(x.body.history[0].who, "you@example.com");
    const opId = x.body.op;
    x = await call("GET", "/api/v2/setup/item?item=" + encodeURIComponent(SK));
    assert.equal(x.code, 200); assert.deepEqual(Object.keys(x.body).sort(), ["editable", "file", "files", "hash", "item", "ok", "text"]);
    const base = x.body.hash;
    assert.equal((await call("GET", "/api/v2/setup/item?item=skill:nope")).code, 404);
    assert.equal((await call("GET", "/api/v2/setup/item?item=" + encodeURIComponent(SK) + "&file=..%2F..%2Fx")).code, 400);
    x = await call("POST", A, { op: "save", item: SK, file: "SKILL.md", text: "t", base: "nope" });
    assert.equal(x.code, 409); assert.equal(x.body.code, "stale"); assert.equal(x.body.current, base);
    x = await call("POST", A, { op: "save", item: SK, file: "SKILL.md", text: "t", base });
    assert.equal(x.code, 200); assert.deepEqual(Object.keys(x.body).sort(), ["hash", "ok", "op"]);
    x = await call("POST", A, { op: "undo", id: opId }); assert.equal(x.code, 409); assert.equal(x.body.code, "later-change");
    x = await call("POST", A, { op: "pick", item: SK, variant: "nope" }); assert.equal(x.code, 404); assert.equal(x.body.code, "missing");
    x = await call("POST", A, { op: "use-store", key: "nope" }); assert.equal(x.code, 404);
    x = await call("POST", A, { op: "recover" }); assert.deepEqual(x.body, { ok: true, recovered: [] });
    // a Read only device: counts, and no item, path or text
    const ro = http(r, { scope: "read" });
    x = await ro("GET", A); assert.deepEqual(x.body, { ok: true, device: true, access: "read", counts: { skill: 1, instructions: 0, command: 0, agent: 0 } });
    x = await ro("GET", "/api/v2/setup/item?item=" + encodeURIComponent(SK)); assert.equal(x.body.text, undefined); assert.equal(x.body.device, true);
    // an error for the page never carries a path, and an unexpected one says only "internal error"
    const real = fs.readFileSync; fs.readFileSync = (p, ...a) => { if (String(p).endsWith("SKILL.md") && String(p).startsWith(r.store)) throw new Error("EIO at " + p); return real(p, ...a); };
    try { x = await call("GET", "/api/v2/setup/item?item=" + encodeURIComponent(SK)); } finally { fs.readFileSync = real; }
    assert.equal(x.code, 500); assert.deepEqual(x.body, { ok: false, error: "internal error" });
    assert.ok(r.logs.some((l) => /EIO at/.test(l)), "the file system's own words go to the log");
    assert.equal((await call("GET", "/api/v2/other")).hit, false);
  } finally { r.rm(); }
});

test("an interrupted change is put right when Byx starts again (routes), and adopt.json never holds a file's text", { skip: SKIP }, async () => {
  const r = rig(); try {
    const before = shape(r.A);
    put(path.join(r.A, "CLAUDE.md"), "MARKER-instructions-text\n");
    const b2 = shape(r.A);
    r.faults.afterBackup = "crash";
    await assert.rejects(r.s.adopt([{ item: "instructions:instructions", account: "work" }]), /crash/);
    delete r.faults.afterBackup;
    assert.equal(fs.existsSync(path.join(r.A, "CLAUDE.md")), false, "the kill left the account without its file");
    assert.doesNotMatch(fs.readFileSync(path.join(r.dataDir, "setup", "adopt.json"), "utf8"), /MARKER-instructions-text/);
    const s2 = r.again(), api = createRoutes({});
    s2.routes(api, { readJson: async () => ({}), sendJson: () => {} });
    for (let i = 0; i < 200 && r.journal().ops[0].status === "started"; i++) await new Promise((res) => setTimeout(res, 10));
    assert.equal(r.journal().ops[0].status, "rolled-back");
    assert.equal(shape(r.A), b2); assert.notEqual(b2, before);
    assert.ok(r.audits.some((e) => /Put back an interrupted change/.test(e.what)));
  } finally { r.rm(); }
});

test("the existing Share my setup still takes a plain folder (a string), as before", () => {
  const root = tmp(); try {
    const s = createSharedSetup({ file: path.join(root, "s.json"), dir: path.join(root, "shared"), home: root, env: {} });
    assert.equal(s.dir(), path.join(root, "shared"));
    const f = createSharedSetup({ file: path.join(root, "s.json"), dir: () => "", home: root, env: { BYX_SHARED: path.join(root, "env") } });
    assert.equal(f.dir(), path.join(root, "env"), "a function that answers nothing falls through to the old order");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("a skill that holds a relative link to a file outside itself is left alone: the link would name another place from the store", { skip: SKIP || (process.platform === "win32" && "on Windows a skill that holds any link is left alone (tested above)") }, async () => {
  const r = rig(); try {
    put(path.join(r.A, "skills", "lib", "common.md"), "shared words\n");
    put(path.join(r.A, "skills", "x", "SKILL.md"), "---\nname: x\n---\nUse common.\n");
    fs.symlinkSync("../lib/common.md", path.join(r.A, "skills", "x", "common.md"), "file");
    put(path.join(r.A, "skills", "y", "SKILL.md"), "---\nname: y\n---\nFine.\n");
    put(path.join(r.A, "skills", "y", "docs", "a.md"), "a\n");
    fs.symlinkSync("../docs/a.md", path.join(r.A, "skills", "y", "docs", "b.md"), "file");      // relative, and inside the skill: reads the same from the store
    fs.symlinkSync(path.join(r.A, "skills", "lib", "common.md"), path.join(r.A, "skills", "y", "abs.md"), "file");      // a full path: reads the same from anywhere
    const before = shape(r.A);
    const one = await r.s.adopt([{ item: "skill:x", account: "work" }]);
    assert.equal(one.op, ""); assert.deepEqual(one.result, []);
    assert.match(one.problems[0].error, /link to a file outside itself/);
    const all = await r.s.adopt([{ item: "skill:x", account: "work" }, { item: "skill:y", account: "work" }], "", { all: true });
    assert.deepEqual(all.result.map((x) => x.item + " " + x.outcome), ["skill:y adopted"]);
    assert.match(all.problems.find((p) => p.item === "skill:x").error, /outside itself/);
    assert.equal(fs.existsSync(path.join(r.store, "skills", "x")), false, "nothing of it reached the store");
    assert.equal(fs.readFileSync(path.join(r.A, "skills", "x", "common.md"), "utf8"), "shared words\n", "its link still reads what it read");
    assert.equal(fs.readFileSync(path.join(r.A, "skills", "y", "docs", "b.md"), "utf8"), "a\n", "a link inside the skill still resolves through the store");
    assert.equal(fs.readFileSync(path.join(r.A, "skills", "y", "abs.md"), "utf8"), "shared words\n");
    await r.s.undo(all.op);
    assert.equal(shape(r.A), before);
  } finally { r.rm(); }
});

test("a skill that holds a git repository deeper inside is left alone", { skip: SKIP }, async () => {
  const r = rig(); try {
    put(path.join(r.A, "skills", "z", "SKILL.md"), "---\nname: z\n---\nz\n");
    put(path.join(r.A, "skills", "z", "vendor", "tool", ".git", "HEAD"), "ref: refs/heads/main\n");
    const before = shape(r.A), a = await r.s.adopt([{ item: "skill:z", account: "work" }]);
    assert.equal(a.op, ""); assert.match(a.problems[0].error, /holds a git repository/);
    assert.equal(shape(r.A), before); assert.equal(fs.existsSync(path.join(r.store, "skills", "z")), false);
  } finally { r.rm(); }
});

test("BYX_SHARED that is a link into a login folder is refused: nothing is written into that login folder", { skip: SKIP }, async () => {
  const root = tmp(), lnk = path.join(root, "lnk");
  const r = rig({ env: { ...ENV, HOME: DECOY, USERPROFILE: DECOY, BYX_SHARED: lnk }, defaultStore: () => "" }); try {
    fs.symlinkSync(r.B, lnk, process.platform === "win32" ? "junction" : "dir");
    const before = shape(r.B), beforeA = shape(r.A);
    await rejects(r.s.adopt([{ item: SK, account: "work" }]), 400, "bad");
    assert.equal(shape(r.B), before, "no .git and no skills folder in the login folder"); assert.equal(shape(r.A), beforeA);
    fs.unlinkSync(lnk); fs.symlinkSync(path.join(r.B, "deep", "store"), lnk, process.platform === "win32" ? "junction" : "dir");      // a link to a folder that is not there yet, inside a login folder
    await rejects(r.s.adopt([{ item: SK, account: "work" }]), 400, "bad");
    assert.equal(shape(r.B), before);
  } finally { r.rm(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("undo of an adopt whose store copy a chat edited since: the old bytes go back, and the answer says the edited copy stays in the store", { skip: SKIP }, async () => {
  const r = rig(); try {
    const before = shape(r.A), a = await r.s.adopt([{ item: SK, account: "work" }]);
    fs.appendFileSync(path.join(r.A, "skills", "release-notes", "SKILL.md"), "edited through the link\n");
    const u = await r.s.undo(a.op);
    assert.equal(shape(r.A), before);
    assert.equal(u.problems.length, 1); assert.match(u.problems[0].error, /changed copy was kept in the store/);
    assert.match(fs.readFileSync(path.join(r.store, "skills", "release-notes", "SKILL.md"), "utf8"), /edited through the link/);
  } finally { r.rm(); }
});

test("names Windows reads as another name are never an item: a name that ends in a dot, a device name", () => {
  for (const bad of ["skill:x.", "skill:...", "skill:CON", "skill:nul", "skill:com1", "skill:LPT9.txt", "agent:aux.md", "command:git/prn.md", "command:con/x.md"]) assert.throws(() => parseItem(bad), (e) => e.status === 400 && e.code === "bad", bad);
  for (const good of ["skill:console", "skill:com", "skill:nullable", "agent:auxiliary.md", "skill:a.b"]) assert.equal(parseItem(good).id, good);
});

test("adopt all: when the copy two entries share fails, each entry gets one problem line", { skip: SKIP }, async () => {
  const r = rig(); try {
    const real = fs.copyFileSync;
    fs.copyFileSync = (from, ...rest) => { if (String(from).includes("release-notes")) throw Object.assign(new Error("EIO"), { code: "EIO" }); return real(from, ...rest); };
    let a; try { a = await r.s.adopt([{ item: SK, account: "work" }, { item: SK, account: "cx" }], "", { all: true }); } finally { fs.copyFileSync = real; }
    assert.deepEqual(a.problems.map((p) => p.account).sort(), ["cx", "work"]); assert.deepEqual(a.result, []);
    assert.equal(isReal(path.join(r.A, "skills", "release-notes")), true); assert.equal(isReal(path.join(r.CX, "skills", "release-notes")), true);
    assert.equal(fs.existsSync(path.join(r.store, "skills", "release-notes")), false);
  } finally { r.rm(); }
});

test("a very large file in a store item is not read into memory by the editor", { skip: SKIP }, async () => {
  const r = rig(); try {
    await r.s.adopt([{ item: SK, account: "work" }]);
    fs.writeFileSync(path.join(r.store, "skills", "release-notes", "big.bin"), Buffer.alloc((2 << 20) + 1, 65));
    const x = r.s.read(SK, "big.bin");
    assert.equal(x.editable, false); assert.equal(x.text, ""); assert.equal(x.hash, "");
  } finally { r.rm(); }
});

test("nothing was made outside the rigs: the decoy HOME is still empty", () => {
  assert.deepEqual(fs.readdirSync(DECOY), []);
  fs.rmSync(DECOY, { recursive: true, force: true });
});
