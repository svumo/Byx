"use strict";
// src/lib/net.ts: the one list of loopback socket addresses, read by auth.js and gate.js (SG-1).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const NET = require("../src/lib/net.ts");

test("LOOPBACK is exactly the three loopback socket addresses, and it cannot be changed", () => {
  assert.deepStrictEqual([...NET.LOOPBACK].sort(), ["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
  assert.throws(() => NET.LOOPBACK.add("0.0.0.0"), TypeError); assert.throws(() => NET.LOOPBACK.delete("::1"), TypeError); assert.throws(() => NET.LOOPBACK.clear(), TypeError);
  assert.equal(NET.LOOPBACK.size, 3); assert.ok(Object.isFrozen(NET.LOOPBACK));
});

test("isLoopback: only those addresses, as given (no other 127.x, no unwrapping, no case games, no non-strings)", () => {
  for (const a of ["127.0.0.1", "::ffff:127.0.0.1", "::1"]) assert.equal(NET.isLoopback(a), true, a);
  for (const a of ["127.0.0.2", "127.1", "0.0.0.0", "::", "::FFFF:127.0.0.1", "0:0:0:0:0:0:0:1", " 127.0.0.1", "127.0.0.1 ", "localhost", "100.64.0.1", "", undefined, null, 2130706433, ["127.0.0.1"]]) assert.equal(NET.isLoopback(a), false, String(a));
});

test("auth.js and gate.js use this list and define no loopback set of their own", () => {
  assert.equal(require("../server/auth").LOOPBACK, NET.LOOPBACK, "auth.js exports the shared set");
  const { viaLoopback } = require("../server/auth");
  assert.equal(viaLoopback({ socket: { remoteAddress: "::1" } }), true); assert.equal(viaLoopback({ socket: { remoteAddress: "127.0.0.2" } }), false); assert.equal(viaLoopback({}), false);
  const ROOT = path.join(__dirname, "..");
  for (const f of ["auth.js", "gate.js"]) {
    const src = fs.readFileSync(path.join(ROOT, "server", f), "utf8");
    assert.match(src, /require\("\.\.\/src\/lib\/net\.ts"\)/, f + " reads src/lib/net.ts");
    assert.ok(!/"::ffff:127\.0\.0\.1"/.test(src), f + " has no copy of the list");
  }
});
