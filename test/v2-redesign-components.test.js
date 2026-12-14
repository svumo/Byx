"use strict";
// R4 (spec 5.6 items 3 to 11, 15, 16): the shared primitives in web/src/components.js + components.css. Builders (classes, roles, aria), segmented keyboard
// (group and tablist: arrows, Home/End), buttons (new and older variant names), the stylesheet has a rule for every class the builders emit, colours only from
// tokens, 44px touch rules, and WCAG AA text contrast of the pills, banners, callouts and buttons measured on the token colours in both themes.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const css = fs.readFileSync(path.join(ROOT, "web", "src", "components.css"), "utf8");
const withDom = (t) => { const restore = dom.install(); t.after(restore); return globalThis.document; };
const cls = (el) => el.className.split(/\s+/).filter(Boolean);

test("pill(state, text?): one class per state, the default word, older status names map on", async (t) => {
  withDom(t); const { pill } = await imp("components.js");
  const want = { run: ["p-run", "Working"], need: ["p-need", "Needs you"], err: ["p-err", "Failed"], idle: ["p-idle", "Idle"], info: ["p-info", "Ready"] };
  for (const [s, [c, w]] of Object.entries(want)) { const p = pill(s); assert.deepEqual(cls(p), ["pill", c]); assert.equal(p.textContent, w); assert.equal(p.localName, "span"); }
  assert.equal(pill("run", "3 working").textContent, "3 working");
  for (const [old, c] of [["running", "p-run"], ["needs", "p-need"], ["failed", "p-err"], ["stopped", "p-idle"], ["ready", "p-info"], ["done", "p-info"], ["nonsense", "p-idle"]]) assert.ok(pill(old).classList.contains(c), old);
});

test("tags: tag, picker tag (a button ending in a caret), warning tag, ptag, loc (off), acct", async (t) => {
  withDom(t); const { tag, ptag, loc, acct } = await imp("components.js");
  const plain = tag("Opus"); assert.equal(plain.localName, "span"); assert.deepEqual(cls(plain), ["tag"]);
  let picked = 0; const pick = tag("Pick a folder", { warn: true, onClick: () => picked++ });
  assert.equal(pick.localName, "button"); assert.deepEqual(cls(pick), ["tag", "pick"]); assert.equal(pick.getAttribute("type"), "button"); assert.equal(pick.getAttribute("aria-haspopup"), "menu");
  assert.match(pick.textContent, /▾$/); assert.equal(pick.querySelector(".tag-v").getAttribute("aria-hidden"), "true"); pick.click(); assert.equal(picked, 1);
  const p = ptag("demo-app", "var(--pc3)"); assert.deepEqual(cls(p), ["ptag"]); assert.equal(p.querySelector("i").style.background, "var(--pc3)"); assert.equal(p.textContent, "demo-app");
  assert.equal(ptag("demo-app", null, { onClick() {} }).localName, "button");
  const on = loc("work"), off = loc("work", { off: true });
  assert.deepEqual(cls(on), ["loc"]); assert.deepEqual(cls(off), ["loc", "off"]); assert.match(off.getAttribute("title"), /not connected/); assert.ok(on.querySelector("svg"), "server icon");
  const a = acct("alice", "#123456"); assert.deepEqual(cls(a), ["acct"]); assert.equal(a.textContent, "alice"); assert.equal(a.querySelector("i").getAttribute("aria-hidden"), "true");
});

test("segmented (group form): role=group, aria-pressed, the chosen one marked on, click and arrows/Home/End move focus, Enter/Space choose (native button)", async (t) => {
  const doc = withDom(t); const { segmented } = await imp("components.js"); const { key } = dom;
  const seen = []; const s = segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }, { value: "ask", label: "Ask" }], value: "agent", onChange: (v) => seen.push(v), label: "Mode" });
  assert.equal(s.getAttribute("role"), "group"); assert.equal(s.getAttribute("aria-label"), "Mode"); assert.deepEqual(cls(s), ["seg"]);
  const b = () => s.children; assert.deepEqual(b().map((x) => x.getAttribute("aria-pressed")), ["true", "false", "false"]); assert.ok(b()[0].classList.contains("on"));
  assert.ok(b().every((x) => x.getAttribute("type") === "button" && x.getAttribute("role") === null));
  b()[1].click(); assert.deepEqual(seen, ["plan"]); assert.deepEqual(b().map((x) => x.getAttribute("aria-pressed")), ["false", "true", "false"]);
  b()[1].click(); assert.deepEqual(seen, ["plan"], "clicking the chosen one again does not fire");
  b()[1].focus(); key(b()[1], "ArrowRight"); assert.equal(doc.activeElement, b()[2], "arrow moves focus"); assert.deepEqual(seen, ["plan"], "in a group arrows only move");
  key(b()[2], "ArrowRight"); assert.equal(doc.activeElement, b()[0], "wraps"); key(b()[0], "End"); assert.equal(doc.activeElement, b()[2]); key(b()[2], "Home"); assert.equal(doc.activeElement, b()[0]);
  key(b()[0], "ArrowLeft"); assert.equal(doc.activeElement, b()[2]);
  s.setValue("ask"); assert.equal(b()[2].getAttribute("aria-pressed"), "true");
});

