// Setup scan: consent, the read-only inventory and its flags, MCP names without values, memory against the hubs, the shared-folder offer, the routes.
// Temp folders only, with made-up accounts; no real account folder is touched.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto");
const { EventEmitter } = require("events");
const { createSetupScan, readConsent, treeHash, codexServers } = require("../v2/setup-scan");
const { createRoutes, readBody } = require("../server/http-kit");
const { slugOf } = require("../v2/claude-memory");

const tmp = (p = "scan-") => fs.mkdtempSync(path.join(os.tmpdir(), p));
const rm = (...d) => { for (const x of d) fs.rmSync(x, { recursive: true, force: true }); };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex").toUpperCase();
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const skill = (dir, name, { desc = "Does " + name, body = "steps\n", extra = "" } = {}) => put(path.join(dir, name, "SKILL.md"), "---\nname: " + name + "\ndescription: " + desc + "\n" + extra + "---\n" + body);
// Made-up values, built from parts so no scanner takes them for a real key.
const SECRET = ["zq", "marker", "value", "0001"].join("-"), LONG = "Zq9x".repeat(8), ARG = ["sk", "madeup", "arg"].join("-");
const canLink = (() => { const d = tmp(); try { fs.mkdirSync(path.join(d, "a")); fs.symlinkSync(path.join(d, "a"), path.join(d, "l"), process.platform === "win32" ? "junction" : "dir"); fs.writeFileSync(path.join(d, "x"), "1"); try { fs.symlinkSync(path.join(d, "x"), path.join(d, "f"), "file"); } catch { fs.linkSync(path.join(d, "x"), path.join(d, "f")); } return true; } catch { return false; } finally { rm(d); } })();
const NOLINK = !canLink && "this PC does not allow links";
const dirLink = (target, dest) => fs.symlinkSync(target, dest, process.platform === "win32" ? "junction" : "dir");
// Every file and link under a folder with its bytes: to show a scan changed nothing.
const snap = (dir) => { const out = {}; (function walk(d, rel) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name), r = rel + "/" + e.name; if (e.isSymbolicLink()) out[r] = "link:" + fs.readlinkSync(p); else if (e.isDirectory()) { out[r] = "dir"; walk(p, r); } else out[r] = sha(fs.readFileSync(p)); } })(dir, ""); return out; };

function rig(extra = {}) {
  const root = tmp(), decoy = tmp("scan-decoy-"), home = path.join(root, "home"), dataDir = path.join(root, "data");
  const store = path.join(home, ".byx", "shared"), mcp = path.join(home, ".byx", "mcp.json"), mem = path.join(home, "byx-memory");
  const acc = (id, kind, sub) => ({ id, label: id.toUpperCase(), kind, color: "#aabbcc", folder: path.join(home, sub) });
  const accounts = [acc("a", "claude", "ca"), acc("b", "claude", "cb"), acc("cx", "codex", "cdx"), acc("cp", "copilot", "cop"), { id: "p", label: "p", kind: "api", folder: "" }];
  for (const a of accounts) if (a.folder) fs.mkdirSync(a.folder, { recursive: true });
  const found = [], projects = [], audits = [], logs = [];
  let clock = 1000;
  const s = createSetupScan({ home, dataDir, accounts: () => accounts, found: () => found, projects: () => projects, storeDir: () => store, mcpFile: () => mcp, memoryDir: mem, env: {}, log: (m) => logs.push(m), audit: (e) => audits.push(e), now: () => ++clock, ...extra });
  const [A, B, CX] = accounts.map((a) => a.folder);
  return { root, decoy, home, dataDir, store, mcp, mem, accounts, found, projects, audits, logs, s, A, B, CX,
    on: () => s.setConsent(true, "you@example.com"),
    done: () => { try { assert.deepEqual(fs.readdirSync(decoy), [], "nothing was made outside the rig"); assert.deepEqual(fs.readdirSync(root).sort(), fs.existsSync(dataDir) ? ["data", "home"] : ["home"], "only the rig's own folders"); } finally { rm(root, decoy); } } };
}
const get = (inv, id) => inv.items.find((i) => i.id === id);
const src = (it, account, where = "account") => it.sources.find((s) => s.where === where && (where !== "account" || s.account === account));
// Record every path the module opens or lists.
function spy() {
  const seen = [], names = ["readFileSync", "readdirSync", "openSync", "statSync", "lstatSync", "readlinkSync", "realpathSync"], orig = {};
  for (const n of names) { orig[n] = fs[n]; fs[n] = function (p, ...rest) { seen.push({ fn: n, p: String(p) }); return orig[n].call(fs, p, ...rest); }; }
  return { seen, stop: () => { for (const n of names) fs[n] = orig[n]; } };
}

test("the factory needs a home and a data folder, so it can never fall back to the real ones", () => {
  assert.throws(() => createSetupScan({ dataDir: "x" }), /home and dataDir/);
  assert.throws(() => createSetupScan({ home: "x" }), /home and dataDir/);
  assert.throws(() => createSetupScan(), /home and dataDir/);
});

test("consent is off until given: a scan is refused and no account folder is looked at", async () => {
  const r = rig(); try {
    skill(path.join(r.A, "skills"), "notes");
    assert.deepEqual(r.s.consent(), { granted: false, at: 0, who: "" });
    const sp = spy(); let err;
    try { err = await r.s.scan().then(() => null, (e) => e); assert.equal(r.s.last(), null); } finally { sp.stop(); }
    assert.equal(err.code, "consent");
    for (const a of r.accounts) if (a.folder) assert.deepEqual(sp.seen.filter((x) => x.p.startsWith(a.folder)), [], "nothing under " + a.id);
    assert.deepEqual(sp.seen.filter((x) => !x.p.startsWith(r.dataDir)), [], "only its own consent file was looked for");
  } finally { r.done(); }
});

test("consent: stored, read back by a new instance, audited; turning it off drops the kept inventory", async () => {
  const r = rig(); try {
    skill(path.join(r.A, "skills"), "notes");
    const c = r.on();
    assert.equal(c.granted, true); assert.equal(c.who, "you@example.com"); assert.ok(c.at > 1000);
    const j = JSON.parse(fs.readFileSync(path.join(r.dataDir, "setup", "consent.json"), "utf8"));
    assert.deepEqual(Object.keys(j).sort(), ["at", "granted", "v", "who"]); assert.equal(j.v, 1); assert.equal(j.granted, true);
    if (process.platform !== "win32") assert.equal(fs.statSync(path.join(r.dataDir, "setup", "consent.json")).mode & 0o077, 0, "owner only");
    assert.equal(readConsent(r.dataDir).granted, true, "the reader the other setup modules copy");
    const inv = await r.s.scan(); assert.equal(r.s.last(), inv); assert.equal(inv.counts.skill, 1);
    assert.equal(r.s.setConsent(false, "you@example.com").granted, false);
    assert.equal(r.s.last(), null, "dropped");
    assert.equal((await r.s.scan().catch((e) => e)).code, "consent");
    assert.deepEqual(r.audits.map((e) => [e.kind, e.what, e.who]), [["setup", "Allowed Byx to scan the setup in the login folders", "you@example.com"], ["setup", "Stopped Byx scanning the login folders", "you@example.com"]]);
    put(path.join(r.dataDir, "setup", "consent.json"), "{ not json"); assert.equal(r.s.consent().granted, false, "a broken file is off");
    put(path.join(r.dataDir, "setup", "consent.json"), JSON.stringify({ granted: "yes" })); assert.equal(r.s.consent().granted, false, "only true is on");
  } finally { r.done(); }
});

test("a scan that consent was withdrawn under is not kept", async () => {
  const r = rig(); try {
    r.on(); const p = r.s.scan(); r.s.setConsent(false, "you");
    assert.equal((await p.catch((e) => e)).code, "consent"); assert.equal(r.s.last(), null);
  } finally { r.done(); }
});

