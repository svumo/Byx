// My setup, the follow-up to 2.7.0 and 2.7.1: a big skill can be adopted, a plain password after a flag on an MCP command line is never shown or copied,
// and the older Library list shows a command line by the same rule as the map. Temp folders only, made-up accounts; nothing here touches a real home folder.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process"), crypto = require("crypto");
const { pathToFileURL } = require("url");
const ADOPT = require("../v2/setup-adopt");
const { createSetupAdopt, contentHash } = ADOPT;
const { createSetupMcp } = require("../v2/setup-mcp");
const SCAN = require("../v2/setup-scan");
const { createSetupScan, mcpFacts, treeHash } = SCAN;
const { createLibrary } = require("../server/library");
const MCPS = require("../server/mcp");

const tmp = (p = "sfu-") => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
const hasGit = (() => { try { cp.execFileSync("git", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const canLink = (() => { const d = tmp(); try { fs.mkdirSync(path.join(d, "a")); fs.symlinkSync(path.join(d, "a"), path.join(d, "l"), process.platform === "win32" ? "junction" : "dir"); return true; } catch { return false; } finally { fs.rmSync(d, { recursive: true, force: true }); } })();
const SKIP = !canLink ? "this PC does not allow links" : !hasGit ? "git is not installed here" : false;
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^BYX_/i.test(k) && !/^GIT_/i.test(k)));
const ref = (n) => "$" + "{" + n + "}";
const DOTS = "\u2022\u2022\u2022";
// made-up values that stand in for passwords, put together from pieces so the repo's own secret scan does not take this file for a leak
const W1 = ["hun", "ter", "2"].join(""), W2 = ["corr", "ect", "horse"].join(""), W3 = ["open", "sesame"].join("-");
const view = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "setupView.js")).href);
// every path under a folder with its kind, bytes and mode
const shape = (d) => { const out = []; const walk = (p, rel) => { const st = fs.lstatSync(p); out.push(rel + "|" + (st.isSymbolicLink() ? "l:" + fs.readlinkSync(p) : st.isDirectory() ? "d" : "f:" + st.size + ":" + crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex")) + "|" + (st.mode & 0o777)); if (st.isDirectory() && !st.isSymbolicLink()) for (const n of fs.readdirSync(p).sort()) walk(path.join(p, n), rel + "/" + n); }; walk(d, ""); return out.join("\n"); };

function rig() {
  const root = tmp(), store = path.join(root, "store"), dataDir = path.join(root, "data"), A = path.join(root, "ca"), B = path.join(root, "cb"), decoy = path.join(root, "decoy-home");
  for (const d of [A, B, decoy]) fs.mkdirSync(d, { recursive: true });
  const accounts = () => [{ id: "work", label: "work", kind: "claude", folder: A }, { id: "home", label: "home", kind: "claude", folder: B }];
  let t = 1766534400000;
  const s = createSetupAdopt({ home: root, dataDir, accounts, defaultStore: () => store, env: { ...ENV, HOME: decoy, USERPROFILE: decoy }, consent: () => true, now: () => ++t });
  const scan = createSetupScan({ home: root, dataDir, accounts, storeDir: () => store, mcpFile: () => path.join(root, ".byx", "mcp.json"), env: {} });
  scan.setConsent(true, "you");
  return { root, store, dataDir, A, B, decoy, s, scan, rm: () => fs.rmSync(root, { recursive: true, force: true }) };
}
// a skill over the scan's cap (200 files, 2 MB) and far under adopt's: 320 files in nested folders, one of 3 MB
function bigSkill(dir) {
  put(path.join(dir, "SKILL.md"), "---\nname: atlas\ndescription: A big one\n---\nUse the atlas.\n");
  for (let i = 0; i < 320; i++) put(path.join(dir, "data", "part" + (i % 8), "f" + i + ".txt"), "row " + i + "\n");
  const b = Buffer.alloc(3 << 20); for (let i = 0; i < b.length; i += 4096) b.writeUInt32LE(i, i);
  put(path.join(dir, "blob.bin"), b);
  fs.mkdirSync(path.join(dir, "empty"));
}
const src = (inv, id, account) => inv.items.find((i) => i.id === id).sources.find((s) => s.where === "account" && s.account === account);

// ---- 1. a big skill
test("the two size limits: the scan compares up to 200 files and 2 MB, adopt takes up to 5,000 files and 200 MB, and both modules name the same adopt limit", () => {
  assert.deepEqual(ADOPT.ADOPT_CAP, { files: 5000, bytes: 200 * 1024 * 1024 });
  assert.deepEqual(SCAN.ADOPT_CAP, ADOPT.ADOPT_CAP);
});

test("the content hash reads a file piece by piece and says the same as one read; a folder's hash is the scan's own", () => {
  const d = tmp(); try {
    const b = crypto.randomBytes(300 * 1024 + 7), f = put(path.join(d, "one.bin"), b);
    assert.equal(contentHash(f, ADOPT.ADOPT_CAP).hash, crypto.createHash("sha256").update(b).digest("hex").toUpperCase());
    put(path.join(d, "sk", "SKILL.md"), "x\n"); put(path.join(d, "sk", "lib", "a.bin"), b); put(path.join(d, "sk", "lib", "zero"), "");
    assert.equal(contentHash(path.join(d, "sk")).hash, treeHash(path.join(d, "sk")).hash);
    assert.equal(contentHash(path.join(d, "sk")).bytes, b.length + 2);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test("a big skill: the scan does not hash it, still counts it whole, and offers Adopt; adopt copies it, checks the whole copy and links it; Undo puts the folder back byte for byte", { skip: SKIP }, async () => {
  const r = rig(); try {
    const dir = path.join(r.A, "skills", "atlas"); bigSkill(dir);
    const s0 = src(await r.scan.scan(), "skill:atlas", "work");
    assert.deepEqual([s0.hash, s0.big, s0.files, s0.adoptable, s0.why], ["", true, 322, true, ""], "not compared, and counted whole");
    assert.ok(s0.bytes > 3 << 20);
    const before = shape(r.A), h0 = contentHash(dir, ADOPT.ADOPT_CAP);
    assert.equal(h0.big, false); assert.equal(h0.files, 322); assert.equal(contentHash(dir).big, true, "over the scan's cap");
    const out = await r.s.adopt([{ item: "skill:atlas", account: "work" }], "you");
    assert.deepEqual(out.problems, []); assert.deepEqual(out.result.map((x) => x.outcome), ["adopted"]);
    assert.ok(fs.lstatSync(dir).isSymbolicLink(), "the account's folder is a link now");
    const copy = path.join(r.store, "skills", "atlas");
    assert.equal(contentHash(copy, ADOPT.ADOPT_CAP).hash, h0.hash, "the store's copy is the same, file for file");
    assert.equal(fs.realpathSync(dir), fs.realpathSync(copy));
    assert.ok(fs.statSync(path.join(copy, "empty")).isDirectory());
    // the scan stays honest about a copy it did not hash: one copy now (the link and the store are one place), so nothing differs, and nothing is called the same
    const it = (await r.scan.scan()).items.find((i) => i.id === "skill:atlas");
    assert.equal(it.flags.differs, false); assert.equal(it.flags.duplicate, false); assert.equal(it.flags.match, false);
    assert.equal(it.sources.find((x) => x.where === "store").hash, "");
    const op = out.history.find((o) => o.op === out.op); assert.equal(op.undoable, true);
    const u = await r.s.undo(out.op, "you"); assert.deepEqual(u.problems, []);
    assert.equal(shape(r.A), before, "byte for byte as before");
    assert.equal(fs.existsSync(copy), false, "the store's copy went with the undo");
    assert.deepEqual(fs.readdirSync(r.decoy), []);
  } finally { r.rm(); }
});

test("a big skill in two accounts: an unhashed copy is never called the same; the second adopt hashes both and links to the one copy", { skip: SKIP }, async () => {
  const r = rig(); try {
    bigSkill(path.join(r.A, "skills", "atlas")); bigSkill(path.join(r.B, "skills", "atlas"));
    const it = (await r.scan.scan()).items.find((i) => i.id === "skill:atlas");
    assert.equal(it.flags.differs, true, "two copies the scan could not compare count as different"); assert.equal(it.flags.match, false);
    const one = await r.s.adopt([{ item: "skill:atlas", account: "work" }], "you"), two = await r.s.adopt([{ item: "skill:atlas", account: "home" }], "you");
    assert.deepEqual([one.result[0].outcome, two.result[0].outcome], ["adopted", "linked"]);
    assert.deepEqual(fs.readdirSync(path.join(r.store, "skills")), ["atlas"]);
    // one byte changed at the end of 3 MB is seen: the whole item is hashed at adopt time, not its first part
    const C = path.join(r.root, "cc"); bigSkill(path.join(C, "skills", "atlas")); const blob = path.join(C, "skills", "atlas", "blob.bin"), fd = fs.openSync(blob, "r+"); fs.writeSync(fd, "!", fs.statSync(blob).size - 1); fs.closeSync(fd);
    assert.notEqual(contentHash(path.join(C, "skills", "atlas"), ADOPT.ADOPT_CAP).hash, contentHash(path.join(r.store, "skills", "atlas"), ADOPT.ADOPT_CAP).hash);
  } finally { r.rm(); }
});

test("reading a file for its hash: a link is not followed, a pipe is not waited for, and a file over its room is not read to the end", { skip: process.platform === "win32" && "Windows has no open-without-following here" }, () => {
  const d = tmp(); try {
    const real = put(path.join(d, "real.txt"), "x".repeat(1000)), ln = path.join(d, "ln"); fs.symlinkSync(real, ln, "file");
    assert.equal(ADOPT.shaFile(real).bytes, 1000);
    assert.throws(() => ADOPT.shaFile(ln), (e) => e.code === "ELOOP" || e.code === "EMLINK", "what stands where a file was listed is a link now: not read");
    assert.throws(() => ADOPT.shaFile(real, 999), (e) => e.code === "EBIG"); assert.throws(() => ADOPT.shaFile(d), (e) => e.code === "EODD" || e.code === "EISDIR");
    let fifo = path.join(d, "pipe"); try { cp.execFileSync("mkfifo", [fifo]); } catch { fifo = ""; }
    if (fifo) assert.throws(() => ADOPT.shaFile(fifo), (e) => e.code === "EODD", "a pipe answers at once that it is no file");
    // folders count too: a tree of empty folders is over the limit, for the hash and for the scan alike
    put(path.join(d, "sk", "SKILL.md"), "x"); for (let i = 0; i < 6; i++) fs.mkdirSync(path.join(d, "sk", "d" + i));
    assert.equal(contentHash(path.join(d, "sk"), { files: 5, bytes: 1 << 20 }).big, true); assert.equal(contentHash(path.join(d, "sk"), { files: 7, bytes: 1 << 20 }).big, false);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test("a link inside a big skill is copied as a link and never followed; a relative link that leaves the skill is refused", { skip: SKIP || (process.platform === "win32" && "a link inside a skill is refused on Windows") }, async () => {
  const r = rig(); try {
    const dir = path.join(r.A, "skills", "atlas"); bigSkill(dir);
    const outside = put(path.join(r.root, "outside", "private.txt"), "not part of the skill\n");
    fs.symlinkSync(outside, path.join(dir, "data", "abs-link"), "file");
    const h = contentHash(dir, ADOPT.ADOPT_CAP); assert.equal(h.links, 1);
    const out = await r.s.adopt([{ item: "skill:atlas", account: "work" }], "you"); assert.deepEqual(out.problems, []);
    const copied = path.join(r.store, "skills", "atlas", "data", "abs-link");
    assert.ok(fs.lstatSync(copied).isSymbolicLink()); assert.equal(fs.readlinkSync(copied), outside);
    const tracked = cp.execFileSync("git", ["-C", r.store, "ls-files", "-s", "skills/atlas/data/abs-link"], { encoding: "utf8", env: ENV });
    assert.match(tracked, /^120000 /, "the store's history holds the link, not the file behind it");
    // a relative link that leaves the skill is refused, big or not
    const d2 = path.join(r.B, "skills", "atlas"); bigSkill(d2); fs.symlinkSync(path.join("..", "..", "..", "outside", "private.txt"), path.join(d2, "rel-link"), "file");
    const no = await r.s.adopt([{ item: "skill:atlas", account: "home" }], "you");
    assert.match(no.problems[0].error, /link to a file outside itself/); assert.ok(!fs.lstatSync(d2).isSymbolicLink());
  } finally { r.rm(); }
});

test("over adopt's limit: the scan says why and the map has no Adopt; adopt itself refuses with the same limit; one file over 64 KB the same", { skip: SKIP }, async () => {
  const r = rig(); try {
    const V = await view();
    const vast = path.join(r.A, "skills", "vast"); put(path.join(vast, "SKILL.md"), "---\nname: vast\n---\nx\n");
    for (let i = 0; i < 5001; i++) { if (i % 500 === 0) fs.mkdirSync(path.join(vast, "d" + i / 500)); fs.writeFileSync(path.join(vast, "d" + Math.floor(i / 500), "f" + i), ""); }
    put(path.join(r.A, "agents", "long.md"), "x".repeat(64 * 1024 + 1)); put(path.join(r.A, "CLAUDE.md"), "y".repeat(64 * 1024 + 1));
    bigSkill(path.join(r.A, "skills", "atlas"));
    const inv = await r.scan.scan(), state = shape(r.A);
    const cases = [["skill:vast", "too-big", /over 5,000 files or 200 MB/], ["agent:long.md", "too-big-file", /over 64 KB/], ["instructions:instructions", "too-big-file", /over 64 KB/]];
    for (const [id, why, words] of cases) {
      const it = inv.items.find((i) => i.id === id), s = it.sources.find((x) => x.account === "work");
      assert.deepEqual([s.adoptable, s.why, it.flags.adoptable], [false, why, false], id);
      assert.match(V.whyWords(s), words, id); assert.match(V.whyWords(s), /^It is too big to adopt/);
      assert.deepEqual(V.rowActions(it, [], inv).adopt, [], id + ": no Adopt on the row");
      assert.ok(V.rowTags(it, inv).some((t) => t.text === "Not adoptable"), id);
      const out = await r.s.adopt([{ item: id, account: "work" }], "you");
      assert.match(out.problems[0].error, words, id + ": adopt refuses with the same limit"); assert.match(out.problems[0].error, /^it is too big to adopt/);
    }
    const atlas = inv.items.find((i) => i.id === "skill:atlas");
    assert.equal(V.rowActions(atlas, [], inv).adopt.length, 1, "a big skill under the limit keeps its Adopt"); assert.equal(V.whyWords(atlas.sources[0]), "");
    assert.equal(shape(r.A), state, "a refusal changes nothing");
  } finally { r.rm(); }
});

// ---- 2. a plain word after a flag whose name says secret
const KEY = Buffer.alloc(32, 3);
const FLAGS = ["--pw", "--pass", "--password", "--db-password", "--token", "--secret", "--key", "--api-key", "--apikey", "--auth", "--credential", "--db-pw", "--passphrase", "--access-token", "-password", "--otp"];
test("a command line: the word after a flag whose name says password, token, key, secret, auth or credential is dots, in both spellings, whatever the word looks like", () => {
  for (const flag of FLAGS) for (const word of [W1, W2, W3, "admin", "12345"]) {
    for (const args of [[flag, word], [flag + "=" + word], ["serve", flag, word, "--port", "8080"]]) {
      const def = { command: "x-mcp", args }, shown = [MCPS.safeHint(def), mcpFacts(def, KEY).hint, MCPS.describe("x", def, {}).hint, JSON.stringify(MCPS.shownServer(def))];
      for (const t of shown) { assert.ok(t.includes(DOTS), args.join(" ") + " -> " + t); if (word.length > 5) assert.ok(!t.includes(word), args.join(" ") + " -> " + t); else assert.ok(!new RegExp("[ =]" + word + "(\\s|\"|$)").test(t), args.join(" ") + " -> " + t); }
    }
  }
  assert.equal(MCPS.safeHint({ command: "x-mcp", args: ["serve", "--pw", W1, "--port", "8080"] }), "x-mcp serve --pw " + DOTS + " --port 8080");
  assert.equal(MCPS.safeHint({ command: "x-mcp", args: ["--password=" + W1] }), "x-mcp " + DOTS);
  assert.equal(MCPS.safeHint({ command: "x-mcp --pw " + W1 }), "x-mcp --pw " + DOTS, "a command typed as one line");
  assert.equal(MCPS.safeHint({ command: "x-mcp", args: ["PW=" + W1] }), "x-mcp " + DOTS);
});
test("a command line: a login inside an address is never shown", () => {
  for (const a of ["postgres://admin:" + W1 + "@db.example.test/shop", "https://bob:" + W1 + "@mcp.example.test/sse", "--dsn=mysql://root:" + W1 + "@h/db", "redis://:" + W1 + "@cache.example.test:6379"]) {
    const def = { command: "x-mcp", args: [a] }, f = mcpFacts(def, KEY);
    for (const t of [MCPS.safeHint(def), f.hint, JSON.stringify(MCPS.shownServer(def))]) assert.ok(!t.includes(W1), a.replace(W1, "<pw>") + " -> " + t);
    assert.equal(f.why, "secret-in-args"); assert.equal(MCPS.adoptable(def).code, "secret-in-args");
  }
  const web = { url: "https://bob:" + W1 + "@mcp.example.test/sse" };
  assert.equal(MCPS.safeHint(web), "mcp.example.test"); assert.ok(!JSON.stringify(MCPS.shownServer(web)).includes(W1)); assert.equal(mcpFacts(web, KEY).why, "secret-in-url"); assert.equal(MCPS.adoptable(web).code, "secret-in-url");
});
test("a command line: what a review found: a value that looks like a flag, a quoted value in a command typed as one line, a word of letters and digits after any flag, secrets after ? and #", () => {
  const P4 = ["p4ss", "w0rd"].join(""), none = (t, w, what) => assert.ok(!t.includes(w), what + " -> " + t);
  for (const def of [{ command: "x-mcp", args: ["--password", "--" + W1] }, { command: "x-mcp", args: ["--mode", W1] }, { command: "x-mcp", args: ["--code=" + P4] }, { command: "x-mcp", args: ["run", "--env", "PAT=" + W1] }, { command: "x-mcp", args: ["LEVEL=" + W1] },
    { command: "x-mcp", args: ["--pat", W2] }, { command: "x-mcp", args: ["--psk", W2] }, { command: "x-mcp", args: ["--jwt=" + W2] }, { command: "x-mcp", args: ["--pswd", W2] }]) {
    const secret = [W1, W2, P4].find((w) => JSON.stringify(def).includes(w));
    for (const t of [MCPS.safeHint(def), mcpFacts(def, KEY).hint, JSON.stringify(MCPS.shownServer(def))]) none(t, secret, def.args.join(" ").replace(secret, "<pw>"));
    assert.equal(MCPS.adoptable(def).code, "secret-in-args"); assert.equal(mcpFacts(def, KEY).why, "secret-in-args");
  }
  const quoted = { command: 'srv --password "' + W2 + ' battery staple"' }, open = { command: "srv --password '" + W2 + " battery staple" };
  for (const def of [quoted, open]) for (const t of [MCPS.safeHint(def), mcpFacts(def, KEY).hint, MCPS.shownServer(def).command]) { none(t, W2, "one line"); none(t, "battery", "one line"); none(t, "staple", "one line"); assert.ok(t.startsWith("srv ")); }
  assert.equal(MCPS.safeHint(quoted), "srv --password " + DOTS);
  assert.equal(MCPS.safeHint({ command: '"C:\\Program Files\\nodejs\\node.exe" server.js' }), "C:\\Program Files\\nodejs\\node.exe server.js", "a quoted path with a space is one word, and readable");
  for (const url of ["https://h.example.test/mcp?pw=" + W1, "https://h.example.test/mcp#pw=" + W1, "https://h.example.test/mcp?a=1&otp=" + W1, "https:\\\\admin:" + W1 + "@db.example.test/x", "postgres://admin:pa/" + W1 + "@db.example.test"]) {
    assert.equal(MCPS.adoptable({ url }).code, "secret-in-url", url.replace(W1, "<pw>")); assert.equal(mcpFacts({ url }, KEY).why, "secret-in-url");
    for (const t of [MCPS.safeHint({ url }), mcpFacts({ url }, KEY).hint, JSON.stringify(MCPS.shownServer({ url })), MCPS.safeHint({ command: "x-mcp", args: [url] }), JSON.stringify(MCPS.shownServer({ command: "x-mcp", args: [url] }))]) none(t, W1, url.replace(W1, "<pw>"));
  }
  assert.equal(MCPS.shownServer({ url: "https://mcp.example.test/v1/sse?mode=fast" }).url, "https://mcp.example.test/v1/sse?" + DOTS, "what follows ? is never shown, secret or not");
  assert.equal(MCPS.shownServer({ url: "https://mcp.example.test/v1/sse" }).url, "https://mcp.example.test/v1/sse");
  // what stays readable after a flag: a word, a number, a version, a path, a host
  for (const args of [["--transport", "stdio"], ["--mode", "fast"], ["--retries", "3"], ["--release", "1.2.3"], ["--root", "/srv/data2"], ["--host", "db1.example.test:5432"], ["--no-auth", "--port", "8080"]]) assert.equal(MCPS.safeHint({ command: "x-mcp", args }), "x-mcp " + args.join(" "));
});
test("a command line: flags that are no secret stay readable, and a reference after a secret flag is shown as the reference it is", () => {
  for (const c of [["x-mcp", "--port", "8080"], ["x-mcp", "--host", "localhost:5432"], ["x-mcp", "--transport=stdio"], ["x-mcp", "--root", "/srv/data"], ["x-mcp", "--verbose", "serve"], ["x-mcp", "--api-key", ref("SERVICE_VALUE")], ["x-mcp", "--password=" + ref("DB_LOGIN_VALUE")], ["x-mcp", "--pw", ref("STORE_VALUE")]]) {      // (reference names without the word itself: the code scanner reads a name like that as a password being hashed)
    const def = { command: c[0], args: c.slice(1) };
    assert.equal(MCPS.safeHint(def), c.join(" ")); assert.equal(mcpFacts(def, KEY).hint, c.join(" ")); assert.equal(mcpFacts(def, KEY).why, ""); assert.deepEqual(MCPS.adoptable(def).def.args, c.slice(1));
    assert.deepEqual(MCPS.shownServer(def).args, c.slice(1));
  }
});
test("adopt: the value after a secret-named long flag becomes a named reference, as an env secret does; the value is nowhere", () => {
  const a = MCPS.adoptable({ command: "db-mcp", args: ["serve", "--pw", W1, "--api-key=" + W2, "--port", "5432", "--db-password", W3], env: { MODE: "fast" } });
  assert.deepEqual(a.def.args, ["serve", "--pw", ref("PW"), "--api-key=" + ref("API_KEY"), "--port", "5432", "--db-password", ref("DB_PASSWORD")]);
  assert.deepEqual(a.needsEnv.slice().sort(), ["API_KEY", "DB_PASSWORD", "PW"]); assert.deepEqual(a.def.env, { MODE: "fast" });
  for (const w of [W1, W2, W3]) assert.ok(!JSON.stringify(a).includes(w));
  // an env variable of the same name keeps its own reference, and two values never share one name
  const both = MCPS.adoptable({ command: "db-mcp", args: ["--token", W1], env: { TOKEN: W2 } });
  assert.deepEqual([both.def.args, both.def.env], [["--token", ref("TOKEN_ARG")], { TOKEN: ref("TOKEN") }]);
  assert.deepEqual(MCPS.adoptable({ command: "db-mcp", args: ["--key", W1, "--key", W2, "--key=" + W1] }).def.args, ["--key", ref("KEY"), "--key", ref("KEY_ARG"), "--key=" + ref("KEY")]);
  const three = MCPS.adoptable({ command: "db-mcp", args: ["--token", W1], env: { TOKEN: W2, TOKEN_ARG: W3 } });
  assert.deepEqual(three.def.args, ["--token", ref("TOKEN_ARG_2")], "never a name the server already uses for another value");
  // a value that is plainly no secret is not swapped for a variable: the server is refused, as it was
  for (const args of [["--auth", "true"], ["--token", "none"], ["--key", "/srv/keys/id"], ["--pw="], ["--pw=", W1]]) assert.equal(MCPS.adoptable({ command: "x-mcp", args }).code, "secret-in-args", args.join(" ").replace(W1, "<pw>"));
  // a flag that only holds such a word is given no reference: its value is dots and the server is refused, so nothing harmless is swapped for a variable
  for (const args of [["--max-tokens", "4096"], ["--key-file", "/srv/keys/a.pem"], ["--keyboard", "us"], ["--pwd", W1], ["--session-id", W1], ["--author", "you"]]) { const a2 = MCPS.adoptable({ command: "x-mcp", args }); assert.equal(a2.code, "secret-in-args", args.join(" ")); assert.ok(!MCPS.safeHint({ command: "x-mcp", args }).includes(args[1])); }
  // what cannot be named stays refused: a short flag, a word on its own, a switch that takes no value, a command typed as one line
  for (const args of [["-p", W1], ["-p" + W1], [W1 + "!"], ["--no-auth", W1], ["--skip-token-check", W1]]) assert.equal(MCPS.adoptable({ command: "db-mcp", args }).code, "secret-in-args", args.join(" ").replace(W1, "<pw>"));
  assert.equal(MCPS.adoptable({ command: "db-mcp --pw " + W1 }).code, "secret-in-args");
  assert.ok(MCPS.adoptable({ command: "db-mcp", args: ["--no-auth", "serve"] }).code, "a switch is not given a reference in place of the next word");
});
test("the scan and the adopt agree: such a server is adoptable, shows dots, counts the value as one that becomes a reference, and after the adopt nothing is left to adopt", async () => {
  const root = tmp(), data = path.join(root, "data"), mcp = path.join(root, ".byx", "mcp.json"), A = path.join(root, "cw");
  try {
    const V = await view();
    put(path.join(A, ".claude.json"), JSON.stringify({ mcpServers: { db: { command: "db-mcp", args: ["--pw", W1, "--user-token=" + W2] }, pg: { command: "pg-mcp", args: ["postgres://admin:" + W3 + "@db.example.test/shop"] }, plain: { command: "x-mcp", args: ["--port", "8080"] } } }));
    const accounts = () => [{ id: "work", label: "work", kind: "claude", folder: A }];
    const scan = createSetupScan({ home: root, dataDir: data, accounts, mcpFile: () => mcp, env: {} }); scan.setConsent(true, "you");
    const inv = await scan.scan(), answered = JSON.stringify(inv);
    for (const w of [W1, W2, W3]) assert.ok(!answered.includes(w), "the value is in the inventory the page gets");
    const db = inv.items.find((i) => i.id === "mcp:db"), s = db.sources[0];
    assert.deepEqual([s.adoptable, s.why, s.secrets, s.hint], [true, "", 2, "db-mcp --pw " + DOTS + " " + DOTS]);
    assert.deepEqual([inv.items.find((i) => i.id === "mcp:pg").sources[0].adoptable, inv.items.find((i) => i.id === "mcp:pg").sources[0].why], [false, "secret-in-args"]);
    assert.equal(inv.items.find((i) => i.id === "mcp:plain").sources[0].secrets, 0);
    const logs = [], m = createSetupMcp({ home: root, dataDir: data, accounts, mcpFile: () => mcp, termsDir: path.join(root, "terms"), env: {}, consent: () => true, log: (x) => logs.push(x) });
    const out = m.adopt([{ account: "work", name: "db", scope: "user" }], "you");
    const file = fs.readFileSync(mcp, "utf8"), saved = JSON.parse(file).mcpServers.db;
    assert.deepEqual(saved.args, ["--pw", ref("PW"), "--user-token=" + ref("USER_TOKEN")]);
    for (const t of [file, JSON.stringify(out), JSON.stringify(m.view()), logs.join("\n"), ...fs.readdirSync(path.join(data, "setup")).map((f) => fs.readFileSync(path.join(data, "setup", f), "utf8"))]) for (const w of [W1, W2]) assert.ok(!t.includes(w), "the value was kept somewhere");
    const row = m.view().servers.find((x) => x.name === "db");
    assert.deepEqual(row.needsEnv.slice().sort(), ["PW", "USER_TOKEN"]); assert.equal(row.hint, "db-mcp --pw " + ref("PW") + " --user-token=" + ref("USER_TOKEN"));
    const inv2 = await scan.scan(), db2 = inv2.items.find((i) => i.id === "mcp:db");
    assert.equal(db2.sources.find((x) => x.where === "byx").hash, db2.sources.find((x) => x.where === "account").hash, "the adopted copy and the account's entry say the same");
    assert.deepEqual(V.rowActions(db2, [], inv2).adopt, [], "nothing left to adopt");
    assert.equal(fs.readFileSync(path.join(A, ".claude.json"), "utf8").includes(W1), true, "the account's own file is as it was");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ---- 3. the Library's older list
test("the Library's list shows an MCP server's command line by the map's rule: a word that could be a password is dots, in the description and in the server it hands the page", () => {
  const root = tmp(); try {
    const servers = { flag: { command: "db-mcp", args: ["--pw", W1] }, eq: { command: "db-mcp", args: ["--db-pw=" + W1] }, word: { command: "db-mcp", args: ["serve", W3 + "!"] }, short: { command: "db-mcp", args: ["-u", "root", "-p" + W2] },
      line: { command: "db-mcp --password " + W2 }, login: { command: "pg-mcp", args: ["postgres://admin:" + W1 + "@db.example.test/shop"] }, web: { url: "https://bob:" + W1 + "@mcp.example.test/sse?token=" + W1, headers: { Authorization: "Bearer " + W1 } }, line2: { command: "db-mcp --db-pw=" + W1 },
      plain: { command: "npx", args: ["-y", "files-mcp", "--root", "/srv/data"], env: { MODE: "fast" } } };
    put(path.join(root, "mcp", "claude-user.json"), JSON.stringify({ mcpServers: servers }));
    const lib = createLibrary(root), r = lib.scan(), blob = JSON.stringify(r);
    for (const w of [W1, W2, W3]) assert.ok(!blob.includes(w), "a value is in what the Library page gets");
    for (const [name, def] of Object.entries(servers)) assert.equal(r.items.find((i) => i.id === "claude-user::" + name).description, MCPS.safeHint(def), name + ": one rule, the shared safe hint");
    const by = (n) => r.items.find((i) => i.id === "claude-user::" + n);
    assert.equal(by("flag").description, "db-mcp --pw " + DOTS); assert.equal(by("plain").description, "npx -y files-mcp --root /srv/data"); assert.equal(by("web").description, "mcp.example.test");
    assert.deepEqual(by("plain").server, { command: "npx", args: ["-y", "files-mcp", "--root", "/srv/data"], env: { MODE: DOTS } });
    assert.deepEqual(by("short").server.args, ["-u", DOTS, DOTS]); assert.equal(by("line").server.command, "db-mcp --password " + DOTS);
    // adding one to a project (the Library's own older rule, not the map's): a value after a flag that names a secret, in a login or in a command typed as one line is never written
    const P = path.join(root, "proj"); fs.mkdirSync(P);
    for (const name of ["flag", "eq", "login", "web", "line2"]) assert.equal(lib.install("mcp", "claude-user::" + name, P, "claude").ok, false, name + " is refused");
    assert.equal(lib.install("mcp", "claude-user::plain", P, "claude").ok, true, "a plain server is still added");
    assert.ok(!fs.readFileSync(path.join(P, ".mcp.json"), "utf8").includes(W1), "a value was written into the project's file");
    // and what the Library always took is still taken: a query that is no secret, a port pair, a reference in a header argument
    put(path.join(root, "mcp", "ok.json"), JSON.stringify({ mcpServers: { remote: { command: "npx", args: ["mcp-remote", "https://mcp.example.test/sse?v=2"] }, box: { command: "docker", args: ["run", "-i", "-p", "8080:80", "tools/fetch:latest"] }, head: { command: "npx", args: ["mcp-remote", "https://mcp.example.test/sse", "--header", "Authorization:" + ref("AUTH_HEADER")] } } }));
    // (a word the rule cannot call harmless, such as the query or the port pair, is asked about first and copied on the confirm: test/v2-setup-followup2.test.js)
    assert.equal(lib.install("mcp", "ok::head", P, "claude").ok, true, "head");
    for (const name of ["remote", "box"]) { assert.equal(lib.install("mcp", "ok::" + name, P, "claude").needsConfirm, true, name + " is asked about, not refused"); assert.equal(lib.install("mcp", "ok::" + name, P, "claude", { confirm: true }).ok, true, name); }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
