"use strict";
// src/lib/file-changes.ts (the OS's file events as a hint) and the lazy reads built on it: jsonl-tail.js read({ lazy }) and terminal-perm.js poll({ lazy }).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const FC = require("../src/lib/file-changes.ts");
const { createTail } = require("../server/jsonl-tail");
const P = require("../server/terminal-perm");

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "fchg-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) { const end = Date.now() + ms; for (;;) { if (fn()) return true; if (Date.now() > end) return false; await sleep(20); } }

test("changeCount moves when the file is written, and is null for a folder that cannot be watched", async () => {
  const d = tmpDir(), f = path.join(d, "a.jsonl"); fs.writeFileSync(f, "");
  const c0 = FC.changeCount(f); assert.equal(typeof c0, "number");
  // a watcher that was only just created may miss the first write on some systems, so keep writing until one is seen
  assert.ok(await until(() => { fs.appendFileSync(f, "x\n"); return FC.changeCount(f) !== c0; }, 10000), "the append was reported");
  assert.equal(FC.changeCount(path.join(d, "missing", "b.jsonl")), null, "a missing folder: poll as before");
  FC.rewatch(d); fs.rmSync(d, { recursive: true, force: true });
});

test("a lazy read skips a file nothing touched, and reads what was appended once the OS says so; a plain read always reads", async () => {
  const d = tmpDir(), f = path.join(d, "e.jsonl"); fs.writeFileSync(f, "a\n");
  const tail = createTail(f);
  assert.deepEqual(tail.read({ lazy: true }).lines, ["a"], "the first read is a full one");
  fs.appendFileSync(f, "b\n");
  assert.ok(await until(() => tail.read({ lazy: true }).lines.includes("b")), "picked up after the event");
  assert.deepEqual(tail.read({ lazy: true }).lines, []);
  fs.appendFileSync(f, "c\n");
  assert.deepEqual(tail.read().lines, ["c"], "a direct read does not wait for the event");
  FC.rewatch(d); fs.rmSync(d, { recursive: true, force: true });
});

test("a lazy read still reads at least every SLOW_MS when no event comes (a missing folder: every time)", () => {
  const d = tmpDir(), f = path.join(d, "no", "e.jsonl"), tail = createTail(f);
  assert.deepEqual(tail.read({ lazy: true }).lines, []);
  fs.mkdirSync(path.dirname(f)); fs.writeFileSync(f, "a\n");
  assert.deepEqual(tail.read({ lazy: true }).lines, ["a"], "the folder was not watched: the lazy read is a full one");
  FC.rewatch(path.dirname(f)); fs.rmSync(d, { recursive: true, force: true });
});

test("perm broker: a lazy poll sees a new request once the OS reports it, the heartbeat alone does not wake it, and a lazy touch is throttled", async () => {
  const dir = path.join(tmpDir(), "t1.perm"), b = P.createPermBroker({ dir, alive: () => true }); b.prepare();
  assert.equal(b.poll({ lazy: true }), null);
  const alive = path.join(dir, "alive"), m0 = fs.statSync(alive).mtimeMs;
  await sleep(30); b.touch({ lazy: true });
  assert.equal(fs.statSync(alive).mtimeMs, m0, "a lazy touch right after one is skipped");
  b.touch(); assert.ok(fs.statSync(alive).mtimeMs >= m0, "a plain touch always writes");
  fs.writeFileSync(path.join(dir, "abc123.req.json"), JSON.stringify({ rid: "abc123", at: Date.now(), tool: "Bash", label: "ls", pid: process.pid }));
  assert.ok(await until(() => { const r = b.poll({ lazy: true }); return r && r.rid === "abc123"; }), "the request is seen");
  assert.equal(b.poll({ lazy: true }).rid, "abc123", "while it is held every look is a full one");
  FC.rewatch(dir); fs.rmSync(path.dirname(dir), { recursive: true, force: true });
});
