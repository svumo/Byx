// jsonl-tail.js and turn-failure.js, through their interfaces.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createTail } = require("../server/jsonl-tail");
const { failureKind, failureOf } = require("../server/turn-failure");

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tail-")), "f.jsonl");

test("a missing file is no lines, and is picked up from its start once it exists", () => {
  const f = tmp(), tail = createTail(f);
  assert.deepEqual(tail.read(), { lines: [], reset: false, backlog: false });
  fs.writeFileSync(f, "a\nb\n");
  assert.deepEqual(tail.read(), { lines: ["a", "b"], reset: false, backlog: true });
  fs.appendFileSync(f, "c\n");
  assert.deepEqual(tail.read(), { lines: ["c"], reset: false, backlog: false });
  assert.deepEqual(tail.read().lines, []);
});

test("a line waits for its newline, also when a write stops inside a multibyte character", () => {
  const f = tmp(), tail = createTail(f), line = Buffer.from("héllo ✓\n");
  fs.writeFileSync(f, line.subarray(0, 2));
  assert.deepEqual(tail.read().lines, []);
  fs.appendFileSync(f, line.subarray(2));
  assert.deepEqual(tail.read().lines, ["héllo ✓"]);
});

test("a line longer than one read arrives whole", () => {
  const f = tmp(), tail = createTail(f), long = "✓".repeat(2 << 20);
  fs.writeFileSync(f, long + "\nnext\n");
  assert.deepEqual(tail.read().lines, []);
  assert.deepEqual(tail.read().lines, [long, "next"]);
});

test("a file that got shorter is read again from the start and says so", () => {
  const f = tmp(), tail = createTail(f);
  fs.writeFileSync(f, "first line\nsecond line\n"); tail.read();
  fs.writeFileSync(f, "new\n");
  assert.deepEqual(tail.read(), { lines: ["new"], reset: true, backlog: true });
});

test("lastBytes starts at a whole line, whether the window begins mid-line or exactly on a line start", () => {
  const f = tmp();
  fs.writeFileSync(f, "aaaa\nbbbb\ncccc\n");
  assert.deepEqual(createTail(f, { lastBytes: 7 }).read().lines, ["cccc"], "mid-line: the fragment is dropped");
  assert.deepEqual(createTail(f, { lastBytes: 10 }).read().lines, ["bbbb", "cccc"], "on a line start: nothing is lost");
  assert.deepEqual(createTail(f, { lastBytes: 1000 }).read().lines, ["aaaa", "bbbb", "cccc"], "a window larger than the file is the whole file");
});

test("every StopFailure reading comes from one rule", () => {
  assert.equal(failureKind({ error: "authentication_failed", error_details: "request refused" }), "auth", "the code alone is enough");
  assert.equal(failureKind({ error: "billing_error" }), "billing");
  assert.equal(failureKind({ error_details: "credit balance too low" }), "billing");
  assert.equal(failureKind({ error_details: "You've hit your limit" }), "rate_limit");
  assert.equal(failureKind({ error: "server_error", error_details: "overloaded" }), "error");
  assert.deepEqual(failureOf({ error_details: "x".repeat(400), t: 7 }), { kind: "error", message: "x".repeat(300), at: 7 });
});
