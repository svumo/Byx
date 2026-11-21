// End to end on the real server.js with a temp HOME: a Claude Code session started in an ordinary terminal shows up in GET /api/terminals,
// and the Resume of the same conversation is refused by the server (not just hidden in the page).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { spawn } = require("child_process");
const { startServer, request, sleep, ID } = require("./helpers/server");

const U = (n) => String(n).padStart(8, "0") + "-0000-4000-8000-000000000000";
const J = { "content-type": "application/json", "x-byx": "1", "sec-fetch-site": "same-origin" };

test("outside sessions are listed once, their own row is marked, and Resume is refused until the session closes", async (t) => {
  const ROW = U(1), STRANGER = U(2), DEAD = U(3), HEADLESS = U(4);
  const s = await startServer(t, {
    prefix: "byx-out-", env: (home) => ({ BYX_CLAUDE_BIN: process.execPath, BYX_ACCOUNTS: "alpha:alpha:" + path.join(home, "cfg-alpha") + ",beta:beta:" + path.join(home, "cfg-beta") }),       // never spawned here: the guard answers first
    setup(home) {
      fs.mkdirSync(path.join(home, "terminals"), { recursive: true });
      fs.writeFileSync(path.join(home, "terminals", "terminals.json"), JSON.stringify({ v: 1, terminals: [{ id: "t1", name: "earlier chat", cwd: home, sid: ROW, account: "alpha", source: "ui", turns: 3 }] }));
      const w = (account, pid, sid, extra = {}) => { const d = path.join(home, account, "sessions"); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, pid + ".json"), JSON.stringify({ pid, sessionId: sid, cwd: home, startedAt: Date.now(), kind: "interactive", entrypoint: "cli", name: "from a terminal", ...extra })); };
      w("cfg-alpha", process.pid, ROW);                                       // the saved conversation, reopened in a terminal (this test process stands in for claude)
      w("cfg-beta", process.pid, STRANGER);                                   // one Byx has never heard of
      w(".claude", 2147483000, DEAD);                                             // a file left behind by a process that no longer exists
      w(".claude", process.pid, HEADLESS, { entrypoint: "sdk-cli" });             // a headless run
    },
  });
  const get = async () => (await s.req("GET", "/api/terminals")).json;
  const list = await get();
  const row = list.terminals.find((x) => x.sid === ROW);
  assert.ok(row, "the saved row exists"); assert.equal(row.live, false);
  assert.equal(row.outside && row.outside.account, "alpha", "the row says its conversation is running outside Byx");
  assert.deepEqual(list.outside.map((x) => x.sid), [STRANGER], "only the session with no row is listed on its own; the dead and the headless one are not");
  assert.equal(list.outside[0].account, "beta"); assert.equal(list.outside[0].name, "from a terminal");

  const resume = await s.req("POST", "/api/terminals/resume", J, JSON.stringify({ id: row.id }));
  assert.equal(resume.status, 400); assert.equal(resume.json.ok, false); assert.match(resume.json.error, /outside byx/i);
  assert.doesNotMatch(s.output(), /terminal .* started/, "no claude process was started");

  // Stop and Remove stay what they were: they act on Byx's own terminals and rows, never on the outside process.
  assert.equal((await s.req("POST", "/api/terminals/kill", J, JSON.stringify({ id: row.id }))).status, 200);

  // the outside session closes: its file goes away, and after the cache window the row and the list are clear again
  fs.unlinkSync(path.join(s.home, "cfg-alpha", "sessions", process.pid + ".json")); fs.unlinkSync(path.join(s.home, "cfg-beta", "sessions", process.pid + ".json"));
  await sleep(2300);
  const after = await get();
  assert.equal(after.terminals.find((x) => x.sid === ROW).outside, null); assert.deepEqual(after.outside, []);
  // the resume is no longer refused for that reason (it fails later here only because the test has no real claude)
  const r2 = await s.req("POST", "/api/terminals/resume", J, JSON.stringify({ id: row.id }));
  assert.doesNotMatch(String(r2.json && r2.json.error), /outside byx/i);
});

// ---- Stop for a session outside Byx, and Stop all live. Throwaway node children stand in for claude; the server really closes them.
const child = () => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
const gone = async (c, ms = 8000) => { const t0 = Date.now(); while (c.exitCode === null && c.signalCode === null && Date.now() - t0 < ms) await sleep(50); return c.exitCode !== null || c.signalCode !== null; };
const alive = (c) => c.exitCode === null && c.signalCode === null;

