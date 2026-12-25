"use strict";
// Claude memory (the "Memory" screen). A store of Claude Code memory notes kept in a git repo on this host, OUTSIDE the app's own folder
// (default ~/byx-memory, override with BYX_MEMORY): one folder per project ("hub"), one .md note per fact,
// plus MEMORY.md, the index Claude reads at the start of a session. Whatever links or copies a hub's folder into a Claude config folder is up to
// the person; this module only reads and edits the store.
//   GET  /api/v2/claude-memory                       { ok, available, head, hubs: [{ id, title, notes, updatedAt }], folder? }   (folder: where the store would go, only while there is none)
//   GET  /api/v2/claude-memory/notes?hub=            { ok, hub, notes: [{ file, name, description, type, size, updatedAt, index }] }
//   GET  /api/v2/claude-memory/note?hub=&file=[&commit=]   { ok, hub, file, text, hash, updatedAt }   (commit = an older version, read only)
//   GET  /api/v2/claude-memory/history?hub=&file=    { ok, history: [{ commit, at, who, subject }] }
//   GET  /api/v2/claude-memory/search?q=             { ok, hits: [{ hub, title, file, name, description }] }   (2+ characters, 40 at most)
//   A Read only device gets counts from every GET above: { ok, device, access: "read", available, counts: { hubs, notes } }.
//   POST /api/v2/claude-memory/note                  { op: "save"|"delete"|"restore", hub, file, text?, base?, commit? }
//   POST /api/v2/claude-memory/create                {}  ->  { ok, created, git, folder }   the Memory page's "Create the memory store" on a host that has none yet
// Shared setup's "Project memory" (v2/shared-setup.js) links <login folder>/projects/<slug>/memory of every Claude account to the hub <slug> here, and moves an
// account's own notes in with adopt() ("Merge into shared"). It makes its own store object on the same folder: the write lock is one per folder, not per object.
// `base` is the hash the editor loaded. A save or delete whose base is not the file's current hash is refused with 409 and
// { current }, so two people (or a PC sync and this screen) can never silently overwrite each other. The hash is the SHA-256 of the
// file bytes in upper-case hex. Notes are plain text: this module never renders markup.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { execFile } = require("child_process");
const { scrubEnv } = require("../server/child-env");
const { parseFrontmatter, MEMORY } = require("../src/lib/frontmatter.ts");
const PLAT = require("../src/platform/index.ts");

// A hub is a folder name: a Claude Code project slug (C--Users-<user>-... on Windows, -home-<user>-... on Linux, -Users-<user>-... on macOS, so it may start with "-") or a named hub.
// No separators, no ":" (a git pathspec's magic prefix), no leading "." (so never "." or ".."), and no ".." anywhere. A leading "-" is safe because the name never
// reaches git as an option: every git call puts it after "--" (rel() paths) or after "<commit>:" (show), and the file system only sees it joined onto the absolute root.
const HUB = /^(?!.*\.\.)[A-Za-z0-9_-][A-Za-z0-9._-]{0,239}$/, FILE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,120}\.md$/, COMMIT = /^[0-9a-f]{7,40}$/;
const MAX_NOTE = 64 * 1024, INDEX = "MEMORY.md", HUBS = "hubs.json";
const RESERVED = new Set(["hubs.json", "memory.md", "__proto__"]);      // names the store keeps for itself (compared in lower case: some disks do not tell case apart)
const ALIAS = (s) => typeof s === "string" && s.length <= 200 && HUB.test(s) && !RESERVED.has(s.toLowerCase());      // a project slug the alias table can hold, and a hub name a request may give
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex").toUpperCase();
const fail = (status, message, extra) => Object.assign(new Error(message), { status }, extra || {});
const one = (s, n = 200) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

const slugOf = (p) => String(p).replace(/[^A-Za-z0-9]/g, "-");      // how Claude Code names a folder's project: every other character becomes "-"
/** Where the store is: BYX_MEMORY, else ~/byx-memory (outside the app's own folder). */
const memoryDirOf = (home, env = process.env) => env.BYX_MEMORY || path.join(home, "byx-memory");
const CHAINS = new Map();      // store folder (as src/platform's pathKey spells it, so two spellings of one folder are one key) -> the tail of its write queue (every store object on one folder shares it)

/**
 * A readable name for a hub folder: the project for a project hub, otherwise a plain description.
 * A hub is named after the folder its sessions started in, so a home folder is C--Users-<user name> on Windows, -home-<user name> (or -root) on Linux and -Users-<user name> on macOS.
 * `homes` lists the home-folder slugs of the machines that feed the store (this one and every host in hubs.json); that is the only way to tell where a
 * user name with a hyphen ends. Without a match a user name is one word.
 */
