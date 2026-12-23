// Claude memory screen backend (v2/claude-memory.js): the store (git-backed notes, conflict refusal, index upkeep) and its HTTP routes.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto");
const { execFileSync } = require("child_process");
const { EventEmitter } = require("events");
const { createClaudeMemory, createClaudeMemoryStore, hubTitle, frontMatter, sha, MAX_NOTE } = require("../v2/claude-memory");

const HUB = "C--Users-you-Documents-github-myapp";
const note = (name, description, body = "body") => `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  type: project\n---\n\n${body}\n`;
const g = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", ...args], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
function seed(t, { git = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmem-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, HUB)); fs.mkdirSync(path.join(dir, "named-hub"));
  fs.writeFileSync(path.join(dir, HUB, "usage-guard.md"), note("Usage guard", "how the guard works", "alpha"));
  fs.writeFileSync(path.join(dir, HUB, "ship-flow.md"), note("Ship flow", "how to ship", "beta needle"));
  fs.writeFileSync(path.join(dir, HUB, "MEMORY.md"), "- [Usage guard](usage-guard.md) - how the guard works\n- [Ship flow](ship-flow.md) - how to ship\n");
  fs.writeFileSync(path.join(dir, "named-hub", "one.md"), note("One", "x"));
  fs.mkdirSync(path.join(dir, ".tools")); fs.writeFileSync(path.join(dir, ".tools", "x.md"), "hidden");
  if (git) { g(dir, "init", "-q", "-b", "main"); g(dir, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A"); g(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "seed"); }
  return dir;
}
const store = (dir, o = {}) => createClaudeMemoryStore({ dir, ...o });

test("hubTitle and frontMatter: readable names, tolerant parsing", () => {
  assert.equal(hubTitle("C--Users-you-Documents-github-myapp"), "myapp");
  assert.match(hubTitle("C--Users-you"), /^Home folder/);
  assert.match(hubTitle("C--Users-you-Documents-github"), /^GitHub folder/);
  assert.equal(hubTitle("C--Users-you-AppData-Roaming-Claude-scratch-workspaces-x"), "Scratch workspace");
  // A user name with a hyphen is only understood when its home folder is known (this machine, or a host in hubs.json); otherwise the name is one word.
  const homes = ["C--Users-jane-doe"];
  assert.equal(hubTitle("C--Users-jane-doe-Documents-github-Example-Control-app", homes), "Example-Control-app");
  assert.match(hubTitle("C--Users-jane-doe", homes), /^Home folder/);
  assert.equal(hubTitle("C--Users-you-Documents-github-myapp", homes), "myapp", "a known home does not break the one-word fallback");
  assert.equal(hubTitle("C--Users-jane-doer-Documents-github-x", homes), "doer Documents github x", "a longer name that merely starts the same is not taken for the known home: it falls back to the readable path");
  assert.equal(hubTitle("named-hub"), "named-hub");
  assert.equal(hubTitle("C--Windows-System32"), "System32 (sessions started in C:\\Windows\\System32)");
  assert.equal(hubTitle("C--wt-xt-trust-live"), "wt xt trust live");
});

test("hubTitle on Linux: -home-<user>, /root and /srv hubs get readable names; the Windows names stay as they were", () => {
  assert.match(hubTitle("-home-you"), /^Home folder/);
  assert.equal(hubTitle("-home-you-projects-myapp"), "myapp", "~/projects, ~/src, ~/github and ~/Documents/github are projects roots");
  assert.equal(hubTitle("-home-you-src-my-tool"), "my-tool");
  assert.equal(hubTitle("-home-you-github-myapp"), "myapp");
  assert.equal(hubTitle("-home-you-Documents-github-myapp"), "myapp");
  assert.match(hubTitle("-home-you-projects"), /^Projects folder/); assert.match(hubTitle("-home-you-src"), /^src folder/); assert.match(hubTitle("-home-you-github"), /^GitHub folder/);
  assert.match(hubTitle("-home-you-Documents-github"), /^GitHub folder/);
  assert.equal(hubTitle("-home-you-notes-2026"), "notes 2026", "any other folder under home: the path with spaces");
  // root's home is /root
  assert.match(hubTitle("-root"), /^Home folder/);
  assert.equal(hubTitle("-root-projects-myapp"), "myapp");
  assert.equal(hubTitle("-rootfs-x"), "rootfs x", "a folder that only starts with root is not root's home");
  // /srv, /tmp and other absolute folders
  assert.match(hubTitle("-srv"), /^Server data folder/);
  assert.equal(hubTitle("-srv-byx-app"), "srv byx app");
  assert.equal(hubTitle("-tmp-claude-1000-scratch"), "Scratch workspace"); assert.equal(hubTitle("-var-tmp-x"), "Scratch workspace");
  assert.equal(hubTitle("-opt-tools"), "opt tools");
  // a user name with a hyphen, known from this machine or hubs.json (slugOf("/home/jane-doe") is "-home-jane-doe")
  const homes = ["-home-jane-doe"];
  assert.equal(hubTitle("-home-jane-doe-projects-Example-app", homes), "Example-app");
  assert.match(hubTitle("-home-jane-doe", homes), /^Home folder/);
  assert.equal(hubTitle("-home-jane-doe-projects-Example-app"), "doe projects Example app", "unknown: the user name is one word, as on Windows");
  // the Windows rules are untouched by the Linux ones
  assert.equal(hubTitle("C--Users-you-projects-x"), "projects x", "~/projects is a Linux projects root only");
  assert.equal(hubTitle("C--Users-you-Documents-github-myapp", ["-home-you"]), "myapp");
  assert.equal(hubTitle("-home-you-AppData-x"), "Scratch workspace");
});

test("hubTitle on macOS: -Users-<user> is the home folder; ~/Developer, ~/code and the Linux roots are projects roots; macOS temp folders are scratch", () => {
  assert.match(hubTitle("-Users-you"), /^Home folder/);
  assert.equal(hubTitle("-Users-you-Developer-myapp"), "myapp");
  assert.equal(hubTitle("-Users-you-code-my-tool"), "my-tool");
  assert.equal(hubTitle("-Users-you-projects-myapp"), "myapp"); assert.equal(hubTitle("-Users-you-src-x"), "x"); assert.equal(hubTitle("-Users-you-github-x"), "x");
  assert.equal(hubTitle("-Users-you-Documents-github-myapp"), "myapp");
  assert.match(hubTitle("-Users-you-Developer"), /^Developer folder/); assert.match(hubTitle("-Users-you-code"), /^code folder/);
  assert.equal(hubTitle("-Users-you-Library-Mobile-Documents-x"), "Library Mobile Documents x", "any other folder under home: the path with spaces");
  assert.equal(hubTitle("-Users-jane-doe-Developer-app", ["-Users-jane-doe"]), "app", "a hyphenated user name known from this machine or hubs.json");
  assert.equal(hubTitle("-private-var-folders-ab-T-x"), "Scratch workspace"); assert.equal(hubTitle("-var-folders-ab-T-x"), "Scratch workspace"); assert.equal(hubTitle("-private-tmp-x"), "Scratch workspace");
  assert.equal(hubTitle("-Usersx-y"), "Usersx y", "a folder that only starts with Users is not a home");
  assert.equal(hubTitle("C--Users-you-Developer-x"), "Developer x", "the Windows rules are untouched");
});

test("hubTitle: hubs.json can list a Linux host next to a Windows one", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmem-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const h of ["-home-jane-doe-projects-site", "C--Users-you-Documents-github-site"]) { fs.mkdirSync(path.join(dir, h)); fs.writeFileSync(path.join(dir, h, "a.md"), note("A", "a")); }
  fs.writeFileSync(path.join(dir, "hubs.json"), JSON.stringify({ hosts: { linuxbox: "/home/jane-doe", winbox: "C:\\Users\\you" } }));
  const s = createClaudeMemoryStore({ dir, git: false });
  assert.equal(s.titleOf("-home-jane-doe-projects-site"), "site");
  assert.equal(s.titleOf("C--Users-you-Documents-github-site"), "site");
  assert.equal(s.titleOf("-home-jane-doe"), "Home folder (sessions started in your home folder)");
  assert.deepEqual(frontMatter(note("A name", "A description")), { name: "A name", description: "A description", type: "project" });
  assert.deepEqual(frontMatter("no front matter here"), { name: "", description: "", type: "" });
  assert.deepEqual(frontMatter('---\nname: "Quoted"\ndescription: \'single\'\ntype: user\n---\nx'), { name: "Quoted", description: "single", type: "user" });
  assert.deepEqual(frontMatter(null), { name: "", description: "", type: "" });
});

