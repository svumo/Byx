// The model a chat shows and resumes on (src/terminals/bridge/model.ts).
"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const M = require("../src/terminals/bridge/model.ts");
const fs = require("fs"), os = require("os"), path = require("path");
const LISTS = require("../v2/model-lists"), { BUILTIN } = LISTS;
const ACC = require("../server/accounts");
const { createTerminals } = require("../server/terminals");
const { createBridge } = require("../v2/terminal-bridge");

const line = (o) => JSON.stringify(o) + "\n";
const answer = (model, extra = {}) => line({ type: "assistant", message: { model, content: [] }, ...extra });
const user = (content, extra = {}) => line({ type: "user", message: { content }, ...extra });
const setModel = (name) => user("<command-name>/model</command-name>\n<command-args></command-args>") + user("<local-command-stdout>Set model to " + name + "</local-command-stdout>");
const chat = (model) => { const t = { model }, r = M.claudeModelReader(() => BUILTIN.claude); return { t, feed: (s) => { for (const ev of r.push(s)) M.applyModel(t, ev); } }; };

test("a /model typed in the terminal changes the model the chat shows and resumes on", () => {
  const { t, feed } = chat("opus");
  assert.equal(M.shownModel(t), "opus", "before the first reply, the pick");
  feed(answer("claude-opus-5-5"));
  assert.equal(M.shownModel(t), "claude-opus-5-5"); assert.equal(t.pinned, "claude-opus-5-5");
  feed(setModel("`Sonnet 5.5` and saved as your default for new sessions") + answer("claude-sonnet-5-5"));
  assert.equal(M.shownModel(t), "claude-sonnet-5-5");
  assert.equal(M.resumeChoice(t, { source: "builtin" }).model, "claude-sonnet-5-5");
});

test("subagents, synthetic messages and pasted text change nothing; an automatic switch shows but does not move the resume", () => {
  const { t, feed } = chat("opus[1m]");
  feed(answer("claude-opus-5-5"));
  feed(answer("claude-haiku-5-5", { isSidechain: true }) + answer("<synthetic>") + user("<local-command-stdout>Set model to `Haiku 5.5`</local-command-stdout>") + user("please Set model to haiku"));
  assert.equal(M.shownModel(t), "claude-opus-5-5[1m]", "still a 1M chat after its first answer"); assert.equal(t.pinned, "claude-opus-5-5[1m]");
  feed(answer("claude-sonnet-5-5"));
  assert.equal(M.shownModel(t), "claude-sonnet-5-5"); assert.equal(M.switchedAway(t), true);
  assert.equal(M.resumeChoice(t, { source: "builtin" }).model, "claude-opus-5-5[1m]");
});

test("a pinned version the tool no longer offers resumes on the family's default and says so", () => {
  const list = { source: "tool", defaults: [{ id: "opus", label: "Opus 5.6" }], models: [{ id: "claude-opus-5-6", label: "Opus 5.6" }] };
  assert.deepEqual(M.resumeChoice({ model: "opus", pinned: "claude-opus-5-5" }, list), { model: "opus", note: "Opus 5.5 is no longer offered, so this chat resumed on Opus 5.6." });
  assert.equal(M.resumeChoice({ model: "opus", pinned: "claude-opus-5-5" }, { ...list, source: "builtin" }).model, "claude-opus-5-5");
});

test("a list that is old, or older than the chat's last answer, is no proof that a version is gone; nor is there a fallback to the same or a disabled version", () => {
  const now = 10 * 86400000, t = { model: "opus", pinned: "claude-opus-5-7", modelAt: now - 1000 };
  const list = { source: "tool", fetchedAt: now - 500, asOf: now - 500, defaults: [{ id: "opus", label: "Opus 5.6", resolves: "claude-opus-5-6" }], models: [{ id: "claude-opus-5-6", label: "Opus 5.6" }] };
  assert.equal(M.resumeChoice(t, list, now).model, "opus", "made after the last answer: 5.7 is gone");
  assert.equal(M.resumeChoice(t, { ...list, asOf: now - 5000 }, now).model, "claude-opus-5-7", "5.7 answered after the tool made this list: the list is behind");
  assert.equal(M.resumeChoice(t, { ...list, fetchedAt: now - 2 * 86400000 }, now).model, "claude-opus-5-7", "not freshly read");
  const off = { ...list, defaults: [{ id: "opus", label: "Opus 5.7", resolves: "claude-opus-5-7", disabled: true }], models: [{ id: "claude-opus-5-7", label: "Opus 5.7", disabled: true }] };
  assert.deepEqual(M.resumeChoice(t, off, now), { model: "claude-opus-5-7", note: "" }, "the family's default is that same version");
});

