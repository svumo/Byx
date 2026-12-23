"use strict";
// R7 (spec 6.3): the chat header, the Chat | Terminal tab list and the transcript look. The header's pieces per status (Stop with its Esc hint only while a
// turn runs, the account chip's "Carry on in a new chat" menu, model and mode tags, Split, Details / Hide details), the tab list's keyboard, the phone and
// split-window layout keeps the switch in the row (a phone has it in the strip under the header since R13), the edit diff box, the stylesheet rules from tokens, and no Move entry or limit meter without the
// capability (spec 4).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const src = (f) => fs.readFileSync(path.join(ROOT, "web", "src", f), "utf8");
const withDom = (t) => { const restore = dom.install(); t.after(restore); return globalThis.document; };
const text = (el) => gate.visibleText(el);
const all = (el, sel) => el.querySelectorAll(sel);

/** A chat view context like termView.js gives its parts. */
function ctx(sum, { narrow = false, phone = false, opens = [] } = {}) {
  let s = sum;
  return { set: (x) => { s = x; }, v: { doc: () => ({ stats: { pct: 40, tokens: 80000, window: 200000, usd: 1.5, aic: 1.5 }, items: [] }), changed: () => true, narrow: { matches: narrow || phone }, phone: { matches: phone },
    summary: () => s, who: () => "Claude", id: () => "t1", queue: { size: () => 0, pause() {} }, call: async () => null, flash() {}, zoomLevel: () => 1, zoomTab: () => "chat", doZoom() {},
    carry: { open: (anchor, x) => opens.push([anchor, x]) } } };
}
const SUM = { id: "t1", status: "idle", title: "Tidy the header", cwd: "/home/demo/projects/demo-app", project: "demo-app", account: "alice", model: "opus", permissionMode: "default" };

async function header(t, sum, o = {}) {
  const restore = dom.install();
  const { createTermHead } = await imp("ui/termHead.js");
  const { segmented } = await imp("components.js");
  const c = ctx(sum, o);
  const head = document.createElement("header"), tabsBar = document.createElement("div");
  const tabs = segmented({ options: [{ value: "chat", label: "Chat" }, { value: "term", label: "Terminal" }], value: "chat", tabs: true, label: "Chat or Terminal" });
  let toggles = 0, splits = 0;
  const hd = createTermHead(c.v, { head, tabs, tabsBar, compact: !!o.compact, onTogglePanel: () => toggles++, onSplit: () => splits++, panelOpen: () => !!o.det });
  const draw = (x) => { c.set(x); hd.draw(x); };
  draw(sum);
  t.after(() => { draw({ ...sum, status: "idle" }); restore(); });          // stops a running clock (its tick reads the summary), then the DOM goes
  return { head, tabsBar, tabs, opens: o.opens, counts: () => ({ toggles, splits }) };
}
const btnByText = (el, re) => all(el, "button").find((b) => re.test(text(b)));

for (const status of ["idle", "running", "needs_you", "failed", "stopped", "starting"]) {
  test("desktop header (" + status + "): project square, title, project, account chip, status, Stop only while running, Split, pane toggle", async (t) => {
    const opens = [];
    const { head, tabsBar, counts } = await header(t, { ...SUM, status }, { opens });
    assert.ok(head.classList.contains("chd"), "the desktop header class");
    assert.equal(all(head, ".chd-sq").length, 1, "the project square");
    assert.match(text(head.querySelector(".chat-title")), /^Tidy the header demo-app$/);
    const acct = head.querySelector(".chd-acct");
    assert.ok(acct, "the account chip"); assert.equal(acct.getAttribute("aria-haspopup"), "menu"); assert.match(text(acct), /alice/);
    acct.click(); assert.equal(opens.length, 1, "it opens the carry-on menu");
    const tags = all(head, ".tag").map(text);
    assert.ok(!tags.some((x) => /Opus/i.test(x)) && !tags.includes("Asks first"), "no model or mode tag (the composer's chips show them): " + tags);
    const pill = head.querySelector(".pill");
    assert.match(text(pill), status === "running" ? /^Running/ : { idle: /^Idle$/, needs_you: /^Needs you$/, failed: /^Failed$/, stopped: /^Stopped$/, starting: /^Starting$/ }[status]);
    const stop = btnByText(head, /^Stop/);
    if (status === "running") { assert.ok(stop, "Stop while running"); assert.match(stop.textContent, /Esc/); assert.equal(stop.getAttribute("aria-keyshortcuts"), "Escape"); }
    else assert.equal(stop, undefined, "no Stop when not running");
    btnByText(head, /^Split$/).click(); assert.equal(counts().splits, 1);
    const det = head.querySelector(".chd-panel"); assert.ok(det); assert.equal(head.childNodes[head.childNodes.length - 1], det, "the pane toggle is last, at the far right"); assert.equal(det.getAttribute("aria-expanded"), "false"); assert.equal(det.getAttribute("aria-label"), "Show details"); det.click(); assert.equal(counts().toggles, 1);
    assert.doesNotMatch(text(head), /context|\$\d/, "context and cost are in the Context tab, not the header");
    assert.equal(all(head, "[role=meter]").length, 0, "no meter in the header");
    assert.equal(tabsBar.hidden, false, "the tab list strip shows on a desktop");
    assert.equal(all(tabsBar, "[role=tablist]").length, 1, "and holds the Chat | Terminal tab list");
    assert.equal(all(head, "[role=tablist]").length, 0, "the tab list is not in the header row");
  });
}

