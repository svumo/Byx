// Set up Chrome (src/accounts/chrome-profiles.ts) against a made-up Chrome data folder.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { chromeData, EXT } = require("./helpers/chrome-data");
const { createChromeProfiles, EXTENSION_ID, validFolder } = require("../src/accounts/chrome-profiles.ts");

function world(t, profiles, rows = [{ id: "default", label: "Claude", sameAs: [] }, { id: "work", label: "Work", sameAs: [] }]) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "byx-chromep-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const base = chromeData(path.join(home, "User Data"), profiles), file = path.join(home, "chrome-matches.json");
  return { home, base, file, rows, p: createChromeProfiles({ userDataDir: () => base, file, accounts: () => rows }) };
}

test("lists folder, name and email only, profiles with the extension first", (t) => {
  assert.equal(EXTENSION_ID, EXT);
  const w = world(t, { Default: { name: "Home", email: "you@example.com" }, "Profile 1": { name: "Work", email: "work@example.com", extension: true } });
  assert.deepEqual(w.p.list(), { code: "ok", profiles: [{ folder: "Profile 1", name: "Work", email: "work@example.com", extension: true }, { folder: "Default", name: "Home", email: "you@example.com", extension: false }] });
});

test("odd folder names and links out of the data folder are never offered or saved", (t) => {
  for (const bad of ["..", ".", "a/b", "a\\b", "C:", 'a"b', "-x", " x", "x.", "x ", "Guest Profile", "System Profile", "x".repeat(65), ""]) assert.equal(validFolder(bad), false, JSON.stringify(bad));
  const w = world(t, { Default: { name: "Home" } });
  const outside = path.join(w.home, "outside"); fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(w.base, "Linked"), process.platform === "win32" ? "junction" : "dir");
  const state = JSON.parse(fs.readFileSync(path.join(w.base, "Local State"), "utf8"));
  state.profile.info_cache.Linked = { name: "Linked" }; state.profile.info_cache[".."] = { name: "up" }; state.profile.info_cache.Missing = { name: "gone" };
  fs.writeFileSync(path.join(w.base, "Local State"), JSON.stringify(state));
  assert.deepEqual(w.p.list().profiles.map((p) => p.folder), ["Default"]);
  assert.equal(w.p.save("work", "Linked").code, "profile_gone");
});

test("a damaged, missing or oversized Local State is a plain code; no known folder and WSL are unsupported", (t) => {
  const w = world(t, {});
  const state = path.join(w.base, "Local State");
  fs.writeFileSync(state, "{ nonsense"); assert.equal(w.p.list().code, "unreadable");
  fs.writeFileSync(state, "x".repeat(9 * 1024 * 1024)); assert.equal(w.p.list().code, "unreadable");
  fs.rmSync(state);
  const make = (o) => createChromeProfiles({ userDataDir: () => w.base, file: w.file, accounts: () => [], ...o });
  assert.equal(make({ platform: "win32" }).list().code, "no_chrome");
  assert.equal(make({ platform: "linux" }).list().code, "unsupported");
  assert.equal(make({ wsl: true }).list().code, "unsupported");
  assert.equal(make({ userDataDir: () => null }).list().code, "unsupported");
});

test("the saved file holds no email; one profile for two accounts only with the same login; removed accounts are dropped", (t) => {
  const w = world(t, { Default: { name: "Home", email: "you@example.com" } });
  assert.equal(w.p.save("default", "Default").ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(w.file, "utf8")), { matches: { default: { folder: "Default", name: "Home" } } });
  if (process.platform !== "win32") assert.equal(fs.statSync(w.file).mode & 0o077, 0);
  assert.deepEqual(w.p.save("work", "Default"), { ok: false, code: "shared", by: "Claude" });
  w.rows[1].sameAs = [{ id: "default" }];
  assert.equal(w.p.save("work", "Default").ok, true);
  w.rows.pop(); w.p.prune();
  assert.equal(w.p.match("work"), null); assert.equal(w.p.match("default").name, "Home");
  w.p.forget("default"); assert.equal(w.p.match("default"), null);
});

test("a matches file that cannot be read just now is never written over; a missing or damaged one counts as empty", (t) => {
  const w = world(t, { Default: { name: "Home" }, "Profile 1": { name: "Work" } });
  assert.equal(w.p.save("default", "Default").ok, true); assert.equal(w.p.save("work", "Profile 1").ok, true);
  const before = fs.readFileSync(w.file, "utf8"), real = fs.readFileSync;
  const locked = t.mock.method(fs, "readFileSync", (f, ...a) => { if (f === w.file) throw Object.assign(new Error("locked"), { code: "EBUSY" }); return real(f, ...a); });
  assert.throws(() => w.p.save("work", "Profile 1"), { code: "EBUSY" });
  assert.throws(() => w.p.forget("work"), { code: "EBUSY" });
  const gone = w.rows.pop(); assert.throws(() => w.p.prune(), { code: "EBUSY" }); w.rows.push(gone);
  assert.equal(w.p.match("work"), null, "looking does not throw"); assert.equal(w.p.takenBy("work", "Default"), null);
  locked.mock.restore();
  assert.equal(fs.readFileSync(w.file, "utf8"), before);
  w.p.forget("work"); assert.equal(w.p.match("default").name, "Home");
  fs.writeFileSync(w.file, "{ nonsense"); assert.equal(w.p.match("default"), null); assert.equal(w.p.save("work", "Profile 1").ok, true);
  fs.rmSync(w.file); w.p.forget("work"); assert.equal(w.p.save("default", "Default").ok, true);
});