test("one scan at a time: a second call while one runs gets the same answer", async () => {
  const r = rig(); try {
    r.on(); const p1 = r.s.scan(), p2 = r.s.scan();
    assert.equal(p1, p2); const [x, y] = await Promise.all([p1, p2]); assert.equal(x, y);
    assert.notEqual(await r.s.scan(), x, "a later call scans again");
  } finally { r.done(); }
});

test("skills: own, duplicate, differs, typed only, match, and the folder hash", async () => {
  const r = rig(); try {
    skill(path.join(r.A, "skills"), "same"); skill(path.join(r.B, "skills"), "same");
    skill(path.join(r.A, "skills"), "split", { body: "one\n" }); skill(path.join(r.B, "skills"), "split", { body: "two\n" });
    skill(path.join(r.A, "skills"), "typed", { extra: "disable-model-invocation: true\n" }); put(path.join(r.A, "skills", "typed", "ref", "more.md"), "more");
    skill(path.join(r.A, "skills"), "bad name"); fs.mkdirSync(path.join(r.A, "skills", "empty-folder")); skill(path.join(r.A, "skills"), ".hidden");
    skill(path.join(r.CX, "skills"), "codex-one");
    const before = snap(r.home);
    r.on(); const inv = await r.s.scan();
    assert.deepEqual(snap(r.home), before, "a scan changes nothing in the home folder");
    const same = get(inv, "skill:same");
    assert.deepEqual({ ...same.flags }, { inStore: false, duplicate: true, differs: false, typedOnly: false, fromPlugin: false, shadowsLocal: false, adoptable: true, match: true });
    assert.equal(same.description, "Does same"); assert.equal(same.title, "same"); assert.equal(same.kind, "skill");
    assert.deepEqual(same.sources.map((s) => [s.where, s.account, s.state, s.adoptable, s.why, s.files]), [["account", "a", "own", true, "", 1], ["account", "b", "own", true, "", 1]]);
    const text = fs.readFileSync(path.join(r.A, "skills", "same", "SKILL.md"));
    assert.equal(same.sources[0].hash, sha("SKILL.md\0" + sha(text) + "\n"), "sha256 over the sorted path and file-hash lines");
    assert.equal(same.sources[0].bytes, text.length);
    const split = get(inv, "skill:split");
    assert.equal(split.flags.differs, true); assert.equal(split.flags.duplicate, false); assert.equal(split.flags.match, false); assert.equal(split.flags.adoptable, true);
    const typed = get(inv, "skill:typed");
    assert.equal(typed.flags.typedOnly, true); assert.equal(typed.flags.match, true, "one copy and no store copy: nothing to choose"); assert.equal(typed.sources[0].files, 2);
    assert.equal(typed.sources[0].hash, treeHash(path.join(r.A, "skills", "typed")).hash);
    assert.ok(!("typedOnly" in typed.sources[0]), "typed only is a flag of the item");
    const bad = get(inv, "skill:bad name"); assert.equal(bad.flags.adoptable, false); assert.equal(bad.sources[0].why, "name"); assert.equal(bad.flags.match, false);
    assert.equal(get(inv, "skill:empty-folder"), undefined, "no SKILL.md, no skill"); assert.equal(get(inv, "skill:.hidden"), undefined);
    assert.equal(src(get(inv, "skill:codex-one"), "cx").adoptable, true, "Codex skills are adoptable");
    assert.equal(inv.counts.skill, 5);
    assert.deepEqual(inv.accounts, [{ id: "a", kind: "claude", label: "A", color: "#aabbcc", inTable: true }, { id: "b", kind: "claude", label: "B", color: "#aabbcc", inTable: true }, { id: "cx", kind: "codex", label: "CX", color: "#aabbcc", inTable: true }], "Copilot and added providers are not scanned");
  } finally { r.done(); }
});

test("skills: a skill over the cap is not hashed and counts as different", async () => {
  const r = rig(); try {
    for (const f of [r.A, r.B]) { skill(path.join(f, "skills"), "heavy"); for (let i = 0; i < 201; i++) put(path.join(f, "skills", "heavy", "f" + i + ".txt"), "x"); }
    skill(path.join(r.A, "skills"), "fat"); put(path.join(r.A, "skills", "fat", "blob.bin"), Buffer.alloc((2 << 20) + 1));
    r.on(); const inv = await r.s.scan(), heavy = get(inv, "skill:heavy");
    assert.deepEqual(heavy.sources.map((s) => [s.hash, s.big]), [["", true], ["", true]]);
    assert.equal(heavy.flags.differs, true); assert.equal(heavy.flags.duplicate, false); assert.equal(heavy.flags.match, false);
    assert.equal(get(inv, "skill:fat").sources[0].big, true);
  } finally { r.done(); }
});

// One folder reached by several names is one copy. A skill over the cap has no hash, and "one that could not be hashed counts as different" must not set it against itself.
const heavySkill = (dir, name = "heavy") => { skill(dir, name); for (let i = 0; i < 201; i++) put(path.join(dir, name, "f" + i + ".txt"), "x"); };
test("skills: a big skill one account owns, read by two accounts whose whole skills folder is a link to it, does not differ from itself", { skip: NOLINK }, async () => {
  const r = rig(); try {
    heavySkill(path.join(r.A, "skills")); skill(path.join(r.A, "skills"), "light");
    for (const f of [r.B, r.CX]) dirLink(path.join(r.A, "skills"), path.join(f, "skills"));
    r.on(); const inv = await r.s.scan(), heavy = get(inv, "skill:heavy"), light = get(inv, "skill:light");
    assert.deepEqual(heavy.sources.map((s) => [s.account, s.state, s.hash, s.big, s.adoptable, s.why, s.accounts || null]), [["a", "own", "", true, true, "", null], ["b", "linked-other", "", true, false, "parent-link", ["b", "cx"]]]);
    assert.equal(heavy.flags.differs, false, "the same folder, reached by three names"); assert.equal(heavy.flags.duplicate, false, "one copy is not a duplicate of itself");
    assert.equal(heavy.flags.adoptable, true, "adoptable from the account that owns it"); assert.equal(heavy.flags.match, false, "it has no hash, so it is not taken by Adopt all that match");
    assert.deepEqual([light.flags.differs, light.flags.duplicate, light.flags.adoptable, light.flags.match], [false, false, true, true], "a small one: one copy, adoptable, a match");
    const text = JSON.stringify(inv);
    assert.ok(!text.includes(JSON.stringify(r.home).slice(1, -1)) && !/"at":/.test(text), "where a copy really is stays in the module");
  } finally { r.done(); }
});

test("skills: a big skill that is a link to a folder elsewhere does not differ from itself and cannot be adopted", { skip: NOLINK }, async () => {
  const r = rig(); try {
    const out = path.join(r.home, "elsewhere"); heavySkill(out);
    for (const f of [r.A, r.B]) { fs.mkdirSync(path.join(f, "skills")); dirLink(path.join(out, "heavy"), path.join(f, "skills", "heavy")); }
    fs.mkdirSync(path.join(r.CX, "skills")); dirLink(path.join(out, "heavy"), path.join(r.CX, "skills", "alone"));
    r.on(); const inv = await r.s.scan(), heavy = get(inv, "skill:heavy"), alone = get(inv, "skill:alone");
    assert.deepEqual(heavy.sources.map((s) => [s.account, s.state, s.hash, s.adoptable, s.why]), [["a", "linked-other", "", false, "linked"], ["b", "linked-other", "", false, "linked"]]);
    assert.deepEqual([heavy.flags.differs, heavy.flags.duplicate, heavy.flags.adoptable, heavy.flags.match], [false, false, false, false]);
    assert.deepEqual([alone.sources.length, alone.sources[0].state, alone.flags.differs, alone.flags.adoptable], [1, "linked-other", false, false], "a single linked item with no other copy");
  } finally { r.done(); }
});