test("Codex and Copilot: a version that is gone resumes on Auto; auto, default and opusplan are never pinned; a 1M pick keeps [1m] on the fallback", () => {
  const cli = { source: "tool", defaults: [{ id: "auto", label: "Auto" }], models: [{ id: "gpt-6.2", label: "GPT-6.2" }] };
  assert.deepEqual(M.resumeChoice({ model: "gpt-6", pinned: "gpt-6" }, cli), { model: "auto", note: "gpt-6 is no longer offered, so this chat resumed on Auto." });
  for (const model of ["auto", "default", "opusplan"]) { const t = { model }; M.applyModel(t, { type: "answer", model: "claude-opus-5-5" }); assert.ok(!t.pinned, model); assert.equal(M.resumeChoice(t, cli).model, model); }
  const claude = { source: "tool", defaults: [{ id: "opus", label: "Opus 5.6" }], models: [{ id: "claude-opus-5-5", label: "Opus 5.5", disabled: true, why: "x" }] };
  assert.equal(M.resumeChoice({ model: "opus[1m]", pinned: "claude-opus-5-5[1m]" }, claude).model, "opus[1m]", "disabled counts as gone");
});

test("what /model prints: an id, ANSI colours, a 1M label, and a name the list does not have (the label shows until the next answer gives its id)", () => {
  const { t, feed } = chat("opus");
  feed(setModel("claude-haiku-5-5")); assert.equal(M.shownModel(t), "claude-haiku-5-5");
  feed(setModel("\u001b[1mOpus 5.5\u001b[22m")); assert.equal(M.shownModel(t), "opus");
  feed(setModel("`Opus 5.5 (1M context)`")); assert.equal(M.shownModel(t), "opus[1m]");
  feed(setModel("`Brandnew 7`")); assert.equal(M.shownModel(t), "Brandnew 7");
  feed(answer("claude-brandnew-7")); assert.equal(M.shownModel(t), "claude-brandnew-7"); assert.equal(t.model, "claude-brandnew-7");
  feed(setModel("`Opus 4.6 (1M context)`")); assert.equal(M.shownModel(t), "Opus 4.6 (1M)"); feed(answer("claude-opus-4-6")); assert.deepEqual([t.model, t.pinned, M.shownModel(t)], Array(3).fill("claude-opus-4-6[1m]"), "the 1M window stays");
  feed(setModel("claude-brandnew-7"));
  const half = answer("claude-sonnet-5-5"); feed(half.slice(0, 40)); assert.equal(M.shownModel(t), "claude-brandnew-7"); feed(half.slice(40)); assert.equal(M.shownModel(t), "claude-sonnet-5-5", "a line cut in two");
});

// ---- a chat saved before the picked and running model were kept: its row has no modelAt, and the first read replays its session file
const ts = (at) => ({ timestamp: new Date(at).toISOString() });
const LAUNCH = Date.parse("2026-12-22T12:00:00Z"), HOUR = 3600000;

test("an old chat's history never pins an older version than it last ran, nor brings back a model it left; the first answer of this run decides", () => {
  const old = () => { const c = chat("opus"); c.t.launchedAt = LAUNCH; return c; };
  let c = old(); c.feed(answer("claude-opus-5-1", ts(LAUNCH - 9 * HOUR)) + answer("claude-opus-5-5", ts(LAUNCH - HOUR)));
  assert.equal(M.shownModel(c.t), "claude-opus-5-5"); assert.equal(M.resumeChoice(c.t, null).model, "claude-opus-5-5", "stopped before it answered: the version it last ran");
  c.feed(answer("claude-opus-5-6", ts(LAUNCH + 1000)));
  assert.equal(c.t.pinned, "claude-opus-5-6", "this run was started with the alias, so its answer is the version it runs"); c.feed(answer("claude-opus-5-7", ts(LAUNCH + 2000)));
  assert.equal(c.t.pinned, "claude-opus-5-6", "and that stays the pin");
  c = old(); c.feed(answer("claude-opus-5-1", ts(LAUNCH - 9 * HOUR)) + answer("claude-sonnet-5-5", ts(LAUNCH - HOUR)));
  assert.equal(M.resumeChoice(c.t, null).model, "opus", "last ran another family: no old version is pinned");
  c = old(); c.feed(setModel("`Sonnet 5.5`").replace(/"type"/g, '"timestamp":"' + new Date(LAUNCH - HOUR).toISOString() + '","type"') + answer("claude-opus-5-5", ts(LAUNCH + 1000)));
  assert.equal(c.t.model, "opus", "a /model from before this run was already replaced by the saved choice at its start"); assert.equal(c.t.pinned, "claude-opus-5-5");
});

