"use strict";
// Phone chat tabs: below 600 px, two or more open chats show as a sideways strip of tabs between the connection bars and the chat. They are the split view's
// state (byx.v2.mux), nothing new is stored. The pure model (lib/phoneTabs.js), the strip (ui/phoneTabs.js), its CSS and the wiring in app.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const src = (f) => fs.readFileSync(path.join(ROOT, "web", "src", f), "utf8").replace(/\r\n/g, "\n");   // a Windows checkout has CRLF

const mux = (groups, focus) => {
  const gs = groups.map((g) => ({ u: g.chats[0], chats: g.chats, active: g.active || g.chats[0] }));
  return { ids: gs.map((g) => g.active), groups: gs, focus: focus || gs[0].active, tree: null, tabs: {} };
};

test("tabsOf: every window's chats in window then tab order, a panel window as its chat, each chat once, active follows the route", async () => {
  const { tabsOf } = await imp("lib/phoneTabs.js");
  const m = mux([{ chats: ["t1", "t2"], active: "t2" }, { chats: ["t3"] }, { chats: ["t1:files"] }]);
  assert.deepEqual(tabsOf(m, "t3").map((t) => t.id), ["t1", "t2", "t3"], "t1 shows once although a panel window holds its Files");
  assert.deepEqual(tabsOf(m, "t3").map((t) => t.active), [false, false, true]);
  assert.deepEqual(tabsOf(m, "t1").map((t) => t.active), [true, false, false]);
  assert.deepEqual(tabsOf(mux([{ chats: ["t5:files"] }, { chats: ["t6"] }]), "t5").map((t) => [t.id, t.active]), [["t5", true], ["t6", false]], "a chat that only shows through a panel window is that chat");
  assert.deepEqual(tabsOf(null, "t1"), []);
});

test("entryOf: the chat itself when a window holds it, else its panel window, else nothing (so a tab can be activated)", async () => {
  const { entryOf } = await imp("lib/phoneTabs.js");
  const m = mux([{ chats: ["t1", "t2"] }, { chats: ["t3:files"] }]);
  assert.equal(entryOf(m, "t2"), "t2"); assert.equal(entryOf(m, "t3"), "t3:files"); assert.equal(entryOf(m, "t9"), "");
});

test("closeOnPhone: closes the chat and its panel windows; down to one chat the split ends and last names it; an unknown id changes nothing", async () => {
  const { closeOnPhone, tabsOf } = await imp("lib/phoneTabs.js");
  const { allIds, isMulti } = await imp("lib/mux.js");
  const m = mux([{ chats: ["t1", "t2"] }, { chats: ["t3"] }, { chats: ["t1:files"] }], "t1");
  const r = closeOnPhone(m, "t1");
  assert.ok(!allIds(r.mux).some((x) => x === "t1" || x.startsWith("t1:")), "the panel window of t1 went with it, so the tab cannot come back");
  assert.deepEqual(tabsOf(r.mux, "t2").map((t) => t.id), ["t2", "t3"]);
  assert.ok(isMulti(r.mux));
  const two = mux([{ chats: ["t1"] }, { chats: ["t2"] }]);
  const end = closeOnPhone(two, "t1");
  assert.equal(end.last, "t2"); assert.equal(isMulti(end.mux), false); assert.deepEqual(end.mux.ids, [], "endSplit");
  const panelEnd = closeOnPhone(mux([{ chats: ["t1"] }, { chats: ["t2", "t2:web"] }]), "t2");
  assert.equal(panelEnd.last, "t1"); assert.equal(isMulti(panelEnd.mux), false);
  assert.equal(closeOnPhone(m, "t99").mux, m, "an unknown id returns the same state object");
});

test("mux.follow on a full window replaces the showing chat (the drawer pick the phone relies on)", async () => {
  const { follow, activate, TAB_MAX, allIds } = await imp("lib/mux.js");
  const ids = Array.from({ length: TAB_MAX }, (_, i) => "t" + (i + 1));
  const m = mux([{ chats: ids, active: "t8" }]);
  const r = follow(m, "t9");
  assert.equal(allIds(r).length, TAB_MAX); assert.ok(allIds(r).includes("t9")); assert.ok(!allIds(r).includes("t8"), "the showing chat gave way");
  assert.equal(r.focus, "t9");
  const add = follow(mux([{ chats: ["t1"] }, { chats: ["t2"] }]), "t3");
  assert.deepEqual(allIds(add).sort(), ["t1", "t2", "t3"], "below the limit it is a new tab (of the focused window)");
  assert.equal(activate(m, "t8"), m, "activating the showing tab changes nothing");
});

