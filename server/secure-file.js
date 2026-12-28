"use strict";
// SG-6: the ONE place that makes a file or folder readable by its owner only. Every file Byx keeps a secret in goes through here (the authenticator seed, the passkey
// store and cookie secret, the push (VAPID) keys and subscriptions, custom-provider API keys, the audit log) and so does the data folder itself.
//   Windows: icacls, by SID (never by name: on some machines the user and the computer share a name and icacls resolves it to the MACHINE), inheritance removed, owner and
//            SYSTEM only; Everyone / Authenticated Users / Users are stripped even from a file that already had them.
//   elsewhere: chmod 600 (700 for a folder). A folder also has what is already in it tightened (group and others lose every permission bit; links are never followed),
//            and on Linux, where the acl tools are installed, a default ACL (owner only) so that a file another program creates in it later is owner-only too: the
//            counterpart of the inherited ACL on Windows. On macOS every ACL entry is removed (chmod -N) from the file, the folder and what is in it: an allow
//            entry there bypasses the mode bits; then the folder gets an inherited owner-allow, everyone-deny pair, macOS's counterpart. A folder that belongs to another user is refused (code EOWNER), never taken over.
//   ownerOnlyProcess()   server.js, first thing: umask 077, so every file and folder this process creates is its owner's only, and a data folder owned by another
//                        user ends the process with a clear message (POSIX) instead of being used.
// It FAILS CLOSED: if the permissions cannot be set, the secret is not written (writeSecretFile deletes what it started and throws). It never logs or throws file CONTENT.
//   lockDownFile(file)            restrict an existing file (throws)
//   lockDownDir(dir)              restrict a folder and everything created in it later (children inherit), and what is in it now (throws; EOWNER: another user's folder)
//   writeSecretFile(file, data)   write atomically: an empty file is created, locked, THEN filled, then renamed over the target (no moment where the secret is readable)
//   writeSecretFileAsync(file, data)  the same without blocking the event loop, the rename retried when the file is briefly held (Windows)
//   createLockedFile(file)        make an empty locked file if there is none (for logs that are appended to)
// Every function takes an optional last argument { platform, execFileSync, chmodSync, sid } so a test can see exactly what would be run.
const fs = require("fs"), path = require("path"), cp = require("child_process");
const { scrubEnv } = require("./child-env");

const SYSTEM_SID = "*S-1-5-18";                                 // NT AUTHORITY\SYSTEM
const OTHERS = ["*S-1-1-0", "*S-1-5-11", "*S-1-5-32-545", "*S-1-5-32-544"];      // Everyone, Authenticated Users, Users, Administrators (an admin's new files can carry an explicit Administrators entry; the owner keeps access by their own SID)
let sidCache = "";

