// Open Chrome (src/accounts/chrome-open.ts): a made-up Chrome data folder, the stand-in claude, and a fake app that records each request.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const { chromeData } = require("./helpers/chrome-data");
const { createChromeBrowsers } = require("../src/accounts/chrome-browsers.ts");
const { createChromeProfiles } = require("../src/accounts/chrome-profiles.ts");
const { createChromeOpen, createShellChrome } = require("../src/accounts/chrome-open.ts");

const STAND_IN = path.join(__dirname, "fixtures", "chrome-mcp.js");
const AT = Date.UTC(2026, 0, 2), browser = (name, at = AT) => ({ deviceId: "id-" + name, name, osPlatform: "Windows", connectedAt: at });

// What the real reader answers for a stand-in's { mode, browsers } (chrome-browsers.test.js covers the reader itself), with no child process: the short waits below then
// measure Open Chrome and not how fast this computer starts a program.
const STATES = { "not-connected": "unreachable", auth: "auth", shape: "unsupported" };
const rowOf = (id, { mode, browsers = [] }) => (mode ? { id, state: STATES[mode], browsers: [] } : { id, state: browsers.length ? "ok" : "none",
  browsers: browsers.map((b) => ({ name: b.name, os: b.osPlatform, local: b.onThisComputer ?? null, connectedAt: b.connectedAt ? new Date(b.connectedAt).toISOString() : "", key: b.deviceId })) });

