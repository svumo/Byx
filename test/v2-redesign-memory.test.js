// R16 (spec 6.8, concept #memory): the rewritten Memory page. Pure helpers (lib/memoryData.js: hub order, saved line, line diff, the conflict words,
// history times, columns per width), memory.css's column layout per width, and the page in the mini DOM (test/helpers/mini-dom.js): three columns,
// the editor's head, History with View and Restore, the save conflict, the keyboard from list to editor, no Import button, a tab a build adds, gated.
// Neutral fixture data only.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const lib = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const HOME = "Home folder (sessions started in your home folder)";
const HUBS = [{ id: "-home-u", title: HOME, notes: 1, updatedAt: 5000 }, { id: "-home-u-docs-site", title: "docs-site", notes: 1, updatedAt: 1000 }, { id: "-home-u-web-shop", title: "web-shop", notes: 2, updatedAt: 3000 }];
const NOTES = [{ file: "MEMORY.md", name: "Index", description: "", type: "", updatedAt: 1, index: true }, { file: "invoice-numbers.md", name: "Invoice numbers", description: "Invoice numbers never reuse.", type: "project", updatedAt: 2, index: false }, { file: "tone.md", name: "Tone", description: "Plain words.", type: "feedback", updatedAt: 3, index: false }];
const TEXT = "Invoice numbers never reuse.\nA refund gets its own credit note number.\n";
const OLD = "Invoice numbers never reuse.\nGaps are fine after a refund.\n";
const HIST = [{ commit: "a1b2c3d", at: Date.now() - 20e3, who: "work", subject: "memory: edit web-shop/invoice-numbers.md" }, { commit: "b2c3d4e", at: Date.now() - 3 * 864e5, who: "you", subject: "memory: add web-shop/invoice-numbers.md" }];

test("helpers: hubs ordered with All projects last, note titles, the saved line, history times, columns per width", async () => {
  const M = await lib("lib/memoryData.js");
  assert.deepEqual(M.orderHubs(HUBS).map(M.hubLabel), ["web-shop", "docs-site", "All projects"], "projects newest first, the home folder last as All projects");
  assert.equal(M.noteTitle({ file: "x-y.md", name: "" }), "x-y"); assert.equal(M.noteTitle(NOTES[1]), "Invoice numbers");
  const ago = () => "3h";
  assert.equal(M.savedLine(HIST, ago), "Saved 3h ago by work · 1 earlier version");
  assert.equal(M.savedLine([HIST[0], HIST[1], HIST[1]], () => "now"), "Saved just now by work · 2 earlier versions");
  assert.equal(M.savedLine([], ago), ""); assert.equal(M.savedLine([{ at: 1 }], ago), "Saved 3h ago");
  const now = new Date(2026, 10, 29, 21, 0).getTime();
  assert.equal(M.whenText(new Date(2026, 10, 29, 20, 12).getTime(), now), "Today 20:12");
  assert.equal(M.whenText(new Date(2026, 10, 28, 9, 5).getTime(), now), "Yesterday 09:05");
  assert.equal(M.whenText(new Date(2026, 10, 26, 9, 5).getTime(), now), "26 Nov");
  assert.equal(M.whenText(new Date(2025, 0, 2).getTime(), now), "2 Jan 2025");
  assert.deepEqual([390, 768, 1099, 1100, 1280, 1600].map(M.memColumns), [1, 1, 1, 3, 3, 3]);
});

test("helpers: the line diff and the conflict words (it never says it overwrote anything)", async () => {
  const M = await lib("lib/memoryData.js");
  assert.deepEqual(M.lineDiff(OLD, TEXT), [{ k: "same", t: "Invoice numbers never reuse." }, { k: "del", t: "Gaps are fine after a refund." }, { k: "add", t: "A refund gets its own credit note number." }]);
  assert.equal(M.diffChanged(M.lineDiff("a\n", "a")), false, "a trailing newline is not a change");
  assert.equal(M.lineDiff("x\n".repeat(2000), "y\n".repeat(2000)).length, 800, "capped at 400 lines a side");
  const c = M.conflictText({ gone: false, latest: { at: 1, who: "work" } }, () => "5m");
  assert.equal(c.title, "Not saved: this note changed since you opened it.");
  assert.equal(c.text, "It was saved 5m ago by work. Your text is still here; nothing was overwritten."); assert.equal(c.again, "Save as a new version");
  assert.match(M.conflictText({ gone: true }).title, /deleted since you opened it/);
  assert.equal(M.conflictText({}).text, "Your text is still here; nothing was overwritten.");
  assert.equal(M.isConflict({ ok: false, error: "x", current: null }), true); assert.equal(M.isConflict({ ok: false, error: "too long" }), false); assert.equal(M.isConflict(null), false);
});