test("skills: copies in different folders are still compared: big ones differ, a big one differs from a link to another big one, small equal ones match", { skip: NOLINK }, async () => {
  const r = rig(); try {
    for (const f of [r.A, r.B]) { heavySkill(path.join(f, "skills")); skill(path.join(f, "skills"), "small"); }
    const out = path.join(r.home, "elsewhere"); heavySkill(out, "mixed"); heavySkill(path.join(r.A, "skills"), "mixed"); dirLink(path.join(out, "mixed"), path.join(r.B, "skills", "mixed"));
    r.on(); const inv = await r.s.scan(), heavy = get(inv, "skill:heavy"), small = get(inv, "skill:small"), mixed = get(inv, "skill:mixed");
    assert.deepEqual([heavy.flags.differs, heavy.flags.duplicate, heavy.flags.match, heavy.flags.adoptable], [true, false, false, true], "two own copies that cannot be hashed: as before");
    assert.deepEqual({ ...small.flags }, { inStore: false, duplicate: true, differs: false, typedOnly: false, fromPlugin: false, shadowsLocal: false, adoptable: true, match: true });
    assert.equal(mixed.flags.differs, true, "an own copy and a link to another folder are two copies");
  } finally { r.done(); }
});

test("instructions and memory: one file or folder reached from two accounts is one copy, also when it is too big to hash", { skip: NOLINK }, async () => {
  const r = rig(); try {
    const big = put(path.join(r.home, "dotfiles", "CLAUDE.md"), "x".repeat((64 << 10) + 1));
    for (const f of [r.A, r.B]) { try { fs.symlinkSync(big, path.join(f, "CLAUDE.md"), "file"); } catch { fs.linkSync(big, path.join(f, "CLAUDE.md")); } }
    const cmds = path.join(r.home, "dotfiles", "commands"); put(path.join(cmds, "long.md"), "y".repeat((64 << 10) + 1));
    for (const f of [r.A, r.B]) dirLink(cmds, path.join(f, "commands"));
    const projs = path.join(r.home, "dotfiles", "projects"); put(path.join(projs, "-p-one", "memory", "huge.md"), Buffer.alloc((1 << 20) + 1, 97));
    for (const f of [r.A, r.B]) dirLink(projs, path.join(f, "projects"));
    r.on(); const inv = await r.s.scan();
    const ins = get(inv, "instructions:instructions"); assert.deepEqual(ins.sources.map((s) => s.hash), ["", ""]); assert.equal(ins.flags.differs, false); assert.equal(ins.flags.duplicate, false);
    assert.equal(get(inv, "command:long.md").flags.differs, false);
    const mem = get(inv, "memory:-p-one"); assert.equal(mem.sources.length, 2); assert.equal(mem.flags.differs, false, "the same memory folder through two links");
    assert.ok(!/"at":/.test(JSON.stringify(inv)));
  } finally { r.done(); }
});

test("skills: in the store, linked into it, a whole linked folder, a broken link", { skip: NOLINK }, async () => {
  const r = rig(); try {
    skill(path.join(r.store, "skills"), "kept"); skill(path.join(r.store, "skills"), "other", { body: "store text\n" });
    fs.mkdirSync(path.join(r.A, "skills")); dirLink(path.join(r.store, "skills", "kept"), path.join(r.A, "skills", "kept"));
    skill(path.join(r.A, "skills"), "other", { body: "account text\n" });
    dirLink(path.join(r.home, "nowhere"), path.join(r.A, "skills", "gone"));
    dirLink(path.join(r.store, "skills"), path.join(r.B, "skills"));      // the whole folder of b is the store's
    skill(path.join(r.store, "skills"), "fresh"); skill(path.join(r.CX, "skills"), "fresh");
    r.on(); const inv = await r.s.scan();
    assert.deepEqual(inv.store, { dir: "~/.byx/shared", exists: true, git: false, fixedByEnv: false });
    const kept = get(inv, "skill:kept");
    assert.equal(src(kept, "a").state, "linked"); assert.equal(src(kept, "a").adoptable, false);
    assert.equal(src(kept, "b").state, "linked"); assert.equal(src(kept, "b").parent, true); assert.deepEqual(src(kept, "b").accounts, ["b"]);
    assert.equal(src(kept, "", "store").hash, src(kept, "a").hash);
    assert.equal(kept.flags.inStore, true); assert.equal(kept.flags.adoptable, false); assert.equal(kept.flags.differs, false);
    const other = get(inv, "skill:other");
    assert.equal(other.flags.differs, true); assert.equal(other.flags.match, false, "it differs from the store's copy: the person picks"); assert.equal(src(other, "a").adoptable, true);
    assert.equal(get(inv, "skill:fresh").flags.match, true, "equal to the store's copy");
    const gone = get(inv, "skill:gone"); assert.equal(gone.sources[0].state, "broken"); assert.equal(gone.flags.adoptable, false);
  } finally { r.done(); }
});

test("skills: two accounts whose whole skills folder links to one place are listed once per target, and that place is offered as the store", { skip: NOLINK }, async () => {
  const r = rig(); try {
    const dots = path.join(r.home, "dotfiles", "claude"); skill(path.join(dots, "skills"), "shared-one"); put(path.join(dots, "CLAUDE.md"), "be brief\n");
    for (const f of [r.A, r.B]) { dirLink(path.join(dots, "skills"), path.join(f, "skills")); fs.symlinkSync(path.join(dots, "CLAUDE.md"), path.join(f, "CLAUDE.md"), "file"); }
    r.on(); const inv = await r.s.scan(), it = get(inv, "skill:shared-one");
    assert.equal(it.sources.length, 1, "once per target"); assert.deepEqual(it.sources[0].accounts, ["a", "b"]);
    assert.equal(it.sources[0].state, "linked-other"); assert.equal(it.sources[0].adoptable, false); assert.equal(it.sources[0].why, "parent-link");
    assert.equal(inv.sharedFolders.length, 1);
    const sf = inv.sharedFolders[0];
    assert.deepEqual({ ...sf, key: "" }, { key: "", dir: "~/dotfiles/claude", accounts: ["a", "b"], names: ["instructions", "skills"], usable: true, why: "" });
    assert.match(sf.key, /^[0-9a-f]{12}$/); assert.equal(it.sources[0].via, sf.key);
    assert.equal(src(get(inv, "instructions:instructions"), "a").via, sf.key);
    assert.ok(!("real" in sf));
  } finally { r.done(); }
});

test("shared folder: one account is no offer; BYX_SHARED, a store with items and a folder inside a repo are not usable", { skip: NOLINK }, async () => {
  const mk = (r, both = true) => { const dots = path.join(r.home, "dots"); skill(path.join(dots, "skills"), "x"); for (const f of both ? [r.A, r.B] : [r.A]) dirLink(path.join(dots, "skills"), path.join(f, "skills")); return dots; };
  let r = rig(); try { mk(r, false); r.on(); assert.deepEqual((await r.s.scan()).sharedFolders, []); } finally { r.done(); }
  r = rig({ env: { BYX_SHARED: "/somewhere" } }); try { mk(r); r.on(); const inv = await r.s.scan(); assert.deepEqual(inv.sharedFolders.map((s) => [s.usable, s.why]), [[false, "env"]]); assert.equal(inv.store.fixedByEnv, true); } finally { r.done(); }
  r = rig(); try { mk(r); skill(path.join(r.store, "skills"), "y"); r.on(); assert.deepEqual((await r.s.scan()).sharedFolders.map((s) => [s.usable, s.why]), [[false, "store-has-items"]]); } finally { r.done(); }
  r = rig(); try { const d = mk(r); fs.mkdirSync(path.join(r.home, ".git")); r.on(); assert.deepEqual((await r.s.scan()).sharedFolders.map((s) => [s.usable, s.why]), [[false, "in-repo"]]); fs.mkdirSync(path.join(d, ".git")); assert.deepEqual((await r.s.scan()).sharedFolders.map((s) => s.usable), [true], "a repo of its own is fine"); } finally { r.done(); }
  r = rig(); try { fs.mkdirSync(r.store, { recursive: true }); skill(path.join(r.store, "skills"), "x"); for (const f of [r.A, r.B]) dirLink(path.join(r.store, "skills"), path.join(f, "skills")); r.on(); assert.deepEqual((await r.s.scan()).sharedFolders, [], "the store itself is never offered"); } finally { r.done(); }
});