test("a default row picked again moves a chat that is pinned to another version of that family; the same version, or a pick still waiting for its answer, does not", () => {
  const list = { source: "tool", defaults: [{ id: "opus", label: "Opus 5.6", resolves: "claude-opus-5-6" }], models: [] };
  assert.equal(M.pickMoves({ model: "opus", pinned: "claude-opus-5-5", running: "claude-opus-5-5" }, "opus", list), true);
  assert.equal(M.pickMoves({ model: "opus", pinned: "claude-opus-5-5", running: "claude-opus-5-6" }, "opus", list), true, "it would resume on 5.5");
  assert.equal(M.pickMoves({ model: "opus[1m]", pinned: "claude-opus-5-5[1m]", running: "claude-opus-5-5" }, "opus[1m]", list), true);
  assert.equal(M.pickMoves({ model: "opus", pinned: "claude-opus-5-6-20261101", running: "claude-opus-5-6-20261101" }, "opus", list), false, "a dated id is the same version");
  assert.equal(M.pickMoves({ model: "opus", pickNewer: true, running: "claude-opus-5-5" }, "opus", list), false, "just picked");
  assert.equal(M.pickMoves({ model: "opus" }, "opus", list), false);
  assert.equal(M.pickMoves({ model: "claude-opus-5-5", pinned: "claude-opus-5-5", running: "claude-opus-5-5" }, "claude-opus-5-5", list), false);
  assert.equal(M.pickMoves({ model: "opus", pinned: "claude-opus-5-1", running: "claude-opus-5-1" }, "opus", { source: "builtin", ...BUILTIN.claude }), true, "the built-in row says Opus 5.5");
  assert.equal(M.pickMoves({ model: "opus", pinned: "claude-opus-5-5", running: "claude-opus-5-5" }, "opus", { source: "builtin", ...BUILTIN.claude }), false);
  assert.equal(M.pickMoves({ model: "opus", pinned: "claude-opus-5-5" }, "opus", { defaults: [{ id: "opus", label: "Opus" }], models: [] }), true, "the list does not say what it means: Claude Code decides");
});

test("the model chip's change: Opus (now 5.6) on a chat that runs 5.5 is typed as /model and the next resume is on 5.6; a second pick is already there", async () => {
  const { createRestarts } = require("../v2/term-restarts");
  const list = { source: "tool", fetchedAt: Date.now(), defaults: [{ id: "opus", label: "Opus 5.6", resolves: "claude-opus-5-6" }], models: [{ id: "claude-opus-5-6", label: "Opus 5.6" }, { id: "claude-opus-5-5", label: "Opus 5.5" }] };
  LISTS.use({ peek: () => list, forResume: () => list });
  try {
    const typed = [], t = { id: "t1", account: "default", p: {}, buf: "", outTotal: 0, model: "opus", pinned: "claude-opus-5-5", running: "claude-opus-5-5" };
    const terms = { setChanging() {}, write() {}, setModel: (id, m) => M.pickModel(t, m), typeLine: async (id, s) => { typed.push(s); const out = "\r\nSet model to Opus 5.6\r\n"; t.buf += out; t.outTotal += out.length; } };
    const r = createRestarts({ terms, bad: (m) => new Error(m), sleep: () => new Promise((x) => setImmediate(x)), modelSettleMs: 0 });
    assert.equal((await r.model(t, {}, { model: "opus" }, "idle")).changed, true); assert.deepEqual(typed, ["/model opus"]);
    M.applyModel(t, { type: "answer", model: "claude-opus-5-6", at: Date.now() + 1000 });
    assert.equal(M.shownModel(t), "claude-opus-5-6"); assert.equal(M.resumeChoice(t, list).model, "claude-opus-5-6");
    assert.equal((await r.model(t, {}, { model: "opus" }, "idle")).changed, false); assert.equal(typed.length, 1);
  } finally { LISTS.use(null); }
});

