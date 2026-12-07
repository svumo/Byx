"use strict";
// R9 (spec 5.6 item 12, 6.3 composer): the composer's full form (+ Attach, @, /, the chips, the hint, Send), the hint that switches to "Alt+Enter queues"
// while a turn runs, Enter / Shift+Enter / Alt+Enter, the @ menu's groups per capability (a kind a build adds only with it, spec 4), the / menu's groups (the tool's
// commands, then Your skills, with Claude Code's own /btw), the keyboard in both menus (arrows move, Enter / Tab pick, Esc closes, the caret stays in the
// text box and points at the row with aria-activedescendant), and the Attach sheet (scope seg, one row per kind, an added kind gated, the "nothing is saved" line).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const text = (el) => gate.visibleText(el);

/** mini-dom plus what a composer needs: closest, replaceChildren, setSelectionRange, an Event class, a fetch for the skills list. */
function withDom(t, { skills = [{ id: "grilling", name: "grilling", description: "Interview me about a plan" }] } = {}) {
  const restore = dom.install();
  const P = Object.getPrototypeOf(document.createElement("div")), added = [];
  const def = (k, v) => { if (!(k in P)) { P[k] = v; added.push(k); } };
  def("closest", function (sel) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (n.matches(sel)) return n; return null; });
  def("replaceChildren", function (...k) { this.textContent = ""; this.append(...k); });
  def("setSelectionRange", function (a, b) { this.selectionStart = a; this.selectionEnd = b; });
  const prev = { Event: globalThis.Event, fetch: globalThis.fetch };
  globalThis.Event = class { constructor(type, o = {}) { Object.assign(this, dom.makeEvent(type, o)); } };
  globalThis.fetch = async (url) => ({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => (/claude-memory/.test(String(url)) ? { ok: true, hubs: [{ id: "demo-notes", title: "demo-app", notes: 3 }] } : /attachments/.test(String(url)) ? { ok: true, data: {} } : { ok: true, skills, prompts: [] }), text: async () => "{}" });
  t.after(() => { for (const k of added) delete P[k]; globalThis.Event = prev.Event; globalThis.fetch = prev.fetch; restore(); });
}
const press = (el, key, init = {}) => dom.key(el, key, { stopImmediatePropagation() { this._stop = true; }, ...init });
const STATE = { projects: [{ name: "demo-app", path: "/home/demo/projects/demo-app" }, { name: "notes", path: "/home/demo/projects/notes" }], servers: [{ alias: "build-box", host: "build-box" }], v2terms: [], widgets: [{ id: "pr", name: "PR review", detail: "9 parts" }] };
// a stand-in for a kind a build adds (lib/ticks.js addKind), behind a capability
const addWidgets = async () => (await imp("lib/ticks.js")).addKind({ type: "widget", gate: "workflows", label: "Widgets", one: "widget", list: (st) => st.widgets || [] });

async function composer(t, { state = STATE, running = false, onSend = () => {} } = {}) {
  withDom(t);
  const { setMentionSource } = await imp("ui/mention.js");
  setMentionSource({ ws: null, getState: () => state });
  const { createComposer } = await imp("ui/composer.js");
  const c = createComposer({ placeholder: "Message Claude", onSend, slashTool: () => "claude" });
  document.body.append(c.el);
  if (running) c.setRunning(true);
  const ta = c.el.querySelector(".ta"); ta.value = "";      // mini-dom has no value property of its own
  const btn = (re) => c.el.querySelectorAll("button").find((b) => re.test(b.getAttribute("aria-label") || "") || re.test(text(b)));
  return { c, ta, btn, menu: () => c.el.querySelector(".cmenu"), heads: () => c.el.querySelectorAll(".mh").map((x) => x.childNodes[0].textContent), rows: () => c.el.querySelectorAll(".mi") };
}