test("hubs, notes, read, search: only .md notes, hidden folders skipped, hash matches memory-sync (SHA-256 upper hex)", async (t) => {
  const dir = seed(t), s = store(dir);
  assert.equal(s.available(), true);
  const hubs = s.hubs(); assert.deepEqual(hubs.map((h) => h.id).sort(), ["named-hub", HUB].sort(), ".tools is not a hub");
  assert.equal(hubs.find((h) => h.id === HUB).notes, 3); assert.equal(hubs.find((h) => h.id === HUB).title, "myapp");
  const ns = s.notes(HUB); assert.equal(ns[0].file, "MEMORY.md", "the index is listed first"); assert.equal(ns[0].index, true);
  assert.deepEqual(ns.slice(1).map((n) => n.name).sort(), ["Ship flow", "Usage guard"]);
  const r = s.read(HUB, "usage-guard.md");
  assert.equal(r.hash, crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, HUB, "usage-guard.md"))).digest("hex").toUpperCase());
  assert.match(r.text, /alpha/);
  assert.deepEqual(s.search("needle").map((h) => h.file), ["ship-flow.md"]); assert.deepEqual(s.search("x"), [], "one character is too short");
  assert.equal(s.search("zzzz-nothing").length, 0);
  assert.equal(await s.head().then((x) => x), (await s.head()), "head is stable"); assert.match(await s.head(), /^[0-9a-f]{7,}$/);
  assert.equal(store(path.join(dir, "missing")).available(), false); assert.deepEqual(store(path.join(dir, "missing")).hubs(), []);
});

test("save: an edit commits to git; a stale base is refused with the current hash; CRLF becomes LF", async (t) => {
  const dir = seed(t), s = store(dir), before = s.read(HUB, "usage-guard.md");
  const r = await s.save(HUB, "usage-guard.md", note("Usage guard", "edited", "gamma\r\nline"), { base: before.hash, who: "me@example.com" });
  assert.equal(r.committed, true); assert.equal(r.created, false);
  assert.match(g(dir, "log", "-1", "--pretty=%s"), /edit .*usage-guard\.md by me@example\.com/);
  const after = s.read(HUB, "usage-guard.md"); assert.equal(after.hash, r.hash); assert.doesNotMatch(after.text, /\r/);
  await assert.rejects(() => s.save(HUB, "usage-guard.md", "stale\n", { base: before.hash }), (e) => e.status === 409 && e.current === after.hash && /changed since/.test(e.message));
  assert.match(s.read(HUB, "usage-guard.md").text, /gamma/, "the refused save changed nothing");
  assert.equal(g(dir, "status", "--porcelain"), "", "tree is clean after a committed edit");
});