function hubTitle(id, homes = []) {
  const posix = id.startsWith("-");                                   // a Linux or macOS path: /home/<user>/..., /Users/<user>/..., /root, /srv/...
  let m = null;
  for (const h of homes) if (id === h || id.startsWith(h + "-")) { m = [id, id.slice(h.length)]; break; }
  if (!m) m = posix ? /^-(?:home-[^-]+|Users-[^-]+|root)(?=-|$)(.*)$/.exec(id) : /^C--Users-[^-]+(.*)$/.exec(id);
  if (!m) {
    if (/^C--Windows-System32$/i.test(id)) return "System32 (sessions started in C:\\Windows\\System32)";
    if (posix) {
      if (/^-(?:private-)?(?:tmp|var-tmp|var-folders)(?:-|$)/.test(id)) return "Scratch workspace";      // /tmp, /var/tmp, macOS's /private/tmp and /var/folders: scratch folders
      if (id === "-srv") return "Server data folder (sessions started in /srv)";
      if (id === "-") return "Root folder (sessions started in /)";
      return one(id.replace(/^-/, "").replace(/-+/g, " "), 70) || id;          // other folders (/srv/<app>, /opt/..., a worktree): the path with spaces
    }
    const drive = /^C--(.+)$/.exec(id);                               // other folders on C: (worktrees and the like): the path with spaces
    return drive ? one(drive[1].replace(/-+/g, " "), 70) : id;        // named hubs such as named-hub keep their name
  }
  const rest = m[1];
  if (rest === "") return "Home folder (sessions started in your home folder)";
  let p;
  if ((p = /^-Documents-github-(.+)$/.exec(rest))) return p[1];
  if (rest === "-Documents-github") return "GitHub folder (sessions started in Documents/github)";
  if (rest === "-Documents") return "Documents folder";
  if (/-AppData-/.test(rest) || /-scratch-/.test(rest)) return "Scratch workspace";
  if (posix) {                                                        // the other projects roots Byx looks for on Linux and macOS (src/platform/dirs.ts)
    if ((p = /^-(?:projects|src|github|Developer|code)-(.+)$/.exec(rest))) return p[1];
    if (rest === "-Developer") return "Developer folder (sessions started in ~/Developer)";
    if (rest === "-code") return "code folder (sessions started in ~/code)";
    if (rest === "-projects") return "Projects folder (sessions started in ~/projects)";
    if (rest === "-src") return "src folder (sessions started in ~/src)";
    if (rest === "-github") return "GitHub folder (sessions started in ~/github)";
  }
  return one(rest.replace(/^-/, "").replace(/-+/g, " "), 70) || id;
}

/** name, description and type from the leading --- block of a note (never throws; missing fields are ""). */
function frontMatter(text) {
  const f = parseFrontmatter(text, MEMORY);       // src/lib/frontmatter.ts: a key may be indented, the first one counts, and an empty value takes the next line
  return { name: one(f.name, 120), description: one(f.description, 300), type: one(f.type, 20) };
}
const indexLine = (file, text) => { const f = frontMatter(text), base = file.replace(/\.md$/, ""); return "- [" + (f.name || base) + "](" + file + ")" + (f.description ? " - " + f.description : ""); };
const dropIndexLines = (text, file) => String(text).split("\n").filter((l) => !l.includes("](" + file + ")")).join("\n");