test("mentionGroups: Projects, Skills, SSH hosts, Agents, Prompts in public; an added kind after Skills only where featureOn allows it", async () => {
  const { mentionGroups, filterMentions, buildMentionItems } = await imp("lib/mentionData.js");
  const base = ["project", "skill", "server", "agent", "prompt"];
  for (const [name, ctx] of Object.entries(gate.CTX)) assert.deepEqual(mentionGroups(ctx), base, name + ": nothing added");
  await addWidgets();
  for (const [name, ctx] of Object.entries(gate.CTX)) {
    const want = name === "privateServer" || name === "privateDesktopLinkedOn" ? ["project", "skill", "widget", "server", "agent", "prompt"] : base;
    assert.deepEqual(mentionGroups(ctx), want, name);
  }
  const items = buildMentionItems({ projects: STATE.projects, extra: [{ kind: "widget", list: STATE.widgets }] });
  assert.equal(items.find((i) => i.kind === "widget").detail, "9 parts");
  assert.deepEqual(filterMentions(items, {}).sections.map((s) => s.kind), ["project"], "no groups given: the gated group never shows");
  assert.deepEqual(filterMentions(items, { groups: mentionGroups(gate.CTX.privateServer) }).sections.map((s) => s.title), ["Projects", "Widgets"]);
  const many = buildMentionItems({ projects: Array.from({ length: 8 }, (_, i) => ({ name: "p" + i, path: "/p" + i })) });
  assert.equal(filterMentions(many, {}).sections[0].more, 3, "a group shows 5 and says how many more");
});

test("menuMove: arrows wrap, PageUp / PageDown jump 5 and stop at the ends, other keys are left to the text box", async () => {
  const { menuMove } = await imp("lib/mentionData.js");
  assert.equal(menuMove(0, 3, "ArrowDown"), 1); assert.equal(menuMove(2, 3, "ArrowDown"), 0); assert.equal(menuMove(0, 3, "ArrowUp"), 2);
  assert.equal(menuMove(1, 20, "PageDown"), 6); assert.equal(menuMove(18, 20, "PageDown"), 19); assert.equal(menuMove(3, 20, "PageUp"), 0);
  for (const k of ["Home", "End", "Enter", "a"]) assert.equal(menuMove(1, 3, k), -1, k);
  assert.equal(menuMove(0, 0, "ArrowDown"), -1, "an empty menu takes no key");
});

test("slash groups: the tool's commands, then Your skills; /btw is Claude Code's own, needs its question and goes in while a turn runs", async () => {
  const { slashRows, filterSlash, slashGroups, checkSlash, isBtw, BTW_ROW } = await imp("lib/slashData.js");
  const rows = filterSlash(slashRows("claude", [{ id: "ui-check", name: "ui-check", description: "Check a UI change" }]), "");
  const g = slashGroups("claude", rows);
  assert.deepEqual(g.map((x) => x.title), ["Claude Code", "Your skills"]);
  assert.ok(g[0].rows.some((r) => r.name === "/btw"), "/btw is offered (owner decision 2026-11-29: public, native)");
  assert.deepEqual(g[1].rows.map((r) => r.name), ["/ui-check"]);
  assert.equal(slashGroups("codex", filterSlash(slashRows("codex", []), ""))[0].title, "Codex");
  assert.ok(!slashRows("codex", []).some((r) => r.name === "/btw"), "only Claude Code has /btw");
  assert.equal(checkSlash("claude", "/btw").ok, false); assert.match(checkSlash("claude", "/btw").why, /needs an argument: \/btw <question>/);
  assert.equal(checkSlash("claude", "/btw which files changed?").ok, true);
  assert.ok(isBtw("/btw which files changed?")); assert.ok(!isBtw("/btw")); assert.ok(!isBtw("tell me /btw x"));
  assert.equal(BTW_ROW.tr, "passArg");
});