test("save: a new note gets an index line and one commit; an existing name without a base is a conflict", async (t) => {
  const dir = seed(t), s = store(dir);
  const r = await s.save(HUB, "new-note.md", note("New note", "a fresh fact"), { who: "me@example.com" });
  assert.equal(r.created, true); assert.equal(r.indexed, true);
  assert.match(fs.readFileSync(path.join(dir, HUB, "MEMORY.md"), "utf8"), /^- \[New note\]\(new-note\.md\) - a fresh fact$/m);
  assert.deepEqual(g(dir, "show", "--name-only", "--pretty=format:", "HEAD").split("\n").map((l) => l.trim()).filter(Boolean).sort(), [HUB + "/MEMORY.md", HUB + "/new-note.md"].sort(), "one commit holds the note and the index");
  await assert.rejects(() => s.save(HUB, "new-note.md", "again\n", {}), (e) => e.status === 409 && /already exists/.test(e.message));
  await assert.rejects(() => s.save(HUB, "ghost.md", "x\n", { base: "ABCDEF" }), (e) => e.status === 409 && e.current === null && /deleted/.test(e.message));
  const idx = s.read(HUB, "MEMORY.md"); const r2 = await s.save(HUB, "MEMORY.md", idx.text + "- extra line\n", { base: idx.hash });
  assert.equal(r2.created, false);
});

test("save: bad names, bad text, unknown hub and oversize are refused before anything is written", async (t) => {
  const dir = seed(t), s = store(dir);
  for (const [hub, file, code] of [[HUB, "../escape.md", 400], [HUB, "sub/x.md", 400], [HUB, "x.txt", 400], [HUB, "", 400], ["..", "x.md", 400], ["a/b", "x.md", 400], ["nope", "x.md", 404], [".tools", "x.md", 400]]) {
    await assert.rejects(() => s.save(hub, file, "x\n", {}), (e) => e.status === code, `${hub} ${file}`);
  }
  await assert.rejects(() => s.save(HUB, "a.md", 5, {}), (e) => e.status === 400);
  await assert.rejects(() => s.save(HUB, "a.md", "nul\u0000", {}), (e) => e.status === 400);
  await assert.rejects(() => s.save(HUB, "a.md", "x".repeat(MAX_NOTE + 1), {}), (e) => e.status === 400 && /too long/.test(e.message));
  assert.equal(fs.existsSync(path.join(dir, HUB, "a.md")), false); assert.equal(g(dir, "status", "--porcelain"), "");
});

test("delete: removes the note and its index line in one commit; wrong base refused; the index cannot be deleted", async (t) => {
  const dir = seed(t), s = store(dir), cur = s.read(HUB, "ship-flow.md");
  await assert.rejects(() => s.remove(HUB, "ship-flow.md", { base: "0000" }), (e) => e.status === 409);
  await assert.rejects(() => s.remove(HUB, "MEMORY.md", { base: "x" }), (e) => e.status === 400);
  await assert.rejects(() => s.remove(HUB, "never-there.md", {}), (e) => e.status === 404);
  const r = await s.remove(HUB, "ship-flow.md", { base: cur.hash, who: "me@example.com" });
  assert.equal(r.committed, true); assert.equal(fs.existsSync(path.join(dir, HUB, "ship-flow.md")), false);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, HUB, "MEMORY.md"), "utf8"), /ship-flow/); assert.match(fs.readFileSync(path.join(dir, HUB, "MEMORY.md"), "utf8"), /usage-guard/);
  assert.equal(g(dir, "status", "--porcelain"), ""); assert.match(g(dir, "log", "-1", "--pretty=%s"), /delete .*ship-flow\.md by me@example\.com/);
});

test("history, version view and restore", async (t) => {
  const dir = seed(t), s = store(dir);
  let cur = s.read(HUB, "usage-guard.md");
  const r1 = await s.save(HUB, "usage-guard.md", note("Usage guard", "v2", "second"), { base: cur.hash, who: "a@example.com" });
  const r2 = await s.save(HUB, "usage-guard.md", note("Usage guard", "v3", "third"), { base: r1.hash, who: "b@example.com" });
  const h = await s.history(HUB, "usage-guard.md"); assert.equal(h.length, 3, "seed + two edits"); assert.match(h[0].subject, /edit .*by b@example\.com/); assert.ok(h[0].at > 0);
  const oldest = h[h.length - 1];
  const v = await s.at(HUB, "usage-guard.md", oldest.commit); assert.match(v.text, /alpha/);
  await assert.rejects(() => s.at(HUB, "usage-guard.md", "not-a-sha; rm -rf"), (e) => e.status === 400);
  await assert.rejects(() => s.at(HUB, "usage-guard.md", "deadbeef"), (e) => e.status === 404);
  const rr = await s.restore(HUB, "usage-guard.md", oldest.commit, { base: r2.hash, who: "a@example.com" });
  assert.match(s.read(HUB, "usage-guard.md").text, /alpha/); assert.equal(rr.committed, true);
  assert.match(g(dir, "log", "-1", "--pretty=%s"), /restore .*usage-guard\.md to /);
});

test("without git: reads and writes work, nothing is committed, history is empty", async (t) => {
  const dir = seed(t, { git: false }), s = store(dir, { git: false }); const cur = s.read(HUB, "usage-guard.md");
  const r = await s.save(HUB, "usage-guard.md", "plain\n", { base: cur.hash }); assert.equal(r.committed, false);
  assert.equal(s.read(HUB, "usage-guard.md").text, "plain\n"); assert.deepEqual(await s.history(HUB, "usage-guard.md"), []); assert.equal(await s.head(), "");
});

test("a failed git commit leaves the file written and says committed:false (the host's auto-commit picks it up)", async (t) => {
  const dir = seed(t), s = store(dir); fs.rmSync(path.join(dir, ".git"), { recursive: true, force: true });
  const cur = s.read(HUB, "usage-guard.md"); const r = await s.save(HUB, "usage-guard.md", "kept\n", { base: cur.hash });
  assert.equal(r.committed, false); assert.equal(s.read(HUB, "usage-guard.md").text, "kept\n");
});

