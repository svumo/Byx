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

test("Learning redraws the words in place, a job nobody described says what its steps did, and no tool is explained", async (t) => {
  const { log, q, texts } = await setup(t);
  const entries = [entry(use("1", "Bash", { command: "git status" }), use("2", "Bash", { command: "git diff" }))];
  log.sync(entries, null);
  assert.equal(q(".job-t").textContent, "Ran 2 commands");
  q(".job-top").click(); q(".jstep-top").click();
  const step = q(".jstep");
  log.sync(entries, null, { learning: true });
  assert.equal(q(".jstep"), step); assert.equal(q(".jstep-top").getAttribute("aria-expanded"), "true");
  assert.equal(q(".job-t").textContent, "Checked which files changed, then looked at the lines that changed");
  assert.deepEqual(texts(".jstep-w"), ["Checked which files changed", "Looked at the lines that changed"]);
  assert.equal(q(".jstep-x"), null);
  log.sync(entries, null, { learning: false });
  assert.equal(q(".job-t").textContent, "Ran 2 commands");
});

test("a registered sentence source: its sentences come first; nothing, a throw, a rejection or a late answer leaves the built-in words", async (t) => {
  const { log, q } = await setup(t);
  const { registerJobSentences } = await imp("lib/jobSentences.js"); t.after(() => registerJobSentences(null));
  const a = use("1", "Bash", { command: "git status", description: "Check the tree" });
  const draw = async (source) => { registerJobSentences(source); log.reset(); log.sync([entry(a)], null, { learning: true }); await tick(); return q(".job-t").textContent; };
  const built = "Check the tree";
  assert.equal(await draw(null), built);
  assert.equal(await draw(() => null), built);
  assert.equal(await draw(() => { throw new Error("x"); }), built);
  assert.equal(await draw(() => Promise.reject(new Error("x"))), built);
  assert.equal(await draw(() => ({ title: "Looked at the changes", steps: { 1: "Looked at what changed" } })), "Looked at the changes");
  q(".job-top").click();
  assert.equal(q(".jstep-w").textContent, "Looked at what changed");
  let late; await draw(() => new Promise((r) => { late = r; }));
  registerJobSentences(null); log.sync([entry(a, use("2", "Bash", { command: "git diff" }))], null, { learning: true });
  late({ title: "Stale" }); await tick();
  assert.equal(q(".job-t").textContent, "Checked which files changed, then looked at the lines that changed");
});

test("a returned sentence may be up to 300 characters and is never cut inside a word", async (t) => {
  const { log, q } = await setup(t);
  const { registerJobSentences, clipSentence } = await imp("lib/jobSentences.js"); t.after(() => registerJobSentences(null));
  const exact = "word ".repeat(59) + "words", long = "sentence ".repeat(60).trim();
  assert.equal(exact.length, 300); assert.equal(clipSentence(exact), exact);
  const cut = clipSentence(long);
  assert.ok(cut.length <= 300 && cut.length > 280, String(cut.length)); assert.match(cut, /^(sentence )+sentence…$/);
  assert.equal(clipSentence("a".repeat(299) + " b"), "a".repeat(299) + "…");
  for (const v of ["x".repeat(301), "", "  ", null, 5, {}]) assert.equal(clipSentence(v), "");
  registerJobSentences(() => ({ title: long, steps: { 1: "y".repeat(400) } }));
  log.sync([entry(use("1", "Bash", { command: "git status" }))], null, { learning: true }); await tick();
  assert.equal(q(".job-t").textContent, cut);
  q(".job-top").click(); assert.equal(q(".jstep-w").textContent, "Checked which files changed", "one word too long to show: the built-in words");
});

test("a sentence source gets the titles shown earlier in the chat", async (t) => {
  const { log } = await setup(t);
  const { registerJobSentences } = await imp("lib/jobSentences.js"); t.after(() => registerJobSentences(null));
  const seen = [];
  registerJobSentences((job) => { seen.push(job.earlier); return { title: "Sentence " + seen.length }; });
  const one = entry(use("1", "Bash", { command: "git status" })), two = entry(use("2", "Bash", { command: "git log" }));
  log.sync([one, { kind: "text", key: "x", text: "a" }], null, { learning: true }); await tick();
  log.sync([one, { kind: "text", key: "x", text: "a" }, two], null, { learning: true });
  assert.deepEqual(seen, [[], ["Sentence 1"]]);
});