test("segmented (tablist form): role=tablist, tabs with aria-selected and roving tabindex, arrows/Home/End choose and focus, aria-controls, full width", async (t) => {
  const doc = withDom(t); const { segmented } = await imp("components.js"); const { key } = dom;
  const seen = []; const s = segmented({ tabs: true, full: true, label: "Details", controls: (v) => "panel-" + v,
    options: ["Context", "Files", "Browser", "Terminals", "Process"].map((l) => ({ value: l.toLowerCase(), label: l })), value: "files", onChange: (v) => seen.push(v) });
  assert.equal(s.getAttribute("role"), "tablist"); assert.deepEqual(cls(s), ["seg", "seg--full"]);
  const b = () => s.children;
  assert.ok(b().every((x) => x.getAttribute("role") === "tab" && x.getAttribute("aria-pressed") === null));
  assert.deepEqual(b().map((x) => x.getAttribute("aria-selected")), ["false", "true", "false", "false", "false"]);
  assert.deepEqual(b().map((x) => x.getAttribute("tabindex")), ["-1", "0", "-1", "-1", "-1"], "one tab stop");
  assert.equal(b()[0].getAttribute("aria-controls"), "panel-context");
  key(b()[1], "ArrowRight"); assert.deepEqual(seen, ["browser"]); assert.equal(doc.activeElement.textContent, "Browser"); assert.equal(b()[2].getAttribute("tabindex"), "0");
  key(doc.activeElement, "End"); assert.deepEqual(seen, ["browser", "process"]); assert.equal(doc.activeElement.textContent, "Process");
  key(doc.activeElement, "ArrowRight"); assert.equal(doc.activeElement.textContent, "Context", "wraps to the first");
  key(doc.activeElement, "ArrowLeft"); key(doc.activeElement, "Home"); assert.equal(doc.activeElement.textContent, "Context"); assert.deepEqual(seen.slice(-1), ["context"]);
  const ev = dom.makeEvent("keydown", { key: "a" }); doc.activeElement.dispatchEvent(ev); assert.equal(ev.defaultPrevented, false, "other keys pass through");
});

test("buttons: pri, warn, ghost, sm, xs and the older primary / danger / ghost names; send; armedButton keeps its classes", async (t) => {
  withDom(t); const { button, sendButton, armedButton } = await imp("components.js");
  assert.deepEqual(cls(button("Save", { variant: "pri" })), ["btn", "pri"]);
  assert.deepEqual(cls(button("Terminate", { variant: "warn", size: "sm" })), ["btn", "warn", "sm"]);
  assert.deepEqual(cls(button("x", { size: "xs" })), ["btn", "xs"]);
  assert.deepEqual(cls(button("Go", { variant: "primary" })), ["btn", "btn--primary"], "older callers keep their class");
  assert.deepEqual(cls(button("Cancel", { variant: "ghost" })), ["btn", "btn--ghost"]);
  assert.deepEqual(cls(button("Remove", { variant: "danger" })), ["btn", "btn--danger"]);
  const d = button("Off", { disabled: true }); assert.equal(d.hasAttribute("disabled"), true);
  let n = 0; const s = sendButton({ onClick: () => n++ }); assert.deepEqual(cls(s), ["send"]); assert.equal(s.getAttribute("aria-label"), "Send"); assert.ok(s.querySelector("svg")); s.click(); assert.equal(n, 1);
  const a = armedButton({ label: "Stop", onConfirm() {} }); assert.equal(a.className, "btn btn--danger"); a.click(); assert.equal(a.className, "btn btn--armed");
  // hovered, an armed button keeps its red: .btn:hover alone painted --bg2 under the dark --on-err text (black on black)
  assert.match(css, /\.btn--armed:hover\s*\{[^}]*background:\s*var\(--err\)/);
});