test("desktop header: the pane toggle says Hide details while the panel shows; account unknown is a plain tag", async (t) => {
  const { head } = await header(t, { ...SUM, account: "" }, { det: true });
  const det = head.querySelector(".chd-panel"); assert.ok(det); assert.equal(det.getAttribute("aria-label"), "Hide details"); assert.equal(det.getAttribute("aria-expanded"), "true");
  assert.equal(head.querySelector(".chd-acct"), null); assert.ok(all(head, ".tag").some((x) => text(x) === "account unknown"));
});

test("a phone puts the Chat | Terminal switch in its one header row (the strip under it is gone, so the chat starts higher); the account chip is under the composer", async (t) => {
  const phone = await header(t, { ...SUM, status: "running" }, { phone: true });
  assert.equal(phone.tabsBar.hidden, true); assert.equal(all(phone.head, "[role=tablist]").length, 1); assert.ok(!phone.head.classList.contains("chd")); assert.ok(phone.head.classList.contains("chd-phone"));
  assert.ok(phone.head.querySelector(".chd-more"), "zoom and details are in the ... menu");
  assert.equal(phone.head.querySelector(".chd-acct"), null, "a phone has the account chip under the composer");
});
test("600 to 899 px keeps the strip under the header row: words, not icons; zoom and the details button in the row, no ... menu", async (t) => {
  const mid = await header(t, { ...SUM, status: "running" }, { narrow: true });
  assert.equal(mid.tabsBar.hidden, false); assert.equal(all(mid.tabsBar, "[role=tablist]").length, 1); assert.equal(all(mid.head, "[role=tablist]").length, 0);
  assert.ok(!mid.head.classList.contains("chd-phone"), "no phone row: the switch's icons stay hidden (chat.css)"); assert.ok(!mid.head.classList.contains("chd"));
  assert.ok(mid.head.querySelector(".chd-zoom"), "the Zoom button"); assert.equal(mid.head.querySelector(".chd-more"), null, "no ... menu");
  assert.ok(all(mid.head, "button").some((b) => b.getAttribute("title") === "Details and files"), "the details button");
  assert.ok(mid.head.querySelector(".btn--stop"), "Stop while running");
});
test("a split window keeps the Chat | Terminal switch in its slim header row", async (t) => {
  const mux = await header(t, { ...SUM, status: "running" }, { compact: true });
  assert.equal(mux.tabsBar.hidden, true); assert.equal(all(mux.head, "[role=tablist]").length, 1);
});