// ---- the whole path: real terminals.js and terminal-bridge.js on a fake pty; no page ever opens the chat
function live({ lists = null, ...extra } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-cm-")), cwd = fs.mkdtempSync(path.join(os.tmpdir(), "byx-cm-cwd-")), spawned = [];
  const pty = { spawn(file, args) { const h = { args }; h.p = { pid: 7000 + spawned.length, onData() {}, onExit(cb) { h.exit = cb; }, resize() {}, write() {}, kill() { if (h.exit) h.exit({ exitCode: 0 }); } }; spawned.push(h); return h.p; } };
  const mk = () => createTerminals({ pty, claudeBin: "C:\\fake\\claude.exe", codexBin: "C:\\fake\\codex.exe", copilotBin: "C:\\fake\\copilot.exe", dataDir: path.join(dir, "terms"), hookScript: "hook.js", nodeBin: "node", pollMs: 1000000, killPtyGroup: async () => true,
    screen: () => ({ write() {}, resize() {}, dispose() {}, lines: () => [] }), env: { PATH: "x", USERPROFILE: dir, HOME: dir }, ...extra });
  LISTS.use(lists || LISTS.createModelLists({ home: dir }));
  const terms = mk(), bridge = createBridge({ terms, dataDir: dir, projScan: () => [], bcast: () => {}, push: { notify: async () => ({}) }, home: dir, accounts: ACC.ids(), defaultAccount: () => "default", log: () => {} });
  const file = path.join(dir, "session.jsonl"); fs.writeFileSync(file, "");
  const flag = (i, f) => { const a = spawned[i].args, n = a.indexOf(f); return n < 0 ? null : a[n + 1]; };
  return { dir, terms, mk, bridge, spawned, flag, model: (id) => bridge.summaries().find((s) => s.id === id).model, note: (id) => bridge.summaries().find((s) => s.id === id).resumeNote,
    create: (c) => { const t = terms.create({ cwd, account: "default", ...c }); if (ACC.kindOf(t.account) === "claude") t.transcript = file; return t; },
    say: (s) => fs.appendFileSync(file, s),
    end: () => { terms.stop(); LISTS.use(null); for (const d of [dir, cwd]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } };
}

test("with no page open: a /model typed in the terminal reaches the chat list and the launch flag of the next resume, and is still there after a server restart", async () => {
  const r = live();
  try {
    const t = r.create({ model: "opus" });
    assert.equal(r.flag(0, "--model"), "opus"); assert.equal(r.model(t.id), "opus");
    r.say(answer("claude-opus-5-5")); assert.equal(r.model(t.id), "claude-opus-5-5");
    r.say(setModel("`Sonnet 5.5`") + answer("claude-sonnet-5-5") + answer("claude-haiku-5-5", { isSidechain: true })); assert.equal(r.model(t.id), "claude-sonnet-5-5");
    r.terms.kill(t.id); t.p = null; r.terms.resume(t.id);
    assert.equal(r.flag(1, "--model"), "claude-sonnet-5-5"); assert.equal(r.note(t.id), undefined);
    const row = { model: t.model, running: t.running, pinned: t.pinned };
    assert.deepEqual(row, { model: "sonnet", running: "claude-sonnet-5-5", pinned: "claude-sonnet-5-5" });
    const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(r.dir, "terms", "terminals.json"), "utf8")).terminals[0]; } catch { return {}; } };
    for (let i = 0; i < 200 && saved().pinned !== "claude-sonnet-5-5"; i++) await new Promise((x) => setTimeout(x, 10));      // the state file is written behind the call
    const again = r.mk(), b = again.get(t.id); assert.deepEqual([b.model, b.running, b.pinned, M.shownModel(b)], ["sonnet", "claude-sonnet-5-5", "claude-sonnet-5-5", "claude-sonnet-5-5"]); again.stop();
  } finally { r.end(); }
});