// Linux hubs: Claude Code names a project after its folder with every other character turned into "-", so /home/<user>/projects/<repo> is -home-<user>-projects-<repo>.
// A leading "-" must be listed and readable, and must never reach git as an option (every git call passes it after "--" or after "<commit>:").
const LHUB = "-home-you-projects-myapp";
function seedLinux(t) {
  const dir = seed(t);
  for (const hb of [LHUB, "-home-you", "-", "--version", "-C"]) { fs.mkdirSync(path.join(dir, hb)); fs.writeFileSync(path.join(dir, hb, "linux-note.md"), note("Linux note " + hb, "from a Linux host", "penguin " + hb)); }
  fs.writeFileSync(path.join(dir, LHUB, "MEMORY.md"), "- [Linux note](linux-note.md) - from a Linux host\n");
  g(dir, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A", "--", "."); g(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "linux hubs");
  return dir;
}

test("Linux hubs (a leading -): listed with their titles, notes and reads work, search finds them", (t) => {
  const dir = seedLinux(t), s = store(dir);
  const hubs = s.hubs(), ids = hubs.map((h) => h.id).sort();
  assert.deepEqual(ids, ["-", "--version", "-C", "-home-you", LHUB, "named-hub", HUB].sort(), "every Linux slug is a hub; .tools is still skipped");
  assert.equal(hubs.find((h) => h.id === LHUB).title, "myapp"); assert.equal(hubs.find((h) => h.id === LHUB).notes, 2);
  assert.match(hubs.find((h) => h.id === "-home-you").title, /^Home folder/);
  assert.match(hubs.find((h) => h.id === "-").title, /^Root folder/);
  const ns = s.notes(LHUB); assert.equal(ns[0].file, "MEMORY.md"); assert.deepEqual(ns.slice(1).map((n) => n.file), ["linux-note.md"]);
  const r = s.read(LHUB, "linux-note.md"); assert.match(r.text, /penguin/); assert.equal(r.hash, sha(fs.readFileSync(path.join(dir, LHUB, "linux-note.md"))));
  assert.match(s.read("--version", "linux-note.md").text, /penguin --version/);
  assert.ok(s.search("penguin").some((x) => x.hub === LHUB && x.title === "myapp"));
});

test("Linux hubs: save, history, an old version, restore and delete go through git with the slug as a path, never as an option", async (t) => {
  const dir = seedLinux(t), s = store(dir);
  for (const hb of [LHUB, "--version", "-C", "-"]) {
    const cur = s.read(hb, "linux-note.md");
    const r = await s.save(hb, "linux-note.md", note("Linux note", "edited", "tux " + hb), { base: cur.hash, who: "me@example.com" });
    assert.equal(r.committed, true, hb + ": the edit is committed");
    assert.deepEqual(g(dir, "show", "--name-only", "--pretty=format:", "HEAD").split("\n").map((l) => l.trim()).filter(Boolean), [hb + "/linux-note.md"], hb + ": the commit holds exactly that note");
    const h = await s.history(hb, "linux-note.md"); assert.equal(h.length, 2, hb + ": seed + edit"); assert.match(h[0].subject, /edit /);
    const old = await s.at(hb, "linux-note.md", h[1].commit); assert.match(old.text, new RegExp("penguin " + hb.replace(/-/g, "\\-")));
    const rr = await s.restore(hb, "linux-note.md", h[1].commit, { base: r.hash }); assert.equal(rr.committed, true); assert.match(s.read(hb, "linux-note.md").text, /penguin/);
  }
  const made = await s.save(LHUB, "fresh.md", note("Fresh", "new on Linux"), {}); assert.equal(made.indexed, true);
  assert.match(fs.readFileSync(path.join(dir, LHUB, "MEMORY.md"), "utf8"), /\(fresh\.md\)/);
  const del = await s.remove(LHUB, "fresh.md", { base: made.hash }); assert.equal(del.committed, true); assert.equal(fs.existsSync(path.join(dir, LHUB, "fresh.md")), false);
  assert.equal(g(dir, "status", "--porcelain"), "", "every write was committed");
  assert.equal(fs.existsSync(path.join(dir, "--version", ".git")), false); assert.deepEqual(fs.readdirSync(dir).filter((f) => !fs.statSync(path.join(dir, f)).isDirectory()), [], "git wrote no stray file (an --output or the like) into the store");
});

test("hub names: a leading - is allowed, traversal and separators still are not", async (t) => {
  const dir = seedLinux(t), s = store(dir);
  for (const bad of ["..", ".", "...", "-..", "-home-..-x", "a..b", "-home/you", "-home\\you", "-home:you", ":(top)", ".hidden", "-home-you\u0000", "", "-".repeat(241)]) {
    assert.throws(() => s.notes(bad), (e) => e.status === 400, JSON.stringify(bad) + " is refused as a bad hub");
    await assert.rejects(() => s.save(bad, "x.md", "x\n", {}), (e) => e.status === 400, JSON.stringify(bad));
  }
  assert.throws(() => s.notes("-home-nobody"), (e) => e.status === 404, "a well-formed slug with no folder is unknown");
});

function rig(t, o = {}) {
  const dir = o.dir || seed(t), audit = [];
  const M = createClaudeMemory({ dir, sendJson: (res, code, b) => { res.code = code; res.body = b; return res; },
    needPost: (req, res) => { if (req.method !== "POST") { res.code = 405; res.body = { ok: false }; return false; } if (req.headers["x-byx"] !== "1") { res.code = 403; res.body = { ok: false, error: "forbidden" }; return false; } return true; },
    readJson: (req) => new Promise((resolve, reject) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch { reject(Object.assign(new Error("bad json"), { code: "bad_json" })); } }); }),
    loginOf: () => "me@example.com", audit: (e) => audit.push(e), log: () => {} });
  const call = (method, p, body, headers = { "x-byx": "1" }) => new Promise((resolve) => { const req = new EventEmitter(); req.method = method; req.headers = headers; req.destroy = () => {}; const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; } }; Promise.resolve(M.handleApi(req, res, new URL(p, "http://x"))).then(() => resolve(res)); process.nextTick(() => { if (body !== undefined) req.emit("data", typeof body === "string" ? body : JSON.stringify(body)); req.emit("end"); }); });
  return { dir, M, call, audit };
}