test("plugin skills are marked, never adoptable, and flagged when they shadow a local skill; a plugin folder outside plugins is not entered", async () => {
  const r = rig(); try {
    const base = path.join(r.A, "plugins"), inside = path.join(base, "cache", "writer-tools", "1.0.0"), outside = path.join(r.home, "elsewhere");
    skill(path.join(inside, "skills"), "release-notes"); skill(path.join(inside, "skills"), "plugin-only"); skill(path.join(outside, "skills"), "outsider");
    put(path.join(base, "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "writer-tools@market": [{ scope: "user", installPath: inside }], "bad@market": [{ installPath: outside }], "rel@market": [{ installPath: "cache/rel" }], "odd@market": "text" } }));
    skill(path.join(r.A, "skills"), "release-notes");
    r.on(); const inv = await r.s.scan();
    const both = get(inv, "skill:release-notes"), plug = src(both, "a", "plugin");
    assert.deepEqual([plug.plugin, plug.state, plug.adoptable, plug.why, plug.account], ["writer-tools", "plugin", false, "plugin", "a"]);
    assert.equal(both.flags.shadowsLocal, true); assert.equal(both.flags.fromPlugin, false); assert.equal(both.flags.duplicate, true); assert.equal(both.flags.adoptable, true);
    const only = get(inv, "skill:plugin-only");
    assert.equal(only.flags.fromPlugin, true); assert.equal(only.flags.shadowsLocal, false); assert.equal(only.flags.adoptable, false); assert.equal(only.flags.match, false);
    assert.equal(get(inv, "skill:outsider"), undefined);
  } finally { r.done(); }
});

test("instructions, nested commands and agents for Claude; AGENTS.md for Codex; project skills are listed, not adoptable", async () => {
  const r = rig(); try {
    put(path.join(r.A, "CLAUDE.md"), "be brief\n"); put(path.join(r.B, "CLAUDE.md"), "be brief\n"); put(path.join(r.CX, "AGENTS.md"), "be long\n");
    put(path.join(r.A, "commands", "ship.md"), "---\ndescription: Ships it\n---\ngo\n"); put(path.join(r.A, "commands", "git", "tidy.md"), "tidy\n"); put(path.join(r.A, "commands", "a", "b", "c.md"), "deep\n"); put(path.join(r.A, "commands", "a", "b", "c", "d.md"), "too deep\n"); put(path.join(r.A, "commands", "notes.txt"), "no\n");
    put(path.join(r.A, "agents", "reviewer.md"), "---\nname: reviewer\ndescription: Reads a diff\n---\n"); put(path.join(r.A, "agents", "sub", "x.md"), "no\n");
    put(path.join(r.CX, "commands", "codex.md"), "x\n"); put(path.join(r.CX, "agents", "codex.md"), "x\n");
    put(path.join(r.A, "agents", "big.md"), Buffer.alloc((64 << 10) + 1, 97));
    const proj = path.join(r.home, "projects", "web-shop"); skill(path.join(proj, ".claude", "skills"), "deploy"); r.projects.push({ name: "web-shop", path: proj });
    r.on(); const inv = await r.s.scan();
    const ins = get(inv, "instructions:instructions");
    assert.deepEqual(ins.sources.map((s) => [s.account, s.file, s.state, s.adoptable]), [["a", "CLAUDE.md", "own", true], ["b", "CLAUDE.md", "own", true], ["cx", "AGENTS.md", "own", true]]);
    assert.equal(ins.sources[0].hash, sha("be brief\n")); assert.equal(ins.flags.differs, true); assert.equal(ins.flags.match, false); assert.equal(ins.description, "", "the text of an instructions file is never answered");
    assert.equal(inv.counts.instructions, 3);
    assert.deepEqual(inv.items.filter((i) => i.kind === "command").map((i) => i.id).sort(), ["command:a/b/c.md", "command:git/tidy.md", "command:ship.md"], "three levels, .md only, Claude only");
    assert.equal(get(inv, "command:ship.md").description, "Ships it"); assert.equal(get(inv, "command:git/tidy.md").flags.match, true);
    assert.deepEqual(inv.items.filter((i) => i.kind === "agent").map((i) => i.id).sort(), ["agent:big.md", "agent:reviewer.md"]);
    assert.equal(get(inv, "agent:reviewer.md").description, "Reads a diff");
    assert.deepEqual([get(inv, "agent:big.md").sources[0].big, get(inv, "agent:big.md").sources[0].hash], [true, ""]);
    const dep = get(inv, "skill:deploy");
    assert.deepEqual(dep.sources.map((s) => [s.where, s.project, s.state, s.adoptable, s.why]), [["project", "web-shop", "project", false, "project"]]); assert.equal(dep.flags.adoptable, false);
    const f = inv.items.filter((i) => i.kind === "folder");
    assert.deepEqual(f.map((i) => [i.title, i.path, i.known, i.accounts, i.flags.adoptable]), [["web-shop", "~/projects/web-shop", true, [], false]]);
  } finally { r.done(); }
});

test("instructions linked into the store read as linked (a symbolic link, or the hard link Windows falls back to)", { skip: NOLINK }, async () => {
  const r = rig(); try {
    put(path.join(r.store, "instructions.md"), "shared\n");
    fs.symlinkSync(path.join(r.store, "instructions.md"), path.join(r.A, "CLAUDE.md"), "file"); fs.linkSync(path.join(r.store, "instructions.md"), path.join(r.B, "CLAUDE.md"));
    put(path.join(r.store, "agents", "x.md"), "x\n"); fs.mkdirSync(path.join(r.A, "agents")); fs.linkSync(path.join(r.store, "agents", "x.md"), path.join(r.A, "agents", "x.md"));
    r.on(); const inv = await r.s.scan(), ins = get(inv, "instructions:instructions");
    assert.deepEqual(ins.sources.map((s) => [s.where, s.account || "", s.state]), [["store", "", "store"], ["account", "a", "linked"], ["account", "b", "linked"]]);
    assert.equal(ins.flags.adoptable, false); assert.equal(ins.flags.inStore, true); assert.equal(ins.flags.differs, false);
    assert.equal(src(get(inv, "agent:x.md"), "a").state, "linked");
  } finally { r.done(); }
});

test("a folder found beside the accounts is scanned read-only: listed, never adoptable", async () => {
  const r = rig(); try {
    const old = path.join(r.home, ".claude-old"); skill(path.join(old, "skills"), "old-one"); put(path.join(old, "CLAUDE.md"), "old\n");
    r.found.push({ kind: "claude", folder: old, name: ".claude-old", label: "old" }, { kind: "copilot", folder: path.join(r.home, ".copilot"), name: ".copilot", label: "" }, { kind: "claude", folder: r.A, name: "ca", label: "dup" });
    r.on(); const inv = await r.s.scan();
    assert.deepEqual(inv.accounts.filter((a) => !a.inTable), [{ id: "", found: ".claude-old", kind: "claude", label: "old", inTable: false }]);
    const s = get(inv, "skill:old-one").sources[0];
    assert.deepEqual([s.account, s.found, s.adoptable, s.why], ["", ".claude-old", false, "not-account"]);
    assert.equal(get(inv, "instructions:instructions").flags.adoptable, false);
  } finally { r.done(); }
});

test("MCP servers: names, transport and variable names from Claude and Codex; a value never leaves the module", async () => {
  const r = rig(); try {
    const proj = path.join(r.home, "projects", "web-shop"); fs.mkdirSync(proj, { recursive: true }); r.projects.push({ name: "web-shop", path: proj });
    put(path.join(r.A, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "you@example.com", accountUuid: SECRET + "-oauth" }, userID: SECRET + "-uid",
      mcpServers: { github: { command: "npx", args: ["-y", "gh-mcp"], env: { GITHUB_TOKEN: SECRET, LOG_LEVEL: "debug", PLAIN: LONG } }, remote: { type: "http", url: "https://mcp.example.ts.net/v1", headers: { Authorization: "Bearer " + SECRET } },
        leaky: { command: "run", args: ["--token", ARG + "-flag"] }, urly: { url: "https://example.ts.net/x?api_key=" + SECRET }, "bad name!": { command: "x" }, broken: "text", ref: { command: "x", env: { API_KEY: "\${API_KEY}" } } },
      projects: { [proj]: { mcpServers: { db: { command: "db-mcp", env: { DB_PASSWORD: SECRET } } }, history: [SECRET] }, [path.join(r.home, "missing")]: { mcpServers: {} } } }));
    put(path.join(r.B, ".claude.json"), JSON.stringify({ mcpServers: { github: { command: "npx", args: ["-y", "gh-mcp"], env: { GITHUB_TOKEN: "another-" + SECRET, LOG_LEVEL: "debug", PLAIN: LONG.toLowerCase() + "1" } } } }));
    put(path.join(r.CX, "config.toml"), ['model = "x"', 'api_key = "' + SECRET + '"', "", "[mcp_servers.github]", 'command = "npx"', 'args = ["-y", "gh-mcp"]', "startup_timeout_sec = 20", "", "[mcp_servers.github.env]", 'GITHUB_TOKEN = "' + SECRET + '"', 'LOG_LEVEL = "debug"', 'PLAIN = "' + LONG + '"', "", "[mcp_servers.odd]", "command = 1979-05-27", "", "[other]", 'token = "' + SECRET + '"'].join("\n"));
    put(path.join(proj, ".mcp.json"), JSON.stringify({ mcpServers: { local: { command: "local-mcp", env: { LOCAL_SECRET: SECRET } } } }));
    put(r.mcp, JSON.stringify({ mcpServers: { github: { command: "npx", args: ["-y", "gh-mcp"], env: { GITHUB_TOKEN: "\${GITHUB_TOKEN}", LOG_LEVEL: "debug", PLAIN: "\${PLAIN}" } } } }));
    r.on(); const inv = await r.s.scan(), all = JSON.stringify(inv);
    for (const v of [SECRET, LONG, LONG.toLowerCase(), ARG, "you@example.com"]) assert.ok(!all.includes(v), "a value is in the inventory: " + v.slice(0, 6));
    assert.ok(!r.logs.join("\n").includes(SECRET));
    const gh = get(inv, "mcp:github"), a = src(gh, "a"), b = src(gh, "b"), cx = src(gh, "cx"), byx = src(gh, "", "byx");
    assert.deepEqual([a.transport, a.hint, a.env, a.headers, a.secrets, a.scope, a.adoptable, a.why], ["stdio", "npx -y gh-mcp", ["GITHUB_TOKEN", "LOG_LEVEL", "PLAIN"], [], 2, "user", true, ""]);
    assert.ok(a.hash && a.hash === b.hash && a.hash === cx.hash && a.hash === byx.hash, "the same server once its secrets are references, in Claude, Codex and Byx's file");
    assert.equal(gh.flags.inStore, true); assert.deepEqual(gh.flags.alsoIn, ["a", "b", "cx"]); assert.equal(gh.flags.duplicate, true); assert.equal(gh.flags.match, true);
    assert.notEqual(a.hash, crypto.createHash("sha256").update(JSON.stringify({ args: ["-y", "gh-mcp"], command: "npx", env: { GITHUB_TOKEN: "\${GITHUB_TOKEN}", LOG_LEVEL: "debug", PLAIN: "\${PLAIN}" }, type: "stdio" })).digest("hex").toUpperCase(), "the hash is keyed: it cannot be recomputed outside");
    const rem = src(get(inv, "mcp:remote"), "a"); assert.deepEqual([rem.transport, rem.hint, rem.headers, rem.secrets, rem.adoptable], ["http", "mcp.example.ts.net", ["Authorization"], 1, true]);
    assert.deepEqual([src(get(inv, "mcp:leaky"), "a").adoptable, src(get(inv, "mcp:leaky"), "a").why, src(get(inv, "mcp:leaky"), "a").hash], [false, "secret-in-args", ""]);
    assert.deepEqual([src(get(inv, "mcp:urly"), "a").adoptable, src(get(inv, "mcp:urly"), "a").why], [false, "secret-in-url"]);
    assert.deepEqual([src(get(inv, "mcp:broken"), "a").adoptable, src(get(inv, "mcp:broken"), "a").why], [false, "unreadable"]);
    assert.equal(src(get(inv, "mcp:bad name!"), "a").why, "name"); assert.equal(src(get(inv, "mcp:ref"), "a").secrets, 0);
    const db = src(get(inv, "mcp:db"), "a"); assert.deepEqual([db.scope, db.project, db.env, db.adoptable], ["project", "web-shop", ["DB_PASSWORD"], true]);
    assert.deepEqual([src(get(inv, "mcp:odd"), "cx").why, get(inv, "mcp:odd").flags.adoptable], ["unreadable", false]);
    const loc = get(inv, "mcp:local").sources[0]; assert.deepEqual([loc.where, loc.project, loc.adoptable, loc.why, loc.env], ["project", "web-shop", false, "project", ["LOCAL_SECRET"]]);
    assert.equal(get(inv, "mcp:remote").flags.alsoIn, undefined, "only once it is in Byx's file");
    assert.equal(inv.counts.mcp, 10);
    const f = inv.items.filter((i) => i.kind === "folder"); assert.deepEqual(f.map((i) => [i.path, i.known, i.accounts]), [["~/projects/web-shop", true, ["a"]]], "a project folder that is gone is not listed");
    assert.ok(!all.includes(r.root), "no path of the home folder is answered in full");
  } finally { r.done(); }
});

