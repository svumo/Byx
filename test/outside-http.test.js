// End to end on the real server.js with a temp HOME: a Claude Code session started in an ordinary terminal shows up in GET /api/terminals,
// and the Resume of the same conversation is refused by the server (not just hidden in the page).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { startServer, sleep } = require("./helpers/server");

const U = (n) => String(n).padStart(8, "0") + "-0000-4000-8000-000000000000";
const J = { "content-type": "application/json", "x-pi-web": "1", "sec-fetch-site": "same-origin" };

test("outside sessions are listed once, their imported row is marked, and Resume is refused until the session closes", async (t) => {
  const ROW = U(1), STRANGER = U(2), DEAD = U(3), HEADLESS = U(4);
  const s = await startServer(t, {
    prefix: "piweb-out-", env: { PI_CLAUDE_BIN: process.execPath },       // never spawned here: the guard answers first
    setup(home) {
      fs.mkdirSync(path.join(home, "terminals"), { recursive: true });
      fs.writeFileSync(path.join(home, "terminals", "terminals-import.json"), JSON.stringify({ v: 1, terminals: [{ name: "imported chat", cwd: home, sid: ROW, account: "work", source: "other-pc", turns: 3 }] }));
      const w = (account, pid, sid, extra = {}) => { const d = path.join(home, account, "sessions"); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, pid + ".json"), JSON.stringify({ pid, sessionId: sid, cwd: home, startedAt: Date.now(), kind: "interactive", entrypoint: "cli", name: "from a terminal", ...extra })); };
      w(".claude-work", process.pid, ROW);                                       // the imported conversation, reopened in a terminal (this test process stands in for claude)
      w(".claude-personal", process.pid, STRANGER);                                   // one pi-web has never heard of
      w(".claude", 2147483000, DEAD);                                             // a file left behind by a process that no longer exists
      w(".claude", process.pid, HEADLESS, { entrypoint: "sdk-cli" });             // a headless run
    },
  });
  const get = async () => (await s.req("GET", "/api/terminals")).json;
  const list = await get();
  const row = list.terminals.find((x) => x.sid === ROW);
  assert.ok(row, "the imported row exists"); assert.equal(row.live, false);
  assert.equal(row.outside && row.outside.account, "work", "the row says its conversation is running outside pi-web");
  assert.deepEqual(list.outside.map((x) => x.sid), [STRANGER], "only the session with no row is listed on its own; the dead and the headless one are not");
  assert.equal(list.outside[0].account, "personal"); assert.equal(list.outside[0].name, "from a terminal");

  const resume = await s.req("POST", "/api/terminals/resume", J, JSON.stringify({ id: row.id }));
  assert.equal(resume.status, 400); assert.equal(resume.json.ok, false); assert.match(resume.json.error, /outside pi-web/);
  assert.doesNotMatch(s.output(), /terminal .* started/, "no claude process was started");

  // Stop and Remove stay what they were: they act on pi-web's own terminals and rows, never on the outside process.
  assert.equal((await s.req("POST", "/api/terminals/kill", J, JSON.stringify({ id: row.id }))).status, 200);

  // the outside session closes: its file goes away, and after the cache window the row and the list are clear again
  fs.unlinkSync(path.join(s.home, ".claude-work", "sessions", process.pid + ".json")); fs.unlinkSync(path.join(s.home, ".claude-personal", "sessions", process.pid + ".json"));
  await sleep(2300);
  const after = await get();
  assert.equal(after.terminals.find((x) => x.sid === ROW).outside, null); assert.deepEqual(after.outside, []);
  // the resume is no longer refused for that reason (it fails later here only because the test has no real claude)
  const r2 = await s.req("POST", "/api/terminals/resume", J, JSON.stringify({ id: row.id }));
  assert.doesNotMatch(String(r2.json && r2.json.error), /outside pi-web/);
});
