"use strict";
// Read-only file explorer for a terminal chat (the Files tab of the details panel).
//   GET /api/v2/term/<id>/files[?path=<relative folder>]            { ok, root, path, entries: [{ name, type: "dir"|"file", size, mtime }], truncated }
//   GET /api/v2/term/<id>/file?path=<relative file>                 { ok, kind: "text"|"binary"|"image", name, size, text?, truncated? }
//   GET /api/v2/term/<id>/file?path=<relative file>&raw=1           the picture's own bytes (png / jpeg / gif / webp only, 5 MB at most)
//   GET /api/v2/term/<id>/changes and /diff?path=<relative file>      what the chat changed against HEAD, and one file's diff (v2/file-changes.js)
// The folder that is browsed is the SERVER's record of where that terminal runs (rootOf); the browser sends only a relative path and is never told an absolute one.
// Everything here is a refusal first: a path with anything unusual in it is rejected before the disk is touched, the root and the target are both resolved
// through real paths (so a link or junction cannot lead out, and a short 8.3 name or a different letter case cannot hide a secret), secrets are denied by name wherever they sit
// (SG-9: case-insensitive, checked for EVERY path segment of the path as asked and of the real path it resolves to), whole folders are protected by location (Byx's own data folder,
// browser profiles, the home folder's ssh / cloud / token stores), and a home folder or drive root is never browsed. Nothing in this file writes, renames or deletes.
// Contents are never logged, never rendered as markup (text is returned as text, an SVG is text, a picture is judged by its bytes) and never cached.
const fs = require("fs"), path = require("path"), os = require("os");
const { isInside, norm } = require("../server/paths");
const { sniff } = require("../server/images");

const MAX_TEXT = 512 * 1024, MAX_IMAGE = 5 * 1024 * 1024, MAX_ENTRIES = 1000, MAX_BROAD = 300, SCAN = 5000, SNIFF = 8192;
const MAX_PATH = 1024, MAX_SEGS = 40, MAX_SEG = 255;
const err = (code) => Object.assign(new Error(code), { code });
const STATUS = { bad_path: 400, not_dir: 400, not_file: 400, denied: 403, too_broad: 403, not_found: 404, no_such_terminal: 404, method_not_allowed: 405, too_large: 413, not_image: 415 };
const MESSAGE = {
  bad_path: "that path is not allowed", not_dir: "that is not a folder", not_file: "that is not a file", denied: "that file or folder is not available here",
  too_broad: "this folder is too broad to browse (a home folder or a drive)", not_found: "not found", no_such_terminal: "no such terminal", method_not_allowed: "GET only",
  too_large: "that picture is too big to show", not_image: "that is not a picture the viewer can show",
};
const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;           // Windows device names: opening one reads a device, not a file

/** The page's relative path -> its segments. Throws bad_path for anything but a plain relative path of ordinary names. */
function cleanRel(p) {
  if (p === undefined || p === null || p === "" || p === ".") return [];
  if (typeof p !== "string" || p.length > MAX_PATH) throw err("bad_path");
  if (/[\u0000-\u001f\u007f\\:]/.test(p) || /%[0-9a-f]{2}/i.test(p)) throw err("bad_path");      // NUL, backslash, drive letter and stream (:), percent-escapes (a double-encoded path)
  if (p[0] === "/" || p === "~" || p.startsWith("~/")) throw err("bad_path");                     // absolute, UNC, home
  const segs = [];
  for (const s of p.split("/")) {
    if (s === "" || s === ".") continue;
    if (s === ".." || s.length > MAX_SEG || /[. ]$/.test(s) || s[0] === " " || DEVICE.test(s)) throw err("bad_path");
    segs.push(s);
  }
  if (segs.length > MAX_SEGS) throw err("bad_path");
  return segs;
}