const terms = [1, 2, 3].map((n) => ({ id: "t" + n, title: "Chat " + n, name: "Chat " + n, status: n === 2 ? "running" : "idle", cwd: "/work/proj" + n }));

test("ui/phoneTabs: tablist, tabs, X on the active tab only, + last; clicks call back; no private trace", async (t) => {
  const restore = dom.install(); t.after(restore);
  const ce = document.createElement; document.createElement = (tag) => { const e = ce.call(document, tag); e.style.setProperty = function (k, v) { this[k] = v; }; return e; };      // custom properties (--tc, a dot's --pc)
  const { createPhoneTabs } = await imp("ui/phoneTabs.js");
  const calls = [];
  const p = createPhoneTabs({ onSelect: (id) => calls.push(["select", id]), onClose: (id) => calls.push(["close", id]), onAdd: (a) => calls.push(["add", !!a]) });
  const m = mux([{ chats: ["t1", "t2"], active: "t2" }, { chats: ["t3"] }, { chats: ["t1:files"] }], "t2");
  p.update({ v2terms: terms, machines: [], mux: m }, "t2");
  assert.ok(p.el.classList.contains("ptabs")); const list = p.el.querySelector(".ptabs-list"); assert.equal(list.getAttribute("role"), "tablist"); assert.equal(list.getAttribute("aria-label"), "Open chats"); assert.equal(p.el.getAttribute("role"), null, "the + is outside the tablist"); assert.equal(list.querySelector(".ptab-add"), null);
  const tabs = p.el.querySelectorAll("button.ptab");
  assert.equal(tabs.length, 3);
  assert.ok(tabs.every((b) => b.getAttribute("role") === "tab"));
  assert.deepEqual(tabs.map((b) => b.getAttribute("aria-selected")), ["false", "true", "false"]);
  const xs = p.el.querySelectorAll("button.ptab-x");
  assert.equal(xs.length, 1, "only the active tab has a close X"); assert.equal(xs[0].getAttribute("aria-label"), "Close Chat 2");
  assert.ok(tabs[0].textContent.includes("Chat 1"));
  const add = p.el.querySelector("button.ptab-add");
  assert.equal(add.getAttribute("aria-label"), "Open another chat");
  assert.equal(p.el.querySelectorAll("button").pop(), add, "the + is last");
  const allBtn = p.el.querySelector("button.ptab-all");
  assert.equal(allBtn.getAttribute("aria-label"), "All open chats (3)"); assert.equal(list.querySelector(".ptab-all"), null, "the count is outside the tablist, pinned with the +");
  tabs[0].click(); xs[0].click(); add.click();
  assert.deepEqual(calls, [["select", "t1"], ["close", "t2"], ["add", true]]);
  allBtn.click();      // the sheet: one row per open chat, the showing one marked; a row picks, its X closes
  const rowsEl = document.body.querySelectorAll(".pts-row");
  assert.equal(rowsEl.length, 3); assert.ok(rowsEl[1].classList.contains("on"));
  assert.ok(rowsEl[0].textContent.includes("Chat 1")); assert.ok(rowsEl[1].querySelector(".pts-s").textContent.includes("Running"));
  rowsEl[2].querySelector(".pts-x").click();
  assert.deepEqual(calls.slice(3), [["close", "t3"]], "the X of a row closes that chat and the sheet");
  assert.equal(document.body.querySelectorAll(".pts-row").length, 0);
  allBtn.click(); document.body.querySelectorAll(".pts-pick")[0].click();
  assert.deepEqual(calls.slice(4), [["select", "t1"]]);
  const txt = gate.visibleText(p.el) + " " + gate.labels(p.el).join(" ");
  assert.deepEqual(gate.tracesIn(txt), []);
});

const phoneBlock = (css) => { const i = css.indexOf("@media (max-width: 599px)"); assert.ok(i >= 0, "a max-width: 599px block"); let d = 0, j = css.indexOf("{", i); const s = j; for (; j < css.length; j++) { if (css[j] === "{") d++; else if (css[j] === "}" && --d === 0) break; } return { inside: css.slice(s, j + 1), outside: css.slice(0, i) + css.slice(j + 1) }; };

