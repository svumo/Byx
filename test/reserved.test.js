"use strict";
// src/lib/reserved.ts: the names no account (accounts.js) or provider (v2/custom-providers.js) may take. One shared base, and each list keeps its own extra.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const R = require("../src/lib/reserved.ts");
const ACC = require("../server/accounts");
const { clean } = require("../v2/custom-providers");

const BASE = ["copilot", "new", "me", "all", "everywhere", "constructor", "prototype", "__proto__"];
test("the lists: a shared base, accounts add codex, providers add default; none can be changed", () => {
  assert.deepStrictEqual([...R.RESERVED_BASE], BASE);
  assert.deepStrictEqual([...R.ACCOUNT_RESERVED].sort(), [...BASE, "codex"].sort());
  assert.deepStrictEqual([...R.PROVIDER_RESERVED].sort(), [...BASE, "default"].sort());
  assert.ok(Object.isFrozen(R.RESERVED_BASE));
  for (const s of [R.ACCOUNT_RESERVED, R.PROVIDER_RESERVED]) { assert.throws(() => s.add("x"), TypeError); assert.throws(() => s.delete("new"), TypeError); assert.throws(() => s.clear(), TypeError); }
});

test("accounts.js: every reserved id is refused in any case, codex too; default is allowed (it relabels the built-in account)", () => {
  for (const id of [...BASE.filter((n) => /^[A-Za-z0-9_-]+$/.test(n)), "codex"]) {
    assert.deepStrictEqual(ACC.parseAccounts(id + ":L:/x"), [], id);
    assert.deepStrictEqual(ACC.parseAccounts(id.toUpperCase() + ":L:/x"), [], id.toUpperCase());
    assert.equal(ACC.isTaken(id), true, id); assert.equal(ACC.isTaken(id.toUpperCase()), true, id.toUpperCase());
  }
  assert.deepStrictEqual(ACC.parseAccounts("default:Mine:/x"), [{ id: "default", kind: "claude", label: "Mine", dir: "/x" }]);
  assert.equal(ACC.isTaken("work-2"), false);
});

test("custom-providers.js: default and the base are refused on their own; codex is refused for a new provider through the account table", () => {
  const GOOD = { label: "P", baseUrl: "https://api.example.com/anthropic", models: { sonnet: "m" }, key: "sk-test-1234567890" };
  const free = { isTaken: () => false };
  for (const id of ["default", "copilot", "new", "everywhere", "prototype", "constructor"]) {
    assert.throws(() => clean({ ...GOOD, id }, null, false, free), /already the name/, id);
    assert.throws(() => clean({ ...GOOD, id }, { id, key: GOOD.key }, false, free), /already the name/, id + " (even when saved before)");
  }
  assert.equal(clean({ ...GOOD, id: "codex" }, null, false, free).id, "codex", "codex is not in the provider list itself");
  assert.throws(() => clean({ ...GOOD, id: "codex" }), /already the name/, "with the real account table a new provider cannot be codex");
  assert.equal(clean({ ...GOOD, id: "codex" }, { id: "codex", key: GOOD.key }).id, "codex", "a provider saved before keeps its name (as before)");
});
