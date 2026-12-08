"use strict";
// src/lib/log.ts: one line per call with a time, a level and a scope; info/debug to stdout, warn/error to stderr; the journal's priority prefix only on the journal.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const LOG = require("../src/lib/log.ts");

const sink = () => { const lines = []; return { lines, write: (s) => { lines.push(s); return true; } }; };
const T = Date.UTC(2026, 0, 2, 3, 4, 5, 6), ISO = "2026-01-02T03:04:05.006Z";
const mk = (o = {}) => { const out = sink(), err = sink(); return { out, err, L: LOG.createLogger({ out, err, now: () => T, env: {}, ...o }) }; };

test("a line is '<time> <level> <scope>: <message>' and the level picks the stream", () => {
  const { out, err, L } = mk();
  L.log("terminals", "started t1"); L.info("push", "sent"); L.warn("push", "slow"); L.error("gate", "broken");
  assert.deepStrictEqual(out.lines, [ISO + " info terminals: started t1\n", ISO + " info push: sent\n"]);
  assert.deepStrictEqual(err.lines, [ISO + " warn push: slow\n", ISO + " error gate: broken\n"]);
});

test("arguments are joined with spaces; a % is not a format; objects and errors are inspected", () => {
  const { out, L } = mk();
  L.log("s", "100%s done", "x"); L.log("s", "n", 3, { a: 1 }, null);
  assert.equal(out.lines[0], ISO + " info s: 100%s done x\n");
  assert.equal(out.lines[1], ISO + " info s: n 3 { a: 1 } null\n");
  const e = mk(); e.L.error("s", new Error("boom")); assert.match(e.err.lines[0], /error s: Error: boom\n\s+at /);
});

test("debug only with BYX_LOG_LEVEL=debug", () => {
  const a = mk(); a.L.debug("s", "hidden"); assert.deepStrictEqual(a.out.lines, []);
  const b = mk({ env: { BYX_LOG_LEVEL: "debug" } }); b.L.debug("s", "shown"); assert.deepStrictEqual(b.out.lines, [ISO + " debug s: shown\n"]);
});

test("scoped: the log: option a module is handed", () => {
  const { out, err, L } = mk(); const log = L.scoped("servers");
  log("checked"); log.warn("slow"); log.error("down"); log.debug("quiet");
  assert.deepStrictEqual(out.lines, [ISO + " info servers: checked\n"]);
  assert.deepStrictEqual(err.lines, [ISO + " warn servers: slow\n", ISO + " error servers: down\n"]);
});

test("on the journal every line starts with its syslog priority; elsewhere never", () => {
  const { out, err, L } = mk({ journal: true });
  L.log("s", "a\nb"); L.warn("s", "w"); L.error("s", "e");
  assert.deepStrictEqual(out.lines, ["<6>" + ISO + " info s: a\n<6>b\n"]);
  assert.deepStrictEqual(err.lines, ["<4>" + ISO + " warn s: w\n", "<3>" + ISO + " error s: e\n"]);
  const p = mk({ env: { JOURNAL_STREAM: "1:2" } }); p.L.log("s", "x"); assert.ok(!p.out.lines[0].startsWith("<"), "a stream given in place of stdout is never the journal");
});

test("isJournal: JOURNAL_STREAM must name this very fd (device:inode)", () => {
  const f = path.join(fs.mkdtempSync(path.join(require("node:os").tmpdir(), "log-")), "x"), fd = fs.openSync(f, "w");
  try {
    const st = fs.fstatSync(fd);
    assert.equal(LOG.isJournal(fd, { JOURNAL_STREAM: st.dev + ":" + st.ino }), true);
    assert.equal(LOG.isJournal(fd, { JOURNAL_STREAM: st.dev + ":" + String(st.ino) + "1" }), false, "another inode (digits appended: on Windows an inode can be past 2^53, where ino + 1 rounds back to ino)");
    assert.equal(LOG.isJournal(fd, {}), false); assert.equal(LOG.isJournal(fd, { JOURNAL_STREAM: "junk" }), false); assert.equal(LOG.isJournal(99999, { JOURNAL_STREAM: "1:2" }), false);
  } finally { fs.closeSync(fd); }
});

test("a stream that throws does not break the caller", () => {
  const L = LOG.createLogger({ out: { write() { throw new Error("EPIPE"); } }, env: {} });
  assert.doesNotThrow(() => L.log("s", "x"));
});

test("server.js logs through it: no hand-made timestamp closures are left", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server", "server.js"), "utf8");
  assert.match(src, /require\("\.\.\/src\/lib\/log\.ts"\)/);
  assert.ok(!/new Date\(\)\.toISOString\(\) \+/.test(src), "every timestamp comes from src/lib/log.ts");
  for (const k of ["log", "info", "warn", "error", "debug", "scoped", "createLogger", "isJournal"]) assert.equal(typeof LOG[k], "function", k);
});