const isWin = (o) => ((o && o.platform) || process.platform) === "win32";
// Full paths to the Windows tools: a bare "whoami" can resolve to a different program (Git Bash ships one) or a planted one.
const sysTool = (n) => path.join(process.env.SystemRoot || "C:\\Windows", "System32", n);
function userSid(o = {}) {
  if (o.sid) return o.sid;
  if (sidCache) return sidCache;
  const run = o.execFileSync || cp.execFileSync;
  const out = String(run(sysTool("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true }));
  const sid = (/(S-1-\d+(?:-\d+)+)/.exec(out) || [])[1];
  if (!sid) throw new Error("could not determine your SID, so the secret was not saved");
  if (!o.execFileSync) sidCache = sid;
  return sid;
}
const aclArgs = (target, sid, full) => [target, "/inheritance:r", "/grant:r", sid + ":" + full, SYSTEM_SID + ":" + full, "/remove:g", ...OTHERS];
function acl(target, inherit, o) {
  const run = (o && o.execFileSync) || cp.execFileSync, sid = "*" + userSid(o || {}), icacls = sysTool("icacls.exe");
  const full = inherit ? "(OI)(CI)F" : "F";
  run(icacls, aclArgs(target, sid, full), { stdio: "ignore", windowsHide: true });
  // What is already inside: put it back to "inherit from the folder" (a reset), so it takes the owner-only rule too. (Never "/inheritance:r /T": that strips the children bare.)
  if (inherit) { let n = 0; try { n = fs.readdirSync(target).length; } catch { /* no folder */ } if (n) run(icacls, [path.join(target, "*"), "/reset", "/T", "/C", "/Q"], { stdio: "ignore", windowsHide: true }); }
}

// macOS: ACL allow entries add to the mode bits and get past them (an inherited "everyone allow read" survives chmod 700), so every entry is removed with /bin/chmod -N.
// Best effort, like defaultAcl: if it fails the mode bits still apply (the doctor reports a leftover ACL). Several paths per call; links were already left out by the caller.
const isMac = (o) => ((o && o.platform) || process.platform) === "darwin";
function stripAcl(paths, o) {
  const run = (o && o.execFileSync) || cp.execFileSync;
  for (let i = 0; i < paths.length; i += 200) {
    try { run("/bin/chmod", ["-N", "--", ...paths.slice(i, i + 200)], { stdio: "ignore", env: scrubEnv(process.env) }); } catch { /* not ours, gone, or no ACL support: the mode bits still apply */ }
  }
}
// macOS: what another program creates in a locked folder later is owner-only too, through an inherited ACL: the owner allowed every right, then everyone denied every
// right. macOS reads the entries in order and the first entry that names a right decides it, so the owner keeps everything and everyone else is refused whatever
// the new file's mode bits say (an "everyone deny" alone would shut the owner out as well). The counterpart of the default ACL on Linux. Best effort: on failure the
// entries are removed again and the folder's 700 still keeps others out. A secret file itself has the inherited pair removed (lockDownFile), so it is a plain 600.
const MAC_RIGHTS = "read,write,execute,delete,append,readattr,writeattr,readextattr,writeextattr,readsecurity,writesecurity,chown,list,search,add_file,add_subdirectory,delete_child,file_inherit,directory_inherit";
function inheritOwnerOnly(dir, o) {
  const run = (o && o.execFileSync) || cp.execFileSync, user = (o && o.user) || require("os").userInfo().username, target = path.resolve(dir);
  if (!/^[A-Za-z0-9._-]+$/.test(user)) return false;                  // a name chmod could read as something else: leave it to the mode bits
  const opts = { stdio: "ignore", env: scrubEnv(process.env) };
  try {
    run("/bin/chmod", ["+a", "user:" + user + " allow " + MAC_RIGHTS, target], opts);
    run("/bin/chmod", ["+a#", "1", "everyone deny " + MAC_RIGHTS, target], opts);      // at index 1, after the owner's entry (+a alone would put a deny first)
    return true;
  } catch { try { run("/bin/chmod", ["-N", "--", target], opts); } catch { /* the mode bits still apply */ } return false; }
}
function lockDownFile(file, o) {
  if (!isWin(o)) { ((o && o.chmodSync) || fs.chmodSync)(file, 0o600); if (isMac(o)) stripAcl([file], o); return; }
  acl(file, false, o);
}
let exitOnForeignOwner = false;
function ownerOnlyProcess() {
  if (process.platform !== "win32") process.umask(0o077);
  exitOnForeignOwner = true;
}
// POSIX: the folder must be ours. Root may be asked to use any folder, so the check is the same for it. No getuid (Windows, or a test faking POSIX there): not checked.
function checkOwner(dir, o) {
  const getuid = (o && o.getuid) || process.getuid; if (typeof getuid !== "function") return;
  const me = getuid(), owner = ((o && o.statSync) || fs.statSync)(dir).uid;
  if (owner === me) return;
  const e = new Error("the data folder " + dir + " belongs to another user (uid " + owner + "), not to you (uid " + me + "). Byx will not use it: give it back to your own user, or set BYX_DATA to a folder of your own.");
  e.code = "EOWNER"; throw e;
}
// What is already inside: group and others lose every bit. lstat, so a link is skipped (chmod would change whatever it points at); a file that is not ours is left as it is.
function tightenTree(dir, chmod, seen) {
  const todo = [dir];
  while (todo.length) {
    const d = todo.pop(); let names = []; try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names) {
      const p = path.join(d, n); let st; try { st = fs.lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (seen) seen.push(p);                                               // (macOS: its ACL is removed too, whatever its mode bits say)
      if (st.mode & 0o077) { try { chmod(p, st.mode & 0o7700); } catch { /* not ours, or gone */ } }
      if (st.isDirectory()) todo.push(p);
    }
  }
}
// Linux: a default ACL of owner only on the folder and the folders in it, so what any program creates there later gets no group or other bits whatever its umask.
// Best effort: without the acl tools (Debian/Ubuntu: apt install acl) or on a file system without ACLs, Byx's own files are still owner-only through its umask.
function defaultAcl(dir, o) {
  const setfacl = ["/usr/bin/setfacl", "/bin/setfacl"].find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }); if (!setfacl) return false;
  try { ((o && o.execFileSync) || cp.execFileSync)(setfacl, ["-R", "-P", "-d", "-m", "u::rwx,g::---,o::---", "--", dir], { stdio: "ignore", env: scrubEnv(process.env) }); return true; } catch { return false; }
}
function lockDownDir(dir, o) {
  if (!isWin(o)) {
    try { checkOwner(dir, o); }
    catch (e) { if (e.code === "EOWNER" && exitOnForeignOwner) { console.error("byx: " + e.message); process.exit(1); } throw e; }
    const chmod = (o && o.chmodSync) || fs.chmodSync;
    chmod(dir, 0o700);
    const kids = isMac(o) ? [] : null;
    if (!(o && o.chmodSync) || (o && o.children)) tightenTree(dir, chmod, kids);      // a test that fakes chmodSync sees the folder call only, unless it asks for the children too
    if (((o && o.platform) || process.platform) === "linux") defaultAcl(dir, o);
    if (kids) { stripAcl([dir, ...kids], o); inheritOwnerOnly(dir, o); }
    return;
  }
  acl(dir, true, o);
}
function createLockedFile(file, o) {
  if (fs.existsSync(file)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "", { mode: 0o600, flag: "wx" });
  try { lockDownFile(file, o); } catch (e) { try { fs.unlinkSync(file); } catch { /* never written */ } throw e; }
  return true;
}
function writeSecretFile(file, data, o) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + "." + process.pid + ".tmp";
  try {
    fs.writeFileSync(tmp, "", { mode: 0o600 });
    lockDownFile(tmp, o);                                       // locked while still empty: the secret never exists with wider permissions
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* nothing was written */ }
    throw unsafe(file, e);
  }
}
const unsafe = (file, e) => new Error("could not save a secret file safely (" + path.basename(file) + "): " + String((e && (e.code || e.message)) || e).replace(/[A-Za-z]:\\[^\s]*|\/[^\s]*/g, "<path>").slice(0, 120));

