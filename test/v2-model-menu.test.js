// The model picker's pure parts (web/src/lib/modelList.js) and what New chat, the quick window, the chat's chip and Details take from them.
// The drawn menu, its place and its keyboard: test/v2-model-menu-browser.test.js.
"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const path = require("path"), { pathToFileURL } = require("url");
const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

const CLAUDE = { type: "v2_models", account: "work", source: "tool", fetchedAt: 1000,
  defaults: [{ id: "sonnet", label: "Sonnet 5.5", resolves: "claude-sonnet-5-5" }, { id: "fable", label: "Fable 5.2", disabled: true, why: "No longer offered by Claude Code" }, { id: "opus", label: "Opus 5.6", resolves: "claude-opus-5-6" }, { id: "haiku", label: "Haiku 5.5" }],
  models: [{ id: "claude-opus-4-1", label: "Opus 4.1", section: "deprecated" }, { id: "claude-opus-5-5", label: "Opus 5.5", section: "older" }, { id: "claude-sonnet-5-5", label: "Sonnet 5.5", section: "current" }, { id: "claude-opus-5-6", label: "Opus 5.6", section: "current" }, { id: "claude-extra-1", label: "Extra 1", section: "current" }] };
const names = (rows) => rows.map((r) => (r.group ? r.group + " (" + r.count + ")" : r.label + (r.selected ? " *" : "")));

test("order: defaults, other current models, then Older versions with the deprecated ones last and marked; a default's own version is not listed twice", async () => {
  const L = await lib("modelList.js");
  assert.deepEqual(names(L.modelRows(CLAUDE, { current: "sonnet" })), ["Sonnet 5.5 *", "Fable 5.2", "Opus 5.6", "Haiku 5.5", "Extra 1", "Older versions (2)"]);
  const open = L.modelRows(CLAUDE, { open: new Set([L.OLDER]) }).slice(-2); assert.deepEqual(open.map((r) => [r.label, r.note]), [["Opus 5.5", ""], ["Opus 4.1", "Deprecated"]]);
  const off = L.modelRows(CLAUDE)[1]; assert.deepEqual([off.disabled, off.why], [true, "No longer offered by Claude Code"]);
  assert.deepEqual(names(L.modelRows(CLAUDE, { current: "claude-opus-5-6" }))[2], "Opus 5.6 *", "the running version ticks the default that means it");
  assert.deepEqual(names(L.modelRows(CLAUDE, { current: "claude-opus-5-5" })).slice(-2), ["Opus 5.5 *", "Older versions (2)"]);
});

test("a 1M or a dated id of the running model ticks its row, folded or not", async () => {
  const L = await lib("modelList.js"), ticked = (current) => L.modelRows(CLAUDE, { current }).filter((r) => r.selected).map((r) => r.id);
  for (const [current, id] of [["claude-opus-5-6[1m]", "opus"], ["claude-opus-5-6-20261101", "opus"], ["claude-opus-5-6-20261101[1m]", "opus"], ["opus[1m]", "opus"], ["claude-opus-5-5-20261001", "claude-opus-5-5"], ["claude-opus-5-5[1m]", "claude-opus-5-5"], ["claude-opus-4-1-20250805", "claude-opus-4-1"]]) assert.deepEqual(ticked(current), [id], current);
  assert.deepEqual(ticked("claude-gone-1"), []); assert.deepEqual(ticked(""), []);
  const builtin = { ...require("../v2/model-lists").BUILTIN.claude, source: "builtin" };
  assert.deepEqual(L.modelRows(builtin, { current: "claude-opus-5-5[1m]" }).filter((r) => r.selected).map((r) => r.id), ["opus"], "with only the built-in list too"); assert.equal(L.labelIn(builtin, "claude-opus-5-5[1m]"), "Opus 5.5 (1M)");
});

test("Refresh ends in every case: the answer, a refusal, no connection, a connection lost, no answer; a read only link says so before", async () => {
  const L = await lib("modelList.js"), R = await lib("remoteChoices.js"), O = "https://byx.example.ts.net", sent = [], ended = [];
  const link = { origin: O, send: (m) => { sent.push(m); return true; } }, ask = (l = link, ms) => L.refreshList(l, "work", (why) => ended.push(why), ms), last = () => sent[sent.length - 1].rid;
  try {
    ask(); assert.equal(sent[0].type, "v2_models_refresh"); assert.deepEqual(ended, []);
    L.putList(O, { ...CLAUDE, rid: last() }); assert.deepEqual(ended, [""]);
    ask(); L.putList(O, { type: "v2_denied", ok: false, error: "no", rid: last() }); assert.deepEqual(ended.splice(0), ["", "Refresh was refused"]);
    ask(); L.putList(O, { type: "v2_models", account: "work", error: "unknown account", rid: last() }); assert.deepEqual(ended.splice(0), ["Refresh was refused"]);
    ask({ origin: O, send: () => false }); assert.deepEqual(ended.splice(0), ["Not connected"]);
    ask(); L.forgetAsked("https://other.example"); assert.deepEqual(ended, []); L.forgetAsked(O); assert.deepEqual(ended.splice(0), ["Not connected"], "a new connection: the old one's answer never comes");
    ask(link, 5); await new Promise((r) => setTimeout(r, 40)); assert.deepEqual(ended.splice(0), ["No answer"]);
    const stop = ask(link, 5); stop(); await new Promise((r) => setTimeout(r, 40)); assert.deepEqual(ended, [], "the menu closed");
    const sess = (access) => ({ origin: O, level: () => 12, access: () => access, send: () => true });
    assert.equal(R.linkOf(sess("read")).readOnly, true); assert.equal(R.linkOf(sess("full")).readOnly, false);
  } finally { L.forgetLists(); }
});