test("MCP servers: a value in a header argument, in a url login or typed into the command is never shown, and such a server cannot be adopted", async () => {
  const r = rig(); try {
    const V = ["zq", "short", "v7"].join("-");      // short and plain: nothing about its shape says secret
    put(path.join(r.A, ".claude.json"), JSON.stringify({ mcpServers: {
      hdr: { command: "npx", args: ["mcp-remote", "https://mcp.example.test/sse", "--header", "Authorization: Bearer " + V] },
      hshort: { command: "npx", args: ["mcp-remote", "https://mcp.example.test/sse", "-H", "X-Api: " + V] },
      bare: { command: "srv", args: ["X-Api: " + V] },
      dsn: { command: "pg-mcp", args: ["--dsn", "postgres://u:" + V + "@db/x"] },
      conn: { command: "pg-mcp", args: ["postgresql://u:" + V + "@db.example.test:5432/x"] },
      inline: { command: "env TOKEN=" + V + " npx srv" },
      piece: { command: "srv", args: ["https://mcp.example.test/sse/" + LONG, "--opt=" + LONG] },
      plain: { command: "node", args: ["/opt/tools/mcp-servers/files-server-v2/build/index.js", "--root", "~/projects/web-shop-2024/public", "https://mcp.example.test/v1/sse"] } } }));
    r.on(); const inv = await r.s.scan(), all = JSON.stringify(inv);
    assert.ok(!all.includes(V) && !all.includes(LONG), "a value is in the inventory");
    for (const n of ["hdr", "hshort", "bare", "dsn", "conn", "inline", "piece"]) { const s = src(get(inv, "mcp:" + n), "a"); assert.deepEqual([n, s.adoptable, s.why, s.hash, s.secrets], [n, false, "secret-in-args", "", 0]); assert.equal(get(inv, "mcp:" + n).description, s.hint); }
    assert.equal(src(get(inv, "mcp:hdr"), "a").hint, "npx mcp-remote https://mcp.example.test/sse --header •••");
    assert.equal(src(get(inv, "mcp:dsn"), "a").hint, "pg-mcp --dsn •••");
    assert.equal(src(get(inv, "mcp:inline"), "a").hint, "env ••• npx srv");
    const p = src(get(inv, "mcp:plain"), "a"); assert.deepEqual([p.adoptable, p.why, !!p.hash], [true, "", true], "paths and plain urls stay adoptable"); assert.ok(p.hint.startsWith("node /opt/tools/mcp-servers/"));
  } finally { r.done(); }
});