const UNMERGED = /^(DD|AU|UD|UA|DU|AA|UU)$/;      // git status: a path with a merge conflict
const SAID = new Set();                           // commitWritten: what was logged once in this process (store folder + hub)
function createClaudeMemoryStore({ dir, git = true, log = () => {}, now = Date.now, pathKey = PLAT.pathKey, home = "" }) {      // home: this machine's home folder when the caller knows it (else the OS says)
  const root = path.resolve(dir), queueKey = pathKey(root);
  const gitBase = ["-C", root, "-c", "user.name=claude-memory", "-c", "user.email=claude-memory@localhost", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false"];
  const runGit = (args) => new Promise((resolve) => execFile("git", [...gitBase, ...args], { timeout: 15000, windowsHide: true, maxBuffer: 2 << 20, env: scrubEnv(process.env) }, (err, stdout) => resolve({ ok: !err, out: String(stdout || ""), err })));
  const locked = (fn) => { const p = (CHAINS.get(queueKey) || Promise.resolve()).then(fn); CHAINS.set(queueKey, p.catch(() => {})); return p; };      // one write at a time: git has a single index

  const available = () => { try { return fs.statSync(root).isDirectory(); } catch { return false; } };
  const hubDir = (hub) => { if (!HUB.test(String(hub || ""))) throw fail(400, "bad hub"); const d = path.join(root, hub); let st; try { st = fs.statSync(d); } catch { throw fail(404, "unknown hub"); } if (!st.isDirectory()) throw fail(404, "unknown hub"); return d; };
  const fileKey = (hub, file) => { if (!FILE.test(String(file || ""))) throw fail(400, "bad file name (letters, digits, . _ - and ending .md)"); return path.join(hubDir(hub), file); };
  const rel = (hub, file) => hub + "/" + file;
  const stat = (p) => { try { return fs.statSync(p); } catch { return null; } };

  // The home-folder slugs of every machine that feeds this store: the ones hubs.json lists plus this machine's own.
  function homes() {
    const out = new Set([slugOf(home || require("os").homedir())]);
    try { const j = JSON.parse(fs.readFileSync(path.join(root, "hubs.json"), "utf8")); for (const p of Object.values((j && j.hosts) || {})) if (typeof p === "string" && p) out.add(slugOf(p)); } catch { /* no hubs.json: this machine only */ }
    return [...out].sort((a, b) => b.length - a.length);       // the longest first, so a user name that starts with another one is not cut short
  }
  const titleOf = (id) => hubTitle(id, homes());

  // ---- The path-alias table: hubs.json's "aliases": { "<project slug>": "<hub id>" }, beside "hosts". One project is named after its folder, so it has one slug per
  // machine and per place it was cloned to; an alias makes a second name land in the first one's hub. The other keys of hubs.json are kept as they are, and the file is
  // written in place. A hubs.json that cannot be read is never written over: the write is refused instead.
  // A hub's folder as the alias table and the copying adopt take it: a real folder directly inside the store. A link is never followed (lstat): one that came in by a
  // pull could lead out of the store or into a login folder. hubReal also passes a hub that does not exist yet (it is made as a real folder).
  const hubReal = (id) => { const d = path.join(root, id); let s; try { s = fs.lstatSync(d); } catch { return true; } if (s.isSymbolicLink() || !s.isDirectory()) return false; try { return path.dirname(fs.realpathSync(d)) === fs.realpathSync(root); } catch { return false; } };
  const isHub = (id) => { let s; try { s = fs.lstatSync(path.join(root, id)); } catch { return false; } return s.isDirectory() && hubReal(id); };
  function readHubs() {
    let text; try { text = fs.readFileSync(path.join(root, HUBS), "utf8"); } catch (e) { if (e && e.code === "ENOENT") return {}; throw fail(409, "hubs.json in the memory store could not be read"); }
    let j; try { j = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { throw fail(409, "hubs.json in the memory store could not be read"); }
    if (!j || typeof j !== "object" || Array.isArray(j)) throw fail(409, "hubs.json in the memory store could not be read");
    return j;
  }
  const aliasTable = (j) => (j.aliases && typeof j.aliases === "object" && !Array.isArray(j.aliases) ? j.aliases : {});
  /** The alias table as it stands: { slug: hub }, only the entries that are well formed ({} when there is none, or hubs.json cannot be read). */
  function aliases() {
    const out = {}; let t; try { t = aliasTable(readHubs()); } catch { return out; }
    for (const k of Object.keys(t)) if (ALIAS(k) && typeof t[k] === "string" && HUB.test(t[k])) out[k] = t[k];
    return out;
  }
  // Set (hub: a hub id) or remove (hub: "") one alias in hubs.json. Not locked and not committed: the callers below do both. -> { prev, changed }
  function writeAlias(slug, hub) {
    const j = readHubs(), t = { ...aliasTable(j) }, prev = Object.hasOwn(t, slug) && typeof t[slug] === "string" ? t[slug] : "";
    if (prev === hub) return { prev, changed: false };
    if (hub) t[slug] = hub; else delete t[slug];
    j.aliases = t;
    fs.writeFileSync(path.join(root, HUBS), JSON.stringify(j, null, 2) + "\n", "utf8");      // in place (truncate and write), never a rename
    return { prev, changed: true };
  }
  /** Point a project slug at a hub that exists (hub "" takes the alias away). One commit. -> { aliases, changed, committed } */
  const setAlias = (slug, hub, { who = "" } = {}) => locked(async () => {
    slug = String(slug || ""); hub = String(hub || "");
    if (!ALIAS(slug)) throw fail(400, "bad project name");
    if (!available()) throw fail(404, "no memory store");
    if (hub && (!HUB.test(hub) || !isHub(hub))) throw fail(400, "bad hub: it is not in the memory store");
    const w = writeAlias(slug, hub);
    const committed = w.changed && !!stat(path.join(root, ".git")) ? await commit([HUBS], "memory: " + (hub ? "alias " + slug + " to " + hub : "remove the alias of " + slug) + (who ? " by " + one(who, 60) : "")) : false;
    return { aliases: aliases(), changed: w.changed, committed };
  });
  /**
   * The hub a project slug belongs in, first hit wins:
   *   alias   the alias table names a hub that exists
   *   same    a hub with exactly this name exists
   *   home    the slug starts with a known home folder (this machine's, or a host's in hubs.json), and exactly ONE existing hub is another home folder plus the same rest
   *   new     none of these: a new hub named after the slug
   * Read only. -> { hub, from }
   */
  function hubFor(slug) {
    slug = String(slug || ""); if (!ALIAS(slug)) throw fail(400, "bad project name");
    const t = aliases(); if (Object.hasOwn(t, slug) && isHub(t[slug])) return { hub: t[slug], from: "alias" };
    if (isHub(slug)) return { hub: slug, from: "same" };
    const hs = homes(), mine = hs.find((h) => slug === h || slug.startsWith(h + "-"));
    if (mine !== undefined) {
      const rest = slug.slice(mine.length), hits = new Set();
      for (const h of hs) { const c = h + rest; if (h !== mine && c !== slug && HUB.test(c) && isHub(c)) hits.add(c); }
      if (hits.size === 1) return { hub: [...hits][0], from: "home" };
    }
    return { hub: slug, from: "new" };
  }
  function hubs() {
    if (!available()) return [];
    const out = [];
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith(".") || !HUB.test(e.name)) continue;
      let n = 0, newest = 0;
      for (const f of fs.readdirSync(path.join(root, e.name))) { if (!FILE.test(f)) continue; const st = stat(path.join(root, e.name, f)); if (!st) continue; n++; if (st.mtimeMs > newest) newest = st.mtimeMs; }
      if (n > 0) out.push({ id: e.name, title: titleOf(e.name), notes: n, updatedAt: Math.round(newest) });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  function notes(hub) {
    const d = hubDir(hub), out = [];
    for (const f of fs.readdirSync(d)) {
      if (!FILE.test(f)) continue;
      const p = path.join(d, f), st = stat(p); if (!st || !st.isFile()) continue;
      const fm = f === INDEX ? { name: "Index (what Claude reads first)", description: "", type: "" } : frontMatter(fs.readFileSync(p, "utf8").slice(0, 4000));
      out.push({ file: f, name: fm.name || f.replace(/\.md$/, ""), description: fm.description, type: fm.type, size: st.size, updatedAt: Math.round(st.mtimeMs), index: f === INDEX });
    }
    return out.sort((a, b) => (b.index - a.index) || (b.updatedAt - a.updatedAt));
  }
  function read(hub, file) {
    const p = fileKey(hub, file), st = stat(p); if (!st || !st.isFile()) throw fail(404, "no such note");
    const buf = fs.readFileSync(p);
    return { hub, file, text: buf.toString("utf8"), hash: sha(buf), updatedAt: Math.round(st.mtimeMs) };
  }
  function search(q) {
    q = String(q || "").trim().toLowerCase(); if (q.length < 2) return [];
    const hits = [];
    for (const h of hubs()) {
      for (const f of fs.readdirSync(path.join(root, h.id))) {
        if (!FILE.test(f) || f === INDEX) continue;
        let text; try { text = fs.readFileSync(path.join(root, h.id, f), "utf8"); } catch { continue; }
        if (!(f.toLowerCase().includes(q) || text.toLowerCase().includes(q))) continue;
        const fm = frontMatter(text);
        hits.push({ hub: h.id, title: h.title, file: f, name: fm.name || f.replace(/\.md$/, ""), description: fm.description });
        if (hits.length >= 40) return hits;
      }
    }
    return hits;
  }
  const head = async () => (git && available() ? one((await runGit(["rev-parse", "--short", "HEAD"])).out, 40) : "");

  async function commit(paths, message) {
    if (!git) return false;
    const a = await runGit(["add", "-A", "--", ...paths]);
    if (!a.ok) { log("claude-memory: git add failed: " + String(a.err && a.err.message).slice(0, 200)); return false; }
    const c = await runGit(["commit", "-q", "-m", message, "--", ...paths]);
    if (!c.ok && !/nothing to commit|no changes added/.test(c.out + String(c.err && c.err.message))) { log("claude-memory: git commit failed: " + String(c.err && c.err.message).slice(0, 200)); return false; }
    return true;
  }
  function atomicWrite(p, text) { const tmp = p + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, text, "utf8"); fs.renameSync(tmp, p); }
  const checkBase = (p, base) => {
    const st = stat(p), current = st && st.isFile() ? sha(fs.readFileSync(p)) : null;
    if (current && base !== current) throw fail(409, base ? "this note changed since you opened it" : "a note with this name already exists", { current });
    if (!current && base) throw fail(409, "this note was deleted since you opened it", { current: null });
    return current;
  };

  // save: create or edit one note (hub must exist). A new note also gets an index line in MEMORY.md.
  const save = (hub, file, text, { base = null, who = "", message = "" } = {}) => locked(async () => {
    const p = fileKey(hub, file);
    if (typeof text !== "string") throw fail(400, "bad text");
    text = text.replace(/\r\n/g, "\n"); if (!text.endsWith("\n")) text += "\n";
    if (Buffer.byteLength(text) > MAX_NOTE) throw fail(400, "note too long (max " + MAX_NOTE / 1024 + " KB)");
    if (text.includes("\u0000")) throw fail(400, "bad text");
    const existed = checkBase(p, base) !== null, paths = [rel(hub, file)];
    atomicWrite(p, text);
    if (!existed && file !== INDEX) {
      const ip = path.join(hubDir(hub), INDEX), cur = stat(ip) ? fs.readFileSync(ip, "utf8") : "";
      if (!cur.includes("](" + file + ")")) { atomicWrite(ip, (cur && !cur.endsWith("\n") ? cur + "\n" : cur) + indexLine(file, text) + "\n"); paths.push(rel(hub, INDEX)); }
    }
    const committed = await commit(paths, message || ("memory: " + (existed ? "edit " : "add ") + rel(hub, file) + (who ? " by " + one(who, 60) : "")));
    return { hash: sha(Buffer.from(text, "utf8")), committed, created: !existed, indexed: paths.length > 1 };
  });
  // delete: removes the note and its index line. The index itself cannot be deleted.
  const remove = (hub, file, { base = null, who = "" } = {}) => locked(async () => {
    if (file === INDEX) throw fail(400, "the index cannot be deleted");
    const p = fileKey(hub, file);
    if (!stat(p)) throw fail(404, "no such note");
    checkBase(p, base);
    fs.unlinkSync(p);
    const paths = [rel(hub, file)], ip = path.join(hubDir(hub), INDEX);
    if (stat(ip)) { const cur = fs.readFileSync(ip, "utf8"), next = dropIndexLines(cur, file); if (next !== cur) { atomicWrite(ip, next); paths.push(rel(hub, INDEX)); } }
    return { committed: await commit(paths, "memory: delete " + rel(hub, file) + (who ? " by " + one(who, 60) : "")) };
  });

  async function history(hub, file) {
    fileKey(hub, file);
    if (!git) return [];
    const r = await runGit(["log", "-n", "30", "--pretty=format:%h%x1f%at%x1f%an%x1f%s", "--", rel(hub, file)]);
    if (!r.ok) return [];
    return r.out.split("\n").filter(Boolean).map((l) => { const [commit, at, who, subject] = l.split("\u001f"); return { commit, at: (+at || 0) * 1000, who: one(who, 60), subject: one(subject, 140) }; });
  }
  async function at(hub, file, commitId) {
    fileKey(hub, file); if (!COMMIT.test(String(commitId || ""))) throw fail(400, "bad commit");
    if (!git) throw fail(404, "no history");
    const r = await runGit(["show", commitId + ":" + rel(hub, file)]);
    if (!r.ok) throw fail(404, "that version has no such note");
    return { hub, file, text: r.out, hash: sha(Buffer.from(r.out, "utf8")), commit: commitId };
  }
  const restore = async (hub, file, commitId, { base = null, who = "" } = {}) => {
    const old = await at(hub, file, commitId);
    return save(hub, file, old.text, { base, who, message: "memory: restore " + rel(hub, file) + " to " + commitId.slice(0, 7) + (who ? " by " + one(who, 60) : "") });
  };

  // create: the store on a host that has none yet (a fresh machine; the Memory page's "Create the memory store"). Makes the folder and a git repo in it, so every
  // edit has a history from the first note on (git: false, or no git on the host: just the folder; saves then work without history, as they always did there).
  // A folder that is already there is kept as it is: only the git repo is added when it has none (its own .git, not a repo of a parent folder such as a home
  // folder kept in git). Something that is not a folder at that path is refused, never replaced. Nothing outside root is touched.
  const create = () => locked(async () => {
    let st = null; try { st = fs.statSync(root); } catch { /* not there yet: made below */ }
    if (st && !st.isDirectory()) throw fail(409, "there is a file, not a folder, at " + root + ": move it away or set BYX_MEMORY to another folder");
    let created = false;
    if (!st) { try { fs.mkdirSync(root, { recursive: true }); created = true; } catch (e) { throw fail(409, "could not make the folder " + root + " (" + String((e && e.code) || "error") + ")"); } }
    let repo = false;
    if (git) {
      repo = !!stat(path.join(root, ".git"));
      if (!repo) { const r = await runGit(["init", "-q"]); repo = r.ok; if (!r.ok) log("claude-memory: git init failed (notes are kept without history): " + String(r.err && r.err.message).slice(0, 200)); }
    }
    return { created, git: repo, folder: root };
  });

  /** The folder of a hub, made when it is not there yet (the store itself must exist: it is never made from here). Nothing is committed: git keeps no empty folder. */
  function ensureHub(hub) {
    if (!HUB.test(String(hub || ""))) throw fail(400, "bad hub");
    if (!available()) throw fail(404, "no memory store");
    const d = path.join(root, hub); fs.mkdirSync(d, { recursive: true }); return d;
  }
  // The MEMORY.md of the hub folder d gains the incoming lines it does not have yet. renames: [{ from, to, line }], the notes that are in the hub under a second name:
  // an incoming line for one of them points at that name, not at the hub's own note of the first name, and a renamed note with no incoming line gets `line` (when it has one).
  // -> the lines that were added (the file is written only when there are any)
  function indexAdd(d, incoming, renames) {
    const ip = path.join(d, INDEX), cur = stat(ip) ? fs.readFileSync(ip, "utf8") : "", have = new Set(cur.split("\n").map((l) => l.replace(/\s+$/, ""))), add = [], lined = new Set();
    const theirs = String(incoming || "").split("\n").map((x) => { let l = x.replace(/\s+$/, ""); for (const n of renames) if (l.includes("](" + n.from + ")")) { l = l.split("](" + n.from + ")").join("](" + n.to + ")"); lined.add(n.to); } return l; });
    for (const l of [...theirs, ...renames.filter((n) => !lined.has(n.to)).map((n) => n.line)]) { if (!l || have.has(l)) continue; have.add(l); add.push(l); }
    if (add.length) { fs.mkdirSync(d, { recursive: true }); atomicWrite(ip, (cur && !cur.endsWith("\n") ? cur + "\n" : cur) + add.join("\n") + "\n"); }
    return add;
  }
  // adopt: move the notes of a memory folder that is outside the store (one account's own <login folder>/projects/<slug>/memory) into a hub, losing none:
  //   a name the hub does not have    moved
  //   the same name, the same bytes   the copy is dropped
  //   the same name, other bytes      both are kept, the incoming one as <name>-<tag>.md; its MEMORY.md line is rewritten to that name (or one is made when it had none)
  //   MEMORY.md                       the hub's lines, then the incoming lines it does not have yet
  // All or nothing: the folder is looked at first, and when it holds anything that would be left behind (a folder, a link, a file that is not a note, a note name
  // the store cannot hold) NOTHING is moved and `blocked` says what is in the way. So a folder is never left half merged, with its notes gone and no link in its place.
  // A file is copied without overwriting, compared, and only then removed from where it was. The emptied folder is removed. A hub is made only when something goes
  // into it. The commit is made only when the store is a git repo of its own (<store>/.git), never into a repo of a parent folder.
  // -> { moved, dropped, renamed, left, index, removed, committed, blocked: [what is in the way, in plain words] }
  // keep: true (the setup map's memory adopt, v2/setup-memory.js) COPIES instead: the same look and the same plan, but the folder the notes came from is left exactly
  // as it was (no unlink, no rmdir, no link). A note the hub already has, under its own name or as this account's <name>-<tag>.md, is counted as `same`, so a second
  // run copies nothing. With `alias: { slug, hub }` the alias goes into hubs.json in the same commit. All or nothing here too: a copy that fails takes the others back.
  // -> { copied, same, renamed, left, index, committed, commit, blocked, added: [{ file, hash, from }], uses: [{ file, hash }], lines: [the index lines added], indexMade, alias: { slug, hub, prev } | null }
  //    added: the notes this call put in the hub (from: the note's name in the folder it came from). uses: the hub's notes this call counted as `same`.
  const adopt = (hub, fromDir, tag = "", { who = "", keep = false, alias = null } = {}) => locked(async () => {
    if (!HUB.test(String(hub || ""))) throw fail(400, "bad hub");
    if (!available()) throw fail(404, "no memory store");
    const d = path.join(root, hub), from = path.resolve(String(fromDir || ""));
    tag = String(tag).replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 40) || "other";
    let st; try { st = fs.lstatSync(from); } catch { throw fail(404, "no such folder"); }
    if (!st.isDirectory()) throw fail(400, "bad folder");                                   // lstat: a link to a folder is not taken
    const inside = path.relative(fs.realpathSync(root), fs.realpathSync(from));
    if (!inside || (!inside.startsWith("..") && !path.isAbsolute(inside))) throw fail(400, "bad folder: it is in the store already");
    if (keep && !hubReal(hub)) throw fail(400, "bad hub: it is a link", { code: "hub-link" });
    if (keep && alias) { if (!ALIAS(alias.slug) || alias.hub !== hub) throw fail(400, "bad alias"); readHubs(); }      // a hubs.json that cannot be read is found before anything is copied
    const r = keep ? { copied: 0, same: 0, renamed: 0, left: 0, index: 0, committed: false, blocked: [], added: [], uses: [], lines: [], indexMade: false, alias: null, commit: "" }
      : { moved: 0, dropped: 0, renamed: 0, left: 0, index: 0, removed: false, committed: false, blocked: [] }, paths = [], renames = [];
    // 1. look, and plan every note: nothing is changed yet
    const blocked = new Set(), plan = [], planned = new Map();      // planned: a name this merge will take in the hub -> its hash
    const inHub = (name) => { if (planned.has(name)) return planned.get(name); let s; try { s = fs.lstatSync(path.join(d, name)); } catch { return null; } try { return s.isFile() ? sha(fs.readFileSync(path.join(d, name))) : "?"; } catch { return "?"; } };
    let hasIndex = false;
    for (const e of fs.readdirSync(from, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name === INDEX && e.isFile()) { hasIndex = true; continue; }                    // merged below, after the notes
      if (e.isSymbolicLink()) { blocked.add("a link"); continue; }
      if (e.isDirectory()) { blocked.add("a folder"); continue; }
      if (!e.isFile() || !/\.md$/i.test(e.name)) { blocked.add("a file that is not a note"); continue; }
      if (!FILE.test(e.name)) { blocked.add("a note with a name the memory store cannot hold"); continue; }
      const src = path.join(from, e.name), base = e.name.replace(/\.md$/, "");
      let buf; try { buf = fs.readFileSync(src); } catch { blocked.add("a note that could not be read"); continue; }
      const mine = sha(buf); let step = null;
      for (let i = 0; i < 20 && !step; i++) {
        const name = i === 0 ? e.name : base + "-" + tag + (i > 1 ? "-" + i : "") + ".md";
        if (!FILE.test(name)) break;
        const there = inHub(name);
        if (there === null) { step = { name, renamed: i > 0 }; planned.set(name, mine); } else if (there === mine) step = { drop: true, as: i > 0 ? name : "" };
      }
      if (!step) { blocked.add("a note the memory store already has too many copies of"); continue; }
      plan.push({ src, buf, mine, from: e.name, ...step });
    }
    if (blocked.size) { r.blocked = [...blocked]; r.left = plan.length + (hasIndex ? 1 : 0); return r; }
    if (keep) {
      // 2. copy (keep: the folder the notes came from is left exactly as it was). Anything that goes wrong takes back what this call put in the hub, so a hub is never
      // left with half of a folder's notes: either every note is in, or none is and `left` says so.
      const hubMade = !stat(d), made = [], sameAs = [];
      const back = (er) => {
        for (const m of made) { try { if (sha(fs.readFileSync(m.to)) === m.hash) fs.unlinkSync(m.to); } catch { /* gone, or changed meanwhile: left */ } }
        if (hubMade) { try { fs.rmdirSync(d); } catch { /* not made, or not empty */ } }
        log("claude-memory: the notes were not copied into " + hub + " (" + String((er && er.code) || (er && er.message) || "error").slice(0, 80) + ")");
        Object.assign(r, { copied: 0, same: 0, renamed: 0, index: 0, added: [], uses: [], lines: [], indexMade: false, alias: null, left: plan.length + (hasIndex ? 1 : 0) });
        return r;
      };
      let incoming = null;
      try {
        for (const p of plan) {
          if (sha(fs.readFileSync(p.src)) !== p.mine) throw new Error("changed meanwhile");
          if (p.drop) { r.same++; r.uses.push({ file: p.as || p.from, hash: p.mine }); if (p.as) sameAs.push({ from: p.from, to: p.as, line: "" }); continue; }      // the hub has these bytes already, under this name or as this account's own copy
          const to = path.join(d, p.name); fs.mkdirSync(d, { recursive: true }); fs.copyFileSync(p.src, to, fs.constants.COPYFILE_EXCL);
          if (sha(fs.readFileSync(to)) !== p.mine) { try { fs.unlinkSync(to); } catch { /* left for a look */ } throw new Error("copy differs"); }
          made.push({ to, hash: p.mine }); r.added.push({ file: p.name, hash: p.mine, from: p.from }); paths.push(rel(hub, p.name));
          if (p.renamed) { r.renamed++; renames.push({ from: p.from, to: p.name, line: indexLine(p.name, p.buf.toString("utf8").slice(0, 4000)) }); } else r.copied++;
        }
        if (hasIndex) incoming = fs.readFileSync(path.join(from, INDEX), "utf8");
      } catch (er) { return back(er); }
      const ip = path.join(d, INDEX), had = stat(ip) ? fs.readFileSync(ip) : null;
      try {
        if (incoming !== null || renames.length) {
          const add = indexAdd(d, incoming, [...renames, ...sameAs]);
          if (add.length) { paths.push(rel(hub, INDEX)); r.index = add.length; r.lines = add; r.indexMade = had === null; }
        }
        if (alias && stat(d)) { const w = writeAlias(alias.slug, hub); if (w.changed) { r.alias = { slug: alias.slug, hub, prev: w.prev }; paths.push(HUBS); } }
      } catch (er) {
        try { if (had === null) { if (stat(ip)) fs.unlinkSync(ip); } else if (!fs.readFileSync(ip).equals(had)) atomicWrite(ip, had); } catch { /* the index stays as it is */ }
        return back(er);
      }
      const n = r.copied + r.renamed;
      if (paths.length && stat(path.join(root, ".git"))) {
        r.committed = await commit(paths, "memory: adopt " + n + (n === 1 ? " note" : " notes") + " into " + hub + " from " + tag + (who ? " by " + one(who, 60) : ""));
        if (r.committed) r.commit = await head();
      }
      return r;
    }
    // 2. move
    for (const p of plan) {
      try {
        if (p.drop) { if (sha(fs.readFileSync(p.src)) !== p.mine) throw new Error("changed meanwhile"); fs.unlinkSync(p.src); r.dropped++; continue; }
        const to = path.join(d, p.name); fs.mkdirSync(d, { recursive: true }); fs.copyFileSync(p.src, to, fs.constants.COPYFILE_EXCL);
        if (sha(fs.readFileSync(to)) !== p.mine) { try { fs.unlinkSync(to); } catch { /* left for a look */ } throw new Error("copy differs"); }
        fs.unlinkSync(p.src); paths.push(rel(hub, p.name));
        if (p.renamed) { r.renamed++; renames.push({ from: p.from, to: p.name, line: indexLine(p.name, p.buf.toString("utf8").slice(0, 4000)) }); } else r.moved++;
      } catch (er) { r.left++; log("claude-memory: a note was not merged into " + hub + " (" + String((er && er.code) || (er && er.message) || "error").slice(0, 80) + ")"); }
    }
    const fromIndex = path.join(from, INDEX);
    let incoming = null; try { if (hasIndex) incoming = fs.readFileSync(fromIndex, "utf8"); } catch { /* no index there */ }
    if (incoming !== null || renames.length) {
      try {
        const add = indexAdd(d, incoming, renames);
        if (add.length) { paths.push(rel(hub, INDEX)); r.index = add.length; }
        if (incoming !== null) fs.unlinkSync(fromIndex);
      } catch (er) { r.left++; log("claude-memory: the index was not merged into " + hub + " (" + String((er && er.code) || "error").slice(0, 80) + ")"); }
    }
    try { fs.rmdirSync(from); r.removed = true; } catch { /* a note could not be moved, and stays */ }
    const n = r.moved + r.renamed;
    if (paths.length && stat(path.join(root, ".git"))) r.committed = await commit(paths, "memory: merge " + n + (n === 1 ? " note" : " notes") + " into " + hub + " from " + tag + (who ? " by " + one(who, 60) : ""));
    return r;
  });
  // unadopt: take back what one adopt with keep put into a hub (its result's added, lines, indexMade and alias), in one commit. A note is removed only while it still
  // has the bytes that were copied in: one edited since is kept, with its index line, and named in `kept`. An index line is dropped once per line that was added. The
  // alias is put back only while it still says what the adopt wrote. The hub's folder stays, also when it ends up empty (an account's memory may be linked to it).
  // Nothing is deleted that may be the only copy. A note is removed only while the folder it was copied from (`source`) is still a real folder, is not the hub
  // itself through a link, and still holds that note as a real file with the same bytes. So after the folder was merged into the hub and linked to it (the move
  // adopt above), or was removed, the hub's notes stay and are named in `kept`. Without a `source` every note is kept. `hold` ([{ file, hash }]) names notes another
  // adopt still counts on: kept too.
  // -> { removed, kept: [file], lines, alias, committed }
  const unadopt = (hub, { added = [], lines = [], indexMade = false, alias = null, tag = "", source = "", hold = [] } = {}, { who = "" } = {}) => locked(async () => {
    if (!HUB.test(String(hub || ""))) throw fail(400, "bad hub");
    if (!available()) throw fail(404, "no memory store");
    if (!hubReal(hub)) throw fail(400, "bad hub: it is a link", { code: "hub-link" });
    const d = path.join(root, hub), paths = [], out = { removed: 0, kept: [], lines: 0, alias: false, committed: false };
    let src = ""; try { const s = source ? path.resolve(String(source)) : ""; if (s && fs.lstatSync(s).isDirectory() && fs.realpathSync(s) !== fs.realpathSync(d)) src = s; } catch { /* gone, or the hub is: nothing can be checked, so every note is kept */ }
    const held = new Set((Array.isArray(hold) ? hold : []).filter((h) => h && typeof h.file === "string").map((h) => h.file + "\n" + h.hash));
    const atSource = (a) => { if (!src) return false; const name = typeof a.from === "string" && FILE.test(a.from) ? a.from : a.file; try { const p = path.join(src, name); return fs.lstatSync(p).isFile() && sha(fs.readFileSync(p)) === a.hash; } catch { return false; } };
    for (const a of Array.isArray(added) ? added : []) {
      if (!a || !FILE.test(String(a.file || "")) || a.file === INDEX) continue;
      const p = path.join(d, a.file); let s; try { s = fs.lstatSync(p); } catch { continue; }      // gone already: nothing to take back
      let same = false; try { same = s.isFile() && sha(fs.readFileSync(p)) === a.hash; } catch { /* unreadable: kept */ }
      if (!same || held.has(a.file + "\n" + a.hash) || !atSource(a)) { out.kept.push(a.file); continue; }
      fs.unlinkSync(p); paths.push(rel(hub, a.file)); out.removed++;
    }
    const ip = path.join(d, INDEX), drop = (Array.isArray(lines) ? lines : []).filter((l) => typeof l === "string" && l && !out.kept.some((f) => l.includes("](" + f + ")")));
    if (drop.length && stat(ip)) {
      const cur = fs.readFileSync(ip, "utf8"), left = [...drop], next = cur.split("\n").filter((x) => { const i = left.indexOf(x.replace(/\s+$/, "")); if (i < 0) return true; left.splice(i, 1); return false; }).join("\n");
      if (next !== cur) {
        if (indexMade && next.trim() === "") fs.unlinkSync(ip); else atomicWrite(ip, next);
        paths.push(rel(hub, INDEX)); out.lines = drop.length - left.length;
      }
    }
    if (alias && ALIAS(alias.slug) && alias.hub === hub) {
      try {
        const now = aliasTable(readHubs()), prev = typeof alias.prev === "string" && HUB.test(alias.prev) ? alias.prev : "";
        if (Object.hasOwn(now, alias.slug) && now[alias.slug] === hub && writeAlias(alias.slug, prev).changed) { out.alias = true; paths.push(HUBS); }
      } catch { log("claude-memory: hubs.json could not be read, so an alias was left as it is"); }
    }
    tag = String(tag).replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 40);
    if (paths.length && stat(path.join(root, ".git"))) out.committed = await commit(paths, "memory: undo merge of " + out.removed + (out.removed === 1 ? " note" : " notes") + " into " + hub + (tag ? " from " + tag : "") + (who ? " by " + one(who, 60) : ""));
    return out;
  });
  // Notes changed outside Byx: by a chat, through an account's memory folder that is a link to a hub, or by hand in the store. The new, changed and deleted notes
  // of these hubs, in one commit. Only where the store is a git repo of its own, only .md notes directly inside those hubs, and at most 200 a time (the rest go with
  // the next call). A hub with a merge conflict in it (an unmerged path) is left for the person to settle, and so is the whole store while a merge is under way
  // (git commits no part of one): said in the log once, not on every call. -> how many were committed
  const commitWritten = (hubIds) => locked(async () => {
    if (!git || !stat(path.join(root, ".git"))) return 0;
    const want = new Set((hubIds || []).filter((h) => HUB.test(String(h)))), s = await runGit(["status", "--porcelain", "-z", "-uall"]), paths = [], stuck = new Set();
    if (!s.ok || !want.size) return 0;
    const parts = s.out.split("\0");
    for (let i = 0; i < parts.length; i++) {
      const xy = parts[i].slice(0, 2), p = parts[i].slice(3), cut = p.indexOf("/");
      if (/[RC]/.test(xy)) { i++; continue; }                                             // a staged rename carries a second path: not ours to commit
      if (UNMERGED.test(xy)) { stuck.add(cut > 0 ? p.slice(0, cut) : ""); continue; }
      if (cut > 0 && want.has(p.slice(0, cut)) && FILE.test(p.slice(cut + 1))) paths.push(p);
    }
    const sayOnce = (key, text) => { if (SAID.has(queueKey + "\n" + key)) return; SAID.add(queueKey + "\n" + key); log(text); };
    if (stuck.size && stat(path.join(root, ".git", "MERGE_HEAD"))) { sayOnce("", "claude-memory: the memory store is in the middle of a merge, so notes changed outside Byx are not committed until it is finished"); return 0; }
    for (const h of stuck) if (want.has(h)) sayOnce(h, "claude-memory: " + h + " has a merge conflict, so its notes changed outside Byx are not committed until it is settled");
    const mine = paths.filter((p) => !stuck.has(p.slice(0, p.indexOf("/")))).slice(0, 200);
    return mine.length && (await commit(mine, "memory: notes changed outside Byx")) ? mine.length : 0;
  });

  return { available, hubs, notes, read, search, head, save, remove, history, at, restore, create, ensureHub, adopt, unadopt, aliases, setAlias, hubFor, isHub, commitWritten, root, titleOf, queueKey };
}

