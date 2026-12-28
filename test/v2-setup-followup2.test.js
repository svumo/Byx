// My setup, the second follow-up: "Add to project" asks before it copies a word it cannot tell is safe, a headers helper goes through the command line's rule,
// a big adopt does not hold the server, the store's list counts a big item whole, and a git stopped at its time limit leaves no lock behind.
// Temp folders only, made-up accounts; nothing here touches a real home folder.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process"), crypto = require("crypto");
const { pathToFileURL } = require("url");
const ADOPT = require("../v2/setup-adopt");
const { createSetupAdopt, contentHash } = ADOPT;
const { createSetupMcp } = require("../v2/setup-mcp");
const { createSetupScan, mcpFacts } = require("../v2/setup-scan");
const { createLibrary } = require("../server/library");
const MCPS = require("../server/mcp");

const tmp = (p = "sf2-") => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
const hasGit = (() => { try { cp.execFileSync("git", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const canLink = (() => { const d = tmp(); try { fs.mkdirSync(path.join(d, "a")); fs.symlinkSync(path.join(d, "a"), path.join(d, "l"), process.platform === "win32" ? "junction" : "dir"); return true; } catch { return false; } finally { fs.rmSync(d, { recursive: true, force: true }); } })();
const SKIP = !canLink ? "this PC does not allow links" : !hasGit ? "git is not installed here" : false;
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^BYX_/i.test(k) && !/^GIT_/i.test(k)));
const ref = (n) => "$" + "{" + n + "}";
const DOTS = "\u2022\u2022\u2022";
// made-up values that stand in for passwords, put together from pieces so the repo's own secret scan does not take this file for a leak
const W1 = ["hun", "ter", "2"].join(""), W2 = ["corr", "ect", "horse"].join(""), W3 = ["Win", "ter", "2026", "!"].join("");
const view = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "setupView.js")).href);
const shape = (d) => { const out = []; const walk = (p, rel) => { const st = fs.lstatSync(p); out.push(rel + "|" + (st.isSymbolicLink() ? "l:" + fs.readlinkSync(p) : st.isDirectory() ? "d" : "f:" + st.size + ":" + crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex")) + "|" + (st.mode & 0o777)); if (st.isDirectory() && !st.isSymbolicLink()) for (const n of fs.readdirSync(p).sort()) walk(path.join(p, n), rel + "/" + n); }; walk(d, ""); return out.join("\n"); };

function rig(extra = {}) {
  const root = tmp(), store = path.join(root, "store"), dataDir = path.join(root, "data"), A = path.join(root, "ca"), B = path.join(root, "cb"), decoy = path.join(root, "decoy-home");
  for (const d of [A, B, decoy]) fs.mkdirSync(d, { recursive: true });
  const accounts = () => [{ id: "work", label: "work", kind: "claude", folder: A }, { id: "home", label: "home", kind: "claude", folder: B }];
  let t = 1766534400000; const logs = [], faults = {};
  const s = createSetupAdopt({ home: root, dataDir, accounts, defaultStore: () => store, env: { ...ENV, HOME: decoy, USERPROFILE: decoy }, consent: () => true, now: () => ++t, log: (m) => logs.push(m), faults, ...extra });
  // every rig checks, as it goes, that nothing was made in the home folder the code was told about (HOME and USERPROFILE point at an empty decoy)
  return { root, store, dataDir, A, B, decoy, s, logs, faults, rm: () => { const left = fs.readdirSync(decoy); fs.rmSync(root, { recursive: true, force: true }); assert.deepEqual(left, [], "something was made in the home folder"); } };
}
const skill = (dir, name = "notes") => put(path.join(dir, "SKILL.md"), "---\nname: " + name + "\ndescription: Some notes\n---\nUse the notes.\n");

// ---- 1. "Add to project": a word that cannot be told from a password is asked about, never copied silently and never refused outright
test("Add to project: a command line with a word Byx cannot tell is safe is not copied until the second call says confirm; the answer names the places as dots, never the words", () => {
  const root = tmp(); try {
    const servers = {
      bare: { command: "db-mcp", args: ["root", W3] }, short: { command: "db-mcp", args: ["-u", "root", "-p" + W2] }, line: { command: "db-mcp root " + W3 },
      helper: { url: "https://mcp.example.test/mcp", headersHelper: "get-headers " + W3 },
      box: { command: "docker", args: ["run", "-i", "-p", "8080:80", "tools/fetch:latest"] }, remote: { command: "npx", args: ["mcp-remote", "https://mcp.example.test/sse?v=2"] },
    };
    put(path.join(root, "mcp", "mine.json"), JSON.stringify({ mcpServers: servers }));
    const lib = createLibrary(root), P = path.join(root, "proj"); fs.mkdirSync(P);
    const dest = path.join(P, ".mcp.json"), written = () => (fs.existsSync(dest) ? fs.readFileSync(dest, "utf8") : "");
    const expect = { bare: [1, ["db-mcp", "root", DOTS], []], short: [2, ["db-mcp", "-u", DOTS, DOTS], []], line: [1, ["db-mcp", "root", DOTS], []], helper: [1, [], ["get-headers", DOTS]], box: [1, ["docker", "run", "-i", "-p", DOTS, "tools/fetch:latest"], []], remote: [1, ["npx", "mcp-remote", DOTS], []] };
    for (const [name, [count, line, helper]] of Object.entries(expect)) {
      const r = lib.install("mcp", "mine::" + name, P, "claude");
      assert.deepEqual([r.ok, r.needsConfirm, r.code, r.count, r.line, r.helper], [false, true, "unclear-values", count, line, helper], name);
      assert.match(r.error, count === 1 ? /^This command line has 1 value Byx cannot tell is safe to copy\.$/ : /^This command line has 2 values Byx cannot tell are safe to copy\.$/);
      for (const w of [W2, W3, "8080:80", "?v=2"]) assert.ok(!JSON.stringify(r).includes(w), name + ": a word that is asked about is in the answer");
      assert.equal(written(), "", name + ": nothing is written before the confirm");
      // only the flag itself, and only true, confirms
      for (const opts of [undefined, null, {}, { confirm: "true" }, { confirm: 1 }, { confirmed: true }, "confirm", true]) assert.equal(lib.install("mcp", "mine::" + name, P, "claude", opts).needsConfirm, true, name + " " + JSON.stringify(opts));
      assert.equal(written(), "");
    }
    for (const name of Object.keys(expect)) { const r = lib.install("mcp", "mine::" + name, P, "claude", { confirm: true }); assert.equal(r.ok, true, name); assert.equal(r.needsConfirm, undefined); }
    const saved = JSON.parse(written()).mcpServers;
    assert.deepEqual(saved.bare, servers.bare, "copied as it is, as the person said"); assert.deepEqual(saved.box, servers.box); assert.deepEqual(saved.helper, servers.helper);
    // a word is judged wherever it stands: one at the far end of a very long line is asked about too, and the answer is cut short without a word of it
    put(path.join(root, "mcp", "long.json"), JSON.stringify({ mcpServers: { far: { command: "db-mcp", args: [...Array.from({ length: 400 }, () => "x"), W3] } } }));
    const far = lib.install("mcp", "long::far", P, "claude"); assert.deepEqual([far.ok, far.needsConfirm, far.count, far.line.length], [false, true, 1, 200]);
    assert.ok(!JSON.stringify(far).includes(W3)); assert.equal(JSON.parse(written()).mcpServers.far, undefined);
    // asked once per copy, and the other refusals come first: a server that is already there is not asked about
    const again = lib.install("mcp", "mine::bare", P, "claude"); assert.equal(again.needsConfirm, undefined); assert.match(again.error, /already in this project/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("Add to project: what the rule calls harmless is copied with no question: a package, a path, a port, a flag, a reference, a name with a reference as its value", () => {
  const root = tmp(); try {
    const servers = {
      plain: { command: "npx", args: ["-y", "files-mcp", "--root", "/srv/data"], env: { MODE: "fast" } }, scoped: { command: "npx", args: ["-y", "@scope/files-mcp@1.2.3", "--port", "8080"] },
      box: { command: "docker", args: ["run", "-i", "--rm", "tools/fetch:latest"] }, py: { command: "python", args: ["-m", "tools.server", "--log-level=debug"] },
      head: { command: "npx", args: ["mcp-remote", "https://mcp.example.test/sse", "--header", "Authorization:" + ref("AUTH_HEADER")] }, refd: { command: "db-mcp", args: ["--password", ref("DB_PASSWORD"), "API_KEY=" + ref("API_KEY")] },
      web: { url: "https://mcp.example.test/mcp", headers: { Authorization: "Bearer " + W1 }, headersHelper: "node /srv/tools/headers.js --quiet" }, line: { command: "npx -y files-mcp --root /srv/data" },
    };
    put(path.join(root, "mcp", "ok.json"), JSON.stringify({ mcpServers: servers }));
    const lib = createLibrary(root), P = path.join(root, "proj"); fs.mkdirSync(P);
    for (const name of Object.keys(servers)) { const r = lib.install("mcp", "ok::" + name, P, "claude"); assert.deepEqual([r.ok, r.needsConfirm], [true, undefined], name + ": " + (r.error || "")); assert.equal(MCPS.unclearWords(servers[name]).count, 0, name); }
    const file = fs.readFileSync(path.join(P, ".mcp.json"), "utf8");
    assert.ok(!file.includes(W1), "a header's secret is a reference, as before"); assert.equal(JSON.parse(file).mcpServers.web.headers.Authorization, "Bearer " + ref("AUTHORIZATION"));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("Add to project: what is plainly a secret is still refused, and no confirm gets it copied; a headers helper with one is refused the same way", () => {
  const root = tmp(); try {
    const servers = { flag: { command: "db-mcp", args: ["--pw", W1] }, eq: { command: "db-mcp", args: ["--db-pw=" + W1] }, login: { command: "pg-mcp", args: ["postgres://admin:" + W1 + "@db.example.test/shop"] },
      web: { url: "https://bob:" + W1 + "@mcp.example.test/sse?token=" + W1 }, line: { command: "db-mcp --db-pw=" + W1 }, helper: { url: "https://mcp.example.test/mcp", headersHelper: "get-headers --token " + W1 },
      both: { command: "db-mcp", args: ["--pw", W1, "root", W3] } };
    put(path.join(root, "mcp", "no.json"), JSON.stringify({ mcpServers: servers }));
    const lib = createLibrary(root), P = path.join(root, "proj"); fs.mkdirSync(P);
    for (const name of Object.keys(servers)) for (const opts of [undefined, { confirm: true }]) {
      const r = lib.install("mcp", "no::" + name, P, "claude", opts);
      assert.deepEqual([r.ok, r.needsConfirm], [false, undefined], name + ": refused, not asked"); assert.match(r.error, /^Not added: /);
      assert.ok(!JSON.stringify(r).includes(W1) && !JSON.stringify(r).includes(W3));
    }
    assert.equal(fs.existsSync(path.join(P, ".mcp.json")), false, "nothing was written");
    // a definition that is not in a server's form cannot be judged word by word, so it is not copied at all, with or without the confirm
    const odd = { list: { command: ["db-mcp", "root", W3] }, helper: { url: "https://mcp.example.test/mcp", headersHelper: ["get-headers", W3] }, args: { command: "db-mcp", args: ["root", [W3]] }, argtext: { command: "db-mcp", args: "root " + W3 }, env: { command: "db-mcp", env: { DEEP: { pw: W3 } } }, url: { url: 123, command: "db-mcp", args: ["root", W3] }, none: "db-mcp " + W3 };
    put(path.join(root, "mcp", "odd.json"), JSON.stringify({ mcpServers: odd }));
    for (const name of Object.keys(odd)) for (const opts of [undefined, { confirm: true }]) { const r = lib.install("mcp", "odd::" + name, P, "claude", opts); assert.deepEqual([r.ok, r.needsConfirm], [false, undefined], name); assert.match(r.error, /^Not added: /); assert.ok(!JSON.stringify(r).includes(W3)); }
    assert.equal(fs.existsSync(path.join(P, ".mcp.json")), false);
    // and only the fields a server has are copied: a key Byx does not know stays behind
    put(path.join(root, "mcp", "extra.json"), JSON.stringify({ mcpServers: { plain: { command: "npx", args: ["-y", "files-mcp"], password: W3, notes: { pw: W1 }, env: { RETRIES: 3, MODE: "fast" } } } }));
    assert.equal(lib.install("mcp", "extra::plain", P, "claude").ok, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(P, ".mcp.json"), "utf8")).mcpServers.plain, { command: "npx", args: ["-y", "files-mcp"], env: { RETRIES: 3, MODE: "fast" } });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ---- 2. the headers helper is a command line too
test("a headers helper goes through the command line's rule: a word that could be a password is dots, the scan offers no Adopt, and adopt refuses with the command line's reason", async () => {
  const root = tmp(), data = path.join(root, "data"), mcp = path.join(root, ".byx", "mcp.json"), A = path.join(root, "cw");
  try {
    const PS = 'powershell -NoProfile -ExecutionPolicy Bypass -File "C:\\Users\\you\\tools\\mcp-headers.ps1"';
    const defs = { bare: { url: "https://h.example.test/mcp", headersHelper: "get-headers " + W3 }, shortp: { url: "https://h.example.test/mcp", headersHelper: "get-headers -p" + W2 }, user: { url: "https://h.example.test/mcp", headersHelper: "get-headers -u root" },
      ok: { url: "https://h.example.test/mcp", headersHelper: "node /srv/tools/headers.js --quiet" }, ps: { url: "https://h.example.test/mcp", headersHelper: PS } };
    assert.equal(MCPS.shownServer(defs.bare).headersHelper, "get-headers " + DOTS); assert.equal(MCPS.shownServer(defs.shortp).headersHelper, "get-headers " + DOTS);
    for (const name of ["bare", "shortp", "user"]) {
      const a = MCPS.adoptable(defs[name]); assert.equal(a.code, "secret-in-args", name); assert.match(a.problem, /headers helper/); assert.equal(a.def, undefined);
      const f = mcpFacts(defs[name], "k"); assert.deepEqual([f.why, f.hash], ["secret-in-helper", ""], name + ": the scan offers no Adopt, and says it is the helper");
      assert.ok(!JSON.stringify([a, f]).includes(W2) && !JSON.stringify([a, f]).includes(W3));
    }
    for (const name of ["ok", "ps"]) { const a = MCPS.adoptable(defs[name]); assert.equal(a.problem, undefined, name); assert.equal(a.def.headersHelper, defs[name].headersHelper); assert.equal(mcpFacts(defs[name], "k").why, "", name); }
    assert.equal(MCPS.shownServer(defs.ps).headersHelper, "powershell -NoProfile -ExecutionPolicy Bypass -File C:\\Users\\you\\tools\\mcp-headers.ps1");
    // PowerShell's switches are whole words only: a value glued to a flag is still never shown
    assert.deepEqual(MCPS.argvShown(["tool", "-File" + W1, "-p" + W2, "-NoProfileX"]), ["tool", DOTS, DOTS, DOTS]);
    // an address that is not text is no address: the command line is what would be copied, so it is the command line that is judged
    assert.equal(MCPS.adoptable({ url: 123, command: "db-mcp", args: ["root", W3] }).code, "secret-in-args"); assert.equal(MCPS.adoptable({ url: 123, command: "db-mcp", args: ["serve"] }).problem, undefined);
    // a helper on a command server is never copied at all (headers are an address's thing), so it holds nothing back
    assert.equal(MCPS.adoptable({ command: "node", args: ["x.js"], headersHelper: "get-headers " + W3 }).def.headersHelper, undefined === 1 ? "" : "get-headers " + W3);
    assert.equal(MCPS.toClaude(MCPS.adoptable({ command: "node", args: ["x.js"], headersHelper: "get-headers " + W3 }).def).headersHelper, undefined);
    // end to end: the map and the adopt agree, and the word is nowhere
    put(path.join(A, ".claude.json"), JSON.stringify({ mcpServers: defs }));
    const accounts = () => [{ id: "work", label: "work", kind: "claude", folder: A }];
    const scan = createSetupScan({ home: root, dataDir: data, accounts, mcpFile: () => mcp, env: {} }); scan.setConsent(true, "you");
    const inv = await scan.scan(), src = (n) => inv.items.find((i) => i.id === "mcp:" + n).sources[0];
    for (const w of [W2, W3]) assert.ok(!JSON.stringify(inv).includes(w));
    assert.deepEqual([src("bare").adoptable, src("bare").why], [false, "secret-in-helper"]); assert.match((await view()).whyWords(src("bare")), /^Its headers helper command has a value that could be a password or a key\./); assert.deepEqual([src("ok").adoptable, src("ps").adoptable], [true, true]);
    const logs = [], m = createSetupMcp({ home: root, dataDir: data, accounts, mcpFile: () => mcp, termsDir: path.join(root, "terms"), env: {}, consent: () => true, log: (x) => logs.push(x) });
    for (const name of ["bare", "shortp", "user"]) assert.throws(() => m.adopt([{ account: "work", name, scope: "user" }], "you"), (e) => e.status === 400 && /headers helper/.test(e.message + " " + e.code) && !/Winter|horse/.test(e.message), name);
    assert.equal(fs.existsSync(mcp), false, "nothing was copied");
    m.adopt([{ account: "work", name: "ps", scope: "user" }], "you");
    assert.equal(JSON.parse(fs.readFileSync(mcp, "utf8")).mcpServers.ps.headersHelper, PS);
    for (const t of [fs.readFileSync(mcp, "utf8"), JSON.stringify(m.view()), logs.join("\n")]) for (const w of [W2, W3]) assert.ok(!t.includes(w));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ---- 3. a big adopt does not hold the server
// a skill near the size that matters: ~96 MB in four files and 1,200 small ones. Without git here: git is another process, so it never held the server.
function heavySkill(dir) {
  skill(dir, "heavy");
  const b = Buffer.alloc(24 << 20); for (let i = 0; i < b.length; i += 4096) b.writeUInt32LE(i, i);
  for (let i = 0; i < 4; i++) { b.writeUInt32LE(i + 1, 8); put(path.join(dir, "blobs", "b" + i + ".bin"), b); }
  for (let i = 0; i < 1200; i++) put(path.join(dir, "data", "part" + (i % 12), "f" + i + ".txt"), "row " + i + "\n");
  put(path.join(dir, "bin", "run.sh"), Buffer.concat([Buffer.from("#!/bin/sh\n"), Buffer.alloc((1 << 20) + 5, 0x23)])); fs.chmodSync(path.join(dir, "bin", "run.sh"), 0o755);
}
test("adopting a big skill does not hold the server: a timer keeps ticking through the hashing, the copy, the check and the link, and through Undo", { skip: !canLink && "this PC does not allow links", timeout: 170000 }, async () => {
  const r = rig({ git: false }); try {
    const dir = path.join(r.A, "skills", "heavy"); heavySkill(dir);
    const before = shape(r.A), h0 = contentHash(dir, ADOPT.ADOPT_CAP).hash;
    const watch = () => { const w = { ticks: 0, max: 0, long: [], last: Date.now(), t0: Date.now() }; const gap = () => { const n = Date.now(), g = n - w.last; w.max = Math.max(w.max, g); if (g > 150) w.long.push(g); w.last = n; }; w.timer = setInterval(() => { gap(); w.ticks++; }, 5); w.stop = () => { clearInterval(w.timer); gap(); w.ms = Date.now() - w.t0; return w; }; return w; };
    const holds = (w, what) => {
      // The code yields every 20 ms. Asked here with room for a busy computer: a tick in every 100 ms on average, and never 300 ms without one (in one go the old
      // code gave two ticks in two seconds). On Windows each write of the journal runs icacls and waits for it (server/secure-file.js): a few waits of that kind per
      // change, whatever the item's size, so there the long waits are counted and not timed.
      console.log("# big " + what + ": " + w.ms + " ms, " + w.ticks + " ticks, longest wait " + w.max + " ms, waits over 150 ms: " + JSON.stringify(w.long));
      // A slow Windows computer waits longer for each icacls: 44 ticks in 16 s and ten long waits were seen with nothing wrong. The old code's two ticks in two seconds still fail.
      // The number of long waits grows with the time too: 31 in 17 s were seen on a slow GitHub machine that did the same in 4 s and two waits on another day.
      assert.ok(w.ticks >= w.ms / (process.platform === "win32" ? 400 : 100), what + ": the timer ticked " + w.ticks + " times in " + w.ms + " ms");
      if (process.platform === "win32") { assert.ok(w.long.length <= Math.max(20, w.ms / 400), what + ": " + w.long.length + " long waits: " + JSON.stringify(w.long)); assert.ok(w.max < 3000, what + ": the longest wait was " + w.max + " ms"); }
      else assert.ok(w.max < 300, what + ": the longest wait between two ticks was " + w.max + " ms of " + w.ms + " ms");
    };
    let w = watch(); const out = await r.s.adopt([{ item: "skill:heavy", account: "work" }], "you"); holds(w.stop(), "adopt");
    assert.deepEqual(out.problems, []); assert.deepEqual(out.result.map((x) => x.outcome), ["adopted"]);
    const copy = path.join(r.store, "skills", "heavy");
    assert.ok(fs.lstatSync(dir).isSymbolicLink()); assert.equal(contentHash(copy, ADOPT.ADOPT_CAP).hash, h0, "the store's copy is the same, file for file");
    if (process.platform !== "win32") assert.equal(fs.statSync(path.join(copy, "bin", "run.sh")).mode & 0o700, 0o700, "a big file copied in pieces can still be run");
    // the store's list says how many files the item has, not where the cheap hash stopped
    const item = (await r.s.view()).items.find((i) => i.id === "skill:heavy");
    assert.deepEqual([item.files, item.big, item.over, item.hash], [1206, true, undefined, ""]);
    w = watch(); const u = await r.s.undo(out.op, "you"); holds(w.stop(), "undo");
    assert.deepEqual(u.problems, []); assert.equal(shape(r.A), before, "byte for byte as before"); assert.equal(fs.existsSync(copy), false);
    assert.deepEqual(fs.readdirSync(r.decoy), []);
  } finally { r.rm(); }
});

test("the pieces keep every check: a big file swapped for a link while the copy runs is not followed, and what was copied goes again", { skip: SKIP || (process.platform === "win32" && "Windows has no open-without-following") }, async () => {
  const r = rig(); try {
    const dir = path.join(r.A, "skills", "notes"); skill(dir);
    const big = put(path.join(dir, "big.bin"), Buffer.alloc((1 << 20) + 9, 7)), secret = put(path.join(r.root, "outside.txt"), Buffer.alloc((1 << 20) + 9, 7));
    // the file is swapped for a link to a file outside after the folder was hashed: in the old one-go code nothing could come between; here the open refuses the link
    const real = fs.readdirSync; let armed = true;
    fs.readdirSync = function (p, o) { const out = real.call(fs, p, o); if (armed && String(p) === dir && r.swapNow) { armed = false; fs.rmSync(big); fs.symlinkSync(secret, big); } return out; };
    try {
      r.swapNow = false; const h = contentHash(dir, ADOPT.ADOPT_CAP); assert.equal(h.big, false);
      // the first listing is the plan's hash; the swap is made at the copy's listing
      let seen = 0; const real2 = fs.readdirSync; fs.readdirSync = function (p, o) { if (String(p) === dir && ++seen === 3) r.swapNow = true; return real2.call(fs, p, o); };
      const out = await r.s.adopt([{ item: "skill:notes", account: "work" }], "you");
      assert.equal(out.result.length, 0); assert.equal(out.problems.length, 1, JSON.stringify(out));
      assert.match(out.problems[0].error, /^it could not be copied into the store: /, "the open refused the link");
      assert.equal(fs.existsSync(path.join(r.store, "skills", "notes")), false, "no copy is left in the store");
      assert.ok(fs.lstatSync(dir).isDirectory(), "the account's folder was not touched"); assert.ok(fs.lstatSync(big).isSymbolicLink());
    } finally { fs.readdirSync = real; }
  } finally { r.rm(); }
});

// ---- 4. the store's own list counts a big item whole
test("the store's list: an item over the cheap limit is counted whole by name, and past adopt's own limit it says so (over) and stops", { skip: SKIP }, async () => {
  const r = rig(); try {
    const dir = path.join(r.A, "skills", "atlas"); skill(dir, "atlas"); for (let i = 0; i < 320; i++) put(path.join(dir, "data", "part" + (i % 8), "f" + i + ".txt"), "row " + i + "\n");
    skill(path.join(r.A, "skills", "small"), "small");
    const out = await r.s.adopt([{ item: "skill:atlas", account: "work" }, { item: "skill:small", account: "work" }], "you"); assert.deepEqual(out.problems, []);
    // put into the store by hand, past what adopt takes: counted up to the limit, and marked
    const huge = path.join(r.store, "skills", "huge"); skill(huge, "huge"); fs.mkdirSync(path.join(huge, "d")); for (let i = 0; i < 5010; i++) fs.writeFileSync(path.join(huge, "d", "f" + i), "");
    const items = (await r.s.view()).items, by = (id) => items.find((i) => i.id === id);
    assert.deepEqual([by("skill:atlas").files, by("skill:atlas").big, by("skill:atlas").over], [321, true, undefined]);
    assert.deepEqual([by("skill:small").files, by("skill:small").big, by("skill:small").over], [1, undefined, undefined]); assert.ok(by("skill:small").hash);
    assert.deepEqual([by("skill:huge").files, by("skill:huge").big, by("skill:huge").over], [5000, true, true]);
    const V = await view();
    assert.equal(V.sizeWords({ files: 321, bytes: 5120, big: true }), "321 files, 5 KB");
    assert.equal(V.sizeWords({ files: 5001, bytes: 3 * 1048576, big: true, over: true }), "5,000+ files, 3.0+ MB"); assert.equal(V.sizeWords({ files: 37, bytes: 201 * 1048576, big: true, over: true }), "37+ files, 201.0+ MB");
    assert.equal(V.sizeWords({ files: 5001, bytes: 65, big: true, over: true }), "5,000+ files", "a size that had hardly begun when the count stopped is not said");
  } finally { r.rm(); }
});

// ---- 5. a git stopped at its time limit leaves no lock behind
test("a git add or commit stopped at its time limit: the index.lock it left in the store is removed, nothing was changed, and the next adopt works", { skip: SKIP }, async () => {
  for (const cmd of ["add", "commit"]) {
    const r = rig(); try {
      skill(path.join(r.A, "skills", "first")); const dir = skill(path.join(r.A, "skills", "notes")) && path.join(r.A, "skills", "notes");
      assert.deepEqual((await r.s.adopt([{ item: "skill:first", account: "work" }], "you")).problems, []);      // the store and its repo are there now
      const lock = path.join(r.store, ".git", "index.lock"), before = shape(path.join(r.A, "skills", "notes"));
      r.faults.gitTimeout = cmd;
      const out = await r.s.adopt([{ item: "skill:notes", account: "work" }], "you");
      assert.equal(out.result.length, 0, cmd); assert.match(out.problems[0].error, /the store could not record this, so nothing was changed/);
      assert.equal(fs.existsSync(lock), false, cmd + ": the lock that git left is gone");
      assert.ok(r.logs.some((l) => /index\.lock it left in the store was removed/.test(l)));
      assert.ok(fs.lstatSync(dir).isDirectory()); assert.equal(shape(dir), before, "the account's folder is as it was"); assert.equal(fs.existsSync(path.join(r.store, "skills", "notes")), false);
      delete r.faults.gitTimeout;
      const ok = await r.s.adopt([{ item: "skill:notes", account: "work" }], "you");
      assert.deepEqual(ok.problems, [], cmd + ": the store takes changes again"); assert.ok(fs.lstatSync(dir).isSymbolicLink());
      assert.equal(cp.execFileSync("git", ["-C", r.store, "status", "--porcelain"], { encoding: "utf8" }).trim(), "", "and its history is whole");
    } finally { r.rm(); }
  }
});

test("a lock that is not that git's own is left alone: one that was there as the call began (old or new), one in a .git that is a link, one where .git is a file that names another place", { skip: SKIP || (process.platform === "win32" && "a link to a folder is a junction there") }, async () => {
  const r = rig(); try {
    skill(path.join(r.A, "skills", "first")); skill(path.join(r.A, "skills", "notes"));
    assert.deepEqual((await r.s.adopt([{ item: "skill:first", account: "work" }], "you")).problems, []);
    const gd = path.join(r.store, ".git"), lock = path.join(gd, "index.lock"), old = new Date(Date.now() - 3600e3);
    // someone else's git holds the lock (made an hour ago)
    fs.writeFileSync(lock, ""); fs.utimesSync(lock, old, old);
    r.faults.gitTimeout = "add";
    const out = await r.s.adopt([{ item: "skill:notes", account: "work" }], "you");
    assert.equal(out.result.length, 0); assert.equal(fs.existsSync(lock), true, "an older lock is not Byx's to remove");
    const now = new Date(); fs.utimesSync(lock, now, now);
    await r.s.adopt([{ item: "skill:notes", account: "work" }], "you");
    assert.equal(fs.existsSync(lock), true, "nor one that was there as the call began, however new it is");
    fs.rmSync(lock);
    // .git is a link to a folder somewhere else: nothing behind it is touched
    const elsewhere = path.join(r.root, "elsewhere.git"); fs.renameSync(gd, elsewhere); fs.symlinkSync(elsewhere, gd, "dir");
    await r.s.adopt([{ item: "skill:notes", account: "work" }], "you");
    assert.equal(fs.existsSync(path.join(elsewhere, "index.lock")), true, "a lock behind a link is left alone");
    // .git is a file that names another place (as a linked worktree has): the same
    fs.rmSync(gd); fs.rmSync(path.join(elsewhere, "index.lock")); fs.writeFileSync(gd, "gitdir: " + elsewhere + "\n"); fs.writeFileSync(path.join(elsewhere, "index.lock"), "");
    await r.s.adopt([{ item: "skill:notes", account: "work" }], "you");
    assert.equal(fs.existsSync(path.join(elsewhere, "index.lock")), true, "a lock in the place a .git file names is left alone");
    assert.ok(!r.logs.some((l) => /index\.lock it left in the store was removed/.test(l)));
  } finally { r.rm(); }
});

// a stand-in git on the PATH: "add" (or the command named in the file "hang") makes the lock a real git makes and then never ends; everything else is the real git
function slowGit(root) {
  const bin = path.join(root, "bin"), real = cp.execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  put(path.join(bin, "git"), "#!/bin/sh\nhang=$(cat '" + path.join(root, "hang") + "' 2>/dev/null)\nfor a in \"$@\"; do\n  if [ -n \"$hang\" ] && [ \"$a\" = \"$hang\" ]; then\n    [ \"$hang\" = add ] && : > '" + path.join(root, "store", ".git", "index.lock") + "'\n    [ -f '" + path.join(root, "foreign") + "' ] && sleep 1 && : > '" + path.join(root, "store", ".git", "index.lock") + "'\n    exec sleep 60\n  fi\ndone\nexec '" + real + "' \"$@\"\n");
  fs.chmodSync(path.join(bin, "git"), 0o755);
  return bin;
}
test("a real git stopped at its time limit (a stand-in that never ends): the call answers, the lock it made is removed, and a lock that appears while a git that only reads is stopped is left alone", { skip: SKIP || (process.platform === "win32" && "the stand-in is a shell script") }, async () => {
  const r = rig({}); try {
    const bin = slowGit(r.root);      // every git call of this store is given 4 seconds here (faults.gitMs) in place of 15 seconds, or 3 minutes for an add or a commit
    const s = createSetupAdopt({ home: r.root, dataDir: r.dataDir, accounts: () => [{ id: "work", label: "work", kind: "claude", folder: r.A }], defaultStore: () => r.store, env: { ...ENV, PATH: bin + path.delimiter + process.env.PATH, HOME: r.decoy, USERPROFILE: r.decoy }, consent: () => true, log: (m) => r.logs.push(m), faults: { gitMs: 4000 } });
    skill(path.join(r.A, "skills", "first")); skill(path.join(r.A, "skills", "notes"));
    assert.deepEqual((await s.adopt([{ item: "skill:first", account: "work" }], "you")).problems, []);
    const lock = path.join(r.store, ".git", "index.lock"), dir = path.join(r.A, "skills", "notes");
    fs.writeFileSync(path.join(r.root, "hang"), "add");
    const t0 = Date.now(), out = await s.adopt([{ item: "skill:notes", account: "work" }], "you");
    assert.ok(Date.now() - t0 < 20000, "the call came back at the time limit"); assert.equal(out.result.length, 0); assert.match(out.problems[0].error, /the store could not record this/);
    assert.equal(fs.existsSync(lock), false, "the lock the stopped git made is gone"); assert.ok(r.logs.some((l) => /index\.lock it left in the store was removed/.test(l)));
    assert.ok(fs.lstatSync(dir).isDirectory(), "the account was not touched");
    // a git that only reads (status) is stopped while someone else's git takes the lock: that lock is not Byx's, and it stays
    fs.writeFileSync(path.join(r.root, "hang"), "status"); fs.writeFileSync(path.join(r.root, "foreign"), ""); r.logs.length = 0;
    const out2 = await s.adopt([{ item: "skill:notes", account: "work" }], "you");
    assert.equal(out2.result.length, 0, "git itself refuses while the lock is held"); assert.equal(fs.existsSync(lock), true, "someone else's lock is left alone");
    assert.ok(r.logs.some((l) => /git status failed/.test(l)), "the reading git was stopped at its time limit"); assert.ok(!r.logs.some((l) => /index\.lock it left in the store was removed/.test(l))); assert.ok(fs.lstatSync(dir).isDirectory());
    fs.rmSync(path.join(r.root, "hang")); fs.rmSync(path.join(r.root, "foreign")); fs.rmSync(lock);
    assert.deepEqual((await s.adopt([{ item: "skill:notes", account: "work" }], "you")).problems, [], "the next adopt works"); assert.ok(fs.lstatSync(dir).isSymbolicLink());
  } finally { r.rm(); }
});

test("removing a folder in steps never walks into a folder that was swapped for a link meanwhile", { skip: !canLink && "this PC does not allow links" }, () => {
  const d = tmp(); try {
    const tree = path.join(d, "tree"), victim = path.join(d, "victim");
    put(path.join(tree, "a", "one.txt"), "1"); put(path.join(tree, "b", "two.txt"), "2"); put(path.join(victim, "keep.txt"), "keep"); put(path.join(victim, "sub", "keep2.txt"), "keep");
    const g = ADOPT.removeInSteps(tree); g.next();      // the folder is listed; now something else swaps a folder inside it for a link
    for (const n of ["a", "b"]) { fs.rmSync(path.join(tree, n), { recursive: true, force: true }); fs.symlinkSync(victim, path.join(tree, n), process.platform === "win32" ? "junction" : "dir"); }
    for (;;) if (g.next().done) break;
    assert.equal(fs.existsSync(tree), false, "the folder is gone");
    assert.equal(fs.readFileSync(path.join(victim, "keep.txt"), "utf8"), "keep"); assert.equal(fs.readFileSync(path.join(victim, "sub", "keep2.txt"), "utf8"), "keep");
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

