"use strict";
// One Chrome per Claude account, so browser automation (Claude in Chrome) always runs in the browser signed in to the right claude.ai account.
// The extension only works for the claude.ai account it is signed in to: a personal session must use the personal Chrome, and so on.
//   the folders come from the account table (accounts.js): spare -> the normal Chrome (its Default profile), work / personal -> ~/.chrome-profiles/<account>
// This module reports each account's Chrome (open? extension installed?) and opens it on request. It never types a password: signing in is the
// person's; "re-auth" only opens claude.ai/login in the right Chrome. Same behaviour as ~/.claude/chrome/chrome-account.ps1.
// The URLs it can open are fixed (the extension's store page, claude.ai/login): nothing a client sends becomes a URL or a command line.
const fs = require("fs"), path = require("path"), { spawn } = require("child_process");
const ACC = require("./accounts");
const EXT_ID = "fcoeoabgfenejglbffodgkkbkcdhcgfn";
const STORE_URL = "https://chromewebstore.google.com/detail/claude/" + EXT_ID;
const LOGIN_URL = "https://claude.ai/login";

function createBrowsers(o = {}) {
  const env = o.env || process.env, platform = o.platform || process.platform, accounts = o.accounts || ACC.claudeIds();
  const home = env.USERPROFILE || env.HOME || "", local = env.LOCALAPPDATA || (home ? path.join(home, "AppData", "Local") : "");
  const launch = o.spawn || ((file, args) => { const c = spawn(file, args, { detached: true, stdio: "ignore", windowsHide: false }); c.unref(); return c; });
  const exists = o.exists || ((p) => { try { return fs.existsSync(p); } catch { return false; } });
  // Chrome holds <user data dir>\lockfile open while it runs (process command lines are not readable from here), so a failed open means "running".
  const locked = o.locked || ((p) => { try { const fd = fs.openSync(p, "r+"); fs.closeSync(fd); return false; } catch (e) { return e && (e.code === "EBUSY" || e.code === "EPERM" || e.code === "EACCES"); } });
  const chromeBin = () => o.chrome || [env.PI_CHROME_BIN, path.join(env.ProgramFiles || "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"), path.join(local, "Google", "Chrome", "Application", "chrome.exe"), path.join(env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe")].filter(Boolean).find(exists) || null;
  const userDataDir = (a) => ACC.chromeDir(a, { home, local });      // null for an account with no Chrome (not in the table, or not a Claude account)
  const hasExtension = (a) => { const d = userDataDir(a); return !!d && exists(path.join(d, "Default", "Extensions", EXT_ID)); };
  const isOpen = (a) => { const d = userDataDir(a); if (!d) return false; const l = path.join(d, "lockfile"); return exists(l) && locked(l); };
  const available = () => (platform !== "win32" ? { ok: false, error: "browser launching is only set up for the Windows host" } : chromeBin() ? { ok: true } : { ok: false, error: "chrome.exe not found (set PI_CHROME_BIN)" });

  // login: [{ name, loggedIn, email }] from terminals.accounts() (the Claude login, not the Chrome one)
  function status(login = []) {
    const av = available();
    return { available: av.ok, reason: av.ok ? null : av.error, accounts: accounts.map((name) => {
      const l = login.find((x) => x.name === name), ext = hasExtension(name), open = av.ok ? isOpen(name) : false;
      const next = !av.ok ? "" : !ext ? "install the Claude extension in this Chrome" : !open ? "open this Chrome" : "ready (if the extension shows signed out, use Sign in)";
      return { name, chromeOpen: open, extension: ext, claudeLoggedIn: l ? l.loggedIn : null, email: (l && l.email) || null, next };
    }) };
  }
  // reauth: also open claude.ai/login. The store page opens by itself while the extension is missing.
  function open(account, { reauth = false } = {}) {
    if (!accounts.includes(account) || !userDataDir(account)) throw Object.assign(new Error("unknown account"), { noRetry: true });
    const av = available(); if (!av.ok) throw Object.assign(new Error(av.error), { noRetry: true });
    const dir = userDataDir(account), args = ["--user-data-dir=" + dir, "--profile-directory=Default", "--no-first-run", "--no-default-browser-check"];
    if (!hasExtension(account)) args.push(STORE_URL);
    if (reauth) args.push(LOGIN_URL);
    launch(chromeBin(), args);
    return { ok: true, account, dir, openedStore: !hasExtension(account), reauth: !!reauth };
  }
  return { status, open, available, userDataDir, EXT_ID };
}
module.exports = { createBrowsers, EXT_ID, STORE_URL, LOGIN_URL };