test("chatRow: a Linked Server chat that is idle and ready has the ready dot, as its sidebar row; otherwise the dot is unchanged", async () => {
  const { chatRow } = await imp("lib/chatRow.js"), { seen } = await imp("lib/seen.js"), M = await imp("lib/machines.js"), { statusInfo } = await imp("lib/termData.js");
  const machines = (status, a, b) => M.normalizeMachines([{ id: "box", name: "Box", status, chats: [{ id: "t1", status: a }, { id: "t2", status: b }] }]);
  const dot = (list, cid) => chatRow({ v2terms: [], machines: list }, cid).dot;
  seen.observe(M.remoteSeenTerms(machines("connected", "running", "idle")), [], true);
  assert.equal(dot(machines("connected", "running", "idle"), "box~t1"), statusInfo("running").dot, "running: as before");
  const done = machines("connected", "idle", "idle");
  seen.observe(M.remoteSeenTerms(done), [], true);
  assert.equal(dot(done, "box~t1"), "ready");
  assert.equal(dot(done, "box~t2"), statusInfo("idle").dot, "idle but not ready: as before");
  assert.equal(dot(machines("offline", "idle", "idle"), "box~t1"), "stopped", "a Server that is not connected");
});

test("CSS: the strip scrolls sideways inside max-width 599px, 44 px targets; hidden everywhere else", () => {
  const { inside, outside } = phoneBlock(src("chat.css"));
  const rule = (css, sel) => [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(",").map((s) => s.trim()).includes(sel)).map((m) => m[2]).join(" ");      // every rule whose selector list has sel
  for (const sel of [".ptab", ".ptab-x", ".ptab-add"]) assert.match(rule(inside, sel), /min-height: 44px/, sel + " is 44 px tall");
  for (const sel of [".ptab-x", ".ptab-add"]) assert.match(rule(inside, sel), /(?:min-)?width: 44px/, sel + " is 44 px wide");
  const ptabs = rule(inside, ".ptabs"), scroller = rule(inside, ".ptabs-list");
  assert.match(ptabs, /display: flex/); assert.match(ptabs, /min-width: 0/); assert.match(scroller, /min-width: 0/); assert.match(scroller, /overflow-x: auto/); assert.match(scroller, /overscroll-behavior-x: contain/);
  assert.match(rule(inside, ".ptab-all"), /min-width: 44px/, "the count button is a 44 px target"); assert.doesNotMatch(rule(inside, ".ptabs-pin"), /overflow/, "the count and the + never scroll away");
  assert.match(rule(inside, ".ptab"), /max-width/); assert.match(rule(inside, ".ptab"), /text-overflow: ellipsis|ellipsis/);
  assert.match(rule(outside, ".ptabs"), /display: none/, "never shows on a desktop or in the 600-899 px stacked split");
});