test("the header's Zoom button and N% chip: no chip at 100%, a chip that resets while zoomed; a phone's ... menu says the level instead (no chip in its one row)", async (t) => {
  const restore = dom.install(); t.after(restore);
  const { createTermHead } = await imp("ui/termHead.js");
  for (const [name, o] of [["desktop", {}], ["600-899 px", { narrow: true }], ["phone", { phone: true }], ["split window", { compact: true }]]) {
    let level = 1; const did = [];
    const c = ctx(SUM, o); c.v.zoomLevel = () => level; c.v.doZoom = (a) => did.push(a);
    const head = document.createElement("header"), hd = createTermHead(c.v, { head, tabs: document.createElement("div"), tabsBar: document.createElement("div"), compact: !!o.compact, onTogglePanel() {}, onSplit() {} });
    hd.draw(SUM);
    if (o.phone) assert.equal(head.querySelector(".chd-more").getAttribute("aria-label"), "More: zoom and details", name);      // a phone: zoom is in the ... menu
    else assert.equal(head.querySelector(".chd-zoom").getAttribute("aria-label"), "Zoom the Chat tab", name);
    assert.equal(head.querySelector(".chd-zoomchip"), null, name + ": no chip at 100%");
    level = 1.3; hd.draw(SUM);
    if (o.phone) {
      assert.equal(head.querySelector(".chd-zoomchip"), null, "phone: no chip, it squeezed the title at 360-390 px with Stop");
      const more = head.querySelector(".chd-more"); assert.equal(more.getAttribute("aria-label"), "More: zoom (130%) and details"); assert.ok(more.classList.contains("on"), "the ... button is marked while zoomed");
      continue;
    }
    const chip = head.querySelector(".chd-zoomchip");
    assert.equal(text(chip), "130%", name); assert.equal(chip.getAttribute("aria-label"), "Zoom 130%, click to reset to 100%");
    chip.click(); assert.deepEqual(did, ["reset"], name);
  }
});

test("a zoom rebuilds the header, and the focus that was in it goes to the new Zoom button: from a key, a Zoom menu pick and the N% chip", async (t) => {
  withDom(t);
  const had = Object.getOwnPropertyDescriptor(globalThis, "window");
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  t.after(() => { if (had) Object.defineProperty(globalThis, "window", had); else delete globalThis.window; });
  const { createTermView } = await imp("ui/termView.js"), { createBus } = await imp("lib/bus.js");
  const st = { route: { id: "t1" }, v2terms: [{ ...SUM, createdAt: 1 }], termsLoaded: true, conn: "open" };
  const view = createTermView({ ws: { send: () => true, call: async () => null }, bus: createBus(), getState: () => st, compact: true });
  document.body.append(view.el); view.update(st);
  const head = view.el.querySelector(".chat-head");
  const onZoom = (what) => { const b = head.querySelector(".chd-zoom"); assert.ok(b && document.activeElement === b, what + ": the focus is on the new Zoom button"); };
  const before = head.querySelector(".chd-zoom"); before.focus();
  dom.key(before, "=", { ctrlKey: true, code: "" });
  assert.notEqual(head.querySelector(".chd-zoom"), before, "the header was rebuilt");
  onZoom("Ctrl + with the focus in the header");
  head.querySelector(".chd-zoom").click();      // the menu
  all(document.body, "[role=menuitem]").find((b) => /^Zoom in/.test(text(b))).click();
  assert.equal(text(head.querySelector(".chd-zoomchip")), "120%"); onZoom("a Zoom menu pick");
  const chip = head.querySelector(".chd-zoomchip"); chip.focus(); chip.click();
  assert.equal(head.querySelector(".chd-zoomchip"), null); onZoom("the N% reset chip");
  const box = view.el.querySelector("textarea"); box.focus(); dom.key(box, "=", { ctrlKey: true, code: "" });
  assert.equal(document.activeElement, box, "a focus outside the header stays where it is");
});

