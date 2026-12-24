// Workflow keys: owner-only file, no value in any view, a plan token refused however it arrives, and Test asks Anthropic's model list only.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path"), os = require("os");
const { createKeys } = require("../v2/flows/keys");
const { createStore } = require("../v2/flows/store");
const MASK = require("../server/credential-mask");
const { KEY } = require("./helpers/flows");

const PLAN = ["sk", "ant", "oat01"].join("-") + "-abcdefgh12345678";

test("keys: views carry no value, the value is masked, a plan token is refused when pasted or read from a credential", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-flow-keys-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [], file = path.join(dir, "flow-keys.json");
  let fromManager = PLAN;
  const keys = createKeys({ file, credentials: { get: (n) => (n === "mine" ? { name: "mine" } : null) }, resolve: () => ({ ok: true, value: fromManager }),
    lookup: async () => [{ address: "93.184.216.34", family: 4 }], fetchFn: async (url, o) => { calls.push([url, o.headers["x-api-key"]]); return { status: 200, ok: true }; } });
  assert.throws(() => keys.add({ label: "plan", key: PLAN }), /plan token/);
  const added = keys.add({ label: "mine", key: KEY });
  assert.ok(!JSON.stringify([added, keys.list()]).includes(KEY));
  assert.ok(!MASK.mask(KEY).includes(KEY));
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const ref = keys.add({ label: "ref", credential: "mine" });
  assert.match((await keys.value(ref.id)).why, /plan token/);
  assert.equal(calls.length, 0, "nothing is called until Test");
  assert.deepEqual(await keys.test(added.id), { ok: true });
  assert.deepEqual(calls, [["https://api.anthropic.com/v1/models", KEY]]);
  keys.remove(added.id); assert.equal(keys.list().length, 1);
});

test("a key or settings file that cannot be read is left as it is; only a missing one counts as empty", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-flow-keys-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "flow-keys.json"), keys = createKeys({ file });
  fs.writeFileSync(file, "{ half");
  assert.throws(() => keys.add({ label: "new", key: KEY }), /could not be read, so nothing was changed/);
  assert.throws(() => keys.remove("k-abcdef123"), /could not be read/);
  assert.equal(fs.readFileSync(file, "utf8"), "{ half");
  const { settings } = createStore({ dir });
  fs.writeFileSync(path.join(dir, "settings.json"), "{ half");
  assert.equal(settings.get().enabled, false);
  assert.throws(() => settings.set({ enabled: true }), /could not be read, so nothing was changed/);
  assert.equal(fs.readFileSync(path.join(dir, "settings.json"), "utf8"), "{ half");
});