function createClaudeMemory({ dir, audit = () => {}, log = () => {}, git = true }) {
  const store = createClaudeMemoryStore({ dir, git, log });
  const routes = (table) => {
    const api = table.with({ onError: (c, e) => {
      const st = (e && e.status) || (e && e.code === "too_large" ? 413 : e && /^bad /.test(String(e.message)) ? 400 : 500);
      if (st === 500) log("claude-memory: " + ((e && e.stack) || e));
      c.send(st, { ok: false, error: st === 500 ? "internal error" : String((e && e.message) || e).slice(0, 200), ...(e && "current" in e ? { current: e.current } : {}) });
    } });
    const q = (c, k) => c.url.searchParams.get(k) || "";
    const A = "/api/v2/claude-memory";
    // A Read only device: counts, whichever note, version or word it asks for. No text, no names, no folder.
    const readOnly = (c) => { const hubs = store.hubs(); return c.send(200, { ok: true, device: true, access: "read", available: store.available(), counts: { hubs: hubs.length, notes: hubs.reduce((n, h) => n + h.notes, 0) } }); };
    api.get(A, { readOnly }, async (c) => { const available = store.available(); return c.send(200, { ok: true, available, head: await store.head(), hubs: store.hubs(), ...(available ? {} : { folder: store.root }) }); });
    api.get(A + "/notes", { readOnly }, (c) => { const hub = q(c, "hub"); return c.send(200, { ok: true, hub: { id: hub, title: store.titleOf(hub) }, notes: store.notes(hub) }); });
    api.get(A + "/note", { readOnly }, async (c) => {
      const hub = q(c, "hub"), file = q(c, "file"), commit = q(c, "commit");
      return c.send(200, { ok: true, ...(commit ? await store.at(hub, file, commit) : store.read(hub, file)) });
    });
    api.get(A + "/history", { readOnly }, async (c) => c.send(200, { ok: true, history: await store.history(q(c, "hub"), q(c, "file")) }));
    api.get(A + "/search", { readOnly }, (c) => c.send(200, { ok: true, hits: store.search(q(c, "q")) }));
    api.post(A + "/note", async (c) => {
      const b = await c.body(2 * MAX_NOTE), who = c.login, op = String(b.op || "");
      let r;
      if (op === "save") r = await store.save(String(b.hub || ""), String(b.file || ""), b.text, { base: b.base || null, who });
      else if (op === "delete") r = await store.remove(String(b.hub || ""), String(b.file || ""), { base: b.base || null, who });
      else if (op === "restore") r = await store.restore(String(b.hub || ""), String(b.file || ""), String(b.commit || ""), { base: b.base || null, who });
      else throw fail(400, "bad op: must be save, delete or restore");
      audit({ kind: "memory", what: (op === "save" ? (r.created ? "Added" : "Edited") : op === "delete" ? "Deleted" : "Restored") + " memory note " + one(b.hub, 40) + "/" + one(b.file, 60), who, res: "ok" });
      return c.send(200, { ok: true, ...r });
    });
    // The store itself, on a host that has none yet (the empty Memory page's button). The same write guard and audit line as a note.
    api.post(A + "/create", async (c) => {
      const who = c.login, r = await store.create();
      audit({ kind: "memory", what: (r.created ? "Created the memory store at " : "Set up the memory store in the folder already at ") + r.folder + (r.git ? "" : " (without git history)"), who, res: "ok" });
      return c.send(200, { ok: true, ...r });
    });
  };
  return { routes, store };
}

module.exports = { createClaudeMemory, createClaudeMemoryStore, hubTitle, frontMatter, sha, MAX_NOTE, HUB, FILE, INDEX, ALIAS, slugOf, memoryDirOf };
