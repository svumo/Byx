"use strict";
// The setup store and Adopt (Library > My setup). The store (BYX_SHARED, default ~/.byx/shared) is one folder that every account reads through links:
//   instructions.md, skills/<name>/, commands/<path>.md, agents/<name>.md, and a differing copy kept side by side as <name>-<account>.
// It is a git repo of its own (its own .git only, never a parent folder's): every adopt and every edit is one commit, and each has an Undo.
//
//   GET  /api/v2/setup/adopt                 { ok, store, items, history, candidates, recovery }      the store is Byx's own folder: no consent needed (store.chosen: a shared folder the person chose is the store)
//   GET  /api/v2/setup/item?item=&file=      { ok, item, file, text, hash, files, editable }          one text file of a store item
//   POST /api/v2/setup/adopt                 { op: "adopt", item, account } | { op: "adopt-all", entries: [{ item, account }] } | { op: "pick", item, variant }
//                                            | { op: "save", item, file, text, base } | { op: "undo", id } | { op: "use-store", key } | { op: "recover" }
//
// Adopt, per item of one account, and never without a button press:
//   A plan      refusals first (nothing changed), hash the original, pick the store name (its own, or <name>-<account> when the store's copy differs), write the journal
//   B copy      into the store, never over anything, and the copy must hash the same
//   C commit    one commit for the whole operation; when git says no, the copies are removed and no account was touched
//   D back up   MOVE the original to <data>/setup/backups/<op>/<n>/ (it is never deleted, and never replaced without this step)
//   E link      the rules of v2/shared-setup.js link(): a symbolic link, a junction for a folder on Windows, a hard link for a file where Windows refuses a symbolic link
//   F verify    the account's path now reads the store's copy and hashes the same; anything else puts the backup back
// Undo removes the link only while it is still the one Byx made, moves the backup back, and drops the store's copy when nothing uses it.
// An operation a crash cut short is finished or rolled back by what is on disk (recover), before any other change is allowed.
// A file in the store is always written IN PLACE (never write-then-rename): an account's file may be a hard link to it, and a rename would cut that loose.
// Consent ("Scan my setup") is needed for adopt only: it reads inside a login folder. Pick, save, undo and recover only lstat and readlink there, as Byx always did.
// No path ever comes from a request: a request names an item id, an account id, a variant name or a candidate key. What the page is told is a fixed sentence with
// a code; the file system's own words go to the log.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { execFile } = require("child_process");
const { scrubEnv } = require("../server/child-env");
const { writeSecretFile } = require("../server/secure-file");
const PLAT = require("../src/platform/index.ts");

// One path segment of an item's name. Never a name Windows reads as another one: one that ends in a dot ("x." is "x" there), or a device name (CON, NUL, COM1, with or without an ending).
const SAFE = /^(?!\.{1,2}$)(?!.*\.$)(?!(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$))[\w.~@-]{1,120}$/i;
const KINDS = {
  skill: { label: "skill", top: "skills", dir: true, names: { claude: "skills", codex: "skills" } },
  instructions: { label: "instructions", top: "", dir: false, names: { claude: "CLAUDE.md", codex: "AGENTS.md" } },
  command: { label: "command", top: "commands", dir: false, names: { claude: "commands" } },
  agent: { label: "agent", top: "agents", dir: false, names: { claude: "agents" } },
};
const MANAGED = ["instructions.md", "skills", "commands", "agents"], MANAGED_SPEC = [...MANAGED, ":(glob)instructions-*.md"];
// Two size limits. CAP (200 files, 2 MB) is the cheap one, for everything that runs when the page is only looked at. ADOPT_CAP is what an adopt takes: it hashes
// the whole item at adopt time, file by file and piece by piece (never a whole file in memory), so a skill of some hundred files can move to the store.
const ADOPT_CAP = { files: 5000, bytes: 200 * 1024 * 1024 }, TOO_BIG = "it is too big to adopt (over 5,000 files or 200 MB)";
const GIT_LONG = 180000;      // adding and committing a big item takes longer than git's other jobs here
const CAP = { files: 200, bytes: 2 << 20, text: 64 * 1024, list: 500, edit: 200 * 1024, body: 450 * 1024, ops: 500, entries: 500 };
const UNMERGED = /^(DD|AU|UD|UA|DU|AA|UU)$/;
const WRITES_INDEX = new Set(["add", "commit", "reset"]), LOCK_LEFT = new Map();      // LOCK_LEFT: store folder -> a stopped git's lock still to look at, once no git of Byx's is at work there
const GIT_BUSY = new Map();    // store folder (as pathKey spells it) -> how many git processes of Byx's are at work in it now
const CHAINS = new Map();      // journal file (as pathKey spells it) -> the tail of its write queue: one change at a time, whoever asks

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex").toUpperCase();
const fail = (status, message, code, extra) => Object.assign(new Error(message), { status, code }, extra || {});
const one = (s, n = 200) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const lst = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
const real = (p) => { try { return fs.realpathSync(p); } catch { return ""; } };
const posix = (p) => p.split(path.sep).join("/");
const inside = (a, b) => { const r = path.relative(PLAT.pathKey(path.resolve(a)), PLAT.pathKey(path.resolve(b))); return r === "" || (r !== ".." && !r.startsWith(".." + path.sep) && !path.isAbsolute(r)); };
// A link's text as one thing to compare (as shared-setup.js): the full path it names, without the \\?\ Windows puts in front of a junction's target.
const linkKey = (dest, text) => PLAT.pathKey(path.resolve(path.dirname(dest), process.platform === "win32" ? String(text).replace(/^\\\\\?\\/, "") : String(text)));
const whyOf = (e) => { const c = e && e.code; return c === "EEXIST" ? "something is already there" : c === "EACCES" || c === "EPERM" ? "Byx is not allowed to write there" : c === "ENOENT" ? "a folder it needs is missing" : "that did not work"; };
const readFlag = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")).granted === true; } catch { return false; } };      // the consent contract: on only when the file says granted: true

/** One file's SHA-256, read piece by piece. The file is opened without following a link (where the system can refuse one), and what was opened must be a plain
 *  file: a file swapped for a link or a pipe after the folder was listed is never read. room: the bytes it may hold. Throws with code EBIG (over room), EODD or ELOOP. */
const NOFOLLOW = (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0), PIECE = 1 << 18;      // not waiting either: a file swapped for a pipe would never open
function* shaFileG(p, room = Infinity) {
  const fd = fs.openSync(p, fs.constants.O_RDONLY | NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw Object.assign(new Error("not a plain file"), { code: "EODD" });
    if (st.size > room) throw Object.assign(new Error("too big"), { code: "EBIG" });
    const h = crypto.createHash("sha256"), buf = Buffer.allocUnsafe(Math.max(1, Math.min(PIECE, st.size || 1))); let bytes = 0;
    for (;;) { const n = fs.readSync(fd, buf, 0, buf.length, null); if (!n) break; bytes += n; if (bytes > room) throw Object.assign(new Error("too big"), { code: "EBIG" }); h.update(n === buf.length ? buf : buf.subarray(0, n)); yield; }      // a file that grows while it is read still stops at room
    return { hash: h.digest("hex").toUpperCase(), bytes };
  } finally { try { fs.closeSync(fd); } catch { /* closed */ } }
}
// ---- Work in pieces. Hashing, copying and removing a big item (adopt takes up to 5,000 files and 200 MB) are written once, as generators that stop after every
// piece of a file and every entry of a folder. drain() runs one to its end in one go: the page's own cheap reads, and every caller that is not async. paced() runs
// the same steps and lets the server answer whatever else is waiting whenever BUDGET_MS have gone by, so a big adopt never holds the server for long. The checks
// are the same either way, because the code is the same.
const BUDGET_MS = 20; let lastBreath = 0;
const drain = (g) => { for (;;) { const r = g.next(); if (r.done) return r.value; } };
async function paced(g) {
  for (;;) {
    const r = g.next(); if (r.done) return r.value;
    const t = Date.now();
    if (t - lastBreath >= BUDGET_MS || t < lastBreath) { await new Promise((res) => setImmediate(res)); lastBreath = Date.now(); }
  }
}
const shaFile = (p, room) => drain(shaFileG(p, room));
const swapped = (e) => !!e && (e.code === "ELOOP" || e.code === "EMLINK" || e.code === "EODD");      // what an open without following says of a link, by system

/** The content hash. A file: SHA-256 of its bytes, upper hex. A folder: SHA-256 over the sorted lines "relative/posix/path\0<file sha>\n"; a link inside counts as "path\0link:<text>".
 *  -> { hash, files, bytes, dir, big, odd, links }   big: over the cap (hash ""); odd: holds something that is neither a file, a folder nor a link; links: how many links a folder holds. */