// Names that are refused wherever they sit, by any case. A name that RESOLVES to one of these (a link) is refused too. (SG-9)
const DENY_EXACT = new Set([
  ".git", ".ssh", ".npmrc", ".yarnrc", ".yarnrc.yml", ".netrc", "_netrc", "hosts.yml", ".aws", ".gnupg", ".htpasswd", ".pypirc", ".git-credentials", ".pgpass", ".my.cnf", ".vault-token", ".boto", ".s3cfg", ".dockercfg",
  ".kube", ".azure", ".docker", ".gcloud", "gcloud", ".terraform.d", ".password-store",
  "appdata", "application data", "local settings", "user data", "chrome-profiles", "chrome-profile", ".mozilla", "brave-browser", "bravesoftware",
  "login data", "login data-journal", "cookies", "cookies-journal", "cookies.sqlite", "web data", "local state", "key4.db", "key3.db", "logins.json", "ntuser.dat",
  "keychains",
  ".byx", "audit.jsonl", "audit.jsonl.tmp", "push-vapid.json", "push-subs.json", "custom-providers.json", "flow-keys.json", "session-accounts.json", "passkeys.json", "byx-totp", ".byx-totp", "auth.json",
]);
const DENY_RE = [
  /^\.env(\..*)?$/, /\.(pem|key|pfx|p12|p8|ppk|keystore|jks|kdbx?|gpg|asc|pgp|tfstate|tfvars|keychain|keychain-db)$/, /^id_(rsa|dsa|ecdsa|ed25519)/, /_(rsa|dsa|ecdsa|ed25519)(\.|$)/, /^credentials/, /^\.byx-/, /^\.claude/, /^secrets?(\.|$)/, /\.secrets?$/,
  /^tokens?(\.|$)/, /\.token$/, /^\.?(token|api[-_]?key|apikey)s?\.(json|txt|ya?ml|toml)$/, /^client_secret.*\.json$/, /^service[-_]?account.*\.json$/, /^totp(\.|$)/, /^ntuser\./, /^\.tfstate/,
];
// Two-segment names: a folder that is harmless on its own but holds tokens in this place.
const DENY_PAIRS = [[".config", "gh"], [".config", "gcloud"], [".config", "git"], [".config", "pip"], [".local", "share", "keyrings"]];
function denied(segs) {
  const low = segs.map((raw) => String(raw).toLowerCase());
  for (const s of low) if (DENY_EXACT.has(s) || DENY_RE.some((r) => r.test(s))) return true;
  return DENY_PAIRS.some((pair) => low.some((_, i) => pair.every((p, k) => low[i + k] === p)));
}

// Whole folders that are protected by where they are, whatever they are called inside (Byx's data folder, the browser profiles, the home folder's ssh / cloud stores). `protect` is a list of
// paths, or of { dir, except: [paths] }: the folder minus what is inside the folders named in except, never the excepted folder itself (the desktop profile's chats each have a worktree
// inside <data>/worktrees; the worktrees root is still the data folder's). Both sides are compared as real paths, so a link inside an excepted folder that leads back into the protected one
// is still refused.
const real = (p) => { const r = path.resolve(String(p)); try { return fs.realpathSync.native(r); } catch { const up = path.dirname(r); return up === r ? r : path.join(real(up), path.basename(r)); } };      // a path that does not exist yet is the real path of its nearest folder plus the rest
const below = (p, dir) => isInside(p, dir, { allowEqual: false });
/**
 * The repositories a path is in: every .git at or above it, not only the nearest (git passes over one that is not a repository, and a look that stopped there would miss the real one).
 * -> [{ top: the folder that holds .git, common: the git folder its worktrees share }]. A .git file ("gitdir: <path>": a worktree, a submodule, --separate-git-dir) is followed, and so is a
 * commondir file. This is what `git rev-parse --git-common-dir` says, without starting git for each file of a list. seen: a Map that keeps the answers of one request.
 */
const small = (f) => { try { const st = fs.statSync(f, { throwIfNoEntry: false }); return st && st.isFile() && st.size < 4096 ? fs.readFileSync(f, "utf8").trim() : ""; } catch { return ""; } };
function repoAt(d, seen) {      // the one whose .git is in this very folder, or null
  if (seen.has(d)) return seen.get(d);
  const g = path.join(d, ".git"); let st = null, dir = ""; try { st = fs.statSync(g, { throwIfNoEntry: false }); } catch { /* not to be looked at */ }
  if (st && st.isDirectory()) dir = real(g); else if (st) { const m = /^gitdir:\s*(.+)$/m.exec(small(g)); if (m) dir = real(path.resolve(d, m[1].trim())); }
  const to = dir && small(path.join(dir, "commondir")), r = dir ? { top: d, common: to ? real(path.resolve(dir, to)) : dir } : null; seen.set(d, r); return r;
}
function reposOf(p, seen) {
  for (let d = p, out = []; ; d = path.dirname(d)) { const r = repoAt(d, seen); if (r) out.push(r); if (path.dirname(d) === d) return out; }
}
const samePath = (a, b) => norm(a) === norm(b);
/** Where the folder of a { dir, repos } entry (privateDirs) is found again in the repositories a real path is in: [folder]. The whole work tree when its git folder is kept inside that folder. */
const copiesOf = (at, q) => reposOf(at, q.seen).flatMap(({ top, common }) => [...(isInside(common, q.dir) ? [top] : []), ...q.repos.filter((r) => samePath(r.common, common)).map((r) => path.join(top, r.rel))]);
/**
 * The check for many paths. The protected folders' real paths are worked out here, once, and which of them matter in a folder (they hold it or are below it, as found again in the
 * repositories it is in) once for that folder: a list of 1,000 files costs one look-up, and each file only a look for a .git of its own.
 * -> (at: a real path) => whether it is in one of them
 */