test("card, item, kv, sec, callout, banner, empty, sbEmpty, meter, topbar: classes, roles, aria", async (t) => {
  withDom(t); const C = await imp("components.js");
  assert.deepEqual(cls(C.card("x")), ["card"]); assert.deepEqual(cls(C.card([], { current: true, list: true })), ["card", "list", "current"]);
  const li = C.item("Notifications", "When a chat needs you", C.button("Change")); assert.deepEqual(cls(li), ["li"]);
  assert.equal(li.querySelector("b").textContent, "Notifications"); assert.equal(li.querySelector("small").textContent, "When a chat needs you"); assert.ok(li.querySelector(".btn"));
  assert.equal(C.item("Only a title").querySelector("small"), null);
  const k = C.kv([["Model", "Opus"], ["Folder", "~/demo-app"]]); assert.equal(k.localName, "dl"); assert.deepEqual(k.children.map((c) => c.localName), ["dt", "dd", "dt", "dd"]);
  const s = C.sec("Accounts", C.button("Add")); assert.deepEqual(cls(s), ["sec"]); assert.equal(s.querySelector(".ln").getAttribute("aria-hidden"), "true"); assert.ok(s.querySelector(".btn"));
  const ci = C.callout({ title: "Link a Server", text: "Reach your chats from here.", action: C.button("Link") }); assert.deepEqual(cls(ci), ["callout"]); assert.equal(ci.getAttribute("role"), null);
  const cw = C.callout({ title: "A desktop app wants to link", warn: true }); assert.deepEqual(cls(cw), ["callout", "w"]); assert.equal(cw.getAttribute("role"), "alert"); assert.equal(cw.querySelector(".ic").getAttribute("aria-hidden"), "true");
  const kinds = { e: ["banner e", "alert", "e"], need: ["banner", "status", "need"], i: ["banner i", "status", "i"], n: ["banner n", "status", "n"], error: ["banner e", "alert", "e"], stopped: ["banner n", "status", "n"] };
  for (const [k, [c, role, dk]] of Object.entries(kinds)) { const b = C.banner(k, "Lead", "text"); assert.equal(b.className, c, k); assert.equal(b.getAttribute("role"), role, k); assert.equal(b.dataset.kind, dk, k); }
  const two = C.banner("e", "Stopped", "It ended.", [C.button("Restart"), C.button("Close"), C.button("third")]); assert.equal(two.querySelectorAll(".btn").length, 2, "one or two buttons");
  assert.equal(two.querySelector(".bt b").textContent, "Stopped");
  const em = C.empty({ title: "No chats yet", text: "Start one.", action: C.button("New chat", { variant: "pri" }) }); assert.deepEqual(cls(em), ["empt"]); assert.equal(em.querySelector("p").textContent, "Start one.");
  assert.equal(C.sbEmpty("Nothing here").className, "sbe");
  const m = C.meter(82, { label: "Context" }); assert.equal(m.getAttribute("role"), "meter"); assert.equal(m.getAttribute("aria-valuenow"), "82"); assert.equal(m.getAttribute("aria-label"), "Context: 82% used"); assert.ok(m.classList.contains("meter--warn"));
  assert.equal(C.meter(140).getAttribute("aria-valuenow"), "100"); assert.ok(C.meter(95, { small: true }).classList.contains("meter--hot"));
  const hd = C.topbar({ title: "Settings", sub: "General" }, C.button("Save")); assert.deepEqual(cls(hd), ["hd"]); assert.equal(hd.localName, "header");
  assert.equal(hd.querySelector("h2").textContent, "Settings"); assert.equal(hd.querySelector(".sub").textContent, "General"); assert.ok(hd.querySelector(".acts .btn"));
  assert.equal(hd.children[0].getAttribute("aria-label"), "Open sidebar", "menu button first");
  const old = C.topbar("Fleet", C.button("Stop all")); assert.deepEqual(cls(old), ["chat-head"], "string form keeps today's header"); assert.ok(old.querySelector(".grow"));
});

test("components.css has a rule for every class the builders emit, uses only token colours, and keeps the 44px touch rules", () => {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const c of ["pill", "p-run", "p-need", "p-err", "p-idle", "p-info", "tag", "pick", "tag-v", "tag-l", "ptag", "loc", "off", "acct", "seg", "seg--full", "on", "btn", "pri", "warn", "ghost", "sm", "xs", "send",
    "card", "list", "current", "li", "li-t", "kv", "sec", "ln", "callout", "w", "ic", "callout-t", "banner", "banner-ic", "bt", "e", "i", "n", "empt", "sbe", "hd", "hd-t", "sub", "acts", "meter", "meter--warn", "meter--hot", "meter--sm",
    "btn--primary", "btn--ghost", "btn--danger", "btn--armed", "btn--sm", "pill--running", "pill--idle", "pill--needs", "pill--failed", "pill--ok", "pill--count"])
    assert.match(body, new RegExp("\\." + c.replace(/-/g, "\\-") + "(?![\\w-])"), "." + c + " has a rule");
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(body), "no colour literal in components.css (colours live in tokens.css)");
  const touch = body.slice(body.indexOf("@media (max-width: 899px) {"));
  assert.match(touch, /\.btn, \.iconbtn, \.chip, \.menu button, \.field \{ min-height: 44px; \}/);
  assert.match(touch, /\.send \{ width: 44px; height: 44px; \}/);
  assert.match(touch, /button\.tag::after, button\.ptag::after \{ content: ""; position: absolute; inset: -12px -2px; \}/);
  assert.match(body, /\.seg button\[aria-selected="true"\]/, "tablist form styled as chosen");
  assert.match(body, /\.btn\[disabled\], \.send\[disabled\] \{ opacity: \.6;/);
});

