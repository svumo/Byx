"use strict";
// Typing a message into a terminal whose program never started its session (a startup dialog is on the screen: Claude Code's folder trust, where the highlighted line
// is "No, exit"): Byx must not press Enter blind after the paste did not show; the send fails with not_ready and the dialog is left to the person.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createTerminals } = require("../server/terminals");

function fakePty() {
  const spawned = [];
  return { spawned, spawn(file, args, opts) { const h = { written: [], dataCb: null, exitCb: null, onWrite: null }; h.p = { pid: 5000 + spawned.length, onData: (cb) => (h.dataCb = cb), onExit: (cb) => (h.exitCb = cb), resize() {}, kill() { if (h.exitCb) h.exitCb({ exitCode: 0 }); }, write: (d) => { h.written.push(d); if (h.onWrite) h.onWrite(d); } }; spawned.push(h); return h.p; } };
}
function setup(t, screen) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-sub-")), cwd = fs.mkdtempSync(path.join(os.tmpdir(), "byx-sub-cwd-")), pty = fakePty();
  const m = createTerminals({ pty, screen, claudeBin: process.execPath, copilotBin: process.execPath, codexBin: process.execPath, dataDir: dir, pollMs: 15, quietMs: 40, idleGoMs: 120, submitMs: 150, pasteWaitMs: 150, pasteQuietMs: 30, hookScript: "x.js", nodeBin: process.execPath, env: { PATH: "", HOME: dir, USERPROFILE: dir } });
  t.after(() => { try { m.stop && m.stop(); } catch {} fs.rmSync(cwd, { recursive: true, force: true }); });      // (the data folder stays in the temp folder: removing a folder the OS still watches kept the test process alive on Windows)
  return { m, pty, cwd };
}

test("a message sent while a startup dialog is open (no SessionStart yet, paste not shown) is refused and Enter is never pressed", async (t) => {
  const S = setup(t), term = S.m.create({ cwd: S.cwd, name: "x", account: "" }), h = S.pty.spawned[0];
  h.dataCb(" Do you trust the files in this folder?\r\n ❯ No, exit\r\n   Yes, I trust this folder\r\n Enter to confirm · Esc to cancel");
  await assert.rejects(S.m.submit(term.id, "please build the thing"), (e) => e.code === "not_ready" && /not at its prompt/.test(e.message));
  assert.ok(h.written.some((w) => w.startsWith("\x1b[200~")), "the text was offered as a paste");
  assert.ok(!h.written.includes("\r"), "Enter was not pressed on the dialog");
});

test("once the session has started, an unseen paste is still sent with Enter (a slow TUI must not lose the prompt)", async (t) => {
  const S = setup(t), term = S.m.create({ cwd: S.cwd, name: "x", account: "" }), h = S.pty.spawned[0];
  fs.appendFileSync(term.eventsFile, JSON.stringify({ t: Date.now(), hook_event_name: "SessionStart", session_id: term.sid }) + "\n");
  await new Promise((r) => setTimeout(r, 120));
  await S.m.submit(term.id, "hello");
  assert.ok(h.written.includes("\r"), "Enter pressed after the wait");
});

