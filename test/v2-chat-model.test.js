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
  assert.equal(M.shownModel(t), "claude-opus-5-5"); assert.equal(t.pinned, "claude-opus-5-5[1m]");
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
  const half = answer("claude-sonnet-5-5"); feed(half.slice(0, 40)); assert.equal(M.shownModel(t), "claude-brandnew-7"); feed(half.slice(40)); assert.equal(M.shownModel(t), "claude-sonnet-5-5", "a line cut in two");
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
    r.terms.setModel(t.id, "sonnet"); assert.equal(r.note(t.id), undefined, "a new pick clears the line");
  } finally { r.end(); }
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