test("memory.css: three columns (220 px, notes, editor) from 1100 px; one column below; 44 px targets at 899 px and below; tokens only", () => {
  const css = fs.readFileSync(path.join(ROOT, "web", "src", "memory.css"), "utf8");
  assert.match(css, /\.mm-cols \{[^}]*grid-template-columns: 220px minmax\(0, 1fr\) minmax\(0, 1\.2fr\)/);
  const stack = css.slice(css.indexOf("@media (max-width: 1099px)"));
  assert.ok(css.includes("@media (max-width: 1099px)"), "stacks below 1100 px (lib/memoryData.js STACK_BELOW)");
  assert.match(stack, /\.mm-cols \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(stack, /\.mm-hubs \{[^}]*overflow-x: auto/, "the projects become one row that scrolls sideways");
  const narrow = css.slice(css.indexOf("@media (max-width: 899px)"));
  assert.match(narrow, /\.mm-hub, \.mm-note,[^{]*\{ min-height: 44px; \}/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(/i, "colours only from tokens.css");
});

// ---- the page in the mini DOM
dom.install();
function browserBits(over = {}) {
  const posts = [], gets = [];
  const prev = { fetch: globalThis.fetch, localStorage: globalThis.localStorage };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.fetch = async (url, o) => {
    const u = String(url).replace(/^https?:\/\/[^/]+/, ""), [p, qs] = u.split("?"), params = new URLSearchParams(qs || "");
    let j = { ok: true }, status = 200;
    if (o && o.method === "POST") { const body = JSON.parse(o.body || "{}"); posts.push({ url: p, body }); if (over.post) [status, j] = over.post(body); }
    else {
      gets.push(u);
      if (p === "/api/v2/claude-memory") j = { ok: true, available: true, head: "abc", hubs: HUBS };
      else if (p === "/api/v2/claude-memory/notes") j = { ok: true, hub: { id: params.get("hub") }, notes: NOTES };
      else if (p === "/api/v2/claude-memory/note") j = params.get("commit") ? { ok: true, text: OLD, hash: "OLDH" } : { ok: true, text: over.text || TEXT, hash: over.hash || "H1", updatedAt: 1 };
      else if (p === "/api/v2/claude-memory/history") j = { ok: true, history: HIST };
      else if (p === "/api/v2/claude-memory/search") j = { ok: true, hits: [{ hub: "-home-u-web-shop", title: "web-shop", file: "tone.md", name: "Tone", description: "Plain words." }] };
    }
    return { ok: status < 400, status, json: async () => j, headers: { get: () => "" } };
  };
  return { posts, gets, restore() { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } } };
}
const settle = () => new Promise((r) => setTimeout(r, 30));
const click = (n) => n.dispatchEvent(dom.makeEvent("click"));
const key = (n, k, o = {}) => { const e = dom.makeEvent("keydown"); e.key = k; Object.assign(e, o); n.dispatchEvent(e); return e; };
const st = (g) => ({ route: { dest: "memory" }, gate: g || gate.CTX.publicServer });
const btn = (root, label) => [...root.querySelectorAll("button")].find((b) => b.textContent === label);
async function page(over, g, opts) {
  const bits = browserBits(over);
  const { createClaudeMemory } = await lib("ui/claudeMemory.js");
  const m = createClaudeMemory(opts); m.update(st(g)); await settle();
  return { m, el: m.el, bits };
}
async function openInvoice(p) { click([...p.el.querySelectorAll(".mm-note")].find((r) => r.dataset.file === "invoice-numbers.md")); await settle(); }

test("the page: header with search and no Import button, the projects column with counts, the notes, then the editor's head and saved line", async () => {
  const p = await page();
  try {
    const el = p.el;
    assert.equal(el.querySelector(".hd h2").textContent, "Memory"); assert.match(el.querySelector(".hd .sub").textContent, /never overwrites a note that changed underneath you/);
    assert.ok(el.querySelector(".hd .acts .mm-q"), "search in the header");
    assert.equal([...el.querySelectorAll("button, a")].some((b) => /Import/.test(b.textContent)), false, "no Import until Import exists (board L1)");
    assert.ok(el.querySelector(".mm-cols"), "the three columns");
    assert.deepEqual([...el.querySelectorAll(".mm-hub")].map((b) => [b.querySelector("b").textContent, b.querySelector("span").textContent]), [["web-shop", "2"], ["docs-site", "1"], ["All projects", "1"]]);
    assert.ok(el.querySelector(".mm-hub.on").textContent.startsWith("web-shop"), "the newest project opens first");
    assert.deepEqual([...el.querySelectorAll(".mm-note b")].map((b) => b.textContent), ["Index", "Invoice numbers", "Tone"]);
    assert.match(el.querySelector(".mm-ed").textContent, /Pick a note/);
    await openInvoice(p);
    const head = el.querySelector(".mm-edcard .det-h");
    assert.equal(head.querySelector("b").textContent, "Invoice numbers"); assert.equal(head.querySelector(".ptag .tag-l").textContent, "web-shop");
    assert.ok(btn(head, "History") && btn(head, "Save"), "History and Save in the head");
    assert.equal(btn(head, "Save").disabled, true, "nothing to save before an edit");
    assert.equal(el.querySelector(".mm-text").value, TEXT);
    assert.match(el.querySelector(".mm-meta").textContent, /^Saved just now by work · 1 earlier version · \d+ BRestore$/);
    assert.ok(el.querySelector(".mm-note.on"), "the open note is marked in the list");
    await gate.assertNoTrace(await gate.render(() => el, gate.CTX.publicServer), "Memory, public");
  } finally { p.bits.restore(); }
});

test("keyboard: arrows move in the list, Enter opens the note with the caret in the editor, Esc goes back to its row", async () => {
  const p = await page();
  try {
    const rows = () => [...p.el.querySelectorAll(".mm-note")];
    rows()[0].focus(); key(rows()[0], "ArrowDown");
    assert.ok(document.activeElement === rows()[1], "focus: " + ((document.activeElement && document.activeElement.className) || "none"));
    key(rows()[1], "End"); assert.ok(document.activeElement === rows()[2], "focus: " + ((document.activeElement && document.activeElement.className) || "none"));
    key(rows()[2], "ArrowUp"); assert.ok(document.activeElement === rows()[1], "focus: " + ((document.activeElement && document.activeElement.className) || "none"));
    key(rows()[1], "Enter"); await settle();
    assert.ok(document.activeElement === p.el.querySelector(".mm-text"), "the caret is in the editor");
    key(p.el.querySelector(".mm-text"), "Escape");
    assert.equal(document.activeElement.dataset.file, "invoice-numbers.md", "back on the note's row");
    const hubs = [...p.el.querySelectorAll(".mm-hub")]; hubs[0].focus(); key(hubs[0], "ArrowDown"); assert.ok(document.activeElement === hubs[1], "arrows in the projects column too");
  } finally { p.bits.restore(); }
});

test("save conflict: the server refuses (409), the banner says so, your text stays, Compare shows the change, Save as a new version sends their hash", async () => {
  const p = await page({ post: (b) => (b.base === "H1" ? [409, { ok: false, error: "this note changed since you opened it", current: "H2" }] : [200, { ok: true, hash: "H3", committed: true }]), hash: "H1" });
  try {
    await openInvoice(p);
    const area = p.el.querySelector(".mm-text"); area.value = TEXT + "Mine.\n"; area.dispatchEvent(dom.makeEvent("input"));
    click(btn(p.el, "Save")); await settle(); await settle();
    const b = p.el.querySelector(".mm-conflict .banner");
    assert.ok(b, "the conflict banner shows");
    assert.match(b.textContent, /Not saved: this note changed since you opened it\./);
    assert.match(b.textContent, /It was saved just now by work\. Your text is still here; nothing was overwritten\./);
    assert.equal(p.el.querySelector(".mm-text").value, TEXT + "Mine.\n", "your text is still in the editor");
    assert.deepEqual(p.bits.posts.map((x) => [x.body.op, x.body.base]), [["save", "H1"]]);
    click(btn(b, "Compare"));
    const diff = p.el.querySelector(".mm-diff"); assert.ok(diff, "Compare shows the change");
    assert.deepEqual([...diff.querySelectorAll(".add")].map((n) => n.textContent.replace(/^\+added: /, "")), ["Mine."]);
    // the version on the server is now H1 again in this fake (the note fetch), so Save as a new version sends that hash on purpose
    click(btn(p.el.querySelector(".mm-conflict"), "Save as a new version")); await settle();
    assert.deepEqual(p.bits.posts.map((x) => x.body.base), ["H1", "H1"]);
  } finally { p.bits.restore(); }
});

test("save conflict when the note was deleted underneath: it says so and Save it again creates it (no base)", async () => {
  let n = 0;
  const p = await page({ post: () => (n++ === 0 ? [409, { ok: false, error: "this note was deleted since you opened it", current: null }] : [200, { ok: true, hash: "H9" }]) });
  try {
    await openInvoice(p);
    const area = p.el.querySelector(".mm-text"); area.value = "Changed.\n"; area.dispatchEvent(dom.makeEvent("input"));
    click(btn(p.el, "Save")); await settle(); await settle();
    assert.match(p.el.querySelector(".mm-conflict").textContent, /deleted since you opened it/);
    assert.equal(btn(p.el.querySelector(".mm-conflict"), "Compare"), undefined, "nothing to compare against");
    click(btn(p.el.querySelector(".mm-conflict"), "Save it again")); await settle();
    assert.equal(p.bits.posts[1].body.base, null); assert.equal(p.el.querySelector(".mm-conflict"), null, "the banner goes once it saved");
  } finally { p.bits.restore(); }
});

test("History: the versions with Now on the newest, View shows the change, Restore posts restore with the base, Back to the note", async () => {
  const p = await page({ post: () => [200, { ok: true, hash: "H5" }] });
  try {
    await openInvoice(p);
    click(btn(p.el.querySelector(".mm-edcard .det-h"), "History")); await settle();
    const card = p.el.querySelector(".mm-edcard");
    assert.equal(card.querySelector(".det-h b").textContent, "History · Invoice numbers");
    const rows = [...card.querySelectorAll(".mm-hrow")];
    assert.equal(rows.length, 2); assert.match(rows[0].querySelector("b").textContent, /^Today \d\d:\d\d$/);
    assert.equal(rows[0].querySelector(".tag").textContent, "Now");
    click(btn(rows[1], "View")); await settle();
    const d = p.el.querySelector(".mm-diff"); assert.ok(d);
    assert.deepEqual([...d.querySelectorAll(".del")].map((n) => n.textContent.slice(-29)), ["Gaps are fine after a refund."]);
    assert.match(p.el.querySelector(".mm-edcard").textContent, /Restore saves the old text as a new version; nothing is lost\./);
    click(btn(p.el.querySelectorAll(".mm-hrow")[1], "Restore")); await settle();
    assert.deepEqual(p.bits.posts.map((x) => [x.body.op, x.body.commit, x.body.base]), [["restore", "b2c3d4e", "H1"]]);
    assert.ok(btn(p.el.querySelector(".mm-edcard .det-h"), "Save"), "back on the note after Restore");
    click(btn(p.el.querySelector(".mm-edcard .det-h"), "History")); await settle();
    click(btn(p.el, "Back to the note")); await settle();
    assert.ok(document.activeElement === p.el.querySelector(".mm-text"), "focus: " + ((document.activeElement && document.activeElement.className) || "none"));
  } finally { p.bits.restore(); }
});

test("search in the header lists hits across projects; a hit opens its note; unsaved edits are not dropped by one tap", async () => {
  const p = await page();
  try {
    await openInvoice(p);
    const area = p.el.querySelector(".mm-text"); area.value = "Edited.\n"; area.dispatchEvent(dom.makeEvent("input"));
    click([...p.el.querySelectorAll(".mm-note")].find((r) => r.dataset.file === "tone.md")); await settle();
    assert.match(p.el.querySelector("[role=alert]").textContent, /unsaved edits/); assert.equal(p.el.querySelector(".mm-text").value, "Edited.\n");
    click(btn(p.el, "Discard edits")); await settle();
    const q = p.el.querySelector(".mm-q"); q.value = "plain"; q.dispatchEvent(dom.makeEvent("input")); await settle();
    assert.equal(p.el.querySelector(".mm-colh b").textContent, "Search results");
    // the number of hits is shown only here, so a narrow column must not hide it: the rule that hides a count names the project header alone
    const sh = p.el.querySelector(".mm-colh"); assert.ok(sh.querySelector(".tag"), "the hit count"); assert.equal(sh.classList.contains("mm-colh--hub"), false, "not the project header");
    const css = require("fs").readFileSync(require("path").join(__dirname, "..", "web", "src", "memory.css"), "utf8");
    assert.match(css, /@container \(max-width: 400px\) \{ \.mm-colh--hub \.tag \{ display: none; \} \}/); assert.doesNotMatch(css, /\.mm-colh \.tag \{ display: none/, "no rule hides every header's count");
    click(p.el.querySelector(".mm-note")); await settle(); await settle();
    assert.equal(p.el.querySelector(".mm-edcard .det-h b").textContent, "Tone");
  } finally { p.bits.restore(); }
});

test("public Byx has one Memory view: no tab in any case", async () => {
  for (const [name, ctx] of Object.entries(gate.CTX)) {
    const p = await page({}, ctx);
    try {
      assert.deepEqual([...p.el.querySelectorAll("[role=tab]")].map((t) => t.textContent), [], name + ": no tab");
      await gate.assertNoTrace(await gate.render(() => p.el, ctx), "Memory, " + name);
    } finally { p.bits.restore(); }
  }
});

test("a tab a build adds: only when featureOn(its gate) says so, with its own label and body, or the plain empty words", async () => {
  const { featureOn } = await lib("lib/features.js");
  for (const [name, ctx] of Object.entries(gate.CTX)) {
    const p = await page({}, ctx, { extra: { gate: "workflows", label: "Widgets" } });
    try {
      const tabs = [...p.el.querySelectorAll("[role=tab]")].map((t) => t.textContent);
      if (featureOn("workflows", ctx)) {
        assert.deepEqual(tabs, ["Notes", "Widgets"], name);
        click([...p.el.querySelectorAll("[role=tab]")][1]);
        assert.match(p.el.querySelector(".mm-extra").textContent, /Nothing here yet\./, name + ": the tab shows its body"); assert.equal(p.el.querySelector(".mm-cols"), null);
      } else {
        assert.deepEqual(tabs, [], name + ": no tab");
        await gate.assertNoTrace(await gate.render(() => p.el, ctx), "Memory, " + name);
        assert.doesNotMatch(p.el.textContent, /Widgets/, name);
      }
    } finally { p.bits.restore(); }
  }
});

test("memory: the note has an Edit | Preview toggle; Preview draws the markdown with its front matter apart, links to other notes open them, the choice is remembered", () => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "..", "web", "src", "ui", "claudeMemory.js"), "utf8");
  assert.match(src, /"byx\.v2\.mem\.view"/);
  assert.match(src, /\["edit", "Edit"\], \["preview", "Preview"\]/);
  assert.match(src, /renderMarkdown\(h, md,/);
  assert.match(src, /canPreview = !note\.isNew && !conflict/);
  assert.match(src, /pickNote\(hit\.file, false\)/);
  const css = require("fs").readFileSync(require("path").join(__dirname, "..", "web", "src", "memory.css"), "utf8");
  assert.match(css, /\.mm-vbtn \{ min-height: 44px; \}/);
});

test("memory: a project's colour is set from here too (right click a project, or the Colour button by its name), through the same menu as the sidebar", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "web", "src", "ui", "claudeMemory.js"), "utf8");
  assert.match(src, /import \{ projectColourMenu \} from "\.\/projColourMenu\.js"/);
  assert.match(src, /onContextmenu: \(e\) => \{ if \(colourPath\(x\)\)/);
  assert.match(src, /class: "mm-colour"/);
  const menuSrc = fs.readFileSync(path.join(__dirname, "..", "web", "src", "ui", "projColourMenu.js"), "utf8");
  assert.match(menuSrc, /colourMenu\(anchor, \{ title: name \+ ": colour"/); assert.match(menuSrc, /setProjectColor\(lay, path, hex \|\| null\)/);
  const app = fs.readFileSync(path.join(__dirname, "..", "web", "src", "app.js"), "utf8");
  assert.match(app, /createClaudeMemory\(\{ layout: \(\) => store\.get\(\)\.sidebar, setLayout:/);
});

test("memory: every project hub can take a colour: a hub matched to a Byx project (by its folder's slug, the folder's last part or the name) shares the project's; any other keeps its own", async () => {
  const m = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "projColor.js")).href);
  m.setProjectColors({ projectColors: ["/home/u/projects/Byx=#158276", "memory-hub:inbox=#c2468f"] }, [{ name: "Byx", path: "/home/u/projects/Byx" }, { name: "my-app", path: "/home/u/projects/my-app" }]);
  assert.equal(m.projectForHub("-home-u-projects-Byx", "Byx").path, "/home/u/projects/Byx", "the same folder");
  assert.equal(m.projectForHub("C--Users-me-Documents-github-my-app", "my-app").path, "/home/u/projects/my-app", "another machine's copy of the folder");
  assert.equal(m.projectForHub("x", "BYX").path, "/home/u/projects/Byx", "by name, any case");
  assert.equal(m.projectForHub("inbox", "inbox"), null);
  assert.equal(m.projColor("memory-hub:inbox"), "#c2468f", "a hub that is not a project keeps its own colour");
  const src = fs.readFileSync(path.join(__dirname, "..", "web", "src", "ui", "claudeMemory.js"), "utf8");
  assert.match(src, /"memory-hub:" \+ x\.id/);
});

