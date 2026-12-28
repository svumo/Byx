// Learning: the setting (v2/settings.js, web/src/lib/syncedSettings.js) and the sentences in the jobs (web/src/ui/jobList.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { pathToFileURL } = require("url");
const S = require("../v2/settings.js");
const dom = require("./helpers/mini-dom.js");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);

test("the learning setting is accepted, kept, left out until chosen, and part of the Read only view", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-learn-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "settings.json"), a = S.createSettings({ file });
  assert.equal("learning" in a.get("you@example.com"), false);
  assert.equal(a.set("you@example.com", { learning: "yes" }).ok, false);
  assert.equal(a.set("you@example.com", { learning: true }).ok, true);
  assert.equal(S.createSettings({ file }).get("you@example.com").learning, true);
  assert.equal(S.reducedSettings(a.get("you@example.com"), { folder: () => false, skill: () => false }).learning, true);
});

test("the browser keeps its copy for the first paint and only a real true or false from the server changes it", async (t) => {
  const restore = dom.install(); t.after(restore);
  const { createSyncedSettings } = await imp("lib/syncedSettings.js");
  const store = new Map(), posted = []; let state = {};
  const make = () => createSyncedSettings({ storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }, post: (p) => posted.push(p), state: { get: () => state, set: (p) => { state = { ...state, ...p }; } }, win: {}, doc: { documentElement: { style: { setProperty() {} }, setAttribute() {}, getAttribute: () => null, dataset: {} }, querySelector: () => null, querySelectorAll: () => [] } });
  const a = make(); assert.equal(a.cached().learning, false);
  a.setLearning(true, true); assert.deepEqual(posted, [{ learning: true }]); assert.equal(state.learning, true);
  assert.equal(make().cached().learning, true);
  for (const s of [{}, { learning: null }, { learning: "false" }, null]) a.heard(s);
  assert.equal(state.learning, true);
  a.heard({ learning: false }); assert.equal(state.learning, false); assert.equal(posted.length, 1);
});

const use = (id, name, input, extra = {}) => ({ type: "tool_use", id, name, input, label: "", status: "done", result: { text: "ok", isError: false }, ...extra });
const entry = (...steps) => ({ kind: "tools", key: "tools:" + steps[0].id, steps, script: null, src: steps });
const tick = () => new Promise((r) => setTimeout(r, 0));

async function setup(t) {
  const restore = dom.install(); t.after(restore);
  const { createTermLog } = await imp("ui/termChat.js");
  const log = createTermLog({ media: () => {} }); log.el.isConnected = true;
  return { log, q: (s) => log.el.querySelector(s), texts: (s) => log.el.querySelectorAll(s).map((e) => e.textContent) };
}

test("Learning redraws the words in place; a tool is explained once in each job", async (t) => {
  const { log, q, texts } = await setup(t);
  const one = entry(use("1", "Bash", { command: "git status" }), use("2", "Bash", { command: "git diff" })), two = entry(use("3", "Bash", { command: "git log" }));
  const entries = [one, { kind: "text", key: "x", text: "a" }, two];
  log.sync(entries, null);
  assert.equal(q(".job-t").textContent, "Ran 2 commands");
  q(".job-top").click(); q(".jstep-top").click();
  const step = q(".jstep");
  log.sync(entries, null, { learning: true, who: "Claude" });
  assert.equal(q(".jstep"), step); assert.equal(q(".jstep-top").getAttribute("aria-expanded"), "true");
  assert.equal(q(".job-t").textContent, "Claude ran 2 commands");
  assert.deepEqual(texts(".jstep-w"), ["Shows which files have changed", "Shows the lines that changed"]);
  assert.equal(texts(".jstep-x").filter(Boolean).length, 1);
  log.el.querySelectorAll(".job-top")[1].click();
  assert.equal(texts(".jstep-x").filter(Boolean).length, 2, "a new job explains git again");
  log.sync(entries, null, { learning: false });
  assert.equal(q(".job-t").textContent, "Ran 2 commands"); assert.equal(texts(".jstep-x").filter(Boolean).length, 0);
});

test("a registered sentence source: nothing, a throw, a rejection or a late answer leaves the built-in words", async (t) => {
  const { log, q } = await setup(t);
  const { registerJobSentences } = await imp("lib/jobSentences.js"); t.after(() => registerJobSentences(null));
  const a = use("1", "Bash", { command: "git status" });
  const draw = async (source) => { registerJobSentences(source); log.reset(); log.sync([entry(a)], null, { learning: true }); await tick(); return q(".job-t").textContent; };
  const built = "Shows which files have changed";
  assert.equal(await draw(null), built);
  assert.equal(await draw(() => null), built);
  assert.equal(await draw(() => { throw new Error("x"); }), built);
  assert.equal(await draw(() => Promise.reject(new Error("x"))), built);
  assert.equal(await draw(() => ({ title: "Looked at the changes" })), "Looked at the changes");
  let late; await draw(() => new Promise((r) => { late = r; }));
  registerJobSentences(null); log.sync([entry(a, use("2", "Bash", { command: "git diff" }))], null, { learning: true, who: "Claude" });
  late({ title: "Stale" }); await tick();
  assert.equal(q(".job-t").textContent, "Claude ran 2 commands");
});

test("a job's sentence names the tool the chat runs", async (t) => {
  const { log, q } = await setup(t);
  log.sync([entry(use("1", "shell", { command: "git status" }), use("2", "shell", { command: "git diff" }))], null, { learning: true, who: "Codex" });
  assert.equal(q(".job-t").textContent, "Codex ran 2 commands");
});