test("Chat | Terminal tab list: tab roles, arrows switch and move focus, Home / End jump, the panes are named", async (t) => {
  withDom(t);
  const { segmented } = await imp("components.js");
  const seen = [];
  const tabs = segmented({ options: [{ value: "chat", label: "Chat" }, { value: "term", label: "Terminal" }], value: "chat", tabs: true, label: "Chat or Terminal", controls: (v) => "x-" + v, onChange: (v) => seen.push(v) });
  document.body.append(tabs);
  assert.equal(tabs.getAttribute("role"), "tablist");
  const [chat, term] = all(tabs, "button");
  assert.equal(chat.getAttribute("role"), "tab"); assert.equal(chat.getAttribute("aria-selected"), "true"); assert.equal(chat.getAttribute("tabindex"), "0"); assert.equal(term.getAttribute("tabindex"), "-1");
  assert.equal(term.getAttribute("aria-controls"), "x-term");
  chat.focus(); dom.key(chat, "ArrowRight");
  assert.deepEqual(seen, ["term"]); assert.equal(document.activeElement.dataset.value, "term"); assert.equal(document.activeElement.getAttribute("aria-selected"), "true");
  dom.key(document.activeElement, "Home"); assert.deepEqual(seen, ["term", "chat"]);
  dom.key(document.activeElement, "End"); assert.deepEqual(seen, ["term", "chat", "term"]);
  dom.key(document.activeElement, "ArrowLeft"); assert.deepEqual(seen, ["term", "chat", "term", "chat"]);
  // the chat view builds its switch as that tab list, points it at its panes and puts it in the strip under the header
  const tv = src("ui/termView.js");
  assert.match(tv, /segmented\(\{ options: \[\{ value: "chat", label: "Chat", icon: "chat" \}, \{ value: "term", label: "Terminal", icon: "term" \}\], value: "chat", tabs: true,/);
  assert.match(tv, /role: "tabpanel"/); assert.match(tv, /class: "ctabs"/);
});

test("Esc stops a running turn on the Chat tab only, after any open layer, slide-over or drawer has had it", () => {
  const tv = src("ui/termView.js"), i = tv.indexOf('e.key !== "Escape"'), body = tv.slice(i, i + 600);
  assert.ok(i > 0, "the full-size chat listens for Esc");
  assert.match(tv, /if \(!compact\) document\.addEventListener\("keydown"/, "split windows do not (one chat at a time)");
  for (const re of [/e\.defaultPrevented/, /tab !== "chat"/, /openLayers\(\)/, /\.app--sheet, \.app--drawer/, /status !== "running"/, /v2_term_interrupt/]) assert.match(body, re);
});

test("Carry on in a new chat (public form): the account menu offers a new chat on each account, never Move; the server's answer opens it", async (t) => {
  withDom(t);
  const { createCarryOn } = await imp("ui/termHead.js");
  const A = await imp("lib/accounts.js"); A.setAccounts([{ id: "alice", label: "alice", kind: "claude" }, { id: "work", label: "work", kind: "claude" }]); t.after(() => A.setAccounts([]));
  const sent = [], navs = [], flashes = [];
  const c = createCarryOn({ id: () => "t1", ws: { send: (m) => { sent.push(m); return true; } }, nav: (x) => navs.push(x), flash: (k, x) => flashes.push([k, x]) });
  const anchor = document.createElement("button"); document.body.append(anchor);
  c.open(anchor, { account: "alice" });
  const m = document.body.querySelector(".menu"); assert.ok(m, "the menu opens");
  assert.match(text(m), /Carry on in a new chat on/); assert.match(text(m), /This chat stays as it is/);
  assert.deepEqual(gate.tracesIn([text(m), ...gate.labels(m)]), [], "no Move or usage words");
  const items = all(m, "[role=menuitem]"); assert.deepEqual(items.map((b) => text(b).split(" ")[0]), ["alice", "work"], "one row per account");
  items[1].click();
  assert.equal(sent.length, 1); assert.equal(sent[0].type, "v2_term_carry_on"); assert.equal(sent[0].id, "t1"); assert.equal(sent[0].account, "work");
  assert.equal(c.created({ rid: "other" }), false, "someone else's chat is not ours");
  assert.equal(c.created({ rid: sent[0].rid, terminal: { id: "t9" } }), true); assert.deepEqual(navs, ["#/sessions/t9"]);
  assert.equal(c.failed({ rid: sent[0].rid }), false, "already answered");
});

test("private gate: the header shows no Move entry, no limit meter and no other private trace in any gate case", async () => {
  const build = async (gctx) => {
    const { createTermHead } = await imp("ui/termHead.js");
    const { segmented } = await imp("components.js");
    const wrap = document.createElement("div");
    for (const status of ["running", "idle", "needs_you"]) {
      const head = document.createElement("header"), bar = document.createElement("div");
      const tabs = segmented({ options: [{ value: "chat", label: "Chat" }, { value: "term", label: "Terminal" }], value: "chat", tabs: true });
      const c = ctx({ ...SUM, status }), hd = createTermHead(c.v, { head, tabs, tabsBar: bar, onTogglePanel() {}, onSplit() {}, compact: false });
      hd.draw({ ...SUM, status });
      wrap.append(head, bar);
      c.set({ ...SUM, status: "idle" }); hd.draw({ ...SUM, status: "idle" });       // the clock stops (a copy of the running header is read below)
      c.set({ ...SUM, status }); hd.draw({ ...SUM, status }); c.set({ ...SUM, status: "idle" });
    }
    return wrap;
  };
  for (const r of await gate.matrix(build)) {
    await gate.assertNoTrace(r, "chat header (" + r.name + ")");
    assert.doesNotMatch(r.text + r.labels.join(" "), /\bMove\b|limit/i, r.name + ": no Move and no limit in public form");
    assert.equal(r.el.querySelectorAll("[role=meter]").length, 0, r.name + ": no meter");
  }
});

test("stepDiff: Edit, MultiEdit and Write give a file and changed lines; other tools, unchanged text and bad input give none; long changes are cut", async () => {
  const { stepDiff } = await imp("ui/termChat.js");
  const e = stepDiff("Edit", { file_path: "web/src/a.js", old_string: "a\nb\n", new_string: "a\nc\n" });
  assert.equal(e.file, "web/src/a.js"); assert.deepEqual(e.lines, [{ t: " ", s: "a" }, { t: "-", s: "b" }, { t: "+", s: "c" }]); assert.equal(e.more, 0);
  const m = stepDiff("MultiEdit", { file_path: "x", edits: [{ old_string: "1", new_string: "2" }, { old_string: "3", new_string: "4" }, null] });
  assert.deepEqual(m.lines.map((l) => l.t), ["-", "+", "-", "+"]);
  const w = stepDiff("Write", { file_path: "n.txt", content: "one\ntwo" }); assert.deepEqual(w.lines, [{ t: "+", s: "one" }, { t: "+", s: "two" }]);
  const p = stepDiff("apply_patch", { input: "*** Begin Patch\r\n*** Update File: a.js\r\n-old\r\n+new\r\n*** End Patch\r\n" });
  assert.deepEqual(p.lines, [{ t: " ", s: "*** Update File: a.js" }, { t: "-", s: "old" }, { t: "+", s: "new" }], "Codex, with Windows line ends");
  assert.deepEqual(stepDiff("edit", { path: "a", old_str: "x", new_str: "y" }).lines.map((l) => l.t), ["-", "+"], "Copilot");
  assert.deepEqual(stepDiff("create", { path: "a", file_text: "x" }).lines.map((l) => l.t), ["+"]);
  assert.equal(stepDiff("Bash", { command: "ls" }), null); assert.equal(stepDiff("Edit", { old_string: "same", new_string: "same" }), null);
  assert.equal(stepDiff("Edit", null), null); assert.equal(stepDiff("Edit", { old_string: 1 }), null);
  const big = stepDiff("Write", { content: Array.from({ length: 100 }, (_, i) => "l" + i).join("\n") });
  assert.equal(big.lines.length, 60); assert.equal(big.more, 40);
});

test("transcript look and header styles (spec 6.3) come from tokens: bubble, line height, tool box, diff box, header and tab strip", () => {
  const css = src("chat.css");
  assert.match(css, /\.u \.bub \{[^}]*background: var\(--bg2\);[^}]*\}/); assert.match(css, /\.u \.bub \{[^}]*border-radius: 12px 12px 4px 12px;/);
  assert.match(css, /\.a \.bub \{[^}]*line-height: 1\.6;/);
  assert.match(css, /\.tools \{[^}]*border: 1px solid var\(--line\);[^}]*background: var\(--bg1\);/);
  assert.match(css, /\.tthink-l \{[^}]*font-style: italic;/);
  assert.match(css, /@media \(max-width: 899px\) \{ \.tact-row > summary \{ min-height: 44px; \}/, "a card row is a whole tap target on a phone");
  assert.match(css, /\.tact-names \{[^}]*text-overflow: ellipsis;/); assert.match(css, /\.tact-count \{[^}]*white-space: nowrap;/);
  for (const sel of [".tchat .chat-head.chd", ".chd-sq", ".chd-sub", ".chd-acts", ".chd-acct", ".chd-kbd", ".ctabs", ".tdiff", ".tdiff .tdiff-a", ".tdiff .tdiff-d", ".tact", ".tact-row"]) assert.ok(css.includes(sel + " {") || css.includes(sel + " "), "rule for " + sel);
  const r7 = css.slice(css.indexOf("/* the desktop header (spec 6.3"), css.indexOf(".tdiff .tdiff-m"));
  assert.doesNotMatch(r7, /#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i, "colours only from tokens");
});

test("plan card: the fold toggle is a 44px tap target and, on a phone, the open plan has its own 45vh scroll box so the choices stay reachable", () => {
  const css = src("chat.css");
  assert.match(css, /\.tneeds\.plan \.qf-plan-d > summary \{[^}]*min-height: 44px;/);
  const phone = css.slice(css.indexOf("@media (max-width: 899px) {"), css.indexOf("/* events Claude Code wrote"));
  assert.match(phone, /\.tneeds\.plan \.qf-plan-text \{ max-height: 45vh; \}/);
  assert.match(phone, /\.tneeds\.plan \{ max-height: 85vh; \}/);
});