test("composer: full form [.comp] with + Attach, @, /, the chips row, the hint and Send; the hint says Alt+Enter queues while a turn runs", async (t) => {
  const { c, btn } = await composer(t);
  assert.ok(c.el.classList.contains("comp") && c.el.classList.contains("composer"));
  assert.ok(btn(/^Attach$/), "+ Attach"); assert.equal(btn(/^Attach$/).textContent, "+ Attach");
  assert.ok(btn(/^Mention/), "@"); assert.ok(btn(/^Commands$/), "/");
  const { createComposer } = await imp("ui/composer.js");
  const plain = createComposer({ placeholder: "Describe a task", hero: true, onSend() {} });
  assert.equal(plain.el.querySelector(".c-at"), null, "a composer without slashTool or atButton has no @ or / button; typing @ still opens the menu");
  assert.ok(c.el.querySelector(".chips") === c.chipsEl);
  const hint = c.el.querySelector(".chint"), send = c.el.querySelector(".send");
  assert.equal(hint.textContent, "", "no \"Enter sends\": everyone expects it"); assert.equal(send.getAttribute("aria-label"), "Send");
  c.setRunning(true); assert.equal(hint.textContent, "Alt+Enter queues"); assert.equal(send.getAttribute("aria-label"), "Queue as a follow-up");
  c.setRunning(false); assert.equal(hint.textContent, ""); assert.equal(send.getAttribute("aria-label"), "Send");
  const { hintText } = await imp("ui/composer.js"); assert.equal(hintText(true), "Alt+Enter queues");
});

test("composer keys unchanged: Enter sends, Shift+Enter is a new line, Alt+Enter while running queues a follow-up", async (t) => {
  const sent = [];
  const { c, ta } = await composer(t, { onSend: (x) => sent.push(x) });
  ta.value = "hello"; ta.selectionStart = ta.selectionEnd = 5;
  assert.equal(press(ta, "Enter", { shiftKey: true }), true, "Shift+Enter is not prevented"); assert.equal(sent.length, 0);
  press(ta, "Enter"); assert.equal(sent.length, 1); assert.deepEqual([sent[0].text, sent[0].followUp], ["hello", false]);
  c.setRunning(true); press(ta, "Enter", { altKey: true }); assert.equal(sent.length, 2); assert.equal(sent[1].followUp, true, "queued while running");
});

test("@ menu: the @ button opens it above the composer; arrows move aria-activedescendant, Enter inserts, Esc closes and keeps the text", async (t) => {
  const { ta, btn, menu, heads, rows } = await composer(t);
  btn(/^Mention/).click();
  await new Promise((r) => setTimeout(r, 10));            // the skills list comes in
  assert.equal(ta.value, "@"); assert.ok(menu(), "the menu opens"); assert.equal(menu().getAttribute("role"), "listbox");
  assert.deepEqual(heads(), ["Projects", "Skills", "SSH hosts"], "public: no added group even when a kind is added and the state has some");
  assert.equal(ta.getAttribute("aria-expanded"), "true"); assert.equal(ta.getAttribute("aria-controls"), menu().id);
  assert.equal(ta.getAttribute("aria-activedescendant"), rows()[0].id); assert.equal(rows()[0].getAttribute("aria-selected"), "true");
  press(ta, "ArrowDown"); assert.equal(ta.getAttribute("aria-activedescendant"), rows()[1].id);
  press(ta, "ArrowUp"); press(ta, "ArrowUp"); assert.equal(ta.getAttribute("aria-activedescendant"), rows()[3].id, "ArrowUp wraps to the last row");
  assert.match(text(rows()[3]), /@build-box/);
  press(ta, "ArrowDown"); press(ta, "ArrowDown"); press(ta, "Enter");
  assert.equal(ta.value, "@notes "); assert.equal(menu(), null, "picking closes it"); assert.equal(ta.getAttribute("aria-expanded"), "false");
  ta.value = "see @"; ta.selectionStart = ta.selectionEnd = 5; ta.dispatchEvent(new Event("input"));
  assert.ok(menu()); press(ta, "Escape"); assert.equal(menu(), null); assert.equal(ta.value, "see @", "Esc leaves the text as typed");
  ta.value = "x"; ta.selectionStart = ta.selectionEnd = 1; btn(/^Mention/).click(); assert.equal(ta.value, "x @", "after a word the button adds a space first");
  press(ta, "Tab"); assert.equal(ta.value, "x @demo-app ", "Tab picks too");
});

