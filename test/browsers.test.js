// browsers.js: per-account Chrome status and launching, with fake fs/spawn (no real Chrome is started).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { createBrowsers, EXT_ID, STORE_URL, LOGIN_URL } = require("../browsers");

const ENV = { USERPROFILE: "C:\\Users\\me", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" };
const mk = (over = {}) => {
  const files = new Set(over.files || ["C:\\chrome.exe"]), launched = [], lockedSet = new Set(over.locked || []);
  const b = createBrowsers({ env: ENV, platform: "win32", chrome: "C:\\chrome.exe", exists: (p) => files.has(p), locked: (p) => lockedSet.has(p), spawn: (f, a) => launched.push([f, a]), ...over.o });
  return { b, launched };
};
const ud = (a) => (a === "spare" ? path.join(ENV.LOCALAPPDATA, "Google", "Chrome", "User Data") : path.join(ENV.USERPROFILE, ".chrome-profiles", a));
const ext = (a) => path.join(ud(a), "Default", "Extensions", EXT_ID), lock = (a) => path.join(ud(a), "lockfile");

test("status: per account open / extension / Claude login, and what to do next", () => {
  const { b } = mk({ files: ["C:\\chrome.exe", ext("spare"), lock("spare"), lock("work")], locked: [lock("spare")] });
  const s = b.status([{ name: "spare", loggedIn: true, email: "d@x" }, { name: "work", loggedIn: true }, { name: "personal", loggedIn: false }]);
  assert.equal(s.available, true); const by = Object.fromEntries(s.accounts.map((a) => [a.name, a]));
  assert.deepEqual([by.spare.chromeOpen, by.spare.extension, by.spare.claudeLoggedIn, by.spare.email], [true, true, true, "d@x"]); assert.match(by.spare.next, /ready/);
  assert.equal(by.work.chromeOpen, false, "a stale lockfile that can be opened means Chrome is not running"); assert.match(by.work.next, /install the Claude extension/);
  assert.equal(by.personal.claudeLoggedIn, false); assert.equal(by.personal.chromeOpen, false);
  const ex = Object.fromEntries(mk({ files: ["C:\\chrome.exe", ext("work")] }).b.status().accounts.map((a) => [a.name, a])); assert.match(ex.work.next, /open this Chrome/); assert.equal(ex.spare.claudeLoggedIn, null);
});

test("open: each account gets its own user-data folder; the store page only while the extension is missing; re-auth adds the sign-in page", () => {
  const { b, launched } = mk({ files: ["C:\\chrome.exe", ext("spare")] });
  b.open("spare"); b.open("personal"); b.open("spare", { reauth: true });
  assert.equal(launched[0][0], "C:\\chrome.exe"); assert.deepEqual(launched[0][1], ["--user-data-dir=" + ud("spare"), "--profile-directory=Default", "--no-first-run", "--no-default-browser-check"], "spare is the normal Chrome, extension present: no extra page");
  assert.deepEqual(launched[1][1], ["--user-data-dir=" + ud("personal"), "--profile-directory=Default", "--no-first-run", "--no-default-browser-check", STORE_URL]);
  assert.deepEqual(launched[2][1].slice(-1), [LOGIN_URL]);
});

test("open: unknown accounts and odd input never reach a command line; no Chrome or a non-Windows host is a clear refusal", () => {
  const { b, launched } = mk();
  for (const a of ["root", "../x", "spare; calc", "", undefined, "SPARE"]) assert.throws(() => b.open(a), /unknown account/, String(a));
  assert.deepEqual(launched, []);
  const nochrome = mk({ files: [], o: { chrome: null, env: ENV } }); assert.throws(() => nochrome.b.open("spare"), /chrome\.exe not found/); assert.equal(nochrome.b.status().available, false);
  const mac = mk({ o: { platform: "darwin" } }); assert.throws(() => mac.b.open("spare"), /only set up for the Windows host/); assert.equal(mac.b.status().accounts.every((a) => a.next === ""), true);
});