function* contentHashG(p, cap = CAP) {
  const st = fs.lstatSync(p);
  if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) return { hash: "", files: 0, bytes: 0, dir: false, big: false, odd: true };
  if (st.isFile()) {
    if (st.size > cap.bytes) return { hash: "", files: 1, bytes: st.size, dir: false, big: true, odd: false };
    try { const r = yield* shaFileG(p, cap.bytes); return { hash: r.hash, files: 1, bytes: r.bytes, dir: false, big: false, odd: false }; }
    catch (e) { if (e.code === "EBIG") return { hash: "", files: 1, bytes: st.size, dir: false, big: true, odd: false }; if (swapped(e)) return { hash: "", files: 0, bytes: 0, dir: false, big: false, odd: true }; throw e; }
  }
  const lines = []; let files = 0, bytes = 0, big = false, odd = false, links = 0, dirs = 0;
  const walk = function* (d, rel, depth) {
    if (big) return;
    if (depth > 12 || ++dirs > cap.files) { big = true; return; }      // folders have their own count: a tree of empty folders is too big too
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      yield;
      const full = path.join(d, e.name), r = rel ? rel + "/" + e.name : e.name;
      if (e.isSymbolicLink()) { files++; links++; lines.push(r + "\0link:" + fs.readlinkSync(full) + "\n"); }
      else if (e.isDirectory()) yield* walk(full, r, depth + 1);
      else if (e.isFile()) {
        if (++files > cap.files) { big = true; return; }
        let f; try { f = yield* shaFileG(full, cap.bytes - bytes); } catch (err) { if (err.code === "EBIG") { big = true; return; } if (swapped(err)) { odd = true; continue; } throw err; }
        bytes += f.bytes; lines.push(r + "\0" + f.hash + "\n");
      }
      else odd = true;
      if (files > cap.files) { big = true; return; }
    }
  };
  yield* walk(p, "", 0);
  return { hash: big ? "" : sha(Buffer.from(lines.sort().join(""), "utf8")), files, bytes, dir: true, big, odd, links };
}
const contentHash = (p, cap) => drain(contentHashG(p, cap));
/** How many files a folder holds, by name only (nothing is opened): for the store's list, where a big item is not hashed. Past adopt's own limit the count stops, with over: true. */
function* countFilesG(p) {
  let files = 0, dirs = 0, over = false;
  const walk = function* (d, depth) {
    if (over) return;
    if (depth > 12 || ++dirs > ADOPT_CAP.files) { over = true; return; }
    let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    yield;
    for (const e of es) { if (over) return; if (e.isDirectory() && !e.isSymbolicLink()) yield* walk(path.join(d, e.name), depth + 1); else if (++files > ADOPT_CAP.files) { files = ADOPT_CAP.files; over = true; } }
  };
  yield* walk(p, 0);
  return { files, over };
}
/** Remove a file or a whole folder, entry by entry. A link is removed as the link it is and never followed. Whatever stops the walk, the one call at the end finishes the job or says why. */
function* rmTreeG(p) {
  const st = lst(p); if (!st) return;
  if (st.isDirectory()) {
    const walk = function* (d, depth) {
      if (depth > 40) return;
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        yield;
        const full = path.join(d, e.name);
        const st1 = lst(full);      // looked at again now, after the pause: a folder swapped for a link meanwhile is removed as a link, never walked into
        if (st1 && st1.isDirectory()) yield* walk(full, depth + 1); else fs.rmSync(full, { recursive: true, force: true });
      }
      fs.rmdirSync(d);
    };
    try { yield* walk(p, 0); } catch { /* the call below does what is left */ }
  }
  fs.rmSync(p, { recursive: true, force: true });
}
/** Copy one file to a place where nothing is (never over anything). A big one goes piece by piece: opened without following a link, and it must be a plain file once open. */
const COPY_WHOLE = 1 << 20;
function* copyFileG(from, to) {
  const st = fs.lstatSync(from);
  if (st.isFile() && st.size <= COPY_WHOLE) { fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); yield; return; }
  const src = fs.openSync(from, fs.constants.O_RDONLY | NOFOLLOW); let dst = -1;
  try {
    const fst = fs.fstatSync(src);
    if (!fst.isFile()) throw Object.assign(new Error("not a plain file"), { code: "EODD" });
    dst = fs.openSync(to, "wx", fst.mode & 0o777);      // made with the original's mode (what may run still may), as far as this computer's umask lets a new file have it
    const buf = Buffer.allocUnsafe(PIECE); let bytes = 0;
    for (;;) {
      const n = fs.readSync(src, buf, 0, buf.length, null); if (!n) break;
      bytes += n; if (bytes > ADOPT_CAP.bytes) throw Object.assign(new Error("too big"), { code: "EBIG" });      // a file that grows while it is copied still stops
      for (let off = 0; off < n;) off += fs.writeSync(dst, buf, off, n - off);
      yield;
    }
  } finally { for (const fd of [src, dst]) if (fd >= 0) { try { fs.closeSync(fd); } catch { /* closed */ } } }
}

/** An item id (<kind>:<name>) as what it is in the store. Throws 400 for anything else. A side-by-side copy is an item of its own name (skill:notes-home, instructions:instructions-home). */
function parseItem(id) {
  const m = /^([a-z]+):(.{1,400})$/.exec(String(id || "")), def = m && KINDS[m[1]];
  if (!def) throw fail(400, "bad item", "bad");
  const kind = m[1], name = m[2], segs = kind === "command" ? name.split("/") : [name];
  if (segs.length > 3 || segs.some((s) => !SAFE.test(s) || /^\.git$/i.test(s))) throw fail(400, "bad item", "bad");
  if (kind === "instructions") { if (!/^instructions(-[\w.~@-]{1,100})?$/.test(name)) throw fail(400, "bad item", "bad"); return { id: kind + ":" + name, kind, name, def, segs: [], rel: name + ".md", base: name === "instructions" }; }
  if (kind !== "skill" && !/\.md$/i.test(name)) throw fail(400, "bad item", "bad");
  return { id: kind + ":" + name, kind, name, def, segs, rel: def.top + "/" + name, base: true };
}
const relWith = (it, suffix) => (it.def.dir ? it.rel + "-" + suffix : it.rel.replace(/\.md$/i, "") + "-" + suffix + ".md");
const nameOfRel = (it, rel) => (it.kind === "instructions" ? rel.replace(/\.md$/i, "") : rel.slice(it.def.top.length + 1));      // a store path as the item name it has ("notes-home")

/** The folder the person chose as the store ("Use this folder"), read from <dataDir>/setup/adopt.json: "" when none is chosen or it is not a folder now. */
const CHOSEN = new Map();
function chosenStore(dataDir) {
  const file = path.join(String(dataDir || ""), "setup", "adopt.json");
  try {
    const st = fs.statSync(file), key = st.mtimeMs + ":" + st.size, hit = CHOSEN.get(file);
    let dir = hit && hit.key === key ? hit.dir : null;
    if (dir === null) { const j = JSON.parse(fs.readFileSync(file, "utf8")); dir = j && typeof j.storeDir === "string" && path.isAbsolute(j.storeDir) ? j.storeDir : ""; CHOSEN.set(file, { key, dir }); }
    return dir && fs.statSync(dir).isDirectory() ? dir : "";
  } catch { return ""; }
}

