// chrome-profile.js: one fixed Chrome profile folder per purpose, locked across processes. Hermetic: every test uses its own base folder.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), { spawn } = require("child_process");
const { withProfile, dirFor, baseDir } = require("../server/chrome-profile");

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "cprof-")); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* handles */ } }); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("the folder is fixed: the same path every call, in every process, never random; bad names are refused", (t) => {
  const base = tmp(t); assert.equal(dirFor("quick", base), path.join(base, "quick")); assert.equal(dirFor("quick", base), dirFor("quick", base)); assert.notEqual(dirFor("quick", base), dirFor("shots", base));
  for (const bad of ["", "..", "a/b", "A", "x y", "-a", "a".repeat(31), undefined, null, "a\\b"]) assert.throws(() => dirFor(bad, base), /bad profile name/, String(bad));
  const saved = { a: process.env.BYX_CHROME_DIR, b: process.env.LOCALAPPDATA };
  try { process.env.BYX_CHROME_DIR = path.join(base, "over"); assert.equal(baseDir(), path.join(base, "over")); delete process.env.BYX_CHROME_DIR; process.env.LOCALAPPDATA = path.join(base, "local");
    if (process.platform === "darwin") assert.equal(baseDir(), path.posix.join(process.env.HOME || os.homedir(), "Library", "Caches", "byx", "chrome-profiles"), "macOS: the user's Caches folder (LOCALAPPDATA is Windows')");
    else assert.equal(baseDir(), path.join(base, "local", "byx", "chrome-profiles"), "under the user's own local app data"); }
  finally { for (const [k, v] of [["BYX_CHROME_DIR", saved.a], ["LOCALAPPDATA", saved.b]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

test("macOS: the profiles live in ~/Library/Caches/byx/chrome-profiles (no space in it, so the holders' command-line match is exact); BYX_CHROME_DIR still wins", () => {
  const PLAT = require("../src/platform/index.ts"), mac = PLAT.forPlatform("darwin");
  assert.equal(mac.chromeProfileBase({ HOME: "/Users/you", LOCALAPPDATA: "L" }), "/Users/you/Library/Caches/byx/chrome-profiles");
  assert.ok(!/\s/.test(mac.chromeProfileBase({ HOME: "/Users/you" })));
  assert.equal(baseDir("/over"), "/over", "an explicit base wins over the platform's");
});

test("withProfile creates the folder once, hands the same path to every caller, keeps it, and releases the lock (also when the work throws)", async (t) => {
  const base = tmp(t), seen = [];
  await withProfile("quick", async (d) => { seen.push(d); fs.writeFileSync(path.join(d, "marker"), "x"); assert.ok(fs.existsSync(d + ".lock"), "locked while in use"); }, { base });
  await assert.rejects(withProfile("quick", async (d) => { seen.push(d); throw new Error("boom"); }, { base }), /boom/);
  await withProfile("quick", async (d) => { seen.push(d); assert.equal(fs.readFileSync(path.join(d, "marker"), "utf8"), "x", "the same folder, with what was left in it"); }, { base });
  assert.equal(new Set(seen).size, 1); assert.ok(!fs.existsSync(seen[0] + ".lock"), "released");
});

test("withProfile serialises concurrent users of one profile (in this process) and lets different profiles run at once", async (t) => {
  const base = tmp(t); let inflight = 0, max = 0, other = 0;
  const work = (kind) => withProfile(kind, async () => { inflight++; max = Math.max(max, inflight); await sleep(60); inflight--; }, { base });
  await Promise.all([work("a"), work("a"), work("a"), work("a")]); assert.equal(max, 1, "never two on the same profile");
  let both = 0; const w2 = (kind) => withProfile(kind, async () => { both++; other = Math.max(other, both); await sleep(120); both--; }, { base });
  await Promise.all([w2("a"), w2("b")]); assert.equal(other, 2, "different profiles do not wait for each other");
});

test("withProfile serialises ACROSS PROCESSES (node --test runs files in parallel, the live server is another process)", async (t) => {
  const base = tmp(t), log = path.join(base, "order.log");
  const child = `const { withProfile } = require(${JSON.stringify(path.join(__dirname, "..", "server", "chrome-profile.js"))}); const fs = require("fs");
    withProfile("quick", async () => { fs.appendFileSync(${JSON.stringify(log)}, process.argv[1] + " in\\n"); await new Promise((r) => setTimeout(r, 700)); fs.appendFileSync(${JSON.stringify(log)}, process.argv[1] + " out\\n"); }, { base: ${JSON.stringify(base)} }).catch((e) => { console.error(e.message); process.exit(1); });`;
  const run = (name) => new Promise((res) => { const p = spawn(process.execPath, ["-e", child, name], { stdio: "ignore" }); p.on("exit", res); });
  const codes = await Promise.all([run("A"), run("B"), run("C")]); assert.deepEqual(codes, [0, 0, 0]);
  const lines = fs.readFileSync(log, "utf8").trim().split("\n"); assert.equal(lines.length, 6);
  for (let i = 0; i < 6; i += 2) assert.equal(lines[i].split(" ")[0], lines[i + 1].split(" ")[0], "each process finishes before the next starts: " + lines.join(" | "));
});

test("a lock left by a crashed process is broken after it goes stale; a live one is respected; waiting is bounded", async (t) => {
  const base = tmp(t), dir = dirFor("quick", base); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + ".lock", "{}"); const old = new Date(Date.now() - 600000); fs.utimesSync(dir + ".lock", old, old);
  let ran = false; await withProfile("quick", async () => { ran = true; }, { base, staleMs: 1000 }); assert.ok(ran, "the stale lock was broken");
  fs.writeFileSync(dir + ".lock", "{}");                                                // fresh: a live owner
  const t0 = Date.now(); await assert.rejects(withProfile("quick", async () => {}, { base, waitMs: 600, staleMs: 60000 }), /held the quick profile for too long/); assert.ok(Date.now() - t0 < 3000);
  assert.ok(fs.existsSync(dir + ".lock"), "a lock we did not take is not removed by a failed wait");
});

// The guard that keeps this fixed for good: nothing in the app may start a browser on a profile folder of its own making. Every `--user-data-dir=` must be fed by withProfile
// (chrome-profile.js), whose folder is fixed. A new random folder is what produced a steady trickle of failed Windows logons and locked the owner's account nine times in a day.
test("guard: every place that starts a browser with --user-data-dir gets the folder from chrome-profile.js", () => {
  // browsers.js opens the owner's own per-account Chrome windows (the Browsers tab). Its folders are already fixed: ~/.chrome-profiles/<account> and Chrome's own User Data.
  const root = path.join(__dirname, ".."), skip = new Set(["node_modules", "test", "web", "public", ".git", "data", "backups", "build", "engine-dist"]), fixedAlready = new Set(["browsers.js"]), hits = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) { if (!skip.has(e.name)) walk(path.join(d, e.name)); } else if (/\.js$/.test(e.name)) { const f = path.join(d, e.name), src = fs.readFileSync(f, "utf8"); if (/user-data-dir/.test(src) && e.name !== "chrome-profile.js" && !fixedAlready.has(e.name)) hits.push({ f: path.relative(root, f), src }); } } })(root);
  assert.ok(hits.length >= 1, "found the browser launcher (v2/livebrowser.js): " + hits.map((h) => h.f).join(", "));
  for (const h of hits) {
    assert.match(h.src, /require\("(\.\/|(\.\.\/)+server\/)chrome-profile"\)/, h.f + " must use chrome-profile.js");
    assert.match(h.src, /withProfile\(/, h.f + " must run the browser inside withProfile");
    for (const l of h.src.split("\n").filter((x) => /--user-data-dir=/.test(x))) assert.match(l, /--user-data-dir=" \+ profile\b/, h.f + ": the folder must be the one withProfile hands over, not a path of its own: " + l.trim().slice(0, 120));
    assert.ok(!/mkdtemp[^\n]*(prof|chrome)/i.test(h.src), h.f + " must not make a random profile folder");
  }
});

test("a long job keeps its lock alive with a heartbeat, so a waiter does not steal it as stale", async (t) => {
  const base = tmp(t); let stolen = false, aDone = false;
  // The job runs longer than staleMs, so only the heartbeat keeps its lock. The gap between the two is wide (2.9 s; the app's is 100 s): with 300 ms a stalled
  // event loop on a loaded CI machine skipped three beats and the waiter took the lock, which is the test's timing, not the lock.
  const a = withProfile("quick", async () => { await sleep(3600); aDone = true; }, { base, staleMs: 3000, heartbeatMs: 100 });
  await sleep(100);
  const b = withProfile("quick", async () => { stolen = !aDone; }, { base, staleMs: 3000, heartbeatMs: 100 });
  await Promise.all([a, b]); assert.equal(stolen, false, "B only ran after A finished");
});
