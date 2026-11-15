// Per-chat account (session-accounts.js): /acc writes one global file, so pi-web remembers the account per chat itself.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { createSessionAccounts, parseSwitch, clean } = require("../session-accounts");

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "sacc-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return path.join(d, "data", "session-accounts.json"); };

test("parseSwitch only accepts a bare /acc <name> line", () => {
  assert.equal(parseSwitch("/acc work"), "work"); assert.equal(parseSwitch("/acc  personal  "), "personal"); assert.equal(parseSwitch("/acc glm"), "glm");
  for (const bad of ["/acc", "/acc ", "/acc a b", "please /acc work", "/account work", "/acc work\nrm -rf", "/acc " + "x".repeat(21), "/acc ../x", "", null, undefined]) assert.equal(parseSwitch(bad), "", String(bad));
  assert.equal(clean("da niel/../x"), "spare..x", "anything outside [\\w.-] is dropped");
});

test("two chats on two accounts stay separate, and neither follows the global file", (t) => {
  const f = tmp(t), A = createSessionAccounts({ file: f }), one = { id: "1" }, two = { id: "2" };
  assert.equal(A.set(one, "work"), true); assert.equal(A.set(two, "personal"), true);
  assert.equal(one.account, "work"); assert.equal(two.account, "personal");
  assert.equal(A.set(one, "work"), false, "no change, no event"); assert.equal(A.set(one, ""), false); assert.equal(A.set(null, "x"), false); assert.equal(one.account, "work");
});

test("the account is saved by session file once the file is known, and a resumed chat gets it back after a restart", (t) => {
  const f = tmp(t), A = createSessionAccounts({ file: f }), s = { id: "1" };
  A.set(s, "work"); assert.equal(fs.existsSync(f), false, "nothing to key it by yet: not saved");
  s.file = "C:\\s\\one.jsonl"; A.fileKnown(s); assert.deepEqual(JSON.parse(fs.readFileSync(f, "utf8")), { "C:\\s\\one.jsonl": "work" });
  const B = createSessionAccounts({ file: f }), again = { id: "9", file: "C:\\s\\one.jsonl" };
  assert.equal(B.restore(again), "work"); assert.equal(again.account, "work");
  const other = { id: "10", file: "C:\\s\\two.jsonl" }; assert.equal(B.restore(other), ""); assert.equal(other.account, undefined, "an unknown chat stays unknown (the caller falls back to the global file)");
  B.set(again, "personal"); assert.equal(createSessionAccounts({ file: f }).get("C:\\s\\one.jsonl"), "personal", "a later /acc replaces it");
});

test("a damaged or hostile file is ignored, not trusted", (t) => {
  const f = tmp(t); fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, "{not json"); assert.equal(createSessionAccounts({ file: f }).get("x"), "");
  fs.writeFileSync(f, JSON.stringify(["a"])); assert.deepEqual(createSessionAccounts({ file: f })._map(), {});
  fs.writeFileSync(f, JSON.stringify({ a: "ok", b: "bad value/../", c: 5, d: "" })); const m = createSessionAccounts({ file: f })._map();
  assert.equal(m.a, "ok"); assert.equal(m.b, "badvalue..", "cleaned, never used raw"); assert.equal(m.d, undefined);
});

// The wiring (init account, /acc in a chat, resume, session file, accKnown in the list) is tested through the registry on the fake pi in
// test/sessions.test.js ("per-chat account ..."); these two cover where the registry keeps the file and how it reads the global account.
test("the registry keeps the per-chat accounts under its data folder (PI_WEB_DATA) and reads them back at the next start", (t) => {
  const { createSessions } = require("../sessions"), ACC = require("../accounts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sacc-reg-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const data = path.join(dir, "data"), file = path.join(data, "session-accounts.json");
  const make = () => createSessions({ spawnPi: () => null, bcast() {}, dataDir: data, home: dir, accounts: ACC });
  make()._accounts.set({ file: "b.jsonl", id: "1" }, "personal");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { "b.jsonl": "personal" }, "written under the data folder");
  assert.equal(make().accountOf("b.jsonl"), "personal");
});

test("a chat with no account of its own shows the global one from pi's account file, and says it is not known", (t) => {
  const { createSessions } = require("../sessions"), ACC = require("../accounts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sacc-glob-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, ".pi/agent"), { recursive: true }); fs.writeFileSync(path.join(dir, ".pi/agent/account.json"), JSON.stringify({ account: "da niel/../x" }));
  const reg = createSessions({ spawnPi: () => null, bcast() {}, dataDir: path.join(dir, "data"), home: dir, accounts: ACC });
  const own = { id: "1", account: "personal" }, none = { id: "2" };
  assert.deepEqual([reg.info(own).acc, reg.info(own).accKnown], ["personal", true]);
  assert.deepEqual([reg.info(none).acc, reg.info(none).accKnown], ["spare..x", false], "cleaned, and marked not known");
});