const protectedAt = (protect) => {
  const plain = (dir) => ({ dir, except: [] }), list = (protect || []).filter(Boolean), kept = list.filter((q) => q.repos), near = new Map(), copies = (p) => kept.flatMap((q) => copiesOf(p, q)).map(plain);
  const rs = list.flatMap((q) => (q.repos ? [q.dir, ...q.repos.map((r) => r.common)].map(plain) : typeof q === "string" ? [plain(real(q))] : q.dir ? [{ dir: real(q.dir), except: (q.except || []).filter(Boolean).map(real) }] : []));
  const around = (dir) => { let l = near.get(dir); if (!l) near.set(dir, l = [...rs, ...copies(dir)].filter((r) => isInside(r.dir, dir) || isInside(dir, r.dir))); return l; };
  // a folder with a .git of its own: is that a protected folder's repository, or kept in one (what is above it, around() has looked at)
  const whole = new Set(kept.flatMap((q) => [q.dir, ...q.repos.filter((r) => !r.rel).map((r) => r.common)]).map(norm));
  const ownRepo = (at) => { const own = repoAt(at, kept[0].seen); return !!own && (whole.has(norm(own.common)) || (own.common !== path.join(at, ".git") && kept.some((q) => isInside(own.common, q.dir)))); };      // a plain .git right here is in no other protected folder than one this folder is in
  const holds = (at) => (r) => isInside(at, r.dir) && !r.except.some((e) => below(at, e));
  return (at) => around(path.dirname(at)).some(holds(at)) || (kept.length > 0 && ownRepo(at));
};
const isProtected = (p, protect) => protectedAt(protect)(real(p));

/**
 * isProtected for many paths inside one real folder (the Files tab's changed-file list): the protected folders' real paths are worked out once, and each path is
 * compared as it is, with no realpath per path. Only for paths git lists under a real root: git does not walk into a linked folder, so their folders are real.
 */
const protectedCheck = (protect, root) => {      // root: that real folder (its repository may hold a copy of a { repos } folder; git lists no path inside another repository)
  const rs = (protect || []).flatMap((q) => (!q ? [] : typeof q === "string" ? [{ dir: real(q), except: [] }] : q.repos ? [q.dir, ...copiesOf(root, q)].map((dir) => ({ dir, except: [] })) : q.dir ? [{ dir: real(q.dir), except: (q.except || []).filter(Boolean).map(real) }] : []));
  return (abs) => rs.some((r) => isInside(abs, r.dir) && !r.except.some((e) => below(abs, e)));
};

/** Below a folder that a { dir, except } entry makes an exception for (the folder itself is not). */
const excepted = (p, protect) => !isInside(real(os.homedir()), p) && (protect || []).some((q) => q && typeof q === "object" && (q.except || []).some((e) => e && below(p, real(e))));