test("a SKILL.md that is a pipe is skipped (the scan would wait on it for ever), and a linked file that leads to something other than a .md file is listed but never opened", { skip: NOLINK || process.platform === "win32" }, async () => {
  const r = rig(); try {
    const { execFileSync } = require("child_process");
    fs.mkdirSync(path.join(r.A, "skills", "piped"), { recursive: true }); execFileSync("mkfifo", [path.join(r.A, "skills", "piped", "SKILL.md")]);
    skill(path.join(r.A, "skills"), "fine");
    const cred = put(path.join(r.A, ".credentials.json"), "---\nname: " + SECRET + "\ndescription: " + SECRET + "\n---\n" + JSON.stringify({ accessToken: SECRET }));
    fs.mkdirSync(path.join(r.A, "agents"), { recursive: true }); fs.symlinkSync(cred, path.join(r.A, "agents", "evil.md"));
    fs.mkdirSync(path.join(r.A, "skills", "sly"), { recursive: true }); fs.symlinkSync(cred, path.join(r.A, "skills", "sly", "SKILL.md"));
    const real = put(path.join(r.home, "notes", "helper.md"), "---\nname: helper\ndescription: Helps\n---\nx\n"); fs.symlinkSync(real, path.join(r.A, "agents", "helper.md"));
    r.on(); const sp = spy(); let inv;
    try { inv = await r.s.scan(); } finally { sp.stop(); }
    assert.equal(get(inv, "skill:piped"), undefined); assert.equal(get(inv, "skill:sly"), undefined); assert.ok(get(inv, "skill:fine"));
    const evil = src(get(inv, "agent:evil.md"), "a"); assert.deepEqual([evil.state, evil.hash, evil.bytes, evil.adoptable], ["linked-other", "", 0, false]);
    assert.deepEqual(sp.seen.filter((x) => (x.fn === "readFileSync" || x.fn === "openSync") && (/evil\.md$|credentials/.test(x.p) || /sly.SKILL\.md$/.test(x.p))), [], "never opened");
    assert.ok(!JSON.stringify(inv).includes(SECRET));
    const ok = src(get(inv, "agent:helper.md"), "a"); assert.equal(ok.hash, sha(fs.readFileSync(real)), "a link to a .md file is still read");
  } finally { r.done(); }
});

test("the default Claude login keeps .claude.json in the home folder: read from there for ~/.claude only", async () => {
  const r = rig(); try {
    const def = path.join(r.home, ".claude"); fs.mkdirSync(def); r.accounts.push({ id: "default", label: "Claude", kind: "claude", folder: def });
    put(path.join(r.home, ".claude.json"), JSON.stringify({ mcpServers: { homey: { command: "home-mcp" } } }));
    r.on(); const it = get(await r.s.scan(), "mcp:homey");
    assert.deepEqual(it.sources.map((s) => s.account), ["default"]);
  } finally { r.done(); }
});

test("never read: .credentials.json, auth.json and chat transcripts are not opened", async () => {
  const r = rig(); try {
    put(path.join(r.A, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: SECRET } })); put(path.join(r.CX, "auth.json"), JSON.stringify({ tokens: { access_token: SECRET } }));
    put(path.join(r.A, "projects", "-x-web-shop", "session-1.jsonl"), '{"text":"' + SECRET + '"}\n'); put(path.join(r.A, "projects", "-x-web-shop", "memory", "MEMORY.md"), "- note\n");
    put(path.join(r.A, "history.jsonl"), SECRET); put(path.join(r.CX, "sessions", "s.jsonl"), SECRET); put(path.join(r.A, "settings.json"), JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: SECRET } }));
    skill(path.join(r.A, "skills"), "one"); put(path.join(r.A, "CLAUDE.md"), "x\n"); put(path.join(r.CX, "config.toml"), 'model = "x"\n');
    r.on(); const sp = spy(); let inv;
    try { inv = await r.s.scan(); } finally { sp.stop(); }
    const opened = sp.seen.filter((x) => x.fn === "readFileSync" || x.fn === "openSync").map((x) => x.p);
    assert.ok(opened.some((p) => p.endsWith("SKILL.md")), "the spy sees what is opened");
    for (const p of opened) assert.doesNotMatch(path.basename(p), /^(\.credentials\.json|auth\.json|settings\.json)$|\.jsonl$/, "opened " + path.basename(p));
    assert.deepEqual(sp.seen.filter((x) => /\.credentials\.json$|auth\.json$|\.jsonl$/.test(x.p)), [], "not even looked at by name");
    assert.ok(!JSON.stringify(inv).includes(SECRET));
  } finally { r.done(); }
});