function createSetupAdopt({ home, dataDir, accounts = () => [], storeDir = "", defaultStore = () => "", env = {}, consent = null, git = true, log = () => {}, audit = () => {}, now = Date.now, faults = {}, platform = process.platform } = {}) {
  if (!home || !dataDir) throw new Error("createSetupAdopt needs home and dataDir");      // never os.homedir(): a test (or a caller that forgot) must not reach the real home
  const setupDir = path.join(dataDir, "setup"), jfile = path.join(setupDir, "adopt.json"), backups = path.join(setupDir, "backups"), queueKey = PLAT.pathKey(path.resolve(jfile));
  const granted = consent || (() => readFlag(path.join(setupDir, "consent.json")));
  const val = (x) => (typeof x === "function" ? x() : x) || "";
  const sentence = (what, e) => { log("setup adopt: " + what + ": " + String((e && e.message) || e).slice(0, 300)); return what + ": " + whyOf(e); };
  const record = (what, who) => { try { audit({ kind: "setup", what, who, res: "ok" }); } catch { /* the audit tap never breaks a change */ } };
  // A test's injected fault: true fails the step the handled way (the code rolls back); "crash" stands for a kill at that point (nothing more runs, the journal stays as it is).
  const fault = (name) => { const f = faults[name]; if (f === "crash") throw Object.assign(new Error("crash at " + name), { crash: true }); if (f) throw Object.assign(new Error("fault " + name), { code: "EFAULT" }); };

  // ---- the journal (<dataDir>/setup/adopt.json, owner-only): { v, storeDir, ops: [...] }, newest last
  let state = { v: 1, storeDir: "", ops: [] };
  try { const j = JSON.parse(fs.readFileSync(jfile, "utf8")); if (j && typeof j === "object") state = { v: 1, storeDir: typeof j.storeDir === "string" ? j.storeDir : "", ops: Array.isArray(j.ops) ? j.ops.filter((o) => o && typeof o === "object" && typeof o.op === "string") : [] }; } catch { /* none yet */ }
  const persist = () => {
    if (state.ops.length > CAP.ops) { const cut = state.ops.length - CAP.ops; state.ops = state.ops.filter((o, i) => i >= cut || o.status === "started"); }      // the backups of an op that leaves the list stay on disk
    writeSecretFile(jfile, JSON.stringify(state, null, 1));
  };
  const newId = () => now().toString(36) + "-" + crypto.randomBytes(3).toString("hex");
  const started = () => state.ops.filter((o) => o.status === "started");
  const locked = (fn) => { const p = (CHAINS.get(queueKey) || Promise.resolve()).then(fn); CHAINS.set(queueKey, p.catch(() => {})); return p; };

  // ---- where the store is
  const fixedByEnv = () => !!env.BYX_SHARED;
  const chosen = () => { const d = state.storeDir; try { return d && fs.statSync(d).isDirectory() ? d : ""; } catch { return ""; } };
  const store = () => path.resolve(val(storeDir) || env.BYX_SHARED || chosen() || val(defaultStore) || path.join(home, ".byx", "shared"));
  const inStore = (s, rel) => path.join(s, ...rel.split("/"));
  const rows = () => accounts().filter((a) => a && a.id && a.folder && (a.kind === "claude" || a.kind === "codex"));
  const accountPath = (a, it) => { const n = it.def.names[a.kind]; return n && it.base ? path.join(a.folder, n, ...it.segs) : ""; };
  const suffixOf = (id) => String(id).replace(/[^\w.-]/g, "_").slice(0, 60) || "account";

  // ---- git, on the store's own repo only: --git-dir is spelled out, so a store without a .git can never write into a repo of a parent folder
  // The person's own git settings (signing, hooks, line ends) must not shape the store's commits: git reads an empty file of Byx's as the global config.
  // Ignore rules are the one thing that is honoured (see commit): what the person keeps out of a folder's history, Byx keeps out too.
  // (An empty file and not the null device: Git for Windows cannot open that one.)
  const noConfig = path.join(setupDir, "git-empty.cfg");
  const gitEnv = () => { if (!lst(noConfig)) { fs.mkdirSync(setupDir, { recursive: true }); fs.writeFileSync(noConfig, ""); } return gitEnvOf(); };
  const gitEnvOf = () => ({ ...scrubEnv(env), GIT_CONFIG_GLOBAL: noConfig, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined });
  // lockOf: the store whose index this call writes (add, commit, reset), and only when no index.lock was there as the call began: then a lock found after a
  // time-out is this call's own. A call that only reads never takes the lock, so whatever lock is there after it is someone else's.
  const exec = (args, cwd, buffer, ms = 15000, lockOf = "") => new Promise((resolve) => {
    const key = PLAT.pathKey(path.resolve(cwd)), began = Date.now(); GIT_BUSY.set(key, (GIT_BUSY.get(key) || 0) + 1);
    const mine = !!lockOf && !lst(path.join(lockOf, ".git", "index.lock"));
    execFile("git", args, { cwd, timeout: ms, windowsHide: true, maxBuffer: 16 << 20, env: Object.fromEntries(Object.entries(gitEnv()).filter(([, v]) => v !== undefined)), encoding: buffer ? "buffer" : "utf8" }, (err, stdout, stderr) => {
      const left = (GIT_BUSY.get(key) || 1) - 1; if (left > 0) GIT_BUSY.set(key, left); else GIT_BUSY.delete(key);
      const timedOut = !!err && err.killed === true;      // stopped at its time limit (the callback comes once the process is gone)
      if (timedOut && mine) LOCK_LEFT.set(key, { s: lockOf, began });
      const due = LOCK_LEFT.get(key); if (due && !left) { LOCK_LEFT.delete(key); dropStaleLock(due.s, due.began); }      // also when another git of Byx's was still at work as the call was stopped: once the last one is done
      resolve({ ok: !err, out: stdout, text: String(stdout || "") + String(stderr || ""), err, timedOut });
    });
  });
  /** After a git of Byx's was stopped at its time limit: the index.lock it left would refuse every later change to the store. It is removed only when it is plainly
   *  that git's own: the stopped call was one that writes the index (add, commit, reset) and no lock was there as it began; the lock is a plain file in the store's
   *  own .git folder (a real folder, never a link and never a "gitdir:" file that names another place), made since that call began; and no other git of Byx's is at
   *  work in this store. A lock that was there before, or one left after a call that only reads, is someone else's and is left alone. -> removed or not */
  function dropStaleLock(s, began) {
    if (GIT_BUSY.get(PLAT.pathKey(path.resolve(s)))) return false;
    const gd = path.join(s, ".git"), gst = lst(gd); if (!gst || !gst.isDirectory()) return false;
    const lock = path.join(gd, "index.lock"), st = lst(lock);
    if (!st || !st.isFile() || st.mtimeMs < began - 2000) return false;
    try { fs.unlinkSync(lock); log("setup adopt: git was stopped at its time limit; the index.lock it left in the store was removed"); return true; }
    catch (e) { log("setup adopt: a stale index.lock could not be removed: " + String((e && e.message) || e).slice(0, 200)); return false; }
  }
  const hasGit = (s) => !!lst(path.join(s, ".git"));
  // A test's stand-in for a git stopped at its time limit (faults.gitTimeout names the git command, "add" or "commit"): what such a git leaves (its index.lock,
  // unless one is there already), and the answer of a stopped call. The clean-up after it is the real one.
  const stoppedGit = (s) => { const began = Date.now(), mine = !lst(path.join(s, ".git", "index.lock")); try { fs.writeFileSync(path.join(s, ".git", "index.lock"), "", { flag: "wx" }); } catch { /* one is there already: not this git's */ } if (mine) dropStaleLock(s, began); return Promise.resolve({ ok: false, out: "", text: "stopped at its time limit", err: Object.assign(new Error("timed out"), { killed: true }), timedOut: true }); };
  const runGit = (s, args, buffer = false, ms = 15000) => (hasGit(s) && faults.gitTimeout && args[0] === faults.gitTimeout ? stoppedGit(s) : hasGit(s) ? exec(["--git-dir=" + path.join(s, ".git"), "--work-tree=" + s, "-c", "user.name=byx-setup", "-c", "user.email=byx-setup@localhost", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "core.hooksPath=", "-c", "commit.gpgsign=false", ...args], s, buffer, faults.gitMs || ms, WRITES_INDEX.has(args[0]) ? s : "") : Promise.resolve({ ok: false, out: "", text: "no repo", err: new Error("no repo") }));
  const headOf = async (s) => (git && hasGit(s) ? one((await runGit(s, ["rev-parse", "--short", "HEAD"])).out, 40) : "");
  const specOf = (rels) => { const u = [...new Set(rels)]; return u.length <= 40 ? u : [...new Set(u.map((r) => r.split("/")[0]))]; };      // many paths: their top names (a Windows command line is short)
  /** Stage exactly these store paths and commit them. -> { ok, sha, nothing }
   *  Never with --force: a file the folder's own ignore rules keep out (a .gitignore in the store or inside a skill, .git/info/exclude) stays out of the history. Such a
   *  file still moves with its skill and still works; it is only not committed, so no Undo can bring it back and no push can publish it. A path that is ignored as a
   *  whole is left out of the commit; when that leaves nothing, nothing is committed (nothing: true). */
  async function commit(s, rels, message) {
    if (!git) return { ok: true, sha: "", nothing: true };
    if (faults.commitFails) return { ok: false };
    let spec = specOf(rels);
    const ig = await runGit(s, ["check-ignore", "-z", "--", ...spec]);      // names the untracked paths an ignore rule covers (a tracked path is never named); exit 1: none
    if (ig.ok) { const out = new Set(String(ig.out).split("\0").filter(Boolean)); spec = spec.filter((p) => !out.has(p)); }
    if (!spec.length) return { ok: true, sha: await headOf(s), nothing: true };
    let a = await runGit(s, ["add", "-A", "--", ...spec], false, GIT_LONG);
    if (!a.ok && spec.length > 1 && /did not match any|ignored by one of your/.test(a.text)) {      // one path with nothing to stage stops the whole add: stage them one by one and keep the ones that took
      const took = []; for (const p of spec) { const one1 = await runGit(s, ["add", "-A", "--", p], false, GIT_LONG); if (one1.ok) took.push(p); else if (!/did not match any|ignored by one of your/.test(one1.text)) { a = one1; took.length = 0; break; } }
      if (took.length) { spec = took; a = { ok: true, text: "" }; }
    }
    if (!a.ok) { if (/did not match any|ignored by one of your/.test(a.text)) return { ok: true, sha: await headOf(s), nothing: true }; log("setup adopt: git add failed: " + a.text.slice(0, 300)); return { ok: false }; }
    const c = await runGit(s, ["commit", "-q", "--no-verify", "-m", message, "--", ...spec], false, GIT_LONG);
    if (!c.ok) { if (/nothing to commit|no changes added|nothing added/.test(c.text)) return { ok: true, sha: await headOf(s), nothing: true }; log("setup adopt: git commit failed: " + c.text.slice(0, 300)); await runGit(s, ["reset", "-q", "--", ...spec]); return { ok: false }; }
    return { ok: true, sha: await headOf(s), nothing: false };
  }
  /** Is this folder the home folder, a login folder, inside one, or around one? Asked of the path as written and of where it really is: a store path that is a link into a login folder is one too. */
  function overlapsLogin(s) {
    let rs = ""; const rest = [];      // where it really is; not there yet: its nearest folder that is, and the rest of the name
    for (let d = s, hops = 0; ;) {
      const r = real(d); if (r) { rs = path.join(r, ...rest); break; }
      const st = lst(d);
      if (st && st.isSymbolicLink() && hops++ < 16) { try { d = path.resolve(path.dirname(d), fs.readlinkSync(d).replace(/^\\\\\?\\/, "")); continue; } catch { /* read as a plain name, below */ } }      // a link to a folder that is not there yet: where it would be made
      const up = path.dirname(d); if (up === d) break; rest.unshift(path.basename(d)); d = up;
    }
    const pairs = [[s, home, false], ...rows().map((a) => [s, a.folder, true])];
    if (rs) pairs.push([rs, real(home) || home, false], ...rows().map((a) => [rs, real(a.folder) || a.folder, true]));
    return pairs.some(([x, f, both]) => inside(x, f) || (both && inside(f, x)));
  }
  /** The store folder and its repo, made when missing: git init only when it has no .git of its own, then a first commit of the managed names that are already there. */
  async function ensureStore() {
    const s = store();
    if (overlapsLogin(s)) throw fail(400, "The store cannot be a login folder or hold one.", "bad");
    try { fs.mkdirSync(s, { recursive: true }); } catch (e) { throw fail(500, sentence("the store folder could not be made", e), "failed"); }
    if (git && !hasGit(s)) {
      const r = await exec(["init", "-q", s], s);
      if (!r.ok || !hasGit(s)) { log("setup adopt: git init failed: " + r.text.slice(0, 300)); throw fail(500, "The store keeps its history in git, and git did not start on this computer.", "failed"); }
      const there = MANAGED.filter((n) => lst(path.join(s, n)));
      if (there.length) await commit(s, there, "setup: start the store");
    }
    return s;
  }
  /** Managed paths changed outside Byx (a chat edited a skill through its link) get a commit of their own, so no later Undo swallows them. */
  async function commitOutside(s) {
    if (!git || !hasGit(s)) return;
    if (lst(path.join(s, ".git", "MERGE_HEAD"))) throw fail(409, "The store is in the middle of a git merge. Finish it, then try again.", "busy");
    const r = await runGit(s, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", ...MANAGED_SPEC]);
    if (!r.ok) { log("setup adopt: git status failed: " + r.text.slice(0, 300)); return; }
    const entries = String(r.out).split("\0").filter(Boolean).map((l) => ({ xy: l.slice(0, 2), p: l.slice(3) }));
    if (!entries.length) return;
    if (entries.some((e) => UNMERGED.test(e.xy))) throw fail(409, "The store is in the middle of a git merge. Finish it, then try again.", "busy");
    await commit(s, entries.map((e) => e.p), "setup: changed outside Byx");      // the very paths git status names, never a whole top folder: an ignored file beside them is not staged
  }
  /** Before any change: finish an interrupted one, make the store, commit what changed outside. */
  async function before() {
    if (started().length) { try { await doRecover(); } catch (e) { if (!(e && e.crash)) log("setup adopt: recovery failed: " + String((e && e.message) || e).slice(0, 300)); } }
    if (started().length) throw fail(409, "An interrupted change has to be finished first.", "busy");
    const s = await ensureStore(); await commitOutside(s); return s;
  }

  // ---- links (the rules of shared-setup.js link()): a folder gets a junction on Windows or a symbolic link; a file a symbolic link, or a hard link where Windows refuses those. Nothing is ever copied.
  function link(target, dest, isDir, what = "a link could not be made") {
    if (faults.linkFails) return "Windows did not allow a link here (turn on Developer Mode, or run Byx as administrator once)";
    try { if (faults.noFileSymlink && !isDir) throw Object.assign(new Error("EPERM"), { code: "EPERM" }); fs.symlinkSync(target, dest, isDir ? PLAT.dirLinkType : "file"); return null; }
    catch (e) {
      if (!isDir && (e.code === "EPERM" || e.code === "EACCES" || e.code === "UNKNOWN")) { try { fs.linkSync(target, dest); return null; } catch (e2) { if (e2.code === "EXDEV") return "this account is on another drive, so a file cannot be shared with it (turn on Windows Developer Mode and try again)"; } }
      return (e.code === "EPERM" || e.code === "EACCES") && process.platform === "win32" ? "Windows did not allow a link here (turn on Developer Mode, or run Byx as administrator once)" : sentence(what, e);
    }
  }
  const unlink = (dest) => { try { fs.unlinkSync(dest); } catch (e1) { try { fs.rmdirSync(dest); } catch (e2) { throw e2.code === "ENOTDIR" ? e1 : e2; } } };      // a junction goes with rmdir
  const sameFile = (a, b) => { try { const x = fs.statSync(a), y = fs.statSync(b); return !!x.ino && x.ino === y.ino && x.dev === y.dev; } catch { return false; } };
  /** What a made link is, written down so Undo can tell it is still that link: { text } for a symbolic link or junction, { hard: true } for a hard link. */
  const linkMade = (dest) => { const st = lst(dest); if (st && st.isSymbolicLink()) { try { return { text: fs.readlinkSync(dest) }; } catch { return { text: "" }; } } return { hard: true }; };
  /** Is the thing at dest still the link written down in m, to this store path? "ours", "missing" or "other". */
  function linkIs(dest, m, target) {
    const st = lst(dest); if (!st) return "missing";
    if (m && m.hard) return st.isFile() && sameFile(dest, target) ? "ours" : "other";
    if (!st.isSymbolicLink()) return "other";
    try { return linkKey(dest, fs.readlinkSync(dest)) === linkKey(dest, (m && m.text) || target) ? "ours" : "other"; } catch { return "other"; }
  }
  /** The store path an account's path reads, as a store-relative posix path: "" when it does not read the store. */
  const intoStore = (s, dest) => { const rs = real(s), rp = real(dest); return rs && rp && rp !== rs && inside(rs, rp) ? posix(path.relative(rs, rp)) : ""; };
  // Moving between an account folder and the backups: a rename, and across drives copy, check the hash, then remove.
  // A copy that never writes over anything and never follows a link: a link inside is made again as a link with the same text. Not fs.cpSync: on Windows it walks
  // into a junction, and one that points at a folder above it never ends.
  function* copyTreeG(from, to, isDir) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (!isDir) { fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); return; }
    let n = 0;
    const walk = function* (a, b, depth) {
      if (depth > 12 || ++n > 2 * ADOPT_CAP.files) throw Object.assign(new Error("too deep or too many"), { code: "EBIG" });
      fs.mkdirSync(b, { mode: (fs.lstatSync(a).mode & 0o777) | 0o700 });      // refuses when something is there
      for (const e of fs.readdirSync(a, { withFileTypes: true })) {
        yield;
        const x = path.join(a, e.name), y = path.join(b, e.name);
        if (e.isSymbolicLink()) { let dir = false; try { dir = fs.statSync(x).isDirectory(); } catch { /* a link to nothing: kept as it is */ } fs.symlinkSync(fs.readlinkSync(x), y, dir ? PLAT.dirLinkType : "file"); }
        else if (e.isDirectory()) yield* walk(x, y, depth + 1);
        else if (e.isFile()) { yield* copyFileG(x, y); try { const st = fs.statSync(x); fs.utimesSync(y, st.atime, st.mtime); } catch { /* the times are a nicety */ } }
        else throw Object.assign(new Error("not a file, folder or link"), { code: "EODD" });
      }
    };
    yield* walk(from, to, 0);
  }
  function* moveG(from, to, isDir, h0) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try { if (faults.exdev) throw Object.assign(new Error("EXDEV"), { code: "EXDEV" }); fs.renameSync(from, to); return; } catch (e) { if (e.code !== "EXDEV") throw e; }
    try { yield* copyTreeG(from, to, isDir); if (h0 && (yield* contentHashG(to, ADOPT_CAP)).hash !== h0) throw Object.assign(new Error("the copy differs"), { code: "EDIFF" }); }
    catch (e) { try { yield* rmTreeG(to); } catch { /* reported by the caller */ } throw e; }
    yield* rmTreeG(from);
  }
  // The whole item, up to what adopt takes (ADOPT_CAP): asked only while something is being changed, never to draw the page.
  function* hashOfG(p) { try { const h = yield* contentHashG(p, ADOPT_CAP); return h.big || h.odd ? "?" : h.hash; } catch { return null; } }      // null: not there; "?": there, but nothing compares equal to it
  const tidy = (st) => { for (const d of [path.dirname(st.backup), path.dirname(path.dirname(st.backup))]) { try { fs.rmdirSync(d); } catch { /* not empty, or gone */ } } };
  /** Put a step's backup back at the account's path. The link (or a half-removed original) at that path goes first. Throws when the file system refuses. */
  //   What is at that path now decides: the link Byx made goes; a whole original keeps its place and the spare copy goes; a half-removed original (mine: this very
  //   call moved it out and checked the backup) is replaced by the backup; anything else is someone's own, so it stays and the backup is kept. -> false when kept.
  function* restoreG(s, st, mine = false) {
    if (!lst(st.backup)) return true;
    const cur = lst(st.dest), target = inStore(s, st.rel);
    if (cur) {
      const ours = cur.isSymbolicLink() ? intoStore(s, st.dest) === st.rel || linkIs(st.dest, st.made, target) === "ours" : !st.isDir && cur.isFile() && sameFile(st.dest, target);
      if (ours) unlink(st.dest);
      else if (!cur.isSymbolicLink() && (yield* hashOfG(st.dest)) === st.h0) { yield* rmTreeG(st.backup); tidy(st); return true; }
      else if (mine && !cur.isSymbolicLink() && (yield* hashOfG(st.backup)) === st.h0) yield* rmTreeG(st.dest);
      else { st.error = "something else is at its place now, so the backup was kept"; return false; }
    }
    yield* moveG(st.backup, st.dest, st.isDir, ""); tidy(st); return true;
  }

  // ---- what the store holds
  const journalRels = (it) => state.ops.filter((o) => o.type === "adopt" && Array.isArray(o.steps)).flatMap((o) => o.steps.filter((x) => x.item === it.id).map((x) => x.rel));
  /** The store paths that are copies of one item: its own name first, then the side-by-side ones Byx made. */
  const variantRels = (s, it) => [...new Set([it.rel, ...journalRels(it)])].filter((r) => lst(inStore(s, r)));
  /** Every account path that reads this item out of the store: [{ account, dest, rel, hard, folder }] (folder: through a linked parent folder, so not a link of its own). Only lstat, readlink and realpath. */
  function linksOf(s, it, list = rows()) {
    const out = [], rels = variantRels(s, it);
    for (const a of list) {
      const dest = accountPath(a, it), st = dest && lst(dest); if (!st) continue;
      if (st.isSymbolicLink()) { const rel = intoStore(s, dest); if (rel) out.push({ account: a.id, dest, rel, hard: false, folder: false }); continue; }
      if (st.isFile() && st.nlink > 1) { const rel = rels.find((r) => sameFile(dest, inStore(s, r))); if (rel) { out.push({ account: a.id, dest, rel, hard: true, folder: false }); continue; } }
      const rel = intoStore(s, dest); if (rel) out.push({ account: a.id, dest, rel, hard: false, folder: true });
    }
    return out;
  }
  function* storeItemsG(s) {
    const found = [], ls = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => SAFE.test(e.name) && !/^\.git$/i.test(e.name)).slice(0, CAP.list); } catch { return []; } };
    for (const e of ls(path.join(s, "skills"))) if (e.isDirectory()) found.push("skill:" + e.name);
    for (const e of ls(s)) if (e.isFile() && /^instructions(-[\w.~@-]{1,100})?\.md$/.test(e.name)) found.push("instructions:" + e.name.replace(/\.md$/, ""));
    const walk = (d, rel, depth) => { for (const e of ls(d)) { if (e.isDirectory() && depth < 3) walk(path.join(d, e.name), rel + e.name + "/", depth + 1); else if (e.isFile() && /\.md$/i.test(e.name)) found.push("command:" + rel + e.name); } };
    walk(path.join(s, "commands"), "", 1);
    for (const e of ls(path.join(s, "agents"))) if (e.isFile() && /\.md$/i.test(e.name)) found.push("agent:" + e.name);
    const its = found.map((id) => { try { return parseItem(id); } catch { return null; } }).filter(Boolean), list = rows();
    const side = new Map();      // a side-by-side copy's store path -> the item it is a copy of
    for (const o of state.ops) if (o.type === "adopt" && Array.isArray(o.steps)) for (const x of o.steps) if (x.item && x.rel) { try { const b = parseItem(x.item); if (x.rel !== b.rel) side.set(x.rel, b.id); } catch { /* an old journal line */ } }
    const out = [];
    for (const it of its) {
      if (side.has(it.rel) && its.some((b) => b.id === side.get(it.rel))) continue;      // listed under its item, below
      let h = { hash: "", files: 0 }; try { h = yield* contentHashG(inStore(s, it.rel)); } catch { /* gone meanwhile */ }
      const links = it.base ? linksOf(s, it, list) : [];
      // a big item is not hashed here, and the hash stops counting where it stops: its files are counted by name instead, so the list says how many there are
      const n = h.big && it.def.dir ? yield* countFilesG(inStore(s, it.rel)) : null;
      out.push({ id: it.id, kind: it.kind, name: it.name, files: n ? n.files : h.files, ...(h.big ? { big: true } : {}), ...(n && n.over ? { over: true } : {}), hash: h.hash, variants: variantRels(s, it).filter((r) => r !== it.rel).map((r) => nameOfRel(it, r)), links: [...new Set(links.map((l) => l.account))], using: links.map((l) => ({ account: l.account, variant: nameOfRel(it, l.rel), folder: l.folder })) });
    }
    return out.slice(0, 2000);
  }

  // ---- an existing shared folder: a folder two or more accounts already link their named items into (lstat and readlink only)
  const NAMED = [["instructions", (k) => KINDS.instructions.names[k]], ["skills", (k) => KINDS.skill.names[k]], ["commands", (k) => KINDS.command.names[k]], ["agents", (k) => KINDS.agent.names[k]]];
  const keyOf = (dir) => crypto.createHash("sha256").update(PLAT.pathKey(path.resolve(dir))).digest("hex").slice(0, 12);
  const inOtherRepo = (dir) => { if (lst(path.join(dir, ".git"))) return false; for (let d = path.dirname(dir), i = 0; i < 64; i++) { if (lst(path.join(d, ".git"))) return true; const up = path.dirname(d); if (up === d) break; d = up; } return false; };
  const storeHasItems = (s) => MANAGED.some((n) => { const st = lst(path.join(s, n)); if (!st) return false; if (!st.isDirectory()) return true; try { return fs.readdirSync(path.join(s, n)).some((x) => !x.startsWith(".")); } catch { return false; } });
  function candidates() {
    const s = store(), by = new Map(), list = rows();
    for (const a of list) for (const [name, nameIn] of NAMED) {
      const n = nameIn(a.kind); if (!n) continue;
      const dest = path.join(a.folder, n); let text; try { text = fs.readlinkSync(dest); } catch { continue; }
      const target = path.resolve(path.dirname(dest), process.platform === "win32" ? String(text).replace(/^\\\\\?\\/, "") : String(text)), dir = path.dirname(target), k = PLAT.pathKey(dir);
      if (!by.has(k)) by.set(k, { dir, accounts: new Set(), names: new Set() });
      by.get(k).accounts.add(a.id); by.get(k).names.add(name);
    }
    const out = [];
    for (const c of by.values()) {
      if (c.accounts.size < 2 || PLAT.pathKey(c.dir) === PLAT.pathKey(s)) continue;
      const st = lst(c.dir), isDir = !!st && st.isDirectory();
      const why = fixedByEnv() ? "env" : !isDir ? "missing" : inside(c.dir, home) || list.some((a) => inside(a.folder, c.dir) || inside(c.dir, a.folder)) ? "login-folder" : storeHasItems(s) ? "store-has-items" : inOtherRepo(c.dir) ? "in-repo" : "";
      out.push({ key: keyOf(c.dir), dir: c.dir, accounts: [...c.accounts].sort(), names: [...c.names].sort(), usable: !why, why });
    }
    return out.sort((a, b) => b.accounts.length - a.accounts.length || (a.dir < b.dir ? -1 : 1));
  }

  // ---- history: which changes can be undone
  const dests = (o) => (o.type === "adopt" || o.type === "pick" ? (o.steps || []).filter((x) => x.stage === "done").map((x) => PLAT.pathKey(x.dest)) : []);
  /** Why a saved edit can no longer be undone ("" while it can): the file is not what that edit wrote any more (a chat changed it through its link, or it is gone), or
   *  the store has no history of it. Such a save is over: it stays in the list, without Undo, and it never stands in the way of undoing the adopt before it. */
  function saveStale(o, seen = new Map()) {
    const key = (o.store || "") + "\n" + o.item + "\n" + o.file; let cur = seen.get(key);
    if (cur === undefined) { try { const s = path.resolve(o.store || store()); cur = sha(fs.readFileSync(fileOf(s, parseItem(o.item), o.file).p)); } catch { cur = ""; } seen.set(key, cur); }
    if (cur !== o.after) return "This changed since that edit, so the edit cannot be undone.";
    return !git || !o.commit ? "The store has no history here, so the edit cannot be undone." : "";
  }
  /** The later change that has to be undone first: null when this op is the newest one on everything it touched. A save that can no longer be undone is not one. */
  function laterChange(o, seen = new Map()) {
    const i = state.ops.indexOf(o), later = state.ops.slice(i + 1).filter((x) => x.status === "done" && !(x.type === "save" && saveStale(x, seen)));
    if (o.type === "use-store") return later[0] || null;
    const mine = new Set(dests(o)), made = new Set(o.type === "adopt" ? (o.steps || []).filter((x) => x.stage === "done" && x.created).map((x) => x.rel) : []);
    return later.find((x) => dests(x).some((d) => mine.has(d)) || (x.type === "save" && (o.type === "save" ? x.rel === o.rel && x.file === o.file : made.has(x.rel)))) || null;
  }
  const history = () => { const seen = new Map(); return state.ops.slice(-100).reverse().map((o) => { const stale = o.status === "done" && o.type === "save" ? saveStale(o, seen) : "", l = o.status === "done" && !stale ? laterChange(o, seen) : null; return { op: o.op, type: o.type, at: o.at, who: o.who || "", what: o.what || "", items: [...new Set((o.steps || []).map((x) => x.item).concat(o.item ? [o.item] : []))].slice(0, 50), status: o.status, undoable: o.status === "done" && !l && !stale, why: o.status !== "done" ? (o.why || "") : stale || (l ? "Undo the later change first: " + l.what : (o.why || "")) }; }); };

  async function view() {
    const s = store(), st = lst(s), rec = started()[0];
    return { store: { dir: s, exists: !!st && st.isDirectory(), git: hasGit(s), head: await headOf(s), fixedByEnv: fixedByEnv(), chosen: !val(storeDir) && !fixedByEnv() && !!chosen() }, items: await paced(storeItemsG(s)), history: history(), candidates: candidates(), recovery: rec ? { op: rec.op, what: rec.what || "" } : null };
  }
  const counts = () => { const c = { skill: 0, instructions: 0, command: 0, agent: 0 }; for (const i of drain(storeItemsG(store()))) c[i.kind]++; return c; };

  // ---- reading one file of a store item (the editor)
  const isText = (p, size) => { if (size > CAP.edit) return false; try { const fd = fs.openSync(p, "r"); try { const b = Buffer.alloc(Math.min(size, 1024)); fs.readSync(fd, b, 0, b.length, 0); return !b.includes(0); } finally { fs.closeSync(fd); } } catch { return false; } };
  /** The file of a store item a request names, as a real path. A skill's file is a path inside its folder (SKILL.md when none is given); every other item is one file. */
  function fileOf(s, it, file) {
    const root = inStore(s, it.rel), st = lst(root);
    if (!st || (it.def.dir ? !st.isDirectory() : !st.isFile())) throw fail(404, "The store has no such item.", "missing");
    if (!it.def.dir) { const base = path.basename(root); if (file && file !== base) throw fail(400, "bad file", "bad"); return { root, p: root, file: base, rel: it.rel }; }
    const segs = String(file || "SKILL.md").split("/");
    if (segs.length > 8 || segs.some((x) => !SAFE.test(x) || /^\.git$/i.test(x))) throw fail(400, "bad file", "bad");
    let d = root; for (const x of segs.slice(0, -1)) { d = path.join(d, x); const ds = lst(d); if (!ds || !ds.isDirectory()) throw fail(404, "The item has no such file.", "missing"); }      // a link inside a skill is never followed
    const p = path.join(root, ...segs), ps = lst(p); if (!ps || !ps.isFile()) throw fail(404, "The item has no such file.", "missing");
    return { root, p, file: segs.join("/"), rel: it.rel + "/" + segs.join("/") };
  }
  function read(item, file = "") {
    const s = store(), it = parseItem(item), f = fileOf(s, it, String(file || "")), files = [];
    const walk = (d, rel, depth) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es.sort((a, b) => (a.name < b.name ? -1 : 1))) { if (files.length >= CAP.files) return; const full = path.join(d, e.name); if (e.isDirectory() && depth < 8 && !/^\.git$/i.test(e.name)) walk(full, rel + e.name + "/", depth + 1); else if (e.isFile()) { const st = lst(full); files.push({ file: rel + e.name, bytes: st ? st.size : 0, text: !!st && SAFE.test(e.name) && isText(full, st.size) }); } } };
    if (it.def.dir) walk(f.root, "", 1); else { const st = lst(f.p); files.push({ file: f.file, bytes: st.size, text: isText(f.p, st.size) }); }
    const size = (lst(f.p) || { size: 0 }).size;
    if (size > CAP.bytes) return { item: it.id, file: f.file, text: "", hash: "", files, editable: false };      // far too big to edit: never read into memory
    const buf = fs.readFileSync(f.p), text = buf.length <= CAP.edit && !buf.includes(0);
    return { item: it.id, file: f.file, text: text ? buf.toString("utf8") : "", hash: sha(buf), files, editable: text };
  }

  // ---- adopt
  const ADOPTED = (n) => (n === 1 ? "1 item" : n + " items");
  /** What inside a skill folder cannot move to the store: a .git at any depth (the store's history would hold a repo inside a repo), and a link whose text is relative and
   *  names something outside the skill (copied as it is, it would name another place from the store, or nothing). A link with a full path, or to something inside the skill, reads the same from both places. */
  function innerTrouble(root) {
    let found = "";
    const walk = (d, depth) => {
      if (found || depth > 12) return;
      let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of es) {
        if (found) return;
        const full = path.join(d, e.name);
        if (/^\.git$/i.test(e.name)) { found = depth ? "it holds a git repository, so Byx leaves it alone" : "it is a git repository of its own"; return; }
        if (e.isSymbolicLink()) {
          let text = ""; try { text = fs.readlinkSync(full); } catch { found = "it holds a link Byx cannot read, so Byx leaves it alone"; return; }
          if (!path.isAbsolute(text) && !/^[\\/]/.test(text) && !inside(root, path.resolve(d, text))) found = "it holds a link to a file outside itself, so Byx leaves it alone";
        } else if (e.isDirectory()) walk(full, depth + 1);
      }
    };
    walk(root, 0);
    return found;
  }
  /** Phase A for one entry: a step to run, or { outcome } / { error } when there is nothing to run. Nothing is changed here. */
  function* planG(s, e, all, planned) {
    const it = parseItem(e.item), a = rows().find((x) => x.id === String(e.account || ""));
    if (!it.base) throw fail(400, "bad item", "bad");
    if (!a) throw fail(400, "no such account", "bad");
    const dest = accountPath(a, it), label = it.def.label + " " + it.name;
    if (!dest) return { error: "this kind of account has no " + it.def.label + (it.def.dir || it.kind === "instructions" ? "" : "s") + " Byx can adopt" };
    for (let d = path.dirname(dest); PLAT.pathKey(path.resolve(d)) !== PLAT.pathKey(path.resolve(a.folder)); d = path.dirname(d)) {      // every folder between the account folder and the item
      const ps = lst(d);
      if (!ps || path.dirname(d) === d) return { error: "it is not in this account" };
      if (ps.isSymbolicLink()) return { error: "this account's " + it.def.top + " folder is a link to another folder: use that folder as the store, or unlink it" };
    }
    if (inside(s, real(a.folder) || a.folder)) return { error: "this account's folder is inside the store" };
    const st = lst(dest);
    if (!st) return { error: "it is not in this account" };
    if (st.isSymbolicLink()) return intoStore(s, dest) ? { outcome: "already" } : { error: "it is a link to somewhere else already, so it is left as it is" };
    if (!it.def.dir && st.isFile() && st.nlink > 1 && variantRels(s, it).some((r) => sameFile(dest, inStore(s, r)))) return { outcome: "already" };
    if (it.def.dir ? !st.isDirectory() : !st.isFile()) return { error: "it is not a " + (it.def.dir ? "folder" : "file") + ", so Byx leaves it alone" };
    if (!it.def.dir && st.size > CAP.text) return { error: "it is too big to adopt (over 64 KB)" };      // said before a byte of it is read
    let h; try { h = yield* contentHashG(dest, ADOPT_CAP); } catch (err) { return { error: sentence("the " + label + " could not be read", err) }; }
    if (h.odd) return { error: "it holds something that is not a file or a folder" };
    if (h.big || (!it.def.dir && h.bytes > CAP.text)) return { error: it.def.dir ? TOO_BIG : "it is too big to adopt (over 64 KB)" };
    if (h.links && platform === "win32") return { error: "it holds a link, and on Windows the store's history would follow it, so Byx leaves it alone" };      // git for Windows walks into a junction: what is behind it must never end up in the store
    if (it.def.dir) { const inner = innerTrouble(dest); if (inner) return { error: inner }; const sk = lst(path.join(dest, "SKILL.md")); if (!sk || !sk.isFile()) return { error: "it has no SKILL.md, so it is not a skill" }; }
    const at = function* (rel) { return planned.has(rel) ? planned.get(rel) : yield* hashOfG(inStore(s, rel)); };
    const suffix = suffixOf(a.id), cands = [it.rel, relWith(it, suffix), ...Array.from({ length: 19 }, (_, i) => relWith(it, suffix + "-" + (i + 2)))];
    for (let i = 0; i < cands.length; i++) {
      const c = cands[i], hc = yield* at(c);
      if (hc === h.hash || hc === null) { planned.set(c, h.hash); return { step: { item: it.id, account: a.id, kind: it.kind, isDir: it.def.dir, dest, rel: c, h0: h.hash, created: hc === null, stage: "planned", outcome: i > 0 ? "side-by-side" : hc === null ? "adopted" : "linked" } }; }
      if (i === 0 && all) return { outcome: "skipped" };
    }
    return { error: "the store already holds too many different copies of it" };
  }
  /** Phases D to F for one step: back up, link, verify. Throws a sentence (as an Error with .said) after putting everything back. */
  function* linkStepG(s, st) {
    const target = inStore(s, st.rel), said = (m) => Object.assign(new Error(m), { said: m });
    if ((yield* hashOfG(st.dest)) !== st.h0) { st.stage = "rolled-back"; throw said("it changed while Byx was looking, so it was left as it is"); }
    try { yield* moveG(st.dest, st.backup, st.isDir, st.h0); }
    catch (e) { yield* restoreG(s, st, true); st.stage = "rolled-back"; throw said(sentence("the original could not be backed up, so it was left as it is", e)); }      // a throw from restore leaves the step as it is: recovery finishes it
    st.stage = "backed-up";
    try {
      fault("afterBackup");
      const err = link(target, st.dest, st.isDir, "a link could not be made");
      if (err) throw said(err);
      st.made = linkMade(st.dest); st.stage = "linked";
      fault("afterLink");
      if (!(st.made.hard ? sameFile(st.dest, target) : intoStore(s, st.dest) === st.rel) || (yield* hashOfG(real(st.dest) || st.dest)) !== st.h0) throw said("the link did not read the store's copy, so the original was put back");
      st.stage = "done";
    } catch (e) {
      if (e && e.crash) throw e;
      yield* restoreG(s, st, true); st.stage = "rolled-back"; delete st.made;      // a throw from restore itself leaves the step as it is: the op stays "started" and recovery finishes it
      throw e && e.said ? e : said(sentence("a link could not be made", e));
    }
  }
  // Hashing and copying go piece by piece (paced, above): the server answers what else is waiting every few milliseconds, also in the middle of a big item.
  // Other changes to the store wait in the queue (locked), so nothing of Byx's changes under this one meanwhile; what someone else changes is caught by the
  // checks that were always there (the hash before the backup, the whole copy's hash before the link, the hash through the link after it).
  const breath = () => new Promise((r) => setImmediate(r));
  const adopt = (entries, who = "", opts = {}) => locked(async () => {
    if (!granted()) throw fail(403, "Press Scan my setup first.", "consent");
    if (!Array.isArray(entries) || !entries.length || entries.length > CAP.entries) throw fail(400, "bad entries", "bad");
    const s = await before(), all = opts.all === true || entries.length > 1;
    const result = [], problems = [], steps = [], planned = new Map(), seen = new Set();
    for (const raw of entries) {
      const e = { item: String((raw && raw.item) || ""), account: String((raw && raw.account) || "") }, k = e.item + "\n" + e.account;
      if (seen.has(k)) continue; seen.add(k);
      if (seen.size > 1) await breath();
      let p; try { p = await paced(planG(s, e, all, planned)); } catch (err) { if (!all || !err.status) throw err; p = { error: err.message }; }
      if (p.step) steps.push({ n: steps.length + 1, ...p.step }); else if (p.outcome) result.push({ ...e, outcome: p.outcome }); else problems.push({ ...e, error: p.error });
    }
    const done = async () => ({ result, problems, store: (await view()).store, history: history() });
    if (!steps.length) return { op: "", ...(await done()) };
    const first = steps[0], it0 = parseItem(first.item), what = steps.length === 1 ? "Adopt " + it0.def.label + " " + it0.name + " from " + first.account : "Adopt " + ADOPTED(steps.length);
    const op = { op: newId(), type: "adopt", at: now(), who: one(who, 120), what, status: "started", store: s, steps };
    for (const st of steps) st.backup = path.join(backups, op.op, String(st.n), path.basename(st.dest));
    state.ops.push(op); persist();
    // B: copy what the store lacks
    for (const st of steps) {
      if (st.stage === "rolled-back") continue;      // the copy it shares with an earlier entry failed: said once, there
      if (!st.created) { st.stage = "copied"; continue; }
      await breath();
      const target = inStore(s, st.rel);
      try { await paced(copyTreeG(st.dest, target, st.isDir)); if ((await paced(hashOfG(target))) !== st.h0) throw Object.assign(new Error("the copy differs"), { code: "EDIFF" }); st.stage = "copied"; }
      catch (e) { try { await paced(rmTreeG(target)); } catch { /* left for recovery */ } st.stage = "rolled-back"; st.error = sentence("it could not be copied into the store", e); problems.push({ item: st.item, account: st.account, error: st.error }); for (const o of steps) if (o !== st && o.rel === st.rel && o.stage === "planned") { o.stage = "rolled-back"; problems.push({ item: o.item, account: o.account, error: st.error }); } }
    }
    const dropCopies = async (list, message) => { const rels = [...new Set(list.map((x) => x.rel))]; for (const r of rels) { try { await paced(rmTreeG(inStore(s, r))); } catch (e) { log("setup adopt: could not remove a store copy: " + e.message); } } if (rels.length && message) await commit(s, rels, message); };
    const giveUp = async (error) => { await dropCopies(steps.filter((x) => x.created && x.stage === "copied"), ""); for (const st of steps) if (st.stage === "copied") { st.stage = "rolled-back"; problems.push({ item: st.item, account: st.account, error }); } op.status = "rolled-back"; op.why = error; persist(); return { op: op.op, ...(await done()) }; };
    try { fault("afterCopy"); } catch (e) { if (e.crash) throw e; return giveUp("that did not work, so nothing was changed"); }
    // C: one commit
    const made = steps.filter((x) => x.created && x.stage === "copied");
    if (made.length) {
      const c = await commit(s, made.map((x) => x.rel), steps.length === 1 ? "setup: adopt " + it0.def.label + " " + it0.name + " from " + suffixOf(first.account) : "setup: adopt " + ADOPTED(steps.length));
      if (!c.ok) return giveUp("the store could not record this, so nothing was changed");
      op.commit = c.sha;
    }
    persist();
    try { fault("afterCommit"); } catch (e) { if (e.crash) throw e; for (const st of steps) if (st.stage === "copied") { st.stage = "rolled-back"; problems.push({ item: st.item, account: st.account, error: "that did not work, so nothing was changed" }); } }
    // D to F, entry by entry: one that fails rolls back alone
    let n = 0;
    for (const st of steps) {
      if (st.stage !== "copied") continue;
      await breath();
      try { await paced(linkStepG(s, st)); result.push({ item: st.item, account: st.account, outcome: st.outcome }); }
      catch (e) { if (e && e.crash) throw e; st.error = (e && e.said) || "that did not work"; problems.push({ item: st.item, account: st.account, error: st.error }); if (st.stage !== "rolled-back") { persist(); throw fail(409, "An interrupted change has to be finished first.", "busy"); } }
      if (++n % 25 === 0) persist();
    }
    // a copy this op made for an original that then changed is of no use to anyone: it goes again (one that only failed to link stays, a later adopt reuses it)
    const unused = steps.filter((x) => x.created && x.stage === "rolled-back" && x.error && /changed while/.test(x.error) && !steps.some((o) => o.rel === x.rel && o.stage === "done"));
    if (unused.length) await dropCopies(unused, "setup: drop " + ADOPTED(unused.length) + " that changed meanwhile");
    const ok = steps.filter((x) => x.stage === "done");
    op.status = ok.length ? "done" : "rolled-back"; if (!ok.length) op.why = (problems[0] && problems[0].error) || ""; persist();
    if (ok.length) record(ok.length === 1 ? "Adopted the " + parseItem(ok[0].item).def.label + " " + parseItem(ok[0].item).name + " from the account " + ok[0].account + " into the store" : "Adopted " + ADOPTED(ok.length) + " into the store", who);
    return { op: op.op, ...(await done()) };
  });

  // ---- pick: every link of an item now points at one of its copies. Nothing is deleted.
  const pick = (item, variant, who = "") => locked(async () => {
    const s = await before(), it = parseItem(item); if (!it.base) throw fail(400, "bad item", "bad");
    const to = variantRels(s, it).find((r) => nameOfRel(it, r) === String(variant || ""));
    if (!to) throw fail(404, "The store has no such copy.", "missing");
    const mine = new Set(variantRels(s, it)), steps = linksOf(s, it).filter((l) => !l.folder && l.rel !== to && mine.has(l.rel)).map((l, i) => ({ n: i + 1, item: it.id, account: l.account, isDir: it.def.dir, dest: l.dest, from: l.rel, rel: to, was: l.hard ? { hard: true } : linkMade(l.dest), stage: "planned" }));
    const result = [], problems = [], done = async () => ({ result, problems, store: (await view()).store, history: history() });
    if (!steps.length) return { op: "", ...(await done()) };
    const op = { op: newId(), type: "pick", at: now(), who: one(who, 120), what: "Use " + nameOfRel(it, to) + " for " + it.def.label + " " + it.name, status: "started", store: s, item: it.id, steps };
    state.ops.push(op); persist();
    for (const st of steps) {
      try {
        unlink(st.dest);
        const err = link(inStore(s, to), st.dest, st.isDir);
        if (err) { const back = link(inStore(s, st.from), st.dest, st.isDir); st.stage = back ? "planned" : "rolled-back"; st.error = err; problems.push({ item: st.item, account: st.account, error: err }); if (back) { persist(); throw fail(409, "An interrupted change has to be finished first.", "busy"); } continue; }
        st.made = linkMade(st.dest); st.stage = "done"; result.push({ item: st.item, account: st.account, outcome: "linked" });
      } catch (e) { if (e && (e.status || e.crash)) throw e; st.stage = lst(st.dest) ? "rolled-back" : "planned"; st.error = sentence("the link could not be changed", e); problems.push({ item: st.item, account: st.account, error: st.error }); if (st.stage === "planned") { persist(); throw fail(409, "An interrupted change has to be finished first.", "busy"); } }
    }
    op.status = steps.some((x) => x.stage === "done") ? "done" : "rolled-back"; persist();
    if (op.status === "done") record("Chose the copy " + nameOfRel(it, to) + " of the " + it.def.label + " " + it.name + " for every account that links it", who);
    return { op: op.op, ...(await done()) };
  });

  // ---- save: one text file of a store item, refused with 409 when it is not what the editor loaded
  const save = (item, file, text, base, who = "") => locked(async () => {
    if (typeof text !== "string") throw fail(400, "bad text", "bad");
    const s = await before(), it = parseItem(item), f = fileOf(s, it, String(file || ""));
    text = text.replace(/\r\n/g, "\n"); if (!text.endsWith("\n")) text += "\n";
    if (text.includes("\u0000")) throw fail(400, "bad text", "bad");
    const next = Buffer.from(text, "utf8"); if (next.length > CAP.edit) throw fail(400, "The text is too long (200 KB at most).", "bad");
    const prev = fs.readFileSync(f.p), current = sha(prev);
    if (String(base || "") !== current) throw fail(409, "This changed since you opened it.", "stale", { current });
    const hash = sha(next); if (hash === current) return { op: "", hash };
    const write = (buf) => fs.writeFileSync(f.p, buf, { flag: "r+" }), put = (buf) => { write(buf); fs.truncateSync(f.p, buf.length); };      // in place: the same file, so an account's hard link stays in step
    put(next);
    const c = await commit(s, [f.rel], "setup: edit " + it.def.label + " " + it.name + (it.def.dir ? " (" + f.file + ")" : ""));
    if (!c.ok) { put(prev); throw fail(500, "The store could not record this, so nothing was changed.", "failed"); }
    const op = { op: newId(), type: "save", at: now(), who: one(who, 120), what: "Edit " + it.def.label + " " + it.name + (it.def.dir ? " (" + f.file + ")" : ""), status: "done", store: s, item: it.id, rel: it.rel, file: f.file, before: current, after: hash, commit: c.nothing ? "" : c.sha };
    state.ops.push(op); persist(); record("Edited the " + it.def.label + " " + it.name + " in the store", who);
    return { op: op.op, hash };
  });

  // ---- undo
  /** Is a store path read by anything else: an account in the table, or a link another change made (also of an account that has left the table)? */
  const used = (s, it, rel, self) => linksOf(s, it).some((l) => l.rel === rel) || state.ops.some((o) => o.status === "done" && (o.steps || []).some((x) => x !== self && x.rel === rel && x.stage === "done" && (x.made && x.made.hard ? sameFile(x.dest, inStore(s, rel)) : intoStore(s, x.dest) === rel)));
  async function undoAdopt(s, op) {
    const kept = [], gone = [], notes = [];      // notes: undone, with something the person should know; they come after what was kept
    for (const st of [...op.steps].reverse()) {
      if (st.stage !== "done") continue;
      const it = parseItem(st.item), target = inStore(s, st.rel), keep = (why) => kept.push({ item: st.item, account: st.account, error: why });
      const is = linkIs(st.dest, st.made, target);
      if (is === "other") { keep("it points somewhere else now, so it was kept"); continue; }
      if (!lst(st.backup)) { keep("its backup is missing, so the link was kept"); continue; }
      try { if (is === "ours") unlink(st.dest); await paced(moveG(st.backup, st.dest, st.isDir, "")); tidy(st); }
      catch (e) { if (!lst(st.dest) && lst(st.backup)) { try { link(target, st.dest, st.isDir); } catch { /* reported below */ } } keep(sentence("the original could not be put back", e)); continue; }
      st.stage = "undone";
      if (granted() && (await paced(hashOfG(st.dest))) !== st.h0) kept.push({ item: st.item, account: st.account, error: "it was put back, but it is not what Byx backed up" });      // a read inside the login folder: only while the scan is allowed
      if (st.created && !used(s, it, st.rel, st)) {
        if ((await paced(hashOfG(target))) === st.h0) { try { await paced(rmTreeG(target)); gone.push(st.rel); } catch (e) { log("setup adopt: could not remove a store copy: " + e.message); } }
        else if (lst(target)) notes.push({ item: st.item, account: st.account, error: "the original was put back, and the copy in the store was changed since, so that changed copy was kept in the store" });      // an edited copy stays in the store: nothing is lost, and the person is told where it is
      }
    }
    if (gone.length) await commit(s, gone, "setup: undo adopt" + (gone.length === 1 ? " " + gone[0] : " of " + ADOPTED(gone.length)));
    return [...kept, ...notes];
  }
  async function undoPick(s, op) {
    const kept = [];
    for (const st of [...op.steps].reverse()) {
      if (st.stage !== "done") continue;
      const keep = (why) => kept.push({ item: st.item, account: st.account, error: why });
      if (linkIs(st.dest, st.made, inStore(s, st.rel)) !== "ours") { keep("it points somewhere else now, so it was kept"); continue; }
      if (!lst(inStore(s, st.from))) { keep("the copy it used before is gone, so it was kept"); continue; }
      try { unlink(st.dest); const err = link(inStore(s, st.from), st.dest, st.isDir); if (err) { link(inStore(s, st.rel), st.dest, st.isDir); keep(err); continue; } st.stage = "undone"; }
      catch (e) { keep(sentence("the link could not be changed back", e)); }
    }
    return kept;
  }
  async function undoSave(s, op) {
    const it = parseItem(op.item), f = fileOf(s, it, op.file), current = sha(fs.readFileSync(f.p));
    if (current !== op.after) throw fail(409, "This changed since that edit, so the edit cannot be undone.", "stale", { current });
    if (!git || !op.commit) throw fail(409, "The store has no history here, so the edit cannot be undone.", "stale", { current });
    const r = await runGit(s, ["show", op.commit + "^:" + f.rel], true);
    if (!r.ok || sha(r.out) !== op.before) throw fail(409, "The store's history no longer has the text from before that edit.", "stale", { current });
    fs.writeFileSync(f.p, r.out, { flag: "r+" }); fs.truncateSync(f.p, r.out.length);
    const c = await commit(s, [f.rel], "setup: undo edit " + it.def.label + " " + it.name);
    if (!c.ok) { const back = await runGit(s, ["show", op.commit + ":" + f.rel], true); if (back.ok) { fs.writeFileSync(f.p, back.out, { flag: "r+" }); fs.truncateSync(f.p, back.out.length); } throw fail(500, "The store could not record this, so nothing was changed.", "failed"); }
    return [];
  }
  const undo = (id, who = "") => locked(async () => {
    const op0 = state.ops.find((o) => o.op === String(id || "")); if (!op0) throw fail(404, "No such change.", "missing");
    const type = op0.type;
    if (type === "use-store") {
      if (op0.status !== "done") throw fail(400, "That change cannot be undone.", "bad");
      if (started().length) throw fail(409, "An interrupted change has to be finished first.", "busy");
      const l = laterChange(op0); if (l) throw fail(409, "Undo the later change first: " + l.what, "later-change");
      state.storeDir = ""; op0.status = "undone"; op0.undoneAt = now(); persist(); record("Went back to Byx's own store folder (the git history made in the other folder stays there)", who);
      return { undone: op0.op, problems: [], note: "The git history Byx made in that folder stays there.", store: (await view()).store, history: history() };
    }
    const s = await before(), op = state.ops.find((o) => o.op === op0.op);
    if (!op || op.status !== "done") throw fail(400, "That change cannot be undone.", "bad");
    if (PLAT.pathKey(path.resolve(op.store || s)) !== PLAT.pathKey(s)) throw fail(409, "The store has moved since that change, so it cannot be undone from here.", "later-change");
    const l = laterChange(op); if (l) throw fail(409, "Undo the later change first: " + l.what, "later-change");
    const kept = type === "adopt" ? await undoAdopt(s, op) : type === "pick" ? await undoPick(s, op) : type === "save" ? await undoSave(s, op) : null;
    if (!kept) throw fail(400, "That change cannot be undone.", "bad");
    const left = (op.steps || []).some((x) => x.stage === "done");
    if (!left) { op.status = "undone"; op.undoneAt = now(); } op.why = kept.length ? kept[0].error : ""; persist();
    record("Undid: " + op.what, who);
    return { undone: op.op, problems: kept, store: (await view()).store, history: history() };
  });

  // ---- use an existing shared folder as the store
  const useStore = (key, who = "") => locked(async () => {
    if (started().length) throw fail(409, "An interrupted change has to be finished first.", "busy");
    const c = candidates().find((x) => x.key === String(key || "").toLowerCase()); if (!c) throw fail(404, "No such folder.", "missing");
    if (!c.usable) throw fail(c.why === "store-has-items" ? 409 : 400, c.why === "env" ? "The store folder is set by BYX_SHARED on this computer." : c.why === "store-has-items" ? "Byx's store already holds items, so it stays the store." : c.why === "in-repo" ? "That folder is part of another git repository." : c.why === "login-folder" ? "That folder is a login folder, so it cannot be the store." : "That folder is not there.", c.why === "store-has-items" ? "exists" : "bad");
    const was = state.storeDir; state.storeDir = c.dir;
    try {
      if (PLAT.pathKey(store()) !== PLAT.pathKey(path.resolve(c.dir))) throw fail(400, "The store folder is fixed on this computer.", "bad");
      await ensureStore();
    } catch (e) { state.storeDir = was; throw e; }
    const op = { op: newId(), type: "use-store", at: now(), who: one(who, 120), what: "Use the folder " + c.accounts.length + " accounts already share as the store", status: "done", store: c.dir, steps: [] };
    state.ops.push(op); persist(); record("Chose the folder that " + c.accounts.length + " accounts already link to as the store", who);
    return { op: op.op, store: (await view()).store, history: history() };
  });

  // ---- recovery: an op left at "started" (a crash or a kill) is finished or rolled back by what is on disk, never by guessing
  async function doRecover() {
    const out = [];
    for (const op of started()) {
      if (faults.recoverFails) throw Object.assign(new Error("fault recoverFails"), { code: "EFAULT" });
      const s = path.resolve(op.store || store());
      for (const st of op.steps || []) {
        if (st.stage === "done" || st.stage === "rolled-back" || st.stage === "undone") continue;
        const cur = lst(st.dest);
        if (op.type === "pick") {      // the link was removed and the new one never made: the old one comes back
          if (!cur) { const err = link(inStore(s, st.from), st.dest, st.isDir); if (err) throw new Error("the link could not be put back"); st.stage = "rolled-back"; }
          else if (linkIs(st.dest, st.was && st.was.hard ? { hard: true } : null, inStore(s, st.rel)) === "ours") { st.made = linkMade(st.dest); st.stage = "done"; }
          else st.stage = "rolled-back";
          continue;
        }
        const target = inStore(s, st.rel), hasBackup = !!lst(st.backup);
        const linked = !!cur && hasBackup && (cur.isSymbolicLink() ? intoStore(s, st.dest) === st.rel : !st.isDir && cur.isFile() && sameFile(st.dest, target));
        if (linked && (await paced(hashOfG(real(st.dest) || st.dest))) === st.h0) { st.made = linkMade(st.dest); st.stage = "done"; continue; }      // F holds: the step had finished
        if (hasBackup) await paced(restoreG(s, st));      // the original was moved out (or half copied out): it goes back; a whole original keeps its place and the spare copy goes; something else there is left alone
        else if (!cur) { st.error = "its backup is missing"; log("setup adopt: recovery found neither the original nor its backup for " + st.item + " of " + st.account); }
        if (st.created && !op.steps.some((o) => o !== st && o.rel === st.rel && (o.stage === "done" || o.stage === "linked")) && lst(target)) {      // an uncommitted copy this step made goes; a committed one stays (a later adopt reuses it)
          const tracked = git && hasGit(s) ? (await runGit(s, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", st.rel])) : { ok: true, out: "x" };
          if (tracked.ok && String(tracked.out).length) { try { await paced(rmTreeG(target)); } catch (e) { log("setup adopt: could not remove a store copy: " + e.message); } if (git && hasGit(s)) await runGit(s, ["reset", "-q", "--", st.rel]); }
        }
        st.stage = "rolled-back";
      }
      op.status = (op.steps || []).some((x) => x.stage === "done") ? "done" : "rolled-back"; if (op.status !== "done") op.why = "It was interrupted, so it was put back."; persist();
      record((op.status === "done" ? "Finished" : "Put back") + " an interrupted change: " + op.what, op.who || "");
      out.push(op.op);
    }
    return out;
  }
  const recover = () => locked(async () => { try { return await doRecover(); } catch (e) { log("setup adopt: recovery failed: " + String((e && e.message) || e).slice(0, 300)); try { persist(); } catch { /* said above */ } throw fail(409, "The interrupted change could not be finished yet.", "busy"); } });

  // ---- routes
  function routes(api, { readJson, sendJson, loginOf = () => "", deviceScope = () => "" }) {
    const A = "/api/v2/setup/adopt";
    const answer = (res, e) => {
      const st = (e && e.status) || (e && e.code === "too_large" ? 413 : e && e.code === "bad_json" ? 400 : 500);
      if (st === 500 && !(e && e.status)) log("setup adopt: " + ((e && e.stack) || e));
      return sendJson(res, st, { ok: false, error: st === 500 && !(e && e.status) ? "internal error" : String((e && e.message) || e).slice(0, 200), ...(e && e.code && e.status ? { code: e.code } : {}), ...(e && "current" in e ? { current: e.current } : {}) });
    };
    const safe = (fn) => async (req, res, url) => { try { return await fn(req, res, url); } catch (e) { return answer(res, e); } };
    const readOnly = (req, res) => (deviceScope(req) === "read" ? (sendJson(res, 200, { ok: true, device: true, access: "read", counts: counts() }), true) : false);      // a Read only device: counts, no items, no paths, no text
    api.get(A, safe(async (req, res) => { if (readOnly(req, res)) return; return sendJson(res, 200, { ok: true, ...(await view()) }); }));
    api.get("/api/v2/setup/item", safe(async (req, res, url) => { if (readOnly(req, res)) return; return sendJson(res, 200, { ok: true, ...read(url.searchParams.get("item") || "", url.searchParams.get("file") || "") }); }));
    api.post(A, safe(async (req, res) => {
      const m = (await readJson(req, CAP.body + 10240)) || {}, who = loginOf(req), op = String(m.op || "");
      if (op === "adopt") return sendJson(res, 200, { ok: true, ...(await adopt([{ item: m.item, account: m.account }], who)) });
      if (op === "adopt-all") return sendJson(res, 200, { ok: true, ...(await adopt(Array.isArray(m.entries) ? m.entries : [], who, { all: true })) });
      if (op === "pick") return sendJson(res, 200, { ok: true, ...(await pick(m.item, m.variant, who)) });
      if (op === "save") return sendJson(res, 200, { ok: true, ...(await save(m.item, m.file, m.text, m.base, who)) });
      if (op === "undo") return sendJson(res, 200, { ok: true, ...(await undo(m.id, who)) });
      if (op === "use-store") return sendJson(res, 200, { ok: true, ...(await useStore(m.key, who)) });
      if (op === "recover") return sendJson(res, 200, { ok: true, recovered: await recover() });
      throw fail(400, "bad op: must be adopt, adopt-all, pick, save, undo, use-store or recover", "bad");
    }));
    if (started().length) setImmediate(() => recover().catch(() => { /* logged; the map offers "Finish the interrupted change" */ }));      // a change a restart cut short is put right at the next start
    return api;
  }

  return { view, read, adopt, pick, save, undo, useStore, recover, storeDir: store, routes };
}

module.exports = { createSetupAdopt, chosenStore, contentHash, shaFile, parseItem, SAFE, ADOPT_CAP, removeInSteps: rmTreeG };
