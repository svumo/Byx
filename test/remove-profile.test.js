"use strict";
// test/helpers/remove-profile.js, and that every browser test uses it: a plain fs.rmSync right after kill() leaves the whole Chrome profile behind on Windows.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const { removeProfile } = require("./helpers/remove-profile");

test("removeProfile waits for the browser to end, then removes the folder", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-rmprofile-"));
  // a stand-in browser that keeps writing into its profile, started with that folder as its cwd (Windows refuses to remove a running process's cwd)
  const child = cp.spawn(process.execPath, ["-e", "const fs = require('fs'); fs.writeFileSync('ready', ''); setInterval(() => { fs.mkdirSync('a/b', { recursive: true }); fs.writeFileSync('a/b/' + Date.now(), 'x'); }, 5);"], { cwd: dir, stdio: "ignore" });
  const end = Date.now() + 10000; while (!fs.existsSync(path.join(dir, "ready")) && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  child.kill();
  assert.equal(await removeProfile(dir, child), true);
  assert.ok(child.exitCode !== null || child.signalCode !== null, "the browser had ended");
  assert.equal(fs.existsSync(dir), false);
});

test("removeProfile does nothing when the browser never started", async () => {
  assert.equal(await removeProfile(undefined, undefined), true);
});

test("no browser test removes its Chrome profile with a plain rmSync", () => {
  const bad = [];
  for (const f of fs.readdirSync(__dirname).filter((n) => /-(browser|web)\.test\.js$/.test(n))) {
    const src = fs.readFileSync(path.join(__dirname, f), "utf8");
    if (src.includes("--user-data-dir=") && /rmSync\((profile|tmp),/.test(src)) bad.push(f);
  }
  assert.deepEqual(bad, [], "use removeProfile from test/helpers/remove-profile.js");
});