test("memory: a hub's project is inferred from another machine's folder names (renamed copies, prefixes, a project inside a longer path)", async () => {
  const m = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "projColor.js")).href);
  m.setProjectColors({}, ["Byx", "inbox-node", "shopsite", "sunnyside"].map((n) => ({ name: n, path: "/home/u/projects/" + n })));
  const of = (id) => (m.projectForHub(id, id) || {}).name || "";
  assert.equal(of("C--Users-me-Documents-github-inbox"), "inbox-node");
  assert.equal(of("C--Users-me-Documents-github-sunny-side"), "sunnyside");
  assert.equal(of("C--Users-me-Local-Sites-shopsite-local-app-public"), "shopsite");
  assert.equal(of("C--Users-me-Documents-github"), "", "a general folder is no project");
  assert.equal(of("C--Users-me-Desktop"), "");
});

test("memory preview: a link to another note in the folder opens that note; other links to files are plain text, and an address with a path, a scheme or .. is never a link", async () => {
  const text = "# Index\n\nSee [the tone note](tone.md) and [a site](https://example.test/a).\n\n[up](../secret.md) [dir](sub/tone.md) [js](javascript:alert(1)) [data](data:text/html,x.md) [abs](/etc/x.md)\n";
  const p = await page({ text }), raf = globalThis.requestAnimationFrame; globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
  try {
    await openInvoice(p);
    globalThis.localStorage = { getItem: (k) => (k === "byx.v2.mem.view" ? "preview" : null), setItem() {}, removeItem() {} };      // the page remembers the choice here
    click(btn(p.el, "Preview")); await settle();
    const links = () => [...p.el.querySelectorAll(".mm-md a")];
    assert.deepEqual(links().map((a) => a.getAttribute("href")), ["tone.md", "https://example.test/a"], "only the note link and the https link are links");
    assert.equal(links()[0].getAttribute("target"), null, "a note link stays in the page");
    assert.match(p.el.querySelector(".mm-md").textContent, /up.*dir.*js.*data.*abs/, "the others show as plain words");
    click(links()[0]); await settle();
    assert.equal(p.el.querySelector(".mm-edcard .det-h b").textContent, "Tone", "the linked note is open");
  } finally { p.bits.restore(); if (raf) globalThis.requestAnimationFrame = raf; else delete globalThis.requestAnimationFrame; }
});