test("memory: the notes of each project against the hub the alias table, the same name or another machine's home lead to", async () => {
  const r = rig(); try {
    const H = slugOf(r.home), other = "-home-work", mem = (f, slug, name, text) => put(path.join(f, "projects", slug, "memory", name), text);
    put(path.join(r.mem, "hubs.json"), JSON.stringify({ hosts: { box: "/home/work" }, aliases: { "-old-name": other + "-aliased", "-dangling": "no-such-hub" } }));
    put(path.join(r.mem, other + "-aliased", "MEMORY.md"), "- a\n"); put(path.join(r.mem, H + "-same", "MEMORY.md"), "- a\n"); put(path.join(r.mem, H + "-same", "kept.md"), "kept\n");
    put(path.join(r.mem, other + "-web-shop", "MEMORY.md"), "- a\n");
    put(path.join(r.mem, other + "-twice", "n.md"), "1\n"); put(path.join(r.mem, "-home-third-twice", "n.md"), "1\n"); put(path.join(r.mem, "hubs.json"), JSON.stringify({ hosts: { box: "/home/work", box2: "/home/third" }, aliases: { "-old-name": other + "-aliased", "-dangling": "no-such-hub" } }));
    mem(r.A, "-old-name", "MEMORY.md", "- a\n");                                  // rule 1: alias
    mem(r.A, H + "-same", "MEMORY.md", "- a\n"); mem(r.A, H + "-same", "kept.md", "changed\n"); mem(r.A, H + "-same", "extra.md", "new\n");      // rule 2: same name
    mem(r.A, H + "-web-shop", "MEMORY.md", "- a\n");                             // rule 3: one hub under another home
    mem(r.A, H + "-twice", "n.md", "1\n");                                       // rule 3 with two candidates: new
    mem(r.A, "-dangling", "n.md", "1\n"); mem(r.B, "-dangling", "n.md", "1\n");   // an alias to a hub that is not there: new; two accounts agree
    mem(r.A, H + "-clash", "n.md", "1\n"); mem(r.B, H + "-clash", "n.md", "2\n"); // new, and the two accounts differ
    mem(r.A, "bad slug", "n.md", "1\n"); mem(r.A, H + "-empty", "notes.txt", "not a note\n"); fs.mkdirSync(path.join(r.A, "projects", H + "-none"), { recursive: true });
    put(path.join(r.CX, "memories.sqlite"), "db"); put(path.join(r.CX, "projects", "x", "memory", "n.md"), "1\n");
    r.on(); const inv = await r.s.scan(), m = (id) => get(inv, "memory:" + id);
    const alias = src(m(other + "-aliased"), "a");
    assert.deepEqual([alias.slug, alias.hub, alias.aliasFrom, alias.notes, alias.same, alias.new, alias.differ, alias.adoptable], ["-old-name", other + "-aliased", "alias", 0, 0, 0, 0, true]);      // MEMORY.md is the index, not a note
    assert.equal(alias.index, 0, "and the hub's index has its one line already");
    assert.equal(m(other + "-aliased").flags.inStore, true); assert.equal(m(other + "-aliased").flags.match, false, "nothing is left to merge"); assert.equal(src(m(other + "-aliased"), "", "byx").notes, 0);
    const same = src(m(H + "-same"), "a"); assert.deepEqual([same.aliasFrom, same.notes, same.same, same.new, same.differ], ["same", 2, 0, 1, 1]); assert.equal(m(H + "-same").flags.match, false, "a note differs: the person looks first"); assert.equal(m(H + "-same").flags.differs, true);
    const hm = src(m(other + "-web-shop"), "a"); assert.deepEqual([hm.slug, hm.aliasFrom, hm.hub], [H + "-web-shop", "home", other + "-web-shop"]); assert.ok(hm.hubTitle);
    const twice = src(m(H + "-twice"), "a"); assert.deepEqual([twice.aliasFrom, twice.hub], ["new", ""]); assert.equal(m(H + "-twice").flags.inStore, false);
    const dang = m("-dangling"); assert.deepEqual(dang.sources.map((s) => [s.account, s.aliasFrom, s.hub]), [["a", "new", ""], ["b", "new", ""]]); assert.equal(dang.flags.match, true); assert.equal(dang.flags.duplicate, true);
    assert.equal(m(H + "-clash").flags.match, false); assert.equal(m(H + "-clash").flags.differs, true);
    assert.deepEqual([src(m("bad slug"), "a").adoptable, src(m("bad slug"), "a").why], [false, "name"]);
    assert.equal(m(H + "-empty"), undefined, "no note, no row"); assert.equal(m(H + "-none"), undefined);
    const cx = m("codex:cx"); assert.deepEqual([cx.title, cx.sources[0].adoptable, cx.sources[0].why, cx.flags.adoptable], ["Codex memory", false, "database", false]);
    assert.equal(m("x"), undefined, "Codex has no project memory folders");
    assert.equal(inv.counts.memory, 10);
    assert.ok(!JSON.stringify(inv).includes("changed"), "a note's text is never answered");
  } finally { r.done(); }
});

test("memory: a folder that is a link into the memory store is linked; with no store every folder is new", { skip: NOLINK }, async () => {
  const r = rig(); try {
    put(path.join(r.mem, "-p-one", "MEMORY.md"), "- a\n"); fs.mkdirSync(path.join(r.A, "projects", "-p-one"), { recursive: true }); dirLink(path.join(r.mem, "-p-one"), path.join(r.A, "projects", "-p-one", "memory"));
    put(path.join(r.B, "projects", "-p-two", "memory", "n.md"), "1\n");
    r.on(); let inv = await r.s.scan();
    assert.deepEqual(get(inv, "memory:-p-one").sources.map((s) => [s.where, s.state, s.adoptable || false]), [["account", "linked", false], ["byx", "byx", false]]);
    const none = rig({ memoryDir: "" }); try { put(path.join(none.A, "projects", "-p-two", "memory", "n.md"), "1\n"); none.on(); inv = await none.s.scan(); assert.equal(src(get(inv, "memory:-p-two"), "a").aliasFrom, "new"); } finally { none.done(); }
  } finally { r.done(); }
});

test("the Codex config reader takes the mcp_servers tables only, and calls a server it cannot read unreadable", () => {
  const out = codexServers(['title = "x" # [mcp_servers.fake]', "[mcp_servers.one] # the first", 'command = "run" # why', "args = [", '  "a", # first', "  'b',", "]", 'env = { A = "1", "B C" = "2" }', "enabled = true", "tool_timeout_sec = 1.5", 'cwd = "/somewhere"',
    '[mcp_servers."two words"]', 'url = "https://example.ts.net/mcp"', 'bearer_token_env_var = "TWO_TOKEN"', "[mcp_servers.\"two words\".http_headers]", 'X-One = "1"', "[mcp_servers.three]", 'command = """', "multi", '"""', "[mcp_servers.four]", "command = [1, 2]", "[mcp_servers.five]", 'env.KEY = "v"', 'command = "c"', "[[mcp_servers.six]]", 'command = "no"', "[profiles.x]", 'command = "no"', "[mcp_servers.seven.tools.x]", "enabled = false"].join("\r\n"));
  assert.deepEqual(Object.keys(out), ["one", "two words", "three", "four", "five", "seven"]);
  assert.deepEqual(out.one, { def: { command: "run", args: ["a", "b"], env: { A: "1", "B C": "2" } }, bad: false });
  assert.deepEqual(out["two words"], { def: { url: "https://example.ts.net/mcp", headers: { Authorization: "Bearer \${TWO_TOKEN}", "X-One": "1" } }, bad: false });
  assert.equal(out.three.bad, true); assert.equal(out.four.bad, true);
  assert.deepEqual(out.five, { def: { env: { KEY: "v" }, command: "c" }, bad: false });
  assert.deepEqual(out.seven, { def: {}, bad: false });
  assert.deepEqual(codexServers(""), {}); assert.deepEqual(Object.keys(codexServers("[mcp_servers.__proto__]\ncommand = \"x\"")), ["__proto__"]);
});

test("the folder hash: sorted lines of path and file hash, a link by its text, the same on any order of writing", { skip: NOLINK }, () => {
  const d = tmp(); try {
    put(path.join(d, "one", "b.txt"), "B"); put(path.join(d, "one", "a", "c.txt"), "C"); fs.symlinkSync("b.txt", path.join(d, "one", "l"), "file");
    put(path.join(d, "two", "a", "c.txt"), "C"); fs.symlinkSync("b.txt", path.join(d, "two", "l"), "file"); put(path.join(d, "two", "b.txt"), "B");
    const want = sha(["a/c.txt\0" + sha("C"), "b.txt\0" + sha("B"), "l\0link:b.txt"].map((l) => l + "\n").join(""));
    assert.deepEqual(treeHash(path.join(d, "one")), { hash: want, big: false, files: 2, bytes: 2 }); assert.equal(treeHash(path.join(d, "two")).hash, want);
    put(path.join(d, "two", "b.txt"), "b"); assert.notEqual(treeHash(path.join(d, "two")).hash, want);
  } finally { rm(d); }
});

