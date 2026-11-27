// The ConPTY choice on Windows (src/platform win32 conptyMode) and the engine's answer to the conpty.dll's start-up query (src/terminals/conpty.ts, pty-runner.ts).
// Everything here runs on every OS: the Windows build is passed in, and the PTY is a fake.
const test = require("node:test");
const assert = require("node:assert/strict");
const PLAT = require("../src/platform/index.ts");
const { conptyFor, INBOX_CONPTY_BUILD } = require("../src/platform/win32.ts");
const { createDaAnswer, DA1_REPLY, LIMIT, WINDOW_MS } = require("../src/terminals/conpty.ts");
const { createPtyRunner } = require("../src/terminals/pty-runner.ts");

test("auto: the inbox ConPTY from build 26100 (Windows 11 24H2) on, the DLL before it and when the build cannot be read", () => {
  assert.equal(INBOX_CONPTY_BUILD, 26100);
  assert.equal(conptyFor(undefined, "10.0.26300"), "inbox", "the build B4 tested");
  assert.equal(conptyFor("", "10.0.26100"), "inbox");
  assert.equal(conptyFor("auto", "10.0.26099"), "dll");
  assert.equal(conptyFor(undefined, "10.0.22631"), "dll", "Windows 11 23H2: an older inbox ConPTY");
  assert.equal(conptyFor(undefined, "10.0.19045"), "dll", "Windows 10");
  for (const r of ["", "garbage", "6.3.9600", "6.1.26300"]) assert.equal(conptyFor(undefined, r), "dll", JSON.stringify(r));
});

test("BYX_CONPTY=inbox|dll overrides the build; anything else is auto", () => {
  assert.equal(conptyFor("dll", "10.0.26300"), "dll");
  assert.equal(conptyFor("inbox", "10.0.19045"), "inbox");
  assert.equal(conptyFor(" Inbox ", "10.0.19045"), "inbox");
  assert.equal(conptyFor("DLL", "10.0.26300"), "dll");
  assert.equal(conptyFor("yes", "10.0.19045"), "dll");
  assert.equal(conptyFor("yes", "10.0.26300"), "inbox");
});

test("the platform answers: a mode on Windows (from the environment it is given), null everywhere else", () => {
  const w = PLAT.forPlatform("win32");
  assert.equal(w.conptyMode({ BYX_CONPTY: "dll" }), "dll");
  assert.equal(w.conptyMode({ BYX_CONPTY: "inbox" }), "inbox");
  assert.ok(["inbox", "dll"].includes(w.conptyMode({})));
  for (const n of ["linux", "darwin", "freebsd"]) assert.equal(PLAT.forPlatform(n).conptyMode({ BYX_CONPTY: "dll" }), null, n);
  if (process.platform !== "win32") assert.equal(PLAT.conptyMode(), null);
});

const harness = (o = {}) => {
  const writes = [], out = [];
  const da = createDaAnswer({ write: (d) => writes.push(d), emit: (d) => out.push(d), holdMs: 20, ...o });
  return { da, writes, out, text: () => out.join("") };
};

test("the start-up query is answered once and cut out of the output", () => {
  const h = harness();
  h.da.feed("\x1b[1t\x1b[c\x1b[?9001h");
  assert.deepEqual(h.writes, [DA1_REPLY]);
  assert.equal(DA1_REPLY, "\x1b[?61;4c");
  assert.equal(h.text(), "\x1b[1t\x1b[?9001h");
  assert.equal(h.da.armed, false);
  h.da.feed("hi\x1b[c");
  assert.deepEqual(h.writes, [DA1_REPLY], "a later query is the browser's to answer");
  assert.equal(h.text(), "\x1b[1t\x1b[?9001hhi\x1b[c", "and reaches it untouched");
});

test("ESC[0c is the same query; secondary and tertiary attributes (ESC[>c, ESC[=c) are not answered", () => {
  const a = harness(); a.da.feed("\x1b[0c"); assert.deepEqual(a.writes, [DA1_REPLY]); assert.equal(a.text(), "");
  const b = harness(); b.da.feed("\x1b[>c\x1b[=c\x1b[?u"); assert.deepEqual(b.writes, []); assert.equal(b.text(), "\x1b[>c\x1b[=c\x1b[?u"); assert.equal(b.da.armed, true);
});

test("a query split across two chunks is still answered and cut; the part held back is let go when nothing follows", async () => {
  for (const [x, y] of [["ab\x1b", "[cde"], ["ab\x1b[", "cde"], ["ab\x1b[0", "cde"]]) {
    const h = harness(); h.da.feed(x); h.da.feed(y);
    assert.deepEqual(h.writes, [DA1_REPLY], JSON.stringify(x)); assert.equal(h.text(), "abde", JSON.stringify(x));
  }
  const h = harness(); h.da.feed("ab\x1b");
  assert.equal(h.text(), "ab", "the ESC waits for the next chunk");
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(h.text(), "ab\x1b", "and is let go after the hold");
  assert.deepEqual(h.writes, []);
  const c = harness(); c.da.feed("x\x1b["); c.da.close(); assert.equal(c.text(), "x\x1b[", "closing lets the held part go");
  const d = harness(); d.da.feed("x\x1b["); d.da.close(true); assert.equal(d.text(), "x", "or drops it, for a process the terminal no longer runs");
});

