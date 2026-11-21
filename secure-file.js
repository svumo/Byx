"use strict";
// SG-6: the ONE place that makes a file or folder readable by its owner only. Every file Byx keeps a secret in goes through here (the authenticator seed, the passkey
// store and cookie secret, the push (VAPID) keys and subscriptions, custom-provider API keys, the audit log) and so does the data folder itself.
//   Windows: icacls, by SID (never by name: on some machines the user and the computer share a name and icacls resolves it to the MACHINE), inheritance removed, owner and
//            SYSTEM only; Everyone / Authenticated Users / Users are stripped even from a file that already had them.
//   elsewhere: chmod 600 (700 for a folder).
// It FAILS CLOSED: if the permissions cannot be set, the secret is not written (writeSecretFile deletes what it started and throws). It never logs or throws file CONTENT.
//   lockDownFile(file)            restrict an existing file (throws)
//   lockDownDir(dir)              restrict a folder and everything created in it later (children inherit), and what is in it now (throws)
//   writeSecretFile(file, data)   write atomically: an empty file is created, locked, THEN filled, then renamed over the target (no moment where the secret is readable)
//   createLockedFile(file)        make an empty locked file if there is none (for logs that are appended to)
// Every function takes an optional last argument { platform, execFileSync, chmodSync, sid } so a test can see exactly what would be run.
const fs = require("fs"), path = require("path"), cp = require("child_process");

const SYSTEM_SID = "*S-1-5-18";                                 // NT AUTHORITY\SYSTEM
const OTHERS = ["*S-1-1-0", "*S-1-5-11", "*S-1-5-32-545"];      // Everyone, Authenticated Users, Users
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
function acl(target, inherit, o) {
  const run = (o && o.execFileSync) || cp.execFileSync, sid = "*" + userSid(o || {}), icacls = sysTool("icacls.exe");
  const full = inherit ? "(OI)(CI)F" : "F";
  run(icacls, [target, "/inheritance:r", "/grant:r", sid + ":" + full, SYSTEM_SID + ":" + full, "/remove:g", ...OTHERS], { stdio: "ignore", windowsHide: true });
  // What is already inside: put it back to "inherit from the folder" (a reset), so it takes the owner-only rule too. (Never "/inheritance:r /T": that strips the children bare.)
  if (inherit) { let n = 0; try { n = fs.readdirSync(target).length; } catch { /* no folder */ } if (n) run(icacls, [path.join(target, "*"), "/reset", "/T", "/C", "/Q"], { stdio: "ignore", windowsHide: true }); }
}

function lockDownFile(file, o) {
  if (!isWin(o)) return ((o && o.chmodSync) || fs.chmodSync)(file, 0o600);
  acl(file, false, o);
}
function lockDownDir(dir, o) {
  if (!isWin(o)) return ((o && o.chmodSync) || fs.chmodSync)(dir, 0o700);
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
    throw new Error("could not save a secret file safely (" + path.basename(file) + "): " + String((e && (e.code || e.message)) || e).replace(/[A-Za-z]:\\[^\s]*|\/[^\s]*/g, "<path>").slice(0, 120));
  }
}

module.exports = { lockDownFile, lockDownDir, writeSecretFile, createLockedFile };