test("a chat from before this version, on the real path: resumed, read back from its session file, and resumed again on the version it last ran", () => {
  const r = live();
  try {
    const t = r.create({ model: "opus" }); t.launchedAt = Date.now();
    r.say(answer("claude-opus-5-1", ts(Date.now() - 9 * HOUR)) + answer("claude-opus-5-5", ts(Date.now() - HOUR))); assert.equal(r.model(t.id), "claude-opus-5-5");
    r.terms.kill(t.id); t.p = null; r.terms.resume(t.id);
    assert.equal(r.flag(1, "--model"), "claude-opus-5-5");
  } finally { r.end(); }
});

test("an alias keeps the version it ran on after the alias moves; an automatic switch shows but the resume goes back to the pick", () => {
  const list = { account: "default", source: "tool", fetchedAt: Date.now(), defaults: [{ id: "opus", label: "Opus 5.6", resolves: "claude-opus-5-6" }], models: [{ id: "claude-opus-5-6", label: "Opus 5.6" }, { id: "claude-opus-5-5", label: "Opus 5.5" }] };
  const r = live({ lists: { peek: () => list, forResume: () => list } });
  try {
    const t = r.create({ model: "opus[1m]" });
    r.say(answer("claude-opus-5-5") + answer("claude-sonnet-5-5")); assert.equal(r.model(t.id), "claude-sonnet-5-5", "what answers now");
    r.terms.kill(t.id); t.p = null; r.terms.resume(t.id);
    assert.equal(r.flag(1, "--model"), "claude-opus-5-5[1m]");
    list.models.pop();      // 5.5 is withdrawn
    r.terms.kill(t.id); t.p = null; r.terms.resume(t.id);
    assert.equal(r.flag(2, "--model"), "opus[1m]"); assert.equal(r.note(t.id), "Opus 5.5 is no longer offered, so this chat resumed on Opus 5.6.");
    const prompt = () => { fs.appendFileSync(t.eventsFile, JSON.stringify({ t: Date.now(), session_id: t.sid, hook_event_name: "UserPromptSubmit", prompt: "x" }) + "\n"); r.terms._poll(); };
    r.terms.kill(t.id); t.p = null; r.terms.resume(t.id); assert.ok(r.note(t.id), "restarted before it answered: still said");
    prompt(); r.say(answer("claude-opus-5-6")); assert.equal(r.model(t.id), "claude-opus-5-6[1m]"); assert.ok(r.note(t.id), "through the first answer");
    const kept = t.resumeNote; prompt(); assert.equal(r.note(t.id), undefined, "gone with the next message");
    t.resumeNote = kept; r.terms.kill(t.id); t.p = null; r.terms.resume(t.id); assert.equal(r.note(t.id), undefined, "gone with the next start");
    t.resumeNote = kept; r.terms.setModel(t.id, "sonnet"); assert.equal(r.note(t.id), undefined, "a new pick clears the line");
  } finally { r.end(); }
});

test("a /model name the list does not have is not undone by a restart before the next answer: no --model is passed, and the answer says what it was", () => {
  const r = live();
  try {
    const t = r.create({ model: "opus" });
    r.say(answer("claude-opus-5-5") + setModel("`Brandnew 7`")); assert.equal(r.model(t.id), "Brandnew 7");
    r.terms.kill(t.id); t.p = null; r.terms.resume(t.id);
    assert.equal(r.flag(1, "--model"), null, "the old pick is not passed"); assert.equal(r.model(t.id), "Brandnew 7");
    r.say(answer("claude-brandnew-7")); assert.equal(r.model(t.id), "claude-brandnew-7");
    r.terms.kill(t.id); t.p = null; r.terms.resume(t.id); assert.equal(r.flag(2, "--model"), "claude-brandnew-7");
  } finally { r.end(); }
});