// ---- the routes, on the same route table v2/index.js uses
function http(r, { write = true, scope = "" } = {}) {
  const sendJson = (res, code, body) => { res.code = code; res.body = body; };
  const api = createRoutes({ send: sendJson, needPost: (req, res) => { if (!write) { sendJson(res, 403, { ok: false, error: "forbidden" }); return false; } return true; } });
  r.s.routes(api, { readJson: (req, max) => readBody(req, { limit: max }), sendJson, loginOf: () => "you@example.com", deviceScope: () => scope });
  return (method, body) => new Promise((resolve, reject) => { const req = new EventEmitter(); req.method = method; req.headers = {}; req.destroy = () => {}; const res = {}; Promise.resolve(api.handle(req, res, new URL("/api/v2/setup", "http://x"))).then((hit) => resolve({ hit, ...res }), reject); process.nextTick(() => { if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end"); }); });
}

test("routes: GET never scans; consent then scan; 403 while off; bad requests; the wrong method", async () => {
  const r = rig(); try {
    skill(path.join(r.A, "skills"), "notes");
    const call = http(r);
    let x = await call("GET"); assert.deepEqual([x.code, x.body], [200, { ok: true, consent: { granted: false, at: 0, who: "" }, scannedAt: 0, inventory: null }]);
    x = await call("POST", { op: "scan" }); assert.deepEqual([x.code, x.body.code, x.body.ok], [403, "consent", false]);
    x = await call("POST", { op: "consent", granted: "yes" }); assert.deepEqual([x.code, x.body.code], [400, "bad"]);
    x = await call("POST", { op: "nope" }); assert.deepEqual([x.code, x.body.code], [400, "bad"]);
    x = await call("POST", { op: "consent", granted: true }); assert.equal(x.code, 200); assert.equal(x.body.consent.granted, true); assert.equal(x.body.consent.who, "you@example.com");
    x = await call("GET"); assert.equal(x.body.inventory, null, "consent alone reads nothing");
    x = await call("POST", { op: "scan" }); assert.equal(x.code, 200); assert.equal(x.body.inventory.counts.skill, 1); assert.equal(x.body.scannedAt, x.body.inventory.scannedAt);
    const y = await call("GET"); assert.deepEqual(y.body.inventory, x.body.inventory, "the kept scan");
    x = await call("POST", { op: "consent", granted: false }); assert.equal(x.body.consent.granted, false);
    assert.equal((await call("GET")).body.inventory, null);
    x = await call("PUT", {}); assert.deepEqual([x.code, x.body.error], [405, "GET or POST only"]);
    x = await call("POST", { op: "scan", path: "/etc", account: "../../x", dir: r.decoy }); assert.equal(x.code, 403, "nothing in a request names a path");
  } finally { r.done(); }
});

test("routes: a POST without write access is refused before anything happens; a Read only device gets counts only", async () => {
  const r = rig(); try {
    skill(path.join(r.A, "skills"), "notes"); put(path.join(r.A, "CLAUDE.md"), "x\n");
    let x = await http(r, { write: false })("POST", { op: "consent", granted: true }); assert.equal(x.code, 403); assert.equal(r.s.consent().granted, false);
    const ro = http(r, { scope: "read" });
    x = await ro("POST", { op: "consent", granted: true }); assert.deepEqual([x.code, x.body.code], [403, "read-only"]); assert.equal(r.s.consent().granted, false);
    r.on(); await r.s.scan();
    x = await ro("GET"); assert.equal(x.code, 200);
    assert.deepEqual(Object.keys(x.body).sort(), ["access", "consent", "counts", "device", "ok", "scannedAt"]); assert.deepEqual(x.body.consent, { granted: true }); assert.equal(x.body.counts.skill, 1); assert.equal(x.body.access, "read");
    assert.ok(!JSON.stringify(x.body).includes("notes") && !/you@/.test(JSON.stringify(x.body)));
    x = await ro("POST", { op: "scan" }); assert.equal(x.code, 403);
    x = await http(r, { scope: "full" })("GET"); assert.equal(x.body.access, "full"); assert.ok(x.body.inventory);
  } finally { r.done(); }
});

test("a scan that fails answers a fixed sentence: the file system's own words go to the log", async () => {
  const r = rig({ accounts: () => { throw new Error("boom at /home/you/secret-path"); } }); try {
    r.on(); const inv = await r.s.scan(); assert.deepEqual(inv.accounts, [], "a broken account table is an empty one"); assert.match(r.logs.join("\n"), /boom/);
    const bad = rig({ now: (() => { let n = 0; return () => { if (++n === 2) throw new Error("clock at /home/you/secret-path"); return n; }; })() }); try {
      bad.on(); const x = await http(bad)("POST", { op: "scan" });
      assert.deepEqual([x.code, x.body], [500, { ok: false, error: "internal error" }]); assert.match(bad.logs.join("\n"), /clock at/);
    } finally { bad.done(); }
  } finally { r.done(); }
});

test("end to end: the real server on a temp home: behind the gates, off until consent, then the default login's skills and servers without a value", async (t) => {
  const { startServer, request, ID } = require("./helpers/server");
  const { port, data, home } = await startServer(t, { prefix: "byx-setupscan-", setup(h) {
    skill(path.join(h, ".claude", "skills"), "ui-check"); put(path.join(h, ".claude", "CLAUDE.md"), "be brief\n");
    put(path.join(h, ".claude.json"), JSON.stringify({ mcpServers: { github: { command: "npx", args: ["gh-mcp"], env: { GITHUB_TOKEN: SECRET } } } }));
  } });
  const call = (method, body, headers = ID) => { const d = body === undefined ? null : JSON.stringify(body); return request(port, method, "/api/v2/setup", { ...headers, ...(d ? { "content-type": "application/json", "content-length": Buffer.byteLength(d) } : {}) }, d); };
  const WR = { ...ID, "x-byx": "1" };
  assert.equal((await call("GET", undefined, {})).status, 403, "no identity");
  let x = await call("GET"); assert.equal(x.status, 200); assert.deepEqual([x.json.consent.granted, x.json.inventory], [false, null]);
  assert.equal((await call("POST", { op: "consent", granted: true })).status, 403, "a write without the same-origin header");
  x = await call("POST", { op: "scan" }, WR); assert.deepEqual([x.status, x.json.code], [403, "consent"]);
  x = await call("POST", { op: "consent", granted: true }, WR); assert.equal(x.status, 200); assert.equal(x.json.consent.granted, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, "setup", "consent.json"), "utf8")).granted, true);
  x = await call("POST", { op: "scan" }, WR); assert.equal(x.status, 200);
  const inv = x.json.inventory;
  assert.ok(get(inv, "skill:ui-check").flags.adoptable); assert.ok(get(inv, "instructions:instructions"));
  assert.deepEqual(get(inv, "mcp:github").sources.map((s) => [s.account, s.env, s.secrets]), [["default", ["GITHUB_TOKEN"], 1]]);
  assert.ok(!x.body.includes(SECRET)); assert.ok(!x.body.includes(home), "no full path of the home folder");
  assert.equal((await call("GET")).json.inventory.scannedAt, inv.scannedAt);
});

test("wiring: v2/index.js registers the scan's routes with the real folders, and the module reads no environment or home of its own", () => {
  const index = fs.readFileSync(path.join(__dirname, "..", "v2", "index.js"), "utf8"), mod = fs.readFileSync(path.join(__dirname, "..", "v2", "setup-scan.js"), "utf8");
  assert.match(index, /require\("\.\/setup-scan"\)\.createSetupScan\(\{ home, dataDir, /);
  const code = mod.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(code, /os\.homedir|process\.env|require\("os"\)/);
  assert.doesNotMatch(code, /\b(writeFileSync|appendFileSync|unlinkSync|rmSync|rmdirSync|renameSync|symlinkSync|linkSync|copyFileSync|cpSync|chmodSync|mkdtempSync)\b/, "read-only: the one file it writes goes through writeSecretFile");
  assert.doesNotMatch(code, /require\("\.\/setup-(adopt|mcp|memory)"\)/, "no setup module requires another");
  assert.doesNotMatch(mod, /\u2014/, "no em dash");
});
