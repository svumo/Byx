// R19 (spec 6.10, 6.11, 6.12; concepts #earlier, #changelog, #synced): the read-only Earlier chat page, What's new and the synced chat page.
// The pure rules (lib/changelog.js gate filter and day rows, lib/earlierChats.js sub line, lib/syncedChats.js "2h ago") and the views built in the mini DOM
// (test/helpers/mini-dom.js): the redesign's page header, the footer bolt that opens What's new, and no private trace without the capability (spec 4).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const lib = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const NOW = Date.now();
const text = (el) => el.textContent.replace(/\s+/g, " ");

// neutral data only
const LIVE = [
  { date: "2026-11-28", kind: "new", text: "Title bar with window buttons on either side", pr: 110 },
  { date: "2026-11-28", kind: "fix", text: "Longer start-up wait", pr: 103 },
  { date: "2026-11-23", kind: "new", text: "Release 1.3.0: the desktop app", pr: 99 },
  { date: "2026-11-18", kind: "new", text: "Workflows: Issue to PR with screenshots", pr: 90 },
  { date: "2026-11-18", kind: "new", text: "Tasks list with a Needs you inbox", pr: 89 },
  { date: "2026-11-17", kind: "new", text: "A tagged private one", pr: 88, feature: "usage" },
];
const EARLIER = { id: "e1", name: "Inbox routing rules", cwd: "/w/notes", model: "test-model", at: NOW - 3 * 86400e3, messages: [{ role: "user", content: "how should it decide" }, { role: "assistant", content: [{ type: "text", text: "Use keywords per project." }] }], truncated: false };
const SID = "dev12345~claude~" + "0".repeat(8) + "-0000-0000-0000-" + "0".repeat(12);
const SYNC_ROW = { deviceId: "dev12345", deviceName: "Desk PC", cli: "claude", sid: SID.split("~")[2], title: "Top bar and window buttons", model: "test-model", lastActiveAt: NOW - 2 * 3600e3, syncedAt: NOW - 4 * 60e3 };
let answers = {};
function browserBits() {
  const store = {};
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.fetch = async (url) => {
    const p = String(url).replace(/^https?:\/\/[^/]+/, "").split("?")[0];
    const a = answers[p];
    return a ? { ok: true, status: 200, json: async () => a } : { ok: false, status: 503, json: async () => ({}) };
  };
  const doc = globalThis.document; if (!doc || doc.__r19) return;
  doc.__r19 = true;
  const make = doc.createElement.bind(doc);
  doc.createElement = (tag) => { const el = make(tag); if (el.style && !el.style.setProperty) el.style.setProperty = function (k, v) { this[k] = v; }; return el; };
  if (!doc.createElementNS) doc.createElementNS = (_ns, tag) => doc.createElement(tag);
  const proto = Object.getPrototypeOf(make("div"));
  if (proto && !proto.replaceChildren) proto.replaceChildren = function (...kids) { while (this.childNodes.length) this.childNodes[0].remove(); this.append(...kids); };
}
const keepDoc = dom.install(); browserBits();
test.after(() => keepDoc());

// stand-ins for the words a build adds for its own capabilities (lib/changelog.js FEATURE_WORDS)
async function withWords() {
  const { FEATURE_WORDS } = await lib("lib/changelog.js");
  if (!FEATURE_WORDS.length) FEATURE_WORDS.push(["workflows", [/\bworkflows?\b/i]], ["tasks", [/\bTasks\b/]], ["move", [/\banother account\b/i]], ["usage", [/\busage\b/i]]);
}

test("What's new: the public build marks entries only by their own feature tag", async () => {
  const { FEATURE_WORDS, privateFeatureOf } = await lib("lib/changelog.js");
  assert.deepEqual(FEATURE_WORDS, []);
  assert.deepEqual(LIVE.map(privateFeatureOf), ["", "", "", "", "", "usage"]);
});

test("What's new: an entry about a gated feature is dropped without its capability, by the words a build adds or its own tag", async () => {
  const { privateFeatureOf, visibleChangelog } = await lib("lib/changelog.js");
  const { featureOn } = await lib("lib/features.js");
  await withWords();
  assert.deepEqual(LIVE.map(privateFeatureOf), ["", "", "", "workflows", "tasks", "usage"]);
  assert.equal(privateFeatureOf({ text: "Move this chat to another account" }), "move");
  assert.equal(privateFeatureOf({ text: "5h usage on the card" }), "usage");
  assert.equal(privateFeatureOf({ text: "tasks in the queue run faster" }), "", "a lower-case word is not the Tasks feature");
  assert.deepEqual(visibleChangelog(LIVE).map((e) => e.pr), [110, 103, 99], "no on(): every private entry goes");
  for (const [name, ctx] of Object.entries(gate.CTX)) {
    const got = visibleChangelog(LIVE, (f) => featureOn(f, ctx)).map((e) => e.pr);
    const want = LIVE.filter((e) => { const f = privateFeatureOf(e); return !f || featureOn(f, ctx); }).map((e) => e.pr);
    assert.deepEqual(got, want, name);
    if (name.startsWith("public")) assert.deepEqual(got, [110, 103, 99], name + " drops all three");
  }
  assert.deepEqual(visibleChangelog(LIVE, (f) => featureOn(f, gate.CTX.privateServer)).map((e) => e.pr), [110, 103, 99, 90, 89, 88], "a private Server's own console shows them");
  assert.deepEqual(visibleChangelog(null), []);
});