test("kill-outside closes only the process reported for that conversation; a bad or unknown id is a 400; gate and CSRF behave exactly like /takeover", async (t) => {
  const A = U(11), B = U(12), NONE = U(13), kids = [child(), child()];
  t.after(() => kids.forEach((k) => { try { k.kill(); } catch {} }));
  const s = await startServer(t, {
    prefix: "byx-ko-", env: (home) => ({ BYX_CLAUDE_BIN: process.execPath, BYX_ACCOUNTS: "alpha:alpha:" + path.join(home, "cfg-alpha") }),
    setup(home) {
      const d = path.join(home, "cfg-alpha", "sessions"); fs.mkdirSync(d, { recursive: true });
      [[kids[0], A], [kids[1], B]].forEach(([k, sid]) => fs.writeFileSync(path.join(d, k.pid + ".json"), JSON.stringify({ pid: k.pid, sessionId: sid, cwd: home, startedAt: Date.now(), kind: "interactive", entrypoint: "cli", name: "ordinary terminal" })));
    },
  });
  const post = (route, body, headers = J) => s.req("POST", route, headers, JSON.stringify(body));
  assert.deepEqual((await s.req("GET", "/api/terminals")).json.outside.map((x) => x.sid).sort(), [A, B]);

  // refused without touching anything
  for (const bad of [{}, { sid: "nope" }, { sid: "../../x" }, { sid: String(kids[0].pid) }, { id: "t1" }]) { const r = await post("/api/terminals/kill-outside", bad); assert.equal(r.status, 400, JSON.stringify(bad)); assert.equal(r.json.ok, false); }
  const unknown = await post("/api/terminals/kill-outside", { sid: NONE }); assert.equal(unknown.status, 400); assert.match(unknown.json.error, /not open outside/i);
  assert.ok(alive(kids[0]) && alive(kids[1]));

  // gate and CSRF: the same answers as /takeover for the same request, and nothing is closed
  const variants = [
    ["no write header", { ...ID, "content-type": "application/json" }, true],
    ["cross-site", { ...J, "sec-fetch-site": "cross-site" }, true],
    ["wrong csrf token", { ...J, "x-csrf-token": "wrong" }, true],
    ["no identity", J, false],
  ];
  for (const [name, h, viaServer] of variants) for (const route of ["/api/terminals/kill-outside", "/api/terminals/kill-all"]) {
    const body = JSON.stringify(route.endsWith("all") ? { outside: true } : { sid: A }), ref = JSON.stringify({ sid: A });
    const mine = viaServer ? await s.req("POST", route, h, body) : await request(s.port, "POST", route, h, body);
    const theirs = viaServer ? await s.req("POST", "/api/terminals/takeover", h, ref) : await request(s.port, "POST", "/api/terminals/takeover", h, ref);
    assert.equal(mine.status, theirs.status, name + " " + route); assert.ok(mine.status >= 400 && mine.status < 500, name + ": refused, got " + mine.status);
  }
  await sleep(300); assert.ok(alive(kids[0]) && alive(kids[1]), "no refused request closed anything");

  // the real thing
  const ok = await post("/api/terminals/kill-outside", { sid: A.toUpperCase() });
  assert.equal(ok.status, 200); assert.deepEqual(ok.json, { ok: true, sid: A, pid: kids[0].pid });
  assert.ok(await gone(kids[0]), "the reported process was closed"); assert.ok(alive(kids[1]), "the other session was not");
  assert.match(s.output(), new RegExp("terminal closed outside " + A.slice(0, 8) + " pid " + kids[0].pid));
  const again = await post("/api/terminals/kill-outside", { sid: A }); assert.equal(again.status, 400, "closing it twice is an error, not a second kill");

  // Stop all live: without { outside: true } it never touches a session outside Byx; with it, it closes them and counts
  const some = await post("/api/terminals/kill-all", {}); assert.equal(some.status, 200); assert.deepEqual(some.json, { ok: true, stopped: 0, closed: 0, failed: [] });
  await sleep(300); assert.ok(alive(kids[1]), "outside sessions are only closed when asked");
  const all = await post("/api/terminals/kill-all", { outside: true }); assert.equal(all.status, 200); assert.deepEqual(all.json, { ok: true, stopped: 0, closed: 1, failed: [] });
  assert.ok(await gone(kids[1]));
  assert.match(s.output(), new RegExp("terminal kill-all closed outside " + B.slice(0, 8) + " pid " + kids[1].pid));
});