test("search looks at the label, the id and the maker, and finds what is folded away", async () => {
  const L = await lib("modelList.js");
  assert.deepEqual(names(L.modelRows(CLAUDE, { query: "OPUS 5" })), ["Opus 5.6", "Opus 5.5"]);
  const cop = { defaults: [{ id: "auto", label: "Auto" }], models: Array.from({ length: 32 }, (_, i) => ({ id: "m-" + i, label: "Model " + i, group: i % 2 ? "GPT" : "Claude", section: "current" })) };
  assert.deepEqual(names(L.modelRows(cop, { current: "auto" })), ["Auto *", "Claude (16)", "GPT (16)"]);
  assert.equal(L.modelRows(cop, { query: "gpt" }).length, 16); assert.deepEqual(L.modelRows(cop, { query: "zzz" }), []);
  assert.ok(cop.models.length + 1 > L.SEARCH_ABOVE && CLAUDE.models.length + CLAUDE.defaults.length <= L.SEARCH_ABOVE);
});

test("the saved choice is per account, starts from the old per-tool one, and falls back to the first usable row when it is gone or disabled", async () => {
  const L = await lib("modelList.js"), N = await lib("newChatModels.js");
  const kept = new Map(), store = { get: (k, d) => (kept.has(k) ? kept.get(k) : d), set: (k, v) => kept.set(k, v) }, old = N.modelStorageKey("claude");
  assert.equal(L.loadChoice(store, "work", old), ""); store.set(old, "opus"); assert.equal(L.loadChoice(store, "work", old), "opus");
  L.saveChoice(store, "work", "haiku"); assert.equal(L.loadChoice(store, "work", old), "haiku"); assert.equal(L.loadChoice(store, "spare", old), "opus"); assert.equal(kept.get(old), "opus");
  assert.equal(N.termModel("claude", "claude-opus-5-5", CLAUDE), "claude-opus-5-5"); assert.equal(N.termModel("claude", "claude-gone-1", CLAUDE), "sonnet"); assert.equal(N.termModel("claude", "fable", CLAUDE), "sonnet");
  assert.equal(N.newChatMessage({ account: "work", kind: "claude", model: "claude-opus-5-5", list: CLAUDE }).model, "claude-opus-5-5");
  assert.equal(N.termModel("claude", "haiku"), "haiku", "before a list arrives");
});

test("one name for a model everywhere: the chip and Details, a dated id, a 1M id; a Linked Server's list names its own chats", async () => {
  const L = await lib("modelList.js"), T = await lib("termControls.js"), D = await lib("detailsView.js");
  assert.equal(L.labelIn(CLAUDE, "claude-opus-5-5-20260101"), "Opus 5.5"); assert.equal(L.labelIn(CLAUDE, "claude-opus-5-5[1m]"), "Opus 5.5 (1M)"); assert.equal(L.labelIn(CLAUDE, "nope"), "");
  const O = "https://byx.example.ts.net", s = { id: "t1", account: "work", model: "claude-opus-5-5", status: "idle" }, kind = (origin) => D.overviewChips(s, origin).find((c) => /Claude/.test(c.text)).text;
  try {
    let told = 0; const off = L.onLists(() => told++);
    assert.equal(L.putList("", { type: "v2_models", account: "work", error: "unknown account" }), false); assert.equal(told, 0);
    L.putList("", CLAUDE); L.putList(O, { ...CLAUDE, models: [{ id: "claude-opus-5-5", label: "Opus there", section: "older" }] }); off(); assert.equal(told, 2);
    assert.equal(T.modelChipLabel(s.model, "claude", L.listFor("", "work")), "Opus 5.5"); assert.match(kind(""), /Opus 5\.5/); assert.match(kind(O), /Opus there/);
  } finally { L.forgetLists(); }
});

test("a Server is asked once per connection, one below level 12 never; a level 12 Server's own list decides the model a chat there starts on", async () => {
  const L = await lib("modelList.js"), R = await lib("remoteChoices.js"), O = "https://byx.example.ts.net", sent = [];
  const sess = (level) => ({ origin: O, level: () => level, send: (m) => { sent.push(m); return true; }, listed: () => true, dropped: () => false, open: () => true, accounts: () => [{ name: "work" }], modes: () => ["default"], terms: () => [] });
  try {
    assert.equal(R.linkOf(sess(11)), null); assert.equal(R.linkOf(null), null); L.askList(R.linkOf(sess(11)), "work"); assert.deepEqual(sent, []);
    const link = R.linkOf(sess(12)); L.askList(link, "work"); L.askList(link, "work"); assert.deepEqual(sent, [{ type: "v2_models", account: "work" }]);
    L.forgetAsked(O); L.askList(link, "work"); assert.equal(sent.length, 2, "a new connection asks again");
    const kept = new Map(), storage = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, v) };
    R.remoteSaveModel(O, "work", "claude-opus-5-5", storage);
    const pick = () => R.remoteChoices({ machine: { name: "S", baseUrl: O, status: "connected" }, sess: sess(12), storage }).model;
    assert.equal(pick(), "claude-opus-5-5", "the saved choice before the Server's own list arrives"); L.putList(O, { ...CLAUDE, models: [] }); assert.equal(pick(), "sonnet", "then its list decides"); L.putList(O, CLAUDE); assert.equal(pick(), "claude-opus-5-5");
  } finally { L.forgetLists(); }
});