test("What's new rows: one per day, keeping the grouping by date, '1.3.0 · 23 Nov' when a day names a release", async () => {
  const { releaseRows, dayLabel, versionOf, CHANGELOG } = await lib("lib/changelog.js");
  const now = new Date(2026, 10, 29).getTime();
  assert.equal(dayLabel("2026-11-28", now), "28 Nov");
  assert.equal(dayLabel("2025-01-05", now), "5 Jan 2025");
  assert.equal(dayLabel("nope", now), "nope");
  assert.equal(versionOf({ text: "Version 1.0.0, the first release" }), "1.0.0");
  assert.equal(versionOf({ text: "Byx Desktop 1.3.1 ships" }), "1.3.1");
  assert.equal(versionOf({ text: "Sidebar grips" }), "");
  const rows = releaseRows(LIVE.slice(0, 3), now);
  assert.deepEqual(rows.map((r) => [r.label, r.items.length]), [["28 Nov", 2], ["1.3.0 · 23 Nov", 1]]);
  assert.equal(releaseRows(CHANGELOG, now)[0].label, "2.12.0 · 28 Dec", "the built-in entry names its version");
});

test("What's new page: one card list of day rows; the live list's workflow and Tasks entries show only with the capability", async () => {
  await withWords();
  answers = { "/api/v2/changelog": { ok: true, generatedAt: NOW, entries: LIVE } };
  const { createChangelog } = await lib("ui/pages.js");
  const build = async (ctx) => {
    const v = createChangelog();
    v.update({ route: { dest: "changelog" }, features: ctx.features, mode: ctx.mode, linked: ctx.linked });
    await tick();
    v.update({ route: { dest: "changelog" }, features: ctx.features, mode: ctx.mode, linked: ctx.linked });
    return v.el;
  };
  const pub = await gate.render(build, gate.CTX.publicServer);
  await gate.assertNoTrace(pub, "What's new, public");
  assert.ok(pub.el.querySelector("header.hd h2"), "the redesign's page header");
  assert.equal(pub.el.querySelector("header.hd h2").textContent, "What's new");
  const back = pub.el.querySelector("header.hd a.hd-back");
  assert.ok(back, "a back button, as the other sub-pages have");
  assert.equal(back.getAttribute("href"), "#/settings/updates"); assert.equal(back.getAttribute("aria-label"), "Back to Updates");
  assert.equal(pub.el.querySelectorAll(".card.list").length, 1, "one card list");
  const rows = pub.el.querySelectorAll(".card.list .li");
  assert.equal(rows.length, 2, "two days left once the private entries are gone");
  assert.equal(rows[0].querySelector("b").textContent, "28 Nov" + (new Date().getFullYear() === 2026 ? "" : " 2026"));
  assert.match(text(rows[0]), /Title bar with window buttons on either side #110 · Fixed: Longer start-up wait #103/);
  const desk = await gate.render(build, gate.CTX.privateDesktopLinkedOff);
  await gate.assertNoTrace(desk, "What's new, Desktop linked but switched off", gate.CTX.privateDesktopLinkedOff);
  const priv = await gate.render(build, gate.CTX.privateServer);
  assert.deepEqual(priv.traces.sort(), ["tasks", "workflows"], "the private Server's console lists them");
  answers = {};
});

test("the footer bolt opens What's new (#/changelog), labelled for a screen reader", async () => {
  const { drawFoot } = await lib("ui/sidebarFoot.js");
  const { h } = await lib("lib/dom.js");
  const { parseRoute } = await lib("lib/group.js");
  const foot = h("div");
  drawFoot(foot, { account: "acct-a" });
  const bolt = foot.querySelectorAll("a").find((a) => a.getAttribute("href") === "#/changelog");
  assert.ok(bolt, "a link to #/changelog");
  assert.equal(bolt.getAttribute("aria-label"), "What's new");
  assert.equal(parseRoute(bolt.getAttribute("href")).dest, "changelog", "the route draws the What's new page");
});

test("Earlier chat page: page header with 'Earlier chat · read only · <month>', Continue in Claude Code at the end, the closing note after the transcript", async () => {
  const { earlierSub, earlierMonth } = await lib("lib/earlierChats.js");
  const now = new Date(2026, 10, 29).getTime();
  assert.equal(earlierMonth(new Date(2026, 9, 3).getTime(), now), "October");
  assert.equal(earlierMonth(new Date(2025, 9, 3).getTime(), now), "October 2025");
  assert.equal(earlierSub({ at: new Date(2026, 9, 3).getTime() }, now), "Earlier chat · read only · October");
  assert.equal(earlierSub(null, now), "Earlier chat · read only");
  answers = { "/api/v2/earlier-chats/e1": { ok: true, chat: EARLIER } };
  const { createEarlierChatView } = await lib("ui/earlierChat.js");
  const sent = [], on = {};
  const st = { route: { dest: "earlier", id: "e1" }, earlierChats: [EARLIER], projects: [{ name: "notes", path: "/w/notes" }], v2terms: [] };
  const r = await gate.render(async () => {
    const v = createEarlierChatView({ ws: { send: (m) => { sent.push(m); return true; } }, bus: { on: (k, f) => { on[k] = f; } }, getState: () => st, nav: (x) => sent.push(x), noteFor: () => {} });
    v.update(st); await tick(); return v.el;
  }, gate.CTX.publicServer);
  await gate.assertNoTrace(r, "Earlier chat page");
  const head = r.el.querySelector("header.hd");
  assert.ok(head, "the redesign's page header");
  assert.equal(head.querySelector("h2").textContent, "Inbox routing rules");
  assert.match(head.querySelector(".sub").textContent, /^Earlier chat · read only · [A-Z][a-z]+/);
  assert.equal(head.querySelector(".ptag .tag-l").textContent, "notes", "the project tag");
  const go = head.querySelectorAll(".acts button").find((b) => /Continue in Claude Code/.test(b.textContent));
  assert.ok(go && /btn--primary|pri/.test(go.className), "the primary action sits in the header");
  const log = r.el.querySelector(".log");
  assert.ok(log.childNodes[log.childNodes.length - 1].classList.contains("earlier-close"), "the closing note ends the transcript");
  assert.ok(!r.el.querySelector(".earlier-banner"), "the old banner is gone");
  go.click();
  assert.equal(sent.length, 1); assert.equal(sent[0].type, "v2_term_continue"); assert.equal(sent[0].earlierId, "e1");
  on.v2_term_created({ rid: sent[0].rid, terminal: { id: "t9" } });            // the answer ends the request (and its 20 s "slow" timer)
  assert.equal(sent[1], "#/sessions/t9", "opens the new terminal");
  answers = {};
});

test("Synced chat page: device / kind / model / '2h ago' tags and the Read-only pill, the banner card with the account tag, Continue and a two-step Delete", async () => {
  const { agoText } = await lib("lib/syncedChats.js");
  assert.equal(agoText(NOW - 2 * 3600e3, NOW), "2h ago");
  assert.equal(agoText(NOW - 4 * 60e3, NOW), "4m ago");
  assert.equal(agoText(NOW - 10e3, NOW), "just now");
  assert.equal(agoText(0, NOW), "");
  const msgs = Array.from({ length: 3 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: i % 2 ? [{ type: "text", text: "answer " + i }] : "ask " + i }));
  answers = { "/api/v2/synced/record": { ok: true, chat: { ...SYNC_ROW, paired: true, messages: msgs, truncated: true } } };
  const { createSyncedChatView } = await lib("ui/syncedChat.js");
  const st = { route: { dest: "synced", id: SID }, synced: { devices: [], records: [SYNC_ROW] } };
  const r = await gate.render(async () => { const v = createSyncedChatView({ getState: () => st, nav: () => {} }); v.update(st); await tick(); return v.el; }, gate.CTX.publicServer);
  await gate.assertNoTrace(r, "Synced chat page");
  const head = r.el.querySelector("header.hd");
  assert.equal(head.querySelector("h2").textContent, "Top bar and window buttons");
  assert.deepEqual(head.querySelectorAll(".chipsrow .tag").map((t) => t.textContent), ["Desk PC", "Claude Code", "test-model", "2h ago"]);
  assert.equal(head.querySelector(".acts .pill").textContent, "Read-only");
  const card = r.el.querySelector(".sbanner");
  assert.match(text(card), /Synced from Desk PC, last update 4m ago, read-only\. It cannot be resumed here\./);
  assert.ok(card.querySelectorAll("button.tag").some((b) => /^Account: default/.test(b.textContent)), "the account picker tag");
  assert.ok(card.querySelectorAll("button").some((b) => /Continue here in a new chat/.test(b.textContent)));
  const del = card.querySelectorAll("button").find((b) => b.textContent === "Delete");
  assert.ok(del, "Delete"); del.click();
  assert.ok(r.el.querySelector(".sbanner").querySelectorAll("button").some((b) => b.textContent === "Confirm delete"), "Delete asks once more");
  assert.equal(r.el.querySelector(".log .note").textContent, "Only the last 3 messages are shown.");
  answers = {};
});
