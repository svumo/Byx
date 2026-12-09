// "Allow Bypass perms" on Byx Desktop (server/bypass-switch.js): off by default, saved in <data>/bypass.json, BYX_ALLOW_BYPASS=1 decides, one audit event per change.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { createBypassSwitch } = require("../server/bypass-switch");

function setup(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-bypass-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const events = [], file = path.join(dir, "bypass.json");
  const mk = (o = {}) => createBypassSwitch({ file, env: "", onEvent: (e) => events.push(e), ...extra, ...o });
  return { dir, file, events, mk };
}

test("off by default; an unreadable or odd file is off too", (t) => {
  const S = setup(t), s = S.mk();
  assert.equal(s.on(), false); assert.deepEqual(s.view(), { on: false, env: false }); assert.equal(fs.existsSync(S.file), false, "reading writes nothing");
  for (const text of ["not json", "null", "[]", '{"allow":"true"}', '{"allow":1}', "{}"]) { fs.writeFileSync(S.file, text); assert.equal(S.mk().on(), false, text); }
});

test("set(true) is saved, owner-only, and a new instance over the same file reads it as on", (t) => {
  const S = setup(t), s = S.mk();
  assert.deepEqual(s.set(true, "you"), { ok: true, on: true }); assert.equal(s.on(), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(S.file, "utf8")), { allow: true });
  if (process.platform !== "win32") assert.equal(fs.statSync(S.file).mode & 0o077, 0, "owner-only");
  assert.equal(S.mk().on(), true, "survives a restart");
  assert.deepEqual(s.set(false, "you"), { ok: true, on: false }); assert.equal(S.mk().on(), false);
  assert.deepEqual(fs.readdirSync(S.dir), ["bypass.json"], "no temporary file is left");
});

test("an event only when the value changes, with who", (t) => {
  const S = setup(t), s = S.mk();
  s.set(false, "me@example.com"); assert.deepEqual(S.events, []);
  s.set(true, "me@example.com"); s.set(true, "me@example.com");
  s.set(false); s.set(false);
  assert.deepEqual(S.events, [{ type: "terminals", action: "bypass_on", by: "me@example.com" }, { type: "terminals", action: "bypass_off", by: "you" }]);
});

test("BYX_ALLOW_BYPASS exactly \"1\" forces it on and set() is refused; other values do not force it", (t) => {
  const S = setup(t), s = S.mk({ env: "1" });
  assert.equal(s.on(), true); assert.deepEqual(s.view(), { on: true, env: true });
  const r = s.set(false); assert.equal(r.ok, false); assert.equal(r.code, "env"); assert.equal(r.status, 409); assert.equal(s.on(), true);
  assert.equal(fs.existsSync(S.file), false); assert.deepEqual(S.events, []);
  for (const v of ["", "0", "true", " 1", "1 ", undefined]) assert.deepEqual(S.mk({ env: v }).view(), { on: false, env: false }, JSON.stringify(v));
});

test("a failed write answers storage and keeps the old value", (t) => {
  const S = setup(t), blocker = path.join(S.dir, "a-file"), logs = [];
  fs.writeFileSync(blocker, "x");
  const s = S.mk({ file: path.join(blocker, "bypass.json"), log: (x) => logs.push(x) });
  const r = s.set(true); assert.equal(r.ok, false); assert.equal(r.code, "storage"); assert.equal(r.status, 500);
  assert.equal(s.on(), false); assert.deepEqual(S.events, []); assert.equal(logs.length, 1);
});