test("HTTP: list, notes, note, search, history; wrong methods are 405; unknown paths 404; matches() only claims its own prefix", async (t) => {
  const r = rig(t);
  assert.equal(r.M.matches("/api/v2/claude-memory"), true); assert.equal(r.M.matches("/api/v2/claude-memory/note"), true); assert.equal(r.M.matches("/api/v2/claude-memory-x"), false); assert.equal(r.M.matches("/api/v2/tasks"), false);
  const l = await r.call("GET", "/api/v2/claude-memory"); assert.equal(l.code, 200); assert.equal(l.body.available, true); assert.equal(l.body.hubs.length, 2); assert.match(l.body.head, /^[0-9a-f]{7,}$/);
  const n = await r.call("GET", "/api/v2/claude-memory/notes?hub=" + HUB); assert.equal(n.code, 200); assert.equal(n.body.hub.title, "myapp"); assert.equal(n.body.notes[0].file, "MEMORY.md");
  const one = await r.call("GET", `/api/v2/claude-memory/note?hub=${HUB}&file=usage-guard.md`); assert.equal(one.code, 200); assert.match(one.body.text, /alpha/); assert.equal(one.body.hash, sha(fs.readFileSync(path.join(r.dir, HUB, "usage-guard.md"))));
  assert.deepEqual((await r.call("GET", "/api/v2/claude-memory/search?q=needle")).body.hits.map((x) => x.file), ["ship-flow.md"]);
  assert.equal((await r.call("GET", `/api/v2/claude-memory/history?hub=${HUB}&file=usage-guard.md`)).body.history.length, 1);
  assert.equal((await r.call("POST", "/api/v2/claude-memory/notes")).code, 405); assert.equal((await r.call("GET", "/api/v2/claude-memory/note", undefined)).code, 400, "missing hub is a 400");
  assert.equal((await r.call("GET", "/api/v2/claude-memory/nope")).code, 404);
  assert.equal((await r.call("GET", "/api/v2/claude-memory/notes?hub=nope")).code, 404);
});

test("HTTP: traversal and bad names are refused on every route", async (t) => {
  const r = rig(t);
  for (const q of ["hub=..&file=x.md", `hub=${HUB}&file=..%2F..%2Fx.md`, `hub=${HUB}&file=..%5Cx.md`, "hub=%2e%2e%2f&file=x.md", `hub=${HUB}&file=x.md%00`]) {
    for (const route of ["note", "history"]) { const x = await r.call("GET", `/api/v2/claude-memory/${route}?${q}`); assert.ok(x.code === 400 || x.code === 404, `${route} ${q} -> ${x.code}`); assert.equal(x.body.ok, false); }
  }
  const x = await r.call("GET", `/api/v2/claude-memory/note?hub=${HUB}&file=usage-guard.md&commit=%3Bcalc`); assert.equal(x.code, 400);
});

test("HTTP: Linux hubs are listed, readable and writable through the routes", async (t) => {
  const r = rig(t, { dir: seedLinux(t) });
  const l = await r.call("GET", "/api/v2/claude-memory"); assert.equal(l.code, 200);
  assert.deepEqual(l.body.hubs.filter((x) => x.id === LHUB).map((x) => x.title), ["myapp"], "the Linux project hub is listed with its title");
  const n = await r.call("GET", "/api/v2/claude-memory/notes?hub=" + encodeURIComponent(LHUB)); assert.equal(n.code, 200); assert.deepEqual(n.body.hub, { id: LHUB, title: "myapp" });
  const one = await r.call("GET", "/api/v2/claude-memory/note?" + new URLSearchParams({ hub: LHUB, file: "linux-note.md" })); assert.equal(one.code, 200); assert.match(one.body.text, /penguin/);
  const saved = await r.call("POST", "/api/v2/claude-memory/note", { op: "save", hub: LHUB, file: "linux-note.md", text: note("Linux note", "via http"), base: one.body.hash }); assert.equal(saved.code, 200); assert.equal(saved.body.committed, true);
  assert.equal((await r.call("GET", "/api/v2/claude-memory/history?" + new URLSearchParams({ hub: LHUB, file: "linux-note.md" }))).body.history.length, 2);
  for (const hub of ["-..", "-home%2Fyou", "-home%5Cyou", "-home%3Ayou"]) assert.equal((await r.call("GET", "/api/v2/claude-memory/notes?hub=" + hub)).code, 400, hub);
});