// ---- contrast on the token colours (spec 5.1 and 3: 4.5:1 for text) ----
const tokens = fs.readFileSync(path.join(ROOT, "web", "src", "tokens.css"), "utf8");
const block = (start) => { const i = tokens.indexOf(start); return tokens.slice(i, tokens.indexOf("}", i)); };
const vars = (b) => Object.fromEntries([...b.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]));
const DARK = vars(block(":root {")), LIGHT = { ...DARK, ...vars(block(':root[data-theme="light"] {')) };
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** a colour expression of components.css: var(--x) or color-mix(in srgb, var(--a) p%, var(--b)) */
function resolve(expr, T) {
  const m = /^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, var\((--[\w-]+)\)\)$/.exec(expr);
  if (m) { const a = rgb(T[m[1]]), b = rgb(T[m[3]]), p = +m[2] / 100; return a.map((v, i) => v * p + b[i] * (1 - p)); }
  const v = /^var\((--[\w-]+)\)$/.exec(expr); assert.ok(v && T[v[1]], "token colour " + expr); return rgb(T[v[1]]);
}
const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** color and background of a rule, read from components.css */
function ruleColours(sel) {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const i = body.indexOf(sel + " {"); assert.ok(i >= 0, "rule " + sel); const r = body.slice(i, body.indexOf("}", i));
  const get = (p) => { const m = new RegExp("(?:^|[ ;{])" + p + ": ([^;]+);").exec(r); return m ? m[1].trim() : null; };
  return { fg: get("color"), bg: get("background") };
}

test("WCAG AA: pills, banners, callout text, warn and primary buttons keep 4.5:1 on their tint in dark and light", () => {
  const cases = [
    ...[".p-run, .pill--running, .pill--count", ".p-need, .pill--needs", ".p-err, .pill--failed", ".p-idle, .pill--idle", ".p-info, .pill--ok"].map((s) => ({ s, ...ruleColours(s) })),
    { s: ".banner (needs you)", ...ruleColours(".banner[data-kind]") },
    { s: ".banner.e", ...ruleColours(".banner[data-kind].e") }, { s: ".banner.i", ...ruleColours(".banner[data-kind].i") }, { s: ".banner.n", ...ruleColours(".banner[data-kind].n") },
    { s: ".banner lead on needs you", fg: "var(--tx)", bg: "var(--warnbg)" }, { s: ".banner text on needs you", fg: "var(--tx2)", bg: "var(--warnbg)" },
    { s: ".banner text on error", fg: "var(--tx2)", bg: "var(--errbg)" }, { s: ".banner text on info", fg: "var(--tx2)", bg: "var(--infobg)" }, { s: ".banner text on stopped", fg: "var(--tx2)", bg: "var(--bg2)" },
    { s: ".callout text", fg: "var(--tx2)", bg: "var(--infobg)" }, { s: ".callout.w text", fg: "var(--tx2)", bg: "var(--warnbg)" },
    { s: ".btn.warn", ...ruleColours(".btn.warn") }, { s: ".btn.pri", fg: "var(--on-acc)", bg: "var(--acc)" },
    { s: ".tag", fg: "var(--tx2)", bg: "var(--bg2)" }, { s: ".tag.pick", ...ruleColours(".tag.pick") }, { s: ".loc.off on a card", fg: "var(--tx3)", bg: "var(--bg1)" },
  ];
  const report = [];
  for (const c of cases) for (const [theme, T] of [["dark", DARK], ["light", LIGHT]]) {
    const r = ratio(resolve(c.fg, T), resolve(c.bg, T)); report.push(c.s + " " + theme + " " + r.toFixed(2));
    assert.ok(r >= 4.5, c.s + " in " + theme + ": " + r.toFixed(2) + ":1 (" + c.fg + " on " + c.bg + ")");
  }
  assert.ok(report.length >= 40);
});