test("app.js wiring: the strip sits after linkBar, shows only on a phone with 2+ chats; follow and prune run on a phone, key mux stays wide-only", async () => {
  const app = src("app.js");
  assert.match(app, /main\.replaceChildren\(connBar\.el, linkBar\.el, phoneTabs\.el, views\[key\]\.el\)/);
  // what the draw decides (lib/showing.js), with muxOff (under 600 px) as its `phone`
  const S = await imp("lib/showing.js"), X = await imp("lib/mux.js"), N = await imp("lib/splitNav.js");
  assert.match(app, /whatShows\(st, \{[^\n]*phone: muxOff\.matches,/); assert.match(app, /if \(d\.phoneTabs\) phoneTabs\.update\(st, r\.id\); else phoneTabs\.hide\(\);/);
  const st = (id, o = {}) => ({ route: { dest: id ? "sessions" : "fleet", id }, mux: X.open(X.emptyMux(), "t2", "t1"), v2terms: terms, termsLoaded: true, switching: false, machines: [], panelTabs: { def: [], chats: {} }, ...o });
  const phone = S.whatShows(st("t2"), { prevRouteId: "t2", phone: true });
  assert.equal(phone.phoneTabs, true, "a phone, a chat on screen, 2+ chats open"); assert.equal(phone.key, "term", "only the split view itself is wide-only");
  assert.equal(S.whatShows(st("t2"), { prevRouteId: "t2", phone: false }).phoneTabs, false, "not from 600 px up"); assert.equal(S.whatShows(st("t2"), { prevRouteId: "t2", phone: false }).key, "mux");
  assert.equal(S.whatShows(st(null), { phone: true }).phoneTabs, false, "not off a chat"); assert.equal(S.whatShows(st("t1", { mux: X.emptyMux() }), { prevRouteId: "t1", phone: true }).phoneTabs, false, "not with one chat");
  assert.ok(X.allIds(S.whatShows(st("t3"), { prevRouteId: "t2", phone: true }).mux).includes("t3"), "the windows follow the route on a phone too");
  assert.equal(X.isMulti(S.whatShows(st("t2", { v2terms: terms.filter((t) => t.id !== "t1") }), { prevRouteId: "t2", phone: true }).mux), false, "and a chat that is gone closes there too");
  // the strip's callbacks (lib/splitNav.js phone)
  assert.match(app, /createPhoneTabs\(\{\s*\.\.\.split\.phone,/);
  let cur = st("t2", { mux: X.openPanel(X.open(X.emptyMux(), "t2", "t1"), "t1", "files", "t2", "r") }); const loc = { hash: "" };
  const nav = N.createSplitNav({ state: { get: () => cur, set: (p) => { cur = { ...cur, ...p }; } }, storage: { getItem: () => null, setItem() {} }, location: loc });
  nav.phone.onSelect("t2"); assert.equal(loc.hash, "#/sessions/t2"); assert.equal(cur.mux.focus, "t2"); assert.equal(cur.route.id, "t2");
  nav.phone.onClose("t1"); assert.equal(X.isMulti(cur.mux), false, "the X closes the chat with its panel window"); assert.equal(loc.hash, "#/sessions/t2");
  assert.match(app, /besideMenu\(anchor, store\.get\(\)\.mux\.focus\)/);
});

test("Open another chat on a phone with one chat: the ... menu of the chat header (termHead), a 44 px + in the Linked Server chat header (remoteChat)", () => {
  const th = src("ui/termHead.js"), rc = src("ui/remoteChat.js");
  assert.match(th, /\{ label: "Open another chat", value: "add" \}/, "termHead: in the ... menu (a + in the row squeezed the title beside Stop)"); assert.doesNotMatch(th, /hd-add/);
  assert.match(rc, /class: "iconbtn hd-add"[^\n]*aria-label": "Open another chat"[^\n]*icon\("plus"/);
  assert.match(rc, /class: "iconbtn hd-add-wide"[^\n]*aria-label": "Open another chat beside this one"[^\n]*icon\("layout"/, "desktop keeps its layout icon and label");
  const css = src("chat.css"), { inside, outside } = phoneBlock(css), clean = (c) => c.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(clean(outside), /\.iconbtn\.hd-add \{ display: none; \}/, "hidden from 600 px up");
  assert.match(clean(inside), /\.iconbtn\.hd-add \{ display: inline-flex; \}/, "shown under 600 px");
  assert.match(clean(inside), /\.ptabs:not\(\[hidden\]\) ~ \* \.iconbtn\.hd-add \{ display: none; \}/, "hidden when the strip (2+ chats) shows its own +");
  assert.match(clean(inside), /\.iconbtn\.hd-add-wide \{ display: none; \}/, "the desktop button is hidden on a phone");
});

test("no new storage: the strip reads the split view's state only", () => {
  assert.doesNotMatch(src("lib/phoneTabs.js") + src("ui/phoneTabs.js"), /localStorage|sessionStorage|ls\.set/);
});

test("reload: the tabs come back from the saved split view (saveMux, readMux), in the same order", async () => {
  const { tabsOf } = await imp("lib/phoneTabs.js");
  const { saveMux, readMux } = await imp("lib/mux.js");
  const m = mux([{ chats: ["t1", "t2"], active: "t2" }, { chats: ["t3"] }, { chats: ["t1:files"] }], "t2");
  const back = readMux(saveMux(m));
  assert.deepEqual(tabsOf(back, "t2"), tabsOf(m, "t2"));
});

test("ui/phoneTabs: scrolls the active tab into view, hides with one chat, and does not rebuild when nothing changed", async (t) => {
  const restore = dom.install(); t.after(restore);
  const scrolls = [];
  const ce = document.createElement; document.createElement = (tag) => { const e = ce.call(document, tag); e.style.setProperty = function (k, v) { this[k] = v; }; e.scrollIntoView = (o) => scrolls.push([e.getAttribute("data-id"), o]); return e; };
  const { createPhoneTabs } = await imp("ui/phoneTabs.js");
  const p = createPhoneTabs({ onSelect() {}, onClose() {}, onAdd() {} });
  const m = mux([{ chats: ["t1", "t2", "t3"], active: "t3" }], "t3");
  p.update({ v2terms: terms, machines: [], mux: m }, "t3");
  assert.equal(p.el.hidden, false);
  assert.deepEqual(scrolls, [["t3", { inline: "center", block: "nearest" }]]);
  const first = p.el.querySelector("button.ptab");
  p.update({ v2terms: terms, machines: [], mux: m }, "t3");
  assert.equal(p.el.querySelector("button.ptab"), first, "same tabs: the buttons are kept, so a tap is not lost");
  p.update({ v2terms: terms, machines: [], mux: m }, "t1");
  assert.deepEqual(p.el.querySelectorAll("button.ptab").map((b) => b.getAttribute("aria-selected")), ["true", "false", "false"]);
  assert.equal(scrolls.at(-1)[0], "t1");
  p.update({ v2terms: terms, machines: [], mux: mux([{ chats: ["t1"] }]) }, "t1");
  assert.equal(p.el.hidden, true, "one chat open: no strip");
  // hide() (and fewer than two chats) forgets the drawing: the same chats shown again are built and scrolled to the active tab again
  p.update({ v2terms: terms, machines: [], mux: m }, "t1");
  const n = scrolls.length, before = p.el.querySelector("button.ptab");
  p.hide(); assert.equal(p.el.hidden, true);
  p.update({ v2terms: terms, machines: [], mux: m }, "t1");
  assert.equal(p.el.hidden, false); assert.notEqual(p.el.querySelector("button.ptab"), before, "rebuilt after hide()"); assert.equal(scrolls.length, n + 1, "scrolled to the active tab again");
  assert.match(src("app.js"), /if \(d\.phoneTabs\) phoneTabs\.update\(st, r\.id\); else phoneTabs\.hide\(\);/, "app.js hides through hide()");
});

test("ui/phoneTabs: the open-chats sheet follows the open chats while it shows (a closed chat leaves it, a new one joins), and closes with the strip", async (t) => {
  const restore = dom.install(); t.after(restore);
  const ce = document.createElement; document.createElement = (tag) => { const e = ce.call(document, tag); e.style.setProperty = function (k, v) { this[k] = v; }; return e; };
  const { createPhoneTabs } = await imp("ui/phoneTabs.js");
  const p = createPhoneTabs({ onSelect() {}, onClose() {}, onAdd() {} });
  const three = mux([{ chats: ["t1", "t2", "t3"], active: "t1" }], "t1");
  p.update({ v2terms: terms, machines: [], mux: three }, "t1");
  p.el.querySelector("button.ptab-all").click();
  const titles = () => document.body.querySelectorAll(".pts-row b").map((b) => b.textContent);
  assert.deepEqual(titles(), ["Chat 1", "Chat 2", "Chat 3"]);
  p.update({ v2terms: terms, machines: [], mux: mux([{ chats: ["t1", "t3"], active: "t1" }], "t1") }, "t1");
  assert.deepEqual(titles(), ["Chat 1", "Chat 3"], "a chat closed elsewhere (another device, the strip) leaves the open sheet");
  p.update({ v2terms: terms.map((x) => (x.id === "t3" ? { ...x, title: "Renamed" } : x)), machines: [], mux: mux([{ chats: ["t1", "t3"], active: "t3" }], "t3") }, "t3");
  assert.deepEqual(titles(), ["Chat 1", "Renamed"]); assert.ok(document.body.querySelectorAll(".pts-row")[1].classList.contains("on"), "the showing chat is marked again");
  p.update({ v2terms: terms, machines: [], mux: mux([{ chats: ["t1"] }]) }, "t1");
  assert.equal(document.body.querySelectorAll(".pts-row").length, 0, "down to one chat: the strip hides and the sheet closes");
});

// The iPhone pieces of the phone redesign: viewport-fit=cover lets the page run under the notch, so the app, the drawer, the details sheet and dialogs pad
// themselves by the safe-area inset; a strip under the status bar gives Safari one solid colour to tint from. The strip is for iPhone and iPad only.
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const ruleOf = (css, sel) => [...noComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(",").map((s) => s.trim()).includes(sel)).map((m) => m[2]).join(" ");
test("CSS: the app, the phone drawer, the details sheet and dialogs keep clear of an iPhone's notch (safe-area padding)", () => {
  assert.match(ruleOf(src("shell.css"), ".app"), /box-sizing: border-box;[^}]*padding-top: env\(safe-area-inset-top, 0px\)/, ".app: the grid starts under the notch");
  const sb = src("sidebar.css"), drawer = sb.slice(sb.indexOf("@media (max-width: 899px)"));
  assert.match(ruleOf(drawer, ".sidebar"), /position: fixed;[^}]*box-sizing: border-box;[^}]*padding-top: env\(safe-area-inset-top, 0px\)/, ".sidebar as the phone drawer");
  assert.match(ruleOf(src("details.css"), ".app--sheet .panel"), /position: fixed;[^}]*box-sizing: border-box;[^}]*padding-top: env\(safe-area-inset-top, 0px\)/, ".panel as a sheet over the chat");
  assert.match(ruleOf(src("components.css"), ".ovl"), /padding: max\(16px, env\(safe-area-inset-top, 0px\)\) 16px 16px/, "a dialog never starts under the notch");
  assert.match(src("../index.html"), /viewport-fit=cover/, "the page asks to run under the notch, which is why the padding is needed");
});
test("CSS: the strip under the status bar (.ios-top) is iPhone/iPad only, a real element that can be hit, never under 6 px tall, the top bars' colour", () => {
  const shell = src("shell.css"), bare = noComments(shell);
  const at = bare.indexOf("@supports (-webkit-touch-callout: none)");
  assert.ok(at >= 0, "inside @supports (-webkit-touch-callout: none): only iOS and iPadOS WebKit have it, so desktop browsers and the Desktop app draw no strip");
  const block = bare.slice(at, bare.indexOf("}\n}", at) + 3);
  const before = ruleOf(block, ".ios-top");
  assert.match(before, /display: block;/); assert.match(before, /position: fixed;/); assert.match(before, /inset: 0 0 auto 0;/);
  assert.match(before, /height: max\(env\(safe-area-inset-top, 0px\), 6px\);/, "the inset's height, at least 6 px (Safari 26 hit-tests 4 px inside the top edge for a fixed bar to take its colour from)");
  assert.match(before, /background: var\(--bg1\);/, "the top bars' colour, the same as the theme-color"); assert.doesNotMatch(before, /pointer-events/, "it must be hit: Safari does not find a bar that takes no taps");
  const outside = bare.slice(0, at) + bare.slice(at + block.length);
  assert.doesNotMatch(bare, /\.app::before/, "a pseudo-element is not found by Safari"); assert.match(ruleOf(outside, ".ios-top"), /display: none;/, "no strip outside the iOS-only block");
  assert.match(src("../index.html"), /<div class="ios-top" aria-hidden="true"><\/div>/, "the strip is a real element of the page");
  assert.match(ruleOf(block, ".app"), /padding-top: max\(env\(safe-area-inset-top, 0px\), 6px\);/, "the app starts under the strip, so the strip covers nothing and takes no tap meant for the top bars");
  assert.doesNotMatch(ruleOf(outside, ".app"), /6px\)/, "a desktop keeps the plain inset");
  assert.match(src("lib/theme.js"), /CHROME = \{ dark: "#121317", light: "#fbfaf7" \}/, "the theme-color (browser chrome) is --bg1 of each palette");
  assert.match(src("tokens.css"), /--bg1: #121317/i, "the dark theme-color is --bg1"); assert.match(src("tokens.css"), /--bg1: #fbfaf7/i, "the light theme-color is --bg1");
});

test("ui/phoneTabs: a background chat changing status rebuilds the row without re-centring it; a pick in the sheet puts the focus on the new showing tab; a window grown past 600 px closes the sheet", async (t) => {
  const restore = dom.install(); t.after(restore);
  const scrolls = [], mqs = [];
  const hadWin = Object.getOwnPropertyDescriptor(globalThis, "window");
  globalThis.window = { matchMedia: (q) => { const mq = { matches: true, media: q, fns: [], addEventListener(_, f) { this.fns.push(f); } }; mqs.push(mq); return mq; } };
  t.after(() => { if (hadWin) Object.defineProperty(globalThis, "window", hadWin); else delete globalThis.window; });
  const ce = document.createElement; document.createElement = (tag) => { const e = ce.call(document, tag); e.style.setProperty = function (k, v) { this[k] = v; }; e.scrollIntoView = (o) => scrolls.push(e.getAttribute("data-id")); return e; };
  const { createPhoneTabs } = await imp("ui/phoneTabs.js");
  let p; const picks = [];
  p = createPhoneTabs({ onSelect: (id) => { picks.push(id); p.update({ v2terms: terms, machines: [], mux: mux([{ chats: ["t1", "t2", "t3"], active: id }], id) }, id); }, onClose() {}, onAdd() {} });
  const m = mux([{ chats: ["t1", "t2", "t3"], active: "t1" }], "t1");
  p.update({ v2terms: terms, machines: [], mux: m }, "t1");
  assert.deepEqual(scrolls, ["t1"]);
  const first = p.el.querySelector("button.ptab");
  p.update({ v2terms: terms.map((x) => (x.id === "t3" ? { ...x, status: "needs_you" } : x)), machines: [], mux: m }, "t1");
  assert.notEqual(p.el.querySelector("button.ptab"), first, "the row was rebuilt (a dot changed)");
  assert.deepEqual(scrolls, ["t1"], "but not scrolled: the showing chat is the same and not cut off");
  const before = p.el.querySelector("button.ptab");
  p.update({ v2terms: terms.map((x) => (x.id === "t3" ? { ...x, status: "needs_you", project: "other" } : x)), machines: [], mux: m }, "t1");
  assert.notEqual(p.el.querySelector("button.ptab"), before, "a new project name rebuilds the row too");
  p.el.querySelector("button.ptab-all").click();
  document.body.querySelectorAll(".pts-pick")[1].click();
  assert.deepEqual(picks, ["t2"]);
  assert.equal(document.activeElement, p.el.querySelector(".ptab.on"), "the focus is on the picked chat's tab, not lost to the page");
  assert.equal(document.activeElement.getAttribute("data-id"), "t2"); assert.equal(scrolls.at(-1), "t2", "another showing chat: scrolled to it");
  p.el.querySelector("button.ptab-all").click();
  assert.equal(document.body.querySelectorAll(".pts-row").length, 3);
  const phoneMq = mqs.find((q) => q.media === "(max-width: 599px)"); phoneMq.matches = false; phoneMq.fns.forEach((f) => f());
  assert.equal(document.body.querySelectorAll(".pts-row").length, 0, "the sheet is for a phone only: it closes when the window grows past 600 px");
});

test("ui/phoneTabs: picking the chat that already shows puts the focus on its tab and leaves no pending refocus for a later rebuild", async (t) => {
  const restore = dom.install(); t.after(restore);
  const ce = document.createElement; document.createElement = (tag) => { const e = ce.call(document, tag); e.style.setProperty = function (k, v) { this[k] = v; }; e.scrollIntoView = () => {}; return e; };
  const { createPhoneTabs } = await imp("ui/phoneTabs.js");
  const picks = [];
  const p = createPhoneTabs({ onSelect: (id) => picks.push(id), onClose() {}, onAdd() {} });
  const m = mux([{ chats: ["t1", "t2", "t3"], active: "t1" }], "t1");
  p.update({ v2terms: terms, machines: [], mux: m }, "t1");
  p.el.querySelector("button.ptab-all").click();
  document.body.querySelector(".pts-row.on .pts-pick").click();
  assert.deepEqual(picks, [], "the showing chat: nothing to select");
  assert.equal(document.activeElement, p.el.querySelector(".ptab.on"), "the focus is on the showing chat's tab");
  const other = document.createElement("button"); document.body.append(other); other.focus();
  p.update({ v2terms: terms.map((x) => (x.id === "t3" ? { ...x, status: "needs_you" } : x)), machines: [], mux: m }, "t1");
  assert.equal(document.activeElement, other, "a later rebuild (a background status) does not pull the focus to the tab");
});