test("@ menu groups per capability in the DOM: an added kind shows only with the engine's capability", async (t) => {
  await addWidgets();
  const { ta, btn, heads } = await composer(t, { state: { ...STATE, features: ["workflows"], mode: "server" } });
  btn(/^Mention/).click();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(heads(), ["Projects", "Skills", "Widgets", "SSH hosts"]);
  assert.ok(text(ta.closest(".composer")).includes("@PR review"));
});

test("/ menu: the / button puts / first and opens Claude Code's commands, then Your skills; arrows and Tab pick, Enter on a typed command sends", async (t) => {
  const sent = [];
  const { c, ta, btn, menu, heads, rows } = await composer(t, { onSend: (x) => sent.push(x) });
  ta.value = "what changed so far?"; btn(/^Commands$/).click();
  assert.ok(ta.value.startsWith("/ what changed")); assert.ok(menu()); assert.equal(menu().getAttribute("aria-label"), "Commands");
  assert.equal(heads()[0], "Claude Code");
  const first = rows()[0].querySelector("b").textContent; press(ta, "ArrowDown"); const second = rows()[1].querySelector("b").textContent;
  assert.equal(ta.getAttribute("aria-activedescendant"), rows()[1].id);
  press(ta, "Tab"); assert.equal(ta.value, second + " what changed so far?", "the text already there becomes the argument"); assert.notEqual(first, second);
  c.clear(); ta.value = "/btw"; ta.selectionStart = ta.selectionEnd = 4; ta.dispatchEvent(new Event("input"));
  assert.equal(rows()[0].querySelector("b").textContent, "/btw"); assert.match(text(rows()[0]), /without interrupting/);
  ta.value = "/compact"; ta.selectionStart = ta.selectionEnd = 8; ta.dispatchEvent(new Event("input")); press(ta, "Enter");
  assert.equal(menu(), null); assert.equal(sent.length, 1, "the whole command typed: Enter sends it");
});

test("private gate: a public composer with its @ and / menus open shows no trace of Workflows, Tasks, Move or usage meters", async (t) => {
  await addWidgets();
  for (const [name, ctx] of [["publicServer", gate.CTX.publicServer], ["publicDesktopLinkedOn", gate.CTX.publicDesktopLinkedOn]]) {
    const { c, btn } = await composer(t, { state: { ...STATE, ...ctx } });
    btn(/^Mention/).click();
    const r = { text: text(c.el), labels: gate.labels(c.el), nav: gate.navEntries(c.el) }; r.traces = gate.tracesIn([r.text, ...r.labels, ...r.nav]);
    await gate.assertNoTrace(r, "composer @ menu, " + name, ctx);
    assert.ok(!/Widgets|PR review/.test(r.text), name + ": no added kind without its capability");
  }
});