test("HTTP POST: save/delete/restore need the write guard, report conflicts as 409 with current, and write an audit entry", async (t) => {
  const r = rig(t), base = (await r.call("GET", `/api/v2/claude-memory/note?hub=${HUB}&file=usage-guard.md`)).body.hash;
  const post = (b, h) => r.call("POST", "/api/v2/claude-memory/note", b, h);
  assert.equal((await post({ op: "save", hub: HUB, file: "usage-guard.md", text: "x\n", base }, {})).code, 403, "no x-byx header");
  const ok = await post({ op: "save", hub: HUB, file: "usage-guard.md", text: note("Usage guard", "edited by http", "z"), base }); assert.equal(ok.code, 200); assert.equal(ok.body.ok, true); assert.equal(ok.body.committed, true);
  assert.deepEqual(r.audit.map((e) => [e.kind, e.what, e.who, e.res]), [["memory", `Edited memory note ${HUB}/usage-guard.md`, "me@example.com", "ok"]]);
  const stale = await post({ op: "save", hub: HUB, file: "usage-guard.md", text: "y\n", base }); assert.equal(stale.code, 409); assert.equal(stale.body.current, ok.body.hash); assert.equal(r.audit.length, 1, "a refused save is not audited as an edit");
  const created = await post({ op: "save", hub: HUB, file: "brand-new.md", text: note("Brand new", "d") }); assert.equal(created.code, 200); assert.equal(created.body.created, true); assert.equal(r.audit[1].what.startsWith("Added"), true);
  const hist = (await r.call("GET", `/api/v2/claude-memory/history?hub=${HUB}&file=usage-guard.md`)).body.history;
  const back = await post({ op: "restore", hub: HUB, file: "usage-guard.md", commit: hist[hist.length - 1].commit, base: ok.body.hash }); assert.equal(back.code, 200);
  const del = await post({ op: "delete", hub: HUB, file: "brand-new.md", base: created.body.hash }); assert.equal(del.code, 200); assert.equal(r.audit[r.audit.length - 1].what.startsWith("Deleted"), true);
  assert.equal((await post({ op: "explode", hub: HUB, file: "x.md" })).code, 400); assert.equal((await post("{not json")).code, 400);
});

test("HTTP: a missing store is reported as unavailable, not an error", async (t) => {
  const r = rig(t, { dir: path.join(os.tmpdir(), "cmem-does-not-exist-" + process.pid) });
  const l = await r.call("GET", "/api/v2/claude-memory"); assert.equal(l.code, 200); assert.equal(l.body.available, false); assert.deepEqual(l.body.hubs, []);
  assert.equal(l.body.folder, path.resolve(r.dir), "while there is no store the page is told where Create would make it");
});

// A fresh machine (the owner's new macOS VM, 2026-11-30): the Memory page offers "Create the memory store" instead of an error. It makes the folder and a git repo in it.
test("HTTP POST /create: makes the store folder and a git repo (write guard, audit line); a folder already there keeps its notes; a file in the way is refused", async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cmem-new-")); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, "nested", "byx-memory"), r = rig(t, { dir });
  assert.equal((await r.call("POST", "/api/v2/claude-memory/create", {}, {})).code, 403, "no x-byx header: refused");
  assert.equal(fs.existsSync(dir), false, "and nothing was made");
  const c = await r.call("POST", "/api/v2/claude-memory/create", {}); assert.equal(c.code, 200, JSON.stringify(c.body));
  assert.deepEqual([c.body.ok, c.body.created, c.body.git, c.body.folder], [true, true, true, path.resolve(dir)]);
  assert.ok(fs.statSync(path.join(dir, ".git")).isDirectory(), "a git repo of its own");
  assert.deepEqual(r.audit.map((e) => [e.kind, e.what, e.who]), [["memory", "Created the memory store at " + path.resolve(dir), "me@example.com"]]);
  const l = await r.call("GET", "/api/v2/claude-memory"); assert.equal(l.body.available, true); assert.deepEqual(l.body.hubs, []); assert.equal("folder" in l.body, false);
  // the new repo takes commits: a hub (made by whatever syncs Claude's memory in) and a first note
  fs.mkdirSync(path.join(dir, HUB));
  const saved = await r.call("POST", "/api/v2/claude-memory/note", { op: "save", hub: HUB, file: "first.md", text: note("First", "the first note") }); assert.equal(saved.code, 200); assert.equal(saved.body.committed, true);
  assert.equal(g(dir, "log", "--pretty=%s").split(/\n/).length, 1);
  // again: nothing is made, the notes stay
  const again = await r.call("POST", "/api/v2/claude-memory/create", {}); assert.deepEqual([again.code, again.body.created, again.body.git], [200, false, true]);
  assert.ok(fs.existsSync(path.join(dir, HUB, "first.md")));
  // a folder with notes but no git: kept, a repo is added
  const plain = path.join(base, "plain"); fs.mkdirSync(path.join(plain, HUB), { recursive: true }); fs.writeFileSync(path.join(plain, HUB, "keep.md"), note("Keep", "x"));
  const p = await createClaudeMemoryStore({ dir: plain }).create(); assert.deepEqual([p.created, p.git], [false, true]); assert.ok(fs.existsSync(path.join(plain, ".git")) && fs.existsSync(path.join(plain, HUB, "keep.md")));
  // without git: only the folder
  const nogit = path.join(base, "nogit"), ng = await createClaudeMemoryStore({ dir: nogit, git: false }).create(); assert.deepEqual([ng.created, ng.git], [true, false]); assert.equal(fs.existsSync(path.join(nogit, ".git")), false);
  // a file where the folder would go: refused, the file left alone
  const file = path.join(base, "a-file"); fs.writeFileSync(file, "x");
  const bad = await rig(t, { dir: file }).call("POST", "/api/v2/claude-memory/create", {}); assert.equal(bad.code, 409); assert.match(bad.body.error, /not a folder/); assert.equal(fs.readFileSync(file, "utf8"), "x");
});