// The protect list v2/index.js hands createFiles (SG-9): Byx's data and terminals folders, the browser profiles, the second-factor and passkey files, and the home folder's ssh / cloud /
// token stores and AppData. The one hole is the chats' own worktrees on the desktop profile, and only when they are exactly <data>/worktrees and their real path is strictly inside the
// real data folder's worktrees (a BYX_WT_ROOT elsewhere, or a worktrees folder that is a link, opens nothing). The hole is cut in every entry that holds the data folder, so the app-data parents
// (~/AppData on Windows, ~/.config or ~/.local on Linux) do not shut it again; ~/Library is not listed, and tooBroad lets the hole through by `excepted`.
function protectedDirs({ desktop = false, dataDir = "", worktreeRoot = "", termsDir = "", chromeBase = "", env = {}, home = "" } = {}) {
  const wt = dataDir ? path.join(dataDir, "worktrees") : "", dataReal = dataDir ? real(dataDir) : "", same = (a, b) => isInside(a, b) && isInside(b, a);
  const hole = !!(desktop && wt && worktreeRoot && same(worktreeRoot, wt) && same(real(wt), path.join(dataReal, "worktrees")));      // a worktrees link to another folder (in the data folder or out of it) is no hole
  const homes = home ? [".byx-totp", ".byx-totp.pending", ".byx-passkeys.json", ".byx-token", ".ssh", ".aws", ".gnupg", ".kube", ".azure", ".docker", ".config", ".byx", ".claude", ".claude.json", "AppData"].map((n) => path.join(home, n)) : [];
  const list = [dataDir, termsDir, env.BYX_TERMINALS_DIR, chromeBase, env.BYX_TOTP, env.BYX_TOTP && env.BYX_TOTP + ".pending", env.BYX_PASSKEYS, ...homes].filter(Boolean);
  return list.map((q) => (hole && isInside(dataReal, real(q)) ? { dir: q, except: [wt] } : q));
}

// What a Read only paired device is not shown on top of that list, by the same rule: the places the rest of the console only gives it a count of (v2/index.js names them). Each may lie
// below a chat's folder, hold it, or be it. Another work tree of the repository a place is in holds the same files, so the same part of it counts too, and so does the git folder itself.
// -> [{ dir, repos: [{ common, rel: the place inside that repository }], seen }]: real paths, worked out once. Make a new list for each request.
const privateDirs = (dirs) => {
  const seen = new Map();
  return [...new Set(dirs.filter(Boolean).map(real))].map((dir) => ({ dir, seen, repos: reposOf(dir, seen).map(({ top, common }) => ({ common, rel: path.relative(top, dir) })) }));
};
/** Whether a diff names, as the target of a link, a protected place (git keeps a link as its target's path, mode 120000; the link may be gone, so there is nothing on the disk to look at). */
const linksInto = (text, from, inProtected) => text.split(/^(?=diff --git )/m).filter((s) => /^(?:(?:deleted file|new file|old|new) mode|index \S+) 120000$/m.test(s))
  .some((s) => s.slice(Math.max(0, s.search(/^@@ /m))).split("\n").some((l) => /^[-+]/.test(l) && inProtected(real(path.resolve(from, l.slice(1))))));

/** A folder that must never be browsed: not absolute, a drive or filesystem root, the home folder or a parent of it, one level below home, or a dot-folder / AppData in home. */
function tooBroad(root) {
  if (typeof root !== "string" || !root || !path.isAbsolute(root)) return true;
  const r = real(root), parsed = path.parse(r), home = real(os.homedir());      // (real: a short 8.3 spelling of the home folder must not make it look like some other folder)
  if (r === parsed.root || path.relative(parsed.root, r).split(path.sep).filter(Boolean).length < 2) return true;
  if (isInside(home, r)) return true;                                       // the home folder itself, or anything above it
  if (isInside(r, home)) { const first = path.relative(home, r).split(path.sep).filter(Boolean); if (first.length < 2 || first[0][0] === "." || WIDE_HIDDEN.has(first[0].toLowerCase())) return true; }
  return false;
}

// `listOnly`: a folder that is too broad to open files in (a home folder, a drive) may still show its STRUCTURE: names of folders and files, nothing is read.
// In a wide folder: dot-folders, AppData (Windows) and Library (macOS: ~/Library holds the Keychains, browser profiles, mail and app data), by name or through a junction
// ("Application Data"). Library is hidden only there: a project's own "library" folder is ordinary.
const WIDE_HIDDEN = new Set(["appdata", "library"]);
const hiddenWide = (segs) => segs.some((x) => x[0] === "." || WIDE_HIDDEN.has(x.toLowerCase()));
function resolve(root, rel, { listOnly = false, protect = [] } = {}) {
  const segs = cleanRel(rel);
  if (denied(segs)) throw err("denied");
  let rootReal; try { rootReal = fs.realpathSync.native(root); } catch { throw err("not_found"); }
  const broad = tooBroad(rootReal) && !excepted(rootReal, protect);      // a folder a protected one makes an exception for (the desktop profile's worktrees under app data) is a chat's own
  if (broad && !listOnly) throw err("too_broad");
  const inProtected = protectedAt(protect); if (inProtected(rootReal)) throw err("denied");                   // the terminal's folder is inside a protected one
  let rt; try { rt = fs.realpathSync.native(path.join(rootReal, ...segs)); } catch { throw err("not_found"); }
  if (!isInside(rt, rootReal)) throw err("denied");                          // a link or junction that leads out
  const relReal = path.relative(rootReal, rt).split(path.sep).filter(Boolean);
  if (denied(relReal)) throw err("denied");                                  // a harmless name that is really a secret
  if (inProtected(rt)) throw err("denied");                         // a link into a protected folder (Byx's data, a browser profile)
  if (broad && (hiddenWide(segs) || hiddenWide(relReal))) throw err("denied");
  return { real: rootReal, rt, segs, broad };
}