test("Attach sheet: scope seg This chat / Its project / Everywhere, rows Skills, Memory, Projects (an added kind only with its capability), the nothing-is-saved line", async (t) => {
  withDom(t);
  await addWidgets();
  const { openAttachPicker, attachTypes, typeSummary } = await imp("ui/attachPicker.js");
  assert.deepEqual(attachTypes(gate.CTX.publicServer), ["skill", "memory", "project"]);
  assert.deepEqual(attachTypes(gate.CTX.privateServer), ["skill", "widget", "memory", "project"]);
  assert.deepEqual(attachTypes(gate.CTX.privateDesktopLinkedOff), ["skill", "memory", "project"]);
  assert.equal(typeSummary([{ name: "a" }, { name: "b" }, { name: "c" }], (x) => x.name === "b", 2), "b ✓ · a · +1");
  const session = { id: "t1", name: "Tidy the header", cwd: "/home/demo/projects/demo-app", term: true };
  const open = (st) => { const p = openAttachPicker({ ws: null, getState: () => st, session }); const box = document.body.querySelector(".sheet"); return { p, box }; };
  const pub = open({ ...STATE, attach: {} });
  assert.match(text(pub.box.querySelector("h2")), /^Attach to this chat$/);
  assert.deepEqual(pub.box.querySelectorAll(".seg button").map(text), ["This chat", "Its project", "Everywhere"]);
  assert.deepEqual(pub.box.querySelectorAll(".att-type b").map(text), ["Skills", "Memory", "Projects"]);
  assert.match(text(pub.box), /Nothing is saved until you press Attach\. A running chat picks it up at its next pause\./);
  const r = { text: text(pub.box), labels: gate.labels(pub.box), nav: gate.navEntries(pub.box) }; r.traces = gate.tracesIn([r.text, ...r.labels, ...r.nav]);
  await gate.assertNoTrace(r, "Attach sheet, public", gate.CTX.publicServer);
  const proj = pub.box.querySelectorAll(".att-type").find((b) => /Projects/.test(text(b)));
  assert.equal(proj.getAttribute("aria-expanded"), "false"); proj.click();
  const opened = pub.box.querySelectorAll(".att-type").find((b) => /Projects/.test(text(b)));
  assert.equal(opened.getAttribute("aria-expanded"), "true"); assert.deepEqual(pub.box.querySelectorAll(".att-items .pk-main b").map(text), ["demo-app", "notes"]);
  pub.box.querySelectorAll(".att-items .pk-row")[1].click();
  assert.match(text(pub.box.querySelector(".pk-sum")), /1 will attach on this chat only ?\./); assert.equal(text(pub.box.querySelector(".btn--primary, .btn.pri")), "Attach 1");
  pub.p.close();
  const priv = open({ ...STATE, attach: {}, features: ["workflows"], mode: "server" });
  assert.deepEqual(priv.box.querySelectorAll(".att-type b").map(text), ["Skills", "Widgets", "Memory", "Projects"]);
  priv.p.close();
});

test("stylesheet: the composer, its menus and the mini form come from tokens; 44 px rows and buttons on a phone", () => {
  const css = fs.readFileSync(path.join(ROOT, "web", "src", "composer.css"), "utf8").replace(/\r\n/g, "\n");
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(/i.test(css), "no colour literals in composer.css");
  assert.match(css, /\.composer, \.comp \{ position: relative;[^}]*border-radius: 14px; background: var\(--bg1\)/);
  const menus = fs.readFileSync(path.join(ROOT, "web", "src", "components.css"), "utf8").replace(/\r\n/g, "\n");      // R22 moved the @ and / menus [.cmenu] into components.css
  assert.match(menus, /\.cmenu \{ position: absolute;[^}]*bottom: calc\(100% \+ 6px\)/);
  assert.match(menus, /\.cmenu\.down \{ bottom: auto; top: calc\(100% \+ 6px\)/);
  assert.match(menus.slice(menus.indexOf(".cmenu {")), /@media \(max-width: 899px\) \{\n  \.cmenu [^}]*\}\n  \.cmenu \.mi \{ min-height: 44px; \}/);
  const phone = css.slice(css.indexOf("@media (max-width: 899px)"));
  assert.match(phone, /\.composer \.send \{ width: 44px; height: 44px; \}/); assert.match(phone, /\.cbar > \.c-att \{ width: 44px; height: 44px;/);
  assert.match(phone, /\.composer \.c-at, \.composer \.c-sl, \.composer \.chint, \.composer \.c-attl \{ display: none; \}/, "the mini form drops @, / and the hint");
  assert.match(css, /\.mwin \.composer \.send \{ margin-left: auto; \}/, "a split window hides the hint, so Send keeps its place at the end while running");
});