test("only the first seconds count: a query after the window (the agent's own) is left to the browser, with any held part in front of it", () => {
  assert.equal(WINDOW_MS, 2000);
  let at = 0; const h = harness({ now: () => at, windowMs: 100 });
  h.da.feed("ok\x1b"); at = 150; h.da.feed("[c");
  assert.deepEqual(h.writes, []); assert.equal(h.text(), "ok\x1b[c"); assert.equal(h.da.armed, false);
});

test("only the start-up is watched: no answer past the first LIMIT characters", () => {
  assert.equal(LIMIT, 8192);
  const h = harness({ limit: 10 });
  h.da.feed("0123456789"); h.da.feed("\x1b[c");
  assert.deepEqual(h.writes, []); assert.equal(h.text(), "0123456789\x1b[c"); assert.equal(h.da.armed, false);
  const g = harness({ limit: 10 }); g.da.feed("012345678\x1b[c");
  assert.deepEqual(g.writes, [DA1_REPLY], "a query that starts inside the window is answered");
});

function runner(conpty, o = {}) {
  const spawned = [], ptys = [], logs = [];
  const pty = { spawn(file, args, opts) {
    spawned.push(opts);
    if (o.dllFails && opts.useConptyDll) throw new Error("OpenConsole.exe blocked");
    const p = { pid: 4242, writes: [], data: null, exit: null, onData(cb) { p.data = cb; }, onExit(cb) { p.exit = cb; }, write(d) { p.writes.push(d); }, resize() {}, kill() {} };
    ptys.push(p); return p;
  } };
  const msgs = [];
  const screen = () => { const s = { text: "", write(d) { s.text += d; }, lines: () => [], resize() {}, dispose() {} }; return s; };
  const r = createPtyRunner({ pty, screen, notify: (t, m) => msgs.push(m), syncPid: () => true, exited: () => {}, log: (s) => logs.push(s), ...(conpty !== undefined ? { conpty } : {}) });
  const t = { id: "t1", buf: "", subs: new Set() };
  r.start(t, "claude", [], { cwd: "/", env: {}, label: "Claude Code" });
  return { r, t, spawned, p: ptys[0], msgs, logs };
}

test("pty-runner: the DLL mode spawns with useConptyDll and the engine answers its query; nothing of it reaches the buffer, the screen or a browser", () => {
  const x = runner("dll");
  assert.equal(x.r.conpty, "dll");
  assert.equal(x.spawned[0].useConptyDll, true);
  x.p.data("\x1b[1t\x1b[c\x1b[?9001hhello");
  assert.deepEqual(x.p.writes, [DA1_REPLY]);
  assert.equal(x.t.buf, "\x1b[1t\x1b[?9001hhello");
  assert.equal(x.t.screen.text, "\x1b[1t\x1b[?9001hhello");
  assert.deepEqual(x.msgs, [{ type: "out", data: "\x1b[1t\x1b[?9001hhello" }]);
});

test("pty-runner: the inbox ConPTY spawns without the DLL and answers nothing; off Windows (and with a test's pty) the option is not passed at all", () => {
  const i = runner("inbox");
  assert.equal(i.spawned[0].useConptyDll, false);
  i.p.data("\x1b[c"); assert.deepEqual(i.p.writes, []); assert.equal(i.t.buf, "\x1b[c");
  for (const c of [null, undefined]) {
    const n = runner(c);
    assert.equal(n.r.conpty, null);
    assert.ok(!("useConptyDll" in n.spawned[0]));
    n.p.data("\x1b[c"); assert.deepEqual(n.p.writes, []); assert.equal(n.t.buf, "\x1b[c");
  }
});

test("pty-runner: when the DLL cannot start the program, the inbox ConPTY runs it (logged) and nothing is answered", () => {
  const x = runner("dll", { dllFails: true });
  assert.deepEqual(x.spawned.map((s) => s.useConptyDll), [true, false]);
  assert.match(x.logs[0], /conpty\.dll could not start it \(OpenConsole\.exe blocked\), using the ConPTY built into Windows/);
  x.p.data("\x1b[c"); assert.deepEqual(x.p.writes, []); assert.equal(x.t.buf, "\x1b[c");
});

test("pty-runner: an exit of the terminal's earlier DLL process drops what it held instead of putting it into the new one's stream", () => {
  const x = runner("dll");
  x.p.data("\x1b[c"); x.p.data("a\x1b");      // answered, so nothing is held any more: the filter has let go
  assert.equal(x.t.buf, "a\x1b");
  const y = runner("dll"); y.p.data("a\x1b");
  y.t.p = { pid: 1 };      // the terminal was restarted: another process by now
  y.p.exit({ exitCode: 0 });
  assert.equal(y.t.buf, "a");
});