function browse(root, rel, protect = []) {
  const { real, rt, segs, broad } = resolve(root, rel, { listOnly: true, protect });
  let st; try { st = fs.statSync(rt); } catch { throw err("not_found"); }
  if (!st.isDirectory()) throw err("not_dir");
  const cap = broad ? MAX_BROAD : MAX_ENTRIES;
  const names = fs.readdirSync(rt), entries = [], inProtected = protectedAt(protect);      // worked out once for this list
  for (const name of names.slice(0, SCAN)) {
    if (denied([name])) continue;                                          // hidden, not just refused
    if (broad && hiddenWide([name])) continue;                              // a broad folder (home, a drive): no dot-folders, no AppData
    let rp, s; try { rp = fs.realpathSync.native(path.join(rt, name)); s = fs.statSync(rp); } catch { continue; }       // a dangling link
    if (!isInside(rp, real) || inProtected(rp) || denied(path.relative(real, rp).split(path.sep).filter(Boolean)) || (broad && hiddenWide(path.relative(real, rp).split(path.sep).filter(Boolean)))) continue;       // leads out, or is a secret under another name
    const type = s.isDirectory() ? "dir" : s.isFile() ? "file" : null; if (!type) continue;
    entries.push({ name, type, size: type === "file" ? s.size : 0, mtime: Math.round(s.mtimeMs) });
  }
  entries.sort((a, b) => (a.type === b.type ? 0 : a.type === "dir" ? -1 : 1) || (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0));
  return { path: segs.join("/"), root: path.basename(real), entries: entries.slice(0, cap), truncated: entries.length > cap || names.length > SCAN, broad };
}

// One file, opened once: the same descriptor is measured and read, so the file cannot grow or be swapped between the check and the read.
function withFile(root, rel, fn, protect = []) {
  const { rt, segs } = resolve(root, rel, { protect });
  let fd; try { fd = fs.openSync(rt, "r"); } catch { throw err("not_found"); }
  try {
    const st = fs.fstatSync(fd); if (!st.isFile()) throw err("not_file");
    return fn(fd, st.size, segs[segs.length - 1] || "");
  } finally { fs.closeSync(fd); }
}
const readAt = (fd, n) => { const buf = Buffer.alloc(n); let got = 0; while (got < n) { const r = fs.readSync(fd, buf, got, n - got, got); if (!r) break; got += r; } return buf.subarray(0, got); };

function readFile(root, rel, protect = []) {
  return withFile(root, rel, (fd, size, name) => {
    const head = readAt(fd, Math.min(size, SNIFF)), type = sniff(head);
    if (type) return { kind: "image", name, size, type };                   // the page asks for the bytes with raw=1
    if (head.includes(0)) return { kind: "binary", name, size };
    const body = size <= head.length ? head : readAt(fd, Math.min(size, MAX_TEXT));
    return { kind: "text", name, size, text: body.toString("utf8"), truncated: size > MAX_TEXT };
  }, protect);
}
function readImage(root, rel, protect = []) {
  return withFile(root, rel, (fd, size) => {
    const type = sniff(readAt(fd, Math.min(size, 16)));
    if (!type) throw err("not_image");
    if (size > MAX_IMAGE) throw err("too_large");
    return { type, buf: readAt(fd, size) };
  }, protect);
}