test("a stopped chat saved by an earlier Byx: its FIRST resume is on the version it last ran, read from the end of its session file; unreadable, another family or a record of its own: as before", () => {
  const r = live(), old = (t) => { r.terms.kill(t.id); Object.assign(t, { p: null, running: "", pinned: "", pickNewer: false, waitLabel: "", modelAt: 0, oldPin: false, launchedAt: 0 }); };
  const at = Date.now(), first = (pick, text, extra = {}) => {
    const t = r.create({ model: pick }), f = path.join(r.dir, t.id + ".jsonl"); if (text !== null) fs.writeFileSync(f, text); t.transcript = f; old(t); Object.assign(t, extra);
    const n = r.spawned.length; r.terms.resume(t.id); const got = r.flag(n, "--model"); r.terms.kill(t.id); t.p = null; return got;
  };
  try {
    const ran = answer("claude-opus-5-1", ts(at - 9 * HOUR)) + answer("claude-opus-5-5", ts(at - HOUR));
    assert.equal(first("opus", ran), "claude-opus-5-5");
    assert.equal(first("opus[1m]", ran), "claude-opus-5-5[1m]");
    assert.equal(first("opus", ran + answer("claude-haiku-5-5", { isSidechain: true, ...ts(at) }) + answer("<synthetic>", ts(at)) + line({ type: "user", ...ts(at), message: { content: "x".repeat(600 << 10) } })), "claude-opus-5-5", "a subagent, a synthetic line and a long last line are passed over");
    assert.equal(first("opus", answer("claude-opus-5-5", ts(at)) + line({ type: "user", message: { content: "x".repeat(9 << 20) } })), "opus", "the read is bounded");
    assert.equal(first("opus", ran + answer("claude-sonnet-5-5", ts(at))), "opus", "last ran another family: the saved choice stays");
    assert.equal(first("claude-opus-5-1", ran), "claude-opus-5-1", "an exact version stays"); assert.equal(first("", ran), null);
    assert.equal(first("opus", null), "opus", "no file"); assert.equal(first("opus", "not json\n"), "opus");
    assert.equal(first("opus", ran, { modelAt: at, pickNewer: true }), "opus", "picked since");
  } finally { r.end(); }
});

test("a stopped chat saved by an earlier Byx whose session file is not known yet: it is looked for in its account's own folder, and in the home folder's .claude for the default login", () => {
  const own = fs.mkdtempSync(path.join(os.tmpdir(), "byx-cm-acct-")), r = live({ accountDir: (name) => (name === "work" ? own : null), accountKnown: () => true });
  const first = (account, base) => {
    const t = r.create({ model: "opus", account }), f = path.join(base, "projects", t.cwd.replace(/[^A-Za-z0-9]/g, "-"), t.sid + ".jsonl");
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, answer("claude-opus-5-5", ts(Date.now() - HOUR)));
    r.terms.kill(t.id); Object.assign(t, { p: null, transcript: null, running: "", pinned: "", pickNewer: false, waitLabel: "", modelAt: 0, oldPin: false, launchedAt: 0 });
    const n = r.spawned.length; r.terms.resume(t.id); const got = r.flag(n, "--model"); r.terms.kill(t.id); t.p = null; return got;
  };
  try {
    assert.equal(first("default", path.join(r.dir, ".claude")), "claude-opus-5-5", "the default login: this Byx's home folder, not the process's");
    assert.equal(first("work", own), "claude-opus-5-5", "an account with a folder of its own");
  } finally { r.end(); fs.rmSync(own, { recursive: true, force: true }); }
});