// The same write off the event loop, for a file that is saved while terminals are streaming (on Windows icacls is a process of its own each time). A Windows rename
// over a file an antivirus or indexer holds fails for a moment (EPERM, EBUSY, EACCES), so it is tried again a few times.
let tmpSeq = 0;
const runAsync = (file, args, options) => new Promise((ok, no) => cp.execFile(file, args, options, (e, out) => (e ? no(e) : ok(out))));
async function lockDownFileAsync(file, o) {
  if (!isWin(o)) return lockDownFile(file, o);
  const run = (o && o.execFile) || runAsync;
  let sid = (o && o.sid) || sidCache;
  if (!sid) {
    sid = (/(S-1-\d+(?:-\d+)+)/.exec(String(await run(sysTool("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true }))) || [])[1];
    if (!sid) throw new Error("could not determine your SID, so the secret was not saved");
    if (!(o && o.execFile)) sidCache = sid;
  }
  await run(sysTool("icacls.exe"), aclArgs(file, "*" + sid, "F"), { windowsHide: true });
}
async function writeSecretFileAsync(file, data, o) {
  const tmp = file + "." + process.pid + "." + ++tmpSeq + ".tmp", rename = (o && o.rename) || fs.promises.rename;
  try {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(tmp, "", { mode: 0o600 });
    await lockDownFileAsync(tmp, o);
    await fs.promises.writeFile(tmp, data);
    for (let i = 0; ; i++) {
      try { await rename(tmp, file); return; }
      catch (e) { if (i >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) throw e; await new Promise((r) => setTimeout(r, 40 * (i + 1))); }
    }
  } catch (e) {
    await fs.promises.unlink(tmp).catch(() => {});
    throw unsafe(file, e);
  }
}

module.exports = { lockDownFile, lockDownDir, writeSecretFile, writeSecretFileAsync, createLockedFile, ownerOnlyProcess };