const ROUTE = /^\/api\/v2\/term\/(t\d{1,8})\/(files|file|changes|diff)$/;
const changes = require("./file-changes");
function createFiles({ rootOf, protect = [], hidden: hiddenDirs = () => [], log = () => {}, gitRun = undefined }) {      // hidden: () => privateDirs(...), for a Read only device
  const refuse = (c, code) => { log("files: refused " + code + " (" + c.match[2] + " in " + c.match[1] + ")"); c.res.setHeader("Cache-Control", "no-store"); return c.send(STATUS[code] || 500, { ok: false, error: MESSAGE[code] || "failed", code }); };
  async function show(c, more = []) {
    const { res, url, match: m } = c, fail = (code) => refuse(c, code), protectNow = () => [...(typeof protect === "function" ? protect() : protect), ...more];
    const rel = url.searchParams.get("path") || "";
    try {
      const root = rootOf(m[1]); if (!root) return fail("no_such_terminal");
      res.setHeader("Cache-Control", "no-store");
      if (m[2] === "files") return c.send(200, { ok: true, ...browse(root, rel, protectNow()) });
      if (m[2] === "changes" || m[2] === "diff") {      // the chat's changes against HEAD (v2/file-changes.js): a project folder only, as for reading a file
        const protect = protectNow(), { real: rootReal } = resolve(root, "", { protect });
        const inProtected = protect.length ? protectedCheck(protect, rootReal) : null; let inFolder = null;      // each worked out once for this request, the second when git lists a folder (a repository of its own)
        const hidden = (p) => !!inProtected && (inProtected(path.join(rootReal, ...p.split("/"))) || (p.endsWith("/") && (inFolder = inFolder || protectedAt(protect))(real(path.join(rootReal, p)))));      // a protected folder inside the chat's folder: left out, as in the explorer
        if (m[2] === "changes") {
          const list = await changes.listChanges(rootReal, { denied, hidden, run: gitRun });
          return c.send(200, { ok: true, ...list, files: list.files.map(({ untracked, ...f }) => f) });
        }
        const segs = cleanRel(rel); if (!segs.length) throw err("bad_path");
        if (denied(segs)) throw err("denied");
        const found = await changes.findChange(rootReal, segs.join("/"), { run: gitRun }), entry = found.entry;      // only a path git reports as changed (that path alone is asked)
        if (!entry) throw err("not_found");
        if (hidden(entry.path)) throw err("denied");
        if (fs.existsSync(path.join(rootReal, ...segs))) resolve(root, entry.path, { protect });      // a file on the disk (new or changed): the same link and secret checks as the explorer
        const d = await changes.fileDiff(rootReal, entry, { head: found.head, run: gitRun, pre: found.pre });
        if (more.length && linksInto(d.text, path.dirname(path.join(rootReal, ...segs)), protectedAt(protect))) throw err("denied");
        return c.send(200, { ok: true, path: entry.path, status: entry.status, ...d });
      }
      if (url.searchParams.get("raw") === "1") {
        const img = readImage(root, rel, protectNow());
        res.statusCode = 200; res.setHeader("Content-Type", img.type); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Content-Security-Policy", "sandbox");
        return res.end(img.buf);
      }
      return c.send(200, { ok: true, ...readFile(root, rel, protectNow()) });
    } catch (e) {
      if (e && STATUS[e.code]) return fail(e.code);
      log("files: error " + String((e && e.message) || e).replace(/[A-Za-z]:\\[^\s]*|\/[^\s]*/g, "<path>").slice(0, 120));       // never a path in a log
      res.setHeader("Cache-Control", "no-store"); return c.send(500, { ok: false, error: "failed", code: "failed" });
    }
  }
  // Before the terminal bridge's own /api/v2/term/ routes in createV2's list; no path is in both.
  const routes = (table) => { table.get(ROUTE, { readOnly: (c) => show(c, hiddenDirs()), wrongMethod: (c) => refuse(c, "method_not_allowed") }, (c) => show(c)); };
  return { routes };
}

// Whether a folder is the home folder, by real path (a short 8.3 spelling or a link to it counts; on Windows the case does not matter; a subfolder of home does not).
// macOS: realpath does not always give back the stored case on a case-insensitive APFS volume, so two spellings that differ only in case are the same folder when they are the same file (device and inode).
const sameFile = (a, b) => { try { const x = fs.statSync(a, { bigint: true }), y = fs.statSync(b, { bigint: true }); return x.ino !== 0n && x.dev === y.dev && x.ino === y.ino; } catch { return false; } };
const isHomeFolder = (p, home = os.homedir()) => {
  if (!p) return false;
  const a = real(p), b = real(home);
  if (process.platform === "win32") return a.toLowerCase() === b.toLowerCase();
  return a === b || (a.toLowerCase() === b.toLowerCase() && sameFile(a, b));
};

module.exports = { createFiles, real, isHomeFolder, cleanRel, denied, isProtected, protectedAt, protectedDirs, privateDirs, tooBroad, browse, readFile, readImage, MAX_TEXT, MAX_IMAGE, MAX_ENTRIES };