// reader: true reads through the real reader and the stand-in claude, a child process per read
function world(t, { before = {}, after, extension = true, answer = { ok: true, code: "" }, during, late = false, limits = {}, reader = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "byx-chromeo-")), claude = path.join(home, ".claude"), data = path.join(home, "data");
  fs.mkdirSync(claude); fs.mkdirSync(data);
  let now;
  const stand = (o) => { now = o; fs.writeFileSync(path.join(claude, "stand-in.json"), JSON.stringify(o)); };
  stand(before);
  const rows = [{ id: "default", kind: "claude", signedIn: true, who: "you@example.com", sameAs: [] }];
  const base = chromeData(path.join(home, "User Data"), { "Profile 1": { name: "Work", extension } });
  const profiles = createChromeProfiles({ userDataDir: () => base, file: path.join(data, "chrome-matches.json"), accounts: () => rows });
  profiles.save("default", "Profile 1");
  const env = { ...process.env, HOME: home, USERPROFILE: home }; delete env.CLAUDE_CONFIG_DIR;
  const children = [];
  const browsers = createChromeBrowsers({ accounts: () => rows, find: () => STAND_IN, env, dirOf: () => null, cwd: data, limits: { retryMs: 5 },
    spawn: (program, args, opts) => { const c = cp.spawn(process.execPath, [program, ...args], opts); children.push(c); return c; } });
  const asked = [];
  const app = { open: async (folder, target) => { asked.push({ folder, target }); if (after) stand(after); return answer; } };
  // during: runs while the first browser read is out, as a person changing things then would
  let reads = 0, api;
  // late: the first read answers only after the app was asked
  const watched = { check: async (id) => { while (late && !asked.length) await new Promise((res) => setTimeout(res, 5)); const r = reader ? await browsers.check(id) : await new Promise((res) => setImmediate(() => res([rowOf(id, now)]))); if (!reads++ && during) during(api); return r; } };
  const open = createChromeOpen({ profiles, browsers: watched, app, waitMs: 600, pollMs: 20, ...limits });
  api = { rows, profiles, base, home };
  t.after(async () => {
    open.stop(); browsers.stop();
    await Promise.all(children.map((c) => (c.exitCode !== null || c.signalCode !== null ? null : new Promise((r) => c.once("exit", r)))));
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  return { open, asked, profiles, base, reads: () => reads, started: () => children.length };
}

test("Open Chrome asks the app once and says connected only for a new or newer browser", async (t) => {
  const run = async (o) => { const w = world(t, o); const r = await w.open.open("default", "open"); assert.deepEqual(w.asked, [{ folder: "Profile 1", target: "open" }]); return r.code; };
  assert.equal(await run({ before: { browsers: [] }, after: { browsers: [browser("a")] } }), "connected");
  assert.equal(await run({ before: { browsers: [browser("a")] } }), "already");
  assert.equal(await run({ before: { browsers: [browser("a")] }, after: { browsers: [browser("a", AT + 1000)] } }), "connected");
  assert.equal(await run({ before: { mode: "shape" }, after: { browsers: [browser("a")] } }), "listed", "a failed first read never claims that this opening connected it");
  assert.equal(await run({ before: { browsers: [] } }), "not_yet");
  assert.equal(await run({ before: { mode: "auth" } }), "signin");
});

test("the same through the real reader and the stand-in claude", async (t) => {
  const run = async (o) => { const w = world(t, { ...o, reader: true, limits: { waitMs: 60000, alreadyMs: 60000, firstMs: 60000 } }); const r = await w.open.open("default", "open"); assert.deepEqual(w.asked, [{ folder: "Profile 1", target: "open" }]); assert.ok(w.started() >= 1); return r.code; };
  assert.equal(await run({ before: { browsers: [] }, after: { browsers: [browser("a")] } }), "connected");
  assert.equal(await run({ before: { browsers: [browser("a")] }, after: { browsers: [browser("a", AT + 1000)] } }), "connected");
  assert.equal(await run({ before: { mode: "auth" } }), "signin");
});

test("what changed during the first read stops the opening", async (t) => {
  const moved = (o) => {
    const outside = path.join(o.home, "outside");
    fs.mkdirSync(outside); fs.rmSync(path.join(o.base, "Profile 1"), { recursive: true });
    fs.symlinkSync(outside, path.join(o.base, "Profile 1"), process.platform === "win32" ? "junction" : "dir");
  };
  const cases = [
    ["no_match", (o) => o.profiles.forget("default")],
    ["changed", (o) => { fs.mkdirSync(path.join(o.base, "Profile 2")); const f = path.join(o.base, "Local State"), j = JSON.parse(fs.readFileSync(f, "utf8"));
      j.profile.info_cache["Profile 2"] = { name: "Other" }; fs.writeFileSync(f, JSON.stringify(j)); assert.equal(o.profiles.save("default", "Profile 2").ok, true); }],
    ["changed", (o) => o.rows.splice(0)],
    ["changed", (o) => { o.rows[0].who = "other@example.com"; }],
    ["shared", (o) => { o.rows.push({ id: "work", kind: "claude", sameAs: [] }); o.profiles.save("work", "Profile 1"); fs.writeFileSync(path.join(o.home, "data", "chrome-matches.json"),
      JSON.stringify({ matches: { default: { folder: "Profile 1", name: "Work" }, work: { folder: "Profile 1", name: "Work" } } })); }],
    ["profile_gone", moved],
  ];
  for (const [code, during] of cases) {
    const w = world(t, { before: { browsers: [] }, during });
    assert.deepEqual([(await w.open.open("default", "open")).code, w.asked.length], [code, 0], code + " " + during);
  }
});

test("Chrome not reached at first: a browser seen later is listed, not called new, whatever this computer's clock says; one on another computer never counts", async (t) => {
  const run = async (after) => (await world(t, { before: { mode: "not-connected" }, after }).open.open("default", "open")).code;
  assert.equal(await run({ browsers: [browser("old")] }), "listed");
  assert.equal(await run({ browsers: [browser("new", Date.now() + 60000)] }), "listed");
  assert.equal(await run({ browsers: [] }), "not_yet");
  assert.equal(await run({ browsers: [{ ...browser("far"), onThisComputer: false }] }), "not_yet");
  const w = world(t, { before: { browsers: [] }, after: { browsers: [{ ...browser("far"), onThisComputer: false }] } });
  assert.equal((await w.open.open("default", "open")).code, "not_yet");
});

test("a browser whose connected-since time is missing is never called connected or already", async (t) => {
  const run = async (before, after) => (await world(t, { before: { browsers: [before] }, after: { browsers: [after] } }).open.open("default", "open")).code;
  const timeless = { ...browser("a"), connectedAt: undefined };
  assert.equal(await run(timeless, browser("a")), "unchecked");
  assert.equal(await run(browser("a"), timeless), "unchecked");
  assert.equal(await run(timeless, timeless), "unchecked");
  assert.equal(await run(timeless, browser("b")), "connected", "a browser that was not in the first read");
});

test("a browser already listed before the press ends the wait early", async (t) => {
  const w = world(t, { before: { browsers: [browser("a")] }, limits: { waitMs: 60000, alreadyMs: 200 } });
  const at = Date.now();
  assert.equal((await w.open.open("default", "open")).code, "already");
  assert.ok(Date.now() - at < 30000);
});

// With Chrome closed claude itself waits about 10 s for the extension before it answers, four times over.
test("a first read that does not answer in time does not hold up the opening", async (t) => {
  const run = async (after) => { const w = world(t, { after, late: true, limits: { waitMs: 5000, firstMs: 50 } }); const r = await w.open.open("default", "open"); assert.equal(w.asked.length, 1); return r.code; };
  assert.equal(await run({ browsers: [browser("a")] }), "listed");
  assert.equal(await run({ mode: "auth" }), "signin");
});

test("a closed Chrome gets the full wait, not the short one", async (t) => {
  const w = world(t, { before: { mode: "not-connected" }, limits: { waitMs: 400, alreadyMs: 1 } }), from = Date.now();
  assert.equal((await w.open.open("default", "open")).code, "not_yet");
  assert.ok(Date.now() - from >= 390);
});

test("a closed Chrome whose later reads all fail says it could not check", async (t) => {
  const w = world(t, { before: { mode: "not-connected" }, after: { mode: "shape" } });
  assert.equal((await w.open.open("default", "open")).code, "unchecked");
  const none = world(t, { before: { browsers: [] }, after: { mode: "shape" } });
  assert.equal((await none.open.open("default", "open")).code, "unchecked");
});

test("a browser on another computer before the press does not shorten the wait or count as already connected", async (t) => {
  const far = { ...browser("far"), onThisComputer: false };
  const run = async (after) => (await world(t, { before: { browsers: [far] }, after: { browsers: after }, limits: { alreadyMs: 1 } }).open.open("default", "open")).code;
  assert.equal(await run([far]), "not_yet");
  assert.equal(await run([far, browser("a")]), "connected");
  assert.equal(await run([{ ...far, connectedAt: undefined }]), "not_yet", "its connected-since time does not matter");
});

test("a first read that failed another way ends the wait early", async (t) => {
  const w = world(t, { before: { mode: "shape" }, limits: { waitMs: 60000, alreadyMs: 200 } });
  const from = Date.now();
  assert.equal((await w.open.open("default", "open")).code, "unchecked");
  assert.ok(Date.now() - from < 30000);
});

test("two chats on one account: the one that ended is told so, the other still gets its opening", async (t) => {
  const w = world(t, { before: { browsers: [] }, after: { browsers: [browser("a")] } });
  const [a, b] = await Promise.all([w.open.open("default", "open", () => false), w.open.open("default", "open", () => true)]);
  assert.deepEqual([a.code, b.code, w.asked.length], ["changed", "connected", 1]);
  const gone = world(t, { before: { browsers: [] } });
  assert.deepEqual([(await gone.open.open("default", "open", () => false)).code, gone.asked.length], ["changed", 0]);
});

test("two callers at once share one run", async (t) => {
  const w = world(t, { before: { browsers: [] }, after: { browsers: [browser("a")] } });
  const [a, b] = await Promise.all([w.open.open("default", "open"), w.open.open("default", "open")]);
  assert.deepEqual([a.code, b.code, w.asked.length], ["connected", "connected", 1]);
});

test("extension missing, the app's answers, the help targets, no match and a profile that is gone", async (t) => {
  assert.equal((await world(t, { extension: false }).open.open("default", "open")).code, "no_extension");
  assert.equal((await world(t, { answer: { ok: false, code: "no_chrome" } }).open.open("default", "open")).code, "no_chrome");
  assert.equal((await world(t, { answer: { ok: false, code: "expired" } }).open.open("default", "open")).code, "no_answer");
  const w = world(t);
  assert.equal((await w.open.open("default", "signin")).code, "opened");
  assert.equal((await w.open.open("nobody", "open")).code, "no_match");
  fs.rmSync(path.join(w.base, "Profile 1"), { recursive: true });
  assert.equal((await w.open.open("default", "open")).code, "profile_gone");
  assert.equal(w.asked.length, 1);
});

// The route, on a table of its own with a recording open run.
function route(offered) {
  const { createRoutes } = require("../server/http-kit");
  const { chromeProfileRoutes } = require("../v2/account-store");
  const calls = [], audit = [];
  const profiles = { list: () => (calls.push("list"), { code: "ok", profiles: [] }), save: (id, folder) => (calls.push("save " + id + " " + folder), { ok: true, match: { folder, name: "Secret name" } }), forget: () => calls.push("forget") };
  const open = { open: async (id, target) => (calls.push("open " + id + " " + target), { code: "opened" }) };
  let answer = null, body = null;
  const table = createRoutes({ send: (_res, status, o) => { answer = { status, ...o }; }, read: async () => body, writeAllowed: () => true });
  chromeProfileRoutes({ chromeSetup: { offered, profiles, open }, accountStore: { list: () => [{ id: "work", kind: "claude" }] }, record: (e) => audit.push(e.what) })(table);
  const post = async (b) => { body = b; await table.handle({ method: "POST", headers: {} }, {}, new URL("http://x/api/v2/logins/chrome-profile")); return answer; };
  return { post, calls, audit };
}

test("the route: a Server refuses with desktop_only and reads nothing", async () => {
  const r = route(false), a = await r.post({ op: "list", id: "work" });
  assert.deepEqual([a.status, a.code, r.calls], [403, "desktop_only", []]);
});

test("the route: extra fields and unknown accounts are refused; audit lines name the account id only", async () => {
  const r = route(true);
  for (const b of [{ op: "open", id: "work", path: "/x" }, { op: "open", id: "work", target: "https://example.com" }, { op: "save", id: "work", folder: "Default", flag: "--x" }, { op: "nope", id: "work" }, { op: "list", id: "other" }])
    assert.equal((await r.post(b)).status, 400, JSON.stringify(b));
  assert.deepEqual(r.calls, []);
  assert.equal((await r.post({ op: "save", id: "work", folder: "Default" })).name, "Secret name");
  assert.equal((await r.post({ op: "open", id: "work" })).code, "opened");
  assert.deepEqual(r.calls, ["save work Default", "open work open"]);
  assert.deepEqual(r.audit, ["Saved a Chrome profile for the account work", "Asked to open Chrome for the account work"]);
});

test("the route: a profile that cannot be written says not_saved", async () => {
  const { createRoutes } = require("../server/http-kit");
  const { chromeProfileRoutes } = require("../v2/account-store");
  const full = () => { throw new Error("disk full"); };
  let answer, body;
  const table = createRoutes({ send: (_res, status, o) => { answer = { status, ...o }; }, read: async () => body, writeAllowed: () => true });
  chromeProfileRoutes({ chromeSetup: { offered: true, profiles: { save: full, forget: full }, open: {} }, accountStore: { list: () => [{ id: "work", kind: "claude" }] } })(table);
  for (body of [{ op: "save", id: "work", folder: "Default" }, { op: "forget", id: "work" }]) {
    await table.handle({ method: "POST", headers: {} }, {}, new URL("http://x/api/v2/logins/chrome-profile"));
    assert.deepEqual([answer.status, answer.code], [500, "not_saved"]);
  }
});

test("only the app's own socket is heard", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server", "server.js"), "utf8");
  assert.match(server, /m\.type === "desktop_chrome_opened"\) \{ if \(shellClients\.has\(ws\)\) CHROME_APP\.onMessage\(m\); return; \}/);
});

test("the app connection: no socket, no answer, and an answer by rid", async () => {
  assert.deepEqual(await createShellChrome({ send: () => false }).open("Default", "open"), { ok: false, code: "no_app" });
  assert.deepEqual(await createShellChrome({ send: () => true, timeoutMs: 20 }).open("Default", "open"), { ok: false, code: "no_answer" });
  const sent = [], shell = createShellChrome({ send: (m) => (sent.push(m), true) });
  const before = Date.now(), p = shell.open("Default", "extension"), after = Date.now();
  assert.equal(shell.onMessage({ type: "desktop_chrome_opened", rid: "other", ok: true }), true);
  shell.onMessage({ type: "desktop_chrome_opened", rid: sent[0].rid, ok: true, code: "" });
  assert.deepEqual(await p, { ok: true, code: "" });
  // the app's time limit ends before the engine's 10 s, so a request given up on cannot open later
  assert.ok(sent[0].expires >= before + 8000 && sent[0].expires <= after + 8000);
  assert.deepEqual({ ...sent[0], rid: "", expires: 0 }, { type: "desktop_chrome_open", rid: "", folder: "Default", target: "extension", expires: 0 });
});