// ---- adopt: an account's own memory folder merged into a hub (shared setup's "Merge into shared", v2/shared-setup.js)
test("adopt: an identical note is dropped, a differing one is kept under both names, index lines are unioned, and it is one commit", async (t) => {
  const dir = seed(t), s = store(dir), from = fs.mkdtempSync(path.join(os.tmpdir(), "cmem-from-")); t.after(() => fs.rmSync(from, { recursive: true, force: true }));
  const src = path.join(from, "memory"); fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, "usage-guard.md"), note("Usage guard", "how the guard works", "alpha"));           // the same bytes as the hub's
  fs.writeFileSync(path.join(src, "ship-flow.md"), note("Ship flow", "another way to ship", "gamma"));               // the same name, other bytes
  fs.writeFileSync(path.join(src, "fresh.md"), note("Fresh", "only this account knew"));
  fs.writeFileSync(path.join(src, "MEMORY.md"), "- [Usage guard](usage-guard.md) - how the guard works\r\n- [Fresh](fresh.md) - only this account knew\n\n- [Fresh](fresh.md) - only this account knew\n");
  const before = g(dir, "rev-list", "--count", "HEAD");
  const r = await s.adopt(HUB, src, "work 2", { who: "me" });
  assert.deepEqual(r, { moved: 1, dropped: 1, renamed: 1, left: 0, index: 2, removed: true, committed: true, blocked: [] });
  assert.equal(fs.existsSync(src), false, "the emptied folder is gone");
  const hub = path.join(dir, HUB);
  assert.deepEqual(fs.readdirSync(hub).sort(), ["MEMORY.md", "fresh.md", "ship-flow-work-2.md", "ship-flow.md", "usage-guard.md"]);
  assert.match(fs.readFileSync(path.join(hub, "ship-flow.md"), "utf8"), /beta needle/, "the hub's own note is not replaced");
  assert.match(fs.readFileSync(path.join(hub, "ship-flow-work-2.md"), "utf8"), /gamma/);
  assert.deepEqual(fs.readFileSync(path.join(hub, "MEMORY.md"), "utf8").split("\n"), ["- [Usage guard](usage-guard.md) - how the guard works", "- [Ship flow](ship-flow.md) - how to ship",
    "- [Fresh](fresh.md) - only this account knew", "- [Ship flow](ship-flow-work-2.md) - another way to ship", ""]);
  assert.equal(+g(dir, "rev-list", "--count", "HEAD"), +before + 1); assert.equal(g(dir, "status", "--porcelain", "--", HUB), "");
  assert.match(g(dir, "log", "-1", "--pretty=%s"), /^memory: merge 2 notes into .* from work-2 by me$/);
});

test("adopt: a folder that holds anything but notes is left whole, with nothing moved; a second differing copy gets its own name; a new hub is made; bad input is refused", async (t) => {
  const dir = seed(t, { git: false }), s = store(dir, { git: false }), from = fs.mkdtempSync(path.join(os.tmpdir(), "cmem-from-")); t.after(() => fs.rmSync(from, { recursive: true, force: true }));
  const src = path.join(from, "memory"); fs.mkdirSync(src); fs.mkdirSync(path.join(src, "sub"));
  fs.writeFileSync(path.join(src, "a.md"), "one\n"); fs.writeFileSync(path.join(src, "MEMORY.md"), "- [A](a.md)\n"); fs.writeFileSync(path.join(src, "notes.txt"), "not a note"); fs.writeFileSync(path.join(src, "sub", "deep.md"), "deep\n"); fs.writeFileSync(path.join(src, "my note.md"), "x\n");
  const r = await s.adopt("new-hub", src, "b");
  assert.deepEqual(r, { moved: 0, dropped: 0, renamed: 0, left: 2, index: 0, removed: false, committed: false, blocked: ["a note with a name the memory store cannot hold", "a file that is not a note", "a folder"] });
  assert.deepEqual(fs.readdirSync(src).sort(), ["MEMORY.md", "a.md", "my note.md", "notes.txt", "sub"], "nothing was moved: the folder is as it was"); assert.equal(fs.readFileSync(path.join(src, "a.md"), "utf8"), "one\n");
  assert.equal(fs.existsSync(path.join(dir, "new-hub")), false, "and no hub was made for it");
  for (const n of ["sub", "notes.txt", "my note.md", "MEMORY.md"]) fs.rmSync(path.join(src, n), { recursive: true });
  const ok = await s.adopt("new-hub", src, "b"); assert.deepEqual([ok.moved, ok.left, ok.removed, ok.blocked.length], [1, 0, true, 0]); assert.equal(fs.existsSync(src), false);
  assert.deepEqual(fs.readdirSync(path.join(dir, "new-hub")), ["a.md"], "no index is invented for a folder that had none");
  const empty = path.join(from, "empty"); fs.mkdirSync(empty); assert.equal((await s.adopt("never-made", empty, "b")).removed, true); assert.equal(fs.existsSync(path.join(dir, "never-made")), false, "an empty folder makes no hub");
  for (const text of ["two\n", "three\n", "two\n"]) { const d = path.join(from, "m" + Math.random().toString(36).slice(2)); fs.mkdirSync(d); fs.writeFileSync(path.join(d, "a.md"), text); await s.adopt("new-hub", d, "b"); assert.equal(fs.existsSync(d), false); }
  assert.deepEqual(fs.readdirSync(path.join(dir, "new-hub")).sort(), ["MEMORY.md", "a-b-2.md", "a-b.md", "a.md"]);
  assert.deepEqual(["a.md", "a-b.md", "a-b-2.md"].map((f) => fs.readFileSync(path.join(dir, "new-hub", f), "utf8")), ["one\n", "two\n", "three\n"]);
  fs.mkdirSync(src); fs.writeFileSync(path.join(src, "z.md"), "z\n");
  await assert.rejects(s.adopt("../x", src, "b"), /bad hub/);
  await assert.rejects(s.adopt(HUB, path.join(dir, "named-hub"), "b"), /in the store already/);
  await assert.rejects(s.adopt(HUB, path.join(from, "nope"), "b"), /no such folder/);
  assert.equal(fs.existsSync(path.join(dir, "named-hub", "one.md")), true);
  const none = store(path.join(from, "no-store"), { git: false }); await assert.rejects(none.adopt(HUB, src, "b"), /no memory store/); assert.equal(fs.existsSync(path.join(from, "no-store")), false);
});