test("states, the server's half: pick (alias, exact id, Auto, 1M, unmapped name, none) x running (none yet, same, different) -> what the chat shows, its pick, does picking it again move it, what a resume passes", () => {
  const list = { source: "tool", defaults: [{ id: "opus", label: "Opus 5.6", resolves: "claude-opus-5-6" }], models: [] };
  // the resume column is resumeChoice; an unmapped name passes nothing (tested above on the real path). Live or stopped, the record is the same.
  for (const [pick, answers, shown, picked, moves, resumes] of [
    ["opus", [], "opus", "opus", false, "opus"],
    ["opus", ["claude-opus-5-6"], "claude-opus-5-6", "claude-opus-5-6", false, "claude-opus-5-6"],
    ["opus", ["claude-opus-5-5"], "claude-opus-5-5", "claude-opus-5-5", true, "claude-opus-5-5"],
    ["opus", ["claude-opus-5-6", "claude-sonnet-5-5"], "claude-sonnet-5-5", "claude-opus-5-6", true, "claude-opus-5-6"],
    ["opus", ["claude-sonnet-5-5"], "claude-sonnet-5-5", "opus", true, "opus"],
    ["claude-opus-5-5", [], "claude-opus-5-5", "claude-opus-5-5", false, "claude-opus-5-5"],
    ["claude-opus-5-5", ["claude-opus-5-5"], "claude-opus-5-5", "claude-opus-5-5", false, "claude-opus-5-5"],
    ["claude-opus-5-5", ["claude-sonnet-5-5"], "claude-sonnet-5-5", "claude-opus-5-5", true, "claude-opus-5-5"],
    ["opus[1m]", ["claude-opus-5-6"], "claude-opus-5-6[1m]", "claude-opus-5-6[1m]", false, "claude-opus-5-6[1m]"],
    ["opus[1m]", ["claude-opus-5-6", "claude-sonnet-5-5"], "claude-sonnet-5-5", "claude-opus-5-6[1m]", true, "claude-opus-5-6[1m]"],
    ["auto", [], "auto", "auto", false, "auto"],
    ["auto", ["gpt-6.2"], "gpt-6.2", "auto", false, "auto"],
    ["", ["claude-sonnet-5-5"], "claude-sonnet-5-5", "", false, ""],
  ]) {
    const t = { model: pick }, say = pick + " / " + answers.join(","); for (const model of answers) M.applyModel(t, { type: "answer", model });
    assert.deepEqual([M.shownModel(t), M.pickedModel(t), M.pickMoves(t, pick, list), M.resumeChoice(t, null).model], [shown, picked, moves, resumes], say);
  }
  const t = { model: "opus", pinned: "claude-opus-5-5", running: "claude-opus-5-5" }; M.applyModel(t, { type: "pick", label: "Brandnew 7" });
  assert.deepEqual([M.shownModel(t), M.pickedModel(t), M.pickMoves(t, "opus", list)], ["Brandnew 7", "Brandnew 7", true]);
});

test("Codex: turn_context gives the running model, a changed one is a pick, and Auto picked later stays Auto; Copilot: a session.model_change is a pick", () => {
  const cx = require("../server/codex-events").createTranslator(), cop = require("../server/copilot-events").createTranslator();
  const names = (tr, o) => tr.push(JSON.stringify(o)).filter((e) => /^Model/.test(e.hook_event_name)).map((e) => [e.hook_event_name, e.model]);
  const ctx = (model) => ({ timestamp: "2026-12-22T10:00:00Z", type: "turn_context", payload: { model } });
  assert.deepEqual(names(cx, ctx("gpt-6")), [["ModelRunning", "gpt-6"]]);
  assert.deepEqual(names(cx, ctx("gpt-6.2")), [["ModelChange", "gpt-6.2"], ["ModelRunning", "gpt-6.2"]]);
  assert.deepEqual(names(cop, { type: "session.model_change", timestamp: "2026-12-22T10:00:00Z", data: { newModel: "gpt-6.2" } }), [["ModelChange", "gpt-6.2"]]);
  assert.deepEqual(names(cop, { type: "assistant.message", data: { model: "gpt-6.2", content: "x" } }), [["ModelRunning", "gpt-6.2"]]);
  assert.deepEqual(names(cop, { type: "assistant.message", data: { model: "gpt-6-mini", content: "x", parentToolCallId: "sub" } }), [], "a subagent's answer");
  const r = live();
  try {
    const t = r.create({ account: "codex", model: "gpt-6" }), at = () => (r.clock = (r.clock || Date.now()) + 1000);
    const ev = (k, model) => fs.appendFileSync(t.eventsFile, JSON.stringify({ t: at(), session_id: t.sid, hook_event_name: k, model }) + "\n");
    ev("ModelRunning", "gpt-6"); assert.equal(r.model(t.id), "gpt-6"); assert.equal(t.pinned, "gpt-6");
    ev("ModelChange", "gpt-6.2"); ev("ModelRunning", "gpt-6.2"); assert.equal(r.model(t.id), "gpt-6.2"); assert.equal(t.model, "gpt-6.2", "changed in the terminal");
    r.terms.setModel(t.id, "auto"); t.modelAt = 0;
    ev("ModelChange", "gpt-6"); ev("ModelRunning", "gpt-6");
    assert.equal(r.model(t.id), "gpt-6", "what Auto gave"); assert.equal(t.model, "auto", "the pick is still Auto"); assert.ok(!t.pinned);
  } finally { r.end(); }
});