// Claude Code's input line aimed at a background agent ("❯ Message @Explore…"): a chat send switches it back to main first, or is refused. The screens are captures of
// a real Claude Code 2.1.333 (test/fixtures/v2-term/screens/agent-focus-*.txt); the fake below changes between them on the keys, as the captured run did.
const FIX = path.join(__dirname, "fixtures", "v2-term", "screens"), fixture = (n) => fs.readFileSync(path.join(FIX, "agent-focus-" + n + ".txt"), "utf8").split(/\r?\n/);
const DOWN = "\x1b[B", UP = "\x1b[A", PASTE = "\x1b[200~hello main\x1b[201~";
const KEYS = {
  history: { [DOWN]: "explore" },
  explore: { [DOWN]: "explore-tasks" },
  "explore-tasks": { [DOWN]: "explore-cursor-main" },
  "explore-cursor-agent": { [UP]: "explore-cursor-main" },
  "explore-cursor-main": { "\r": "main-cursor-main" },
};
// `ignore`: screens whose keys do nothing; `pasteShows: false`: the paste never appears on the input line
function withScreen(t, start, { ignore = [], pasteShows = true, account } = {}) {
  const cur = { rows: fixture(start), name: start };
  const S = setup(t, () => ({ write() {}, resize() {}, dispose() {}, lines: () => cur.rows }));
  const term = S.m.create({ cwd: S.cwd, name: "x", account: account || "" }), h = S.pty.spawned[0];
  const go = (name, rows = fixture(name)) => { cur.name = name; cur.rows = rows; setImmediate(() => h.dataCb(".")); };
  h.onWrite = (w) => {
    if (w === PASTE) { if (pasteShows) go("typed", fixture("main").map((r) => (/^❯\s*$/.test(r) ? "❯ hello main" : r))); return; }
    if (cur.name === "typed" && w === "\r") return go("main");
    const next = !ignore.includes(cur.name) && KEYS[cur.name] && KEYS[cur.name][w];
    if (next) go(next);
  };
  fs.appendFileSync(term.eventsFile, JSON.stringify({ t: Date.now(), hook_event_name: "SessionStart", session_id: term.sid }) + "\n");
  return { S, term, h, cur };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function send(t, start, opts) { const x = withScreen(t, start, opts); await wait(120); return { ...x, sent: x.S.m.submit(x.term.id, "hello main") }; }
const refused = (re) => (e) => e.code === "not_ready" && re.test(e.message) && /Terminal tab/.test(e.message);

test("input line on @Explore: Down, Down, Enter on main, then the paste and Enter (never Esc)", async (t) => {
  const { h, sent } = await send(t, "explore");
  await sent;
  assert.deepEqual(h.written, [DOWN, DOWN, "\r", PASTE, "\r"]);
});

test("input line on @Explore with the keyboard left on the agent's row of the list: Up to main, Enter, send", async (t) => {
  const { h, sent } = await send(t, "explore-cursor-agent");
  await sent;
  assert.deepEqual(h.written, [UP, "\r", PASTE, "\r"]);
});

test("input line on @Explore with its history open (no placeholder): the agent list still says Explore, and main is reached", async (t) => {
  const { h, sent } = await send(t, "history");
  await sent;
  assert.deepEqual(h.written, [DOWN, DOWN, DOWN, "\r", PASTE, "\r"]);
});

test("input line on @Explore while main has a turn running: the same keys (none of them stops a turn)", async (t) => {
  const { term, h, S } = withScreen(t, "explore");
  fs.appendFileSync(term.eventsFile, JSON.stringify({ t: Date.now(), hook_event_name: "UserPromptSubmit", session_id: term.sid, prompt: "work" }) + "\n");
  await wait(150);
  await S.m.submit(term.id, "hello main");
  assert.deepEqual(h.written, [DOWN, DOWN, "\r", PASTE, "\r"]);
});

test("input line on @Explore and the screen does not answer the first key: not_ready after one key, no paste, no Enter", async (t) => {
  const { h, sent } = await send(t, "explore", { ignore: ["explore"] });
  await assert.rejects(sent, refused(/@Explore/));
  assert.deepEqual(h.written, [DOWN], "one key per screen: nothing is piled up");
});

test("the switch stops half way (the list never takes the keyboard): not_ready, Enter is never pressed", async (t) => {
  const { h, sent } = await send(t, "explore", { ignore: ["explore-tasks"] });
  await assert.rejects(sent, refused(/@Explore/));
  assert.deepEqual(h.written, [DOWN, DOWN]);
});

test("back on main but the paste does not show on the input line: not_ready, no Enter after the paste", async (t) => {
  const { h, sent } = await send(t, "explore", { pasteShows: false });
  await assert.rejects(sent, refused(/Enter was not pressed/));
  assert.deepEqual(h.written, [DOWN, DOWN, "\r", PASTE]);
});

test("on main with the keyboard still on the agent list: Enter only once the paste shows", async (t) => {
  const ok = await send(t, "main-cursor-main");
  await ok.sent;
  assert.deepEqual(ok.h.written, [PASTE, "\r"]);
  const no = await send(t, "main-cursor-main", { pasteShows: false });
  await assert.rejects(no.sent, refused(/Enter was not pressed/));
  assert.deepEqual(no.h.written, [PASTE]);
});

test("input line on main: the write sequence is the one it always was (no switch key, Enter even if the paste is not seen)", async (t) => {
  const { h, sent } = await send(t, "main", { pasteShows: false });
  await sent;
  assert.deepEqual(h.written, [PASTE, "\r"]);
});

test("Copilot and Codex terminals are never switched: even a screen that reads as @Explore gets no switch key, the paste goes first", async (t) => {
  for (const account of ["copilot", "codex"]) {
    const { h, sent } = await send(t, "explore", { account });
    await sent.catch(() => {});      // (whether Enter follows is that CLI's own send path, unchanged here)
    assert.equal(h.written[0], PASTE, account + ": the paste is the first write");
    assert.ok(!h.written.some((w) => w === DOWN || w === UP), account + ": no switch key");
  }
});