test("adopt: the MEMORY.md line of a note kept under a second name points at that name, and the hub's own line is not doubled", async (t) => {
  const dir = seed(t), s = store(dir), from = fs.mkdtempSync(path.join(os.tmpdir(), "cmem-from-")); t.after(() => fs.rmSync(from, { recursive: true, force: true }));
  const src = path.join(from, "memory"); fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, "ship-flow.md"), note("Ship flow", "another way to ship", "gamma"));
  fs.writeFileSync(path.join(src, "MEMORY.md"), "- [Ship it my way](ship-flow.md) - another way to ship\n");
  const r = await s.adopt(HUB, src, "b"); assert.deepEqual([r.renamed, r.index, r.removed], [1, 1, true]);
  assert.deepEqual(fs.readFileSync(path.join(dir, HUB, "MEMORY.md"), "utf8").split("\n"), ["- [Usage guard](usage-guard.md) - how the guard works", "- [Ship flow](ship-flow.md) - how to ship", "- [Ship it my way](ship-flow-b.md) - another way to ship", ""]);
  assert.match(g(dir, "log", "-1", "--pretty=%s"), /^memory: merge 1 note into .* from b$/, "one note, said as one");
});

test("adopt commits only into the store's own git: a store without one, inside a folder that is a repo, gets no commit there", async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "cmem-parent-")); t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  g(parent, "init", "-q", "-b", "main"); g(parent, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "the person's own repo");
  const dir = path.join(parent, "byx-memory"), src = path.join(parent, "elsewhere", "memory"); fs.mkdirSync(dir); fs.mkdirSync(src, { recursive: true }); fs.writeFileSync(path.join(src, "a.md"), "one\n");
  const r = await store(dir).adopt(HUB, src, "b");
  assert.deepEqual([r.moved, r.removed, r.committed], [1, true, false]); assert.equal(fs.readFileSync(path.join(dir, HUB, "a.md"), "utf8"), "one\n");
  assert.equal(g(parent, "rev-list", "--count", "HEAD"), "1", "nothing was committed into the folder above"); assert.equal(g(parent, "log", "-1", "--pretty=%s"), "the person's own repo");
});

test("the write queue of a store is keyed as the platform spells a folder, so two spellings of one folder share it", () => {
  const PLAT = require("../src/platform/index.ts"), dir = path.join(os.tmpdir(), "Cmem-Spelling");
  assert.equal(store(dir).queueKey, PLAT.pathKey(path.resolve(dir)));
  const fold = (p) => p.toLowerCase();      // what pathKey does on Windows and macOS
  assert.equal(store(dir, { pathKey: fold }).queueKey, store(dir.toUpperCase(), { pathKey: fold }).queueKey);
});

test("two store objects on one folder share one write queue", async (t) => {
  const dir = seed(t), a = store(dir), b = store(dir);
  const out = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => (i % 2 ? a : b).save(HUB, "n" + i + ".md", note("N" + i, "d"))));
  assert.ok(out.every((r) => r.committed), "no git index.lock collision"); assert.equal(g(dir, "status", "--porcelain"), "");
});

test("commitWritten: a note deleted outside Byx is committed too, and a hub with a merge conflict is skipped and said once, not on every call", async (t) => {
  const dir = seed(t), logs = [], s = store(dir, { log: (l) => logs.push(l) }), G = (...a) => g(dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a);
  // a chat deleted one note and a person edited another by hand
  fs.unlinkSync(path.join(dir, HUB, "ship-flow.md")); fs.appendFileSync(path.join(dir, HUB, "usage-guard.md"), "by hand\n");
  assert.equal(await s.commitWritten([HUB]), 2);
  assert.equal(g(dir, "log", "-1", "--pretty=%s"), "memory: notes changed outside Byx");
  assert.deepEqual(g(dir, "show", "--name-status", "--pretty=", "HEAD").split("\n").sort(), ["D\t" + HUB + "/ship-flow.md", "M\t" + HUB + "/usage-guard.md"]);
  assert.equal(g(dir, "status", "--porcelain"), "", "nothing stays dirty");
  // a merge conflict in one hub (a stash put back onto a changed note): that hub is left, the other is committed
  const one = path.join(dir, "named-hub", "one.md");
  fs.writeFileSync(one, "mine\n"); G("stash", "-q"); fs.writeFileSync(one, "theirs\n"); G("commit", "-q", "-am", "theirs");
  try { G("stash", "pop"); } catch { /* the conflict is the point */ }
  assert.match(g(dir, "status", "--porcelain"), /^UU named-hub\/one\.md/m);
  fs.writeFileSync(path.join(dir, "named-hub", "two.md"), "new in the conflicted hub\n"); fs.writeFileSync(path.join(dir, HUB, "new.md"), "new\n");
  const count = () => g(dir, "rev-list", "--count", "HEAD"), before = count();
  assert.equal(await s.commitWritten([HUB, "named-hub"]), 1); assert.equal(Number(count()), Number(before) + 1);
  assert.deepEqual(g(dir, "show", "--name-only", "--pretty=", "HEAD").split("\n"), [HUB + "/new.md"]);
  assert.equal(await s.commitWritten([HUB, "named-hub"]), 0); assert.equal(await store(dir, { log: (l) => logs.push(l) }).commitWritten(["named-hub"]), 0);
  assert.equal(Number(count()), Number(before) + 1);
  assert.deepEqual(logs, ["claude-memory: named-hub has a merge conflict, so its notes changed outside Byx are not committed until it is settled"], "one line for the hub, and no failed commit");
});
