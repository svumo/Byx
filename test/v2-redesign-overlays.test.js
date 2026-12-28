"use strict";
// R5 (spec 5.6 item 14): the overlays in web/src/components.js + components.css. Sheets and dialogs trap focus, close on Escape and the backdrop and give
// focus back; a menu opened over a sheet closes alone; the menu picker's keyboard (arrows, Home/End, type-ahead, Enter, Escape) and its select-like value
// and change event; popover placement flips at the screen edge; the toast stack keeps three, newest on top; the stylesheet has the overlay rules from tokens;
// no native <select> is left in web/src; and the overlays carry no trace of a private feature (spec 4).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const css = fs.readFileSync(path.join(ROOT, "web", "src", "components.css"), "utf8");
const withDom = (t) => { const restore = dom.install(); t.after(restore); return globalThis.document; };
const btn = (label) => { const b = document.createElement("button"); b.append(label); return b; };
const press = (k, init) => dom.key(document.activeElement, k, init);
const down = (el) => el.dispatchEvent(dom.makeEvent("pointerdown"));

test("sheet: dialog roles, focus starts in the body, Tab wraps both ways, Escape closes and focus goes back to the opener", async (t) => {
  withDom(t); const C = await imp("components.js");
  const opener = btn("Open"); document.body.append(opener); opener.focus();
  const input = document.createElement("input"), ok = btn("Add"), cancel = btn("Cancel");
  let closed = 0;
  const s = C.sheet({ title: "Add an SSH host", body: [input], foot: [ok, cancel], onClose: () => closed++ });
  const scrim = s.box.parentNode;
  assert.ok(scrim.classList.contains("ovl") && scrim.classList.contains("scrim"), "the scrim [.ovl]");
  assert.ok(s.box.classList.contains("sheet")); assert.equal(s.box.getAttribute("role"), "dialog"); assert.equal(s.box.getAttribute("aria-modal"), "true");
  const h2 = s.box.querySelector("h2"); assert.equal(s.box.getAttribute("aria-labelledby"), h2.getAttribute("id")); assert.equal(h2.textContent, "Add an SSH host");
  const x = s.box.querySelector(".sheet-x"); assert.equal(x.getAttribute("aria-label"), "Close");
  assert.equal(document.activeElement, input, "the first control after the close button");
  cancel.focus(); assert.ok(!press("Tab")); assert.equal(document.activeElement, x, "Tab past the last control wraps to the first");
  assert.ok(!press("Tab", { shiftKey: true })); assert.equal(document.activeElement, cancel, "Shift+Tab before the first wraps to the last");
  input.focus(); assert.ok(press("Tab"), "a Tab in the middle is left to the browser");
  assert.equal(C.openLayers(), 1);
  press("Escape");
  assert.equal(closed, 1); assert.ok(!document.body.contains(scrim)); assert.equal(document.activeElement, opener, "focus back on the opener"); assert.equal(C.openLayers(), 0);
});

test("sheet: a press on the backdrop closes it, a press inside does not; the X closes it; modal() is the same sheet", async (t) => {
  withDom(t); const C = await imp("components.js");
  const opener = btn("Open"); document.body.append(opener); opener.focus();
  const a = C.modal({ title: "Attach to this chat", body: btn("Pick") });
  assert.ok(a.box.classList.contains("modal") && a.box.classList.contains("sheet"), "old .modal hooks stay, the new .sheet look");
  down(a.box); assert.ok(document.body.contains(a.box), "inside: stays");
  down(a.box.parentNode); assert.ok(!document.body.contains(a.box), "backdrop: closes"); assert.equal(document.activeElement, opener);
  const b = C.sheet({ title: "Again", body: "words only" });
  assert.equal(document.activeElement, b.box.querySelector(".sheet-x"), "no control in the body: the close button takes focus");
  b.box.querySelector(".sheet-x").click(); assert.ok(!document.body.contains(b.box)); assert.equal(document.activeElement, opener);
});

test("layers: a menu opened from a sheet closes alone on Escape (focus back on its button), the next Escape closes the sheet", async (t) => {
  withDom(t); const C = await imp("components.js");
  const opener = btn("Host"); document.body.append(opener); opener.focus();
  const moveBtn = btn("Move to folder");
  const s = C.sheet({ title: "host-a", body: moveBtn });
  moveBtn.focus();
  const m = C.menu(moveBtn, [{ title: "Move to" }, { label: "Top", value: "" }, { label: "Work", value: "w" }], () => {});
  assert.equal(C.openLayers(), 2); assert.equal(document.activeElement.textContent, "Top", "the menu takes focus on its first item");
  press("Escape");
  assert.ok(!document.body.contains(m)); assert.ok(document.body.contains(s.box), "the sheet stays"); assert.equal(document.activeElement, moveBtn);
  press("Escape"); assert.ok(!document.body.contains(s.box)); assert.equal(document.activeElement, opener); assert.equal(C.openLayers(), 0);
});

test("menu: arrows wrap over the items (not titles or notes), Home/End, Enter picks; focus goes back to the anchor before onPick runs", async (t) => {
  withDom(t); const C = await imp("components.js");
  const anchor = btn("+"); document.body.append(anchor); anchor.focus();
  let picked = null, focusAtPick = null;
  const m = C.menu(anchor, [{ title: "Open beside" }, { label: "One", value: 1 }, { note: "a sentence" }, { label: "Two", value: 2, selected: true }, { label: "Three", value: 3 }], (it) => { picked = it.value; focusAtPick = document.activeElement; });
  assert.equal(m.getAttribute("role"), "menu"); assert.equal(document.activeElement.textContent, "Two", "starts on the chosen item");
  const at = () => document.activeElement.textContent;
  press("ArrowDown"); assert.equal(at(), "Three"); press("ArrowDown"); assert.equal(at(), "One", "wraps"); press("ArrowUp"); assert.equal(at(), "Three");
  press("Home"); assert.equal(at(), "One"); press("End"); assert.equal(at(), "Three");
  press("Enter"); assert.equal(picked, 3); assert.equal(focusAtPick, anchor); assert.ok(!document.body.contains(m)); assert.equal(C.openLayers(), 0);
  C.menu(anchor, [{ label: "A", value: "a" }], () => {}); down(document.body); assert.equal(C.openLayers(), 0, "a press outside closes it");
});

test("picker: a field button with listbox aria, the check on the chosen row, arrows, type-ahead, Enter picks (value + change), Escape leaves it", async (t) => {
  withDom(t); const C = await imp("components.js");
  const changes = [], seen = [];
  const p = C.picker({ label: "Type", name: "note-type", value: "b", options: [{ value: "a", label: "Apple" }, { value: "b", label: "Banana" }, { value: "g", label: "Grape" }, { value: "gu", label: "Guava" }], onChange: (v) => changes.push(v) });
  p.addEventListener("change", () => seen.push(p.value));
  document.body.append(p); p.focus();
  assert.ok(p.classList.contains("pkb")); assert.equal(p.getAttribute("type"), "button"); assert.equal(p.getAttribute("aria-haspopup"), "listbox");
  assert.equal(p.getAttribute("aria-expanded"), "false"); assert.equal(p.value, "b"); assert.equal(p.getAttribute("aria-label"), "Type: Banana");
  assert.equal(p.querySelector(".pkb-c").getAttribute("aria-hidden"), "true"); assert.match(p.textContent, /Banana▾$/);
  // open with ArrowDown: focus on the chosen row, which has the check
  press("ArrowDown");
  const list = document.body.querySelector(".pkm"); assert.ok(list, "the list is open");
  assert.equal(list.getAttribute("role"), "listbox"); assert.equal(list.getAttribute("aria-label"), "Type"); assert.equal(p.getAttribute("aria-expanded"), "true");
  const rows = list.querySelectorAll('[role="option"]'); assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.getAttribute("aria-selected")), ["false", "true", "false", "false"]);
  assert.deepEqual(rows.map((r) => !!r.querySelector(".pkm-ck svg")), [false, true, false, false], "a check on the chosen row only");
  assert.equal(document.activeElement, rows[1]);
  press("ArrowDown"); assert.equal(document.activeElement, rows[2]); press("ArrowUp"); press("ArrowUp"); assert.equal(document.activeElement, rows[0]);
  press("End"); assert.equal(document.activeElement, rows[3]); press("Home"); assert.equal(document.activeElement, rows[0]);
  press("g"); assert.equal(document.activeElement, rows[2], "type-ahead: the next row starting with g");
  press("u"); assert.equal(document.activeElement, rows[3], "typing on: 'gu' is Guava");
  press("Escape");
  assert.equal(document.body.querySelector(".pkm"), null); assert.equal(p.getAttribute("aria-expanded"), "false"); assert.equal(document.activeElement, p, "focus back on the field");
  assert.equal(p.value, "b"); assert.deepEqual(changes, [], "Escape changes nothing");
  // a click opens it, Enter picks
  p.click(); press("ArrowDown"); press("Enter");
  assert.equal(p.value, "g"); assert.deepEqual(changes, ["g"]); assert.deepEqual(seen, ["g"], "fires change like a select");
  assert.equal(p.getAttribute("aria-label"), "Type: Grape"); assert.equal(document.activeElement, p); assert.equal(C.openLayers(), 0);
  // picking the same value again is not a change; a second click on the field closes the open list
  p.click(); press("Enter"); assert.deepEqual(changes, ["g"]);
  p.click(); p.click(); assert.equal(document.body.querySelector(".pkm"), null);
  p.setValue("a"); assert.equal(p.value, "a"); assert.equal(p.getAttribute("aria-label"), "Type: Apple"); assert.deepEqual(changes, ["g"], "setValue fires nothing");
  const off = C.picker({ label: "Provider", options: [{ value: "x", label: "X" }], value: "x", disabled: true }); off.click(); assert.equal(C.openLayers(), 0, "a disabled picker does not open");
  const none = C.picker({ label: "Folder", options: [], placeholder: "Pick a folder" }); assert.ok(none.querySelector(".pkb-ph")); assert.equal(none.getAttribute("aria-label"), "Folder: Pick a folder");
});

test("dialog [.ndlg]: title bar, icon tile, buttons; a warning is an alertdialog that starts on the way out; confirmDialog resolves", async (t) => {
  withDom(t); const C = await imp("components.js");
  const opener = btn("Quit"); document.body.append(opener); opener.focus();
  let ran = 0;
  const d = C.dialog({ title: "Quit", kind: "w", text: "3 chats are running.\n\nQuit stops them.", actions: [{ label: "Quit", warn: true, onClick: () => ran++ }, { label: "Cancel" }] });
  assert.ok(d.box.classList.contains("ndlg")); assert.equal(d.box.getAttribute("role"), "alertdialog");
  assert.ok(d.box.querySelector(".ndt")); assert.ok(d.box.querySelector(".ndi.w svg")); assert.equal(d.box.querySelectorAll(".ndb p").length, 2);
  const bs = d.box.querySelectorAll(".ndf button"); assert.ok(bs[0].classList.contains("warn")); assert.equal(document.activeElement, bs[1], "Cancel first on a warning");
  bs[0].click(); assert.equal(ran, 1); assert.ok(!document.body.contains(d.box)); assert.equal(document.activeElement, opener);
  const info = C.dialog({ title: "Update", text: "It is up to date.", kind: "ok" });
  assert.equal(info.box.getAttribute("role"), "dialog"); assert.ok(info.box.querySelector(".ndi.ok")); assert.equal(document.activeElement.textContent, "OK"); press("Escape");
  const yes = C.confirmDialog({ title: "Remove", text: "Remove it?", confirm: "Remove", warn: true });
  document.body.querySelector(".ndf button").click(); assert.equal(await yes, true);
  const no = C.confirmDialog({ title: "Remove", text: "Remove it?" }); press("Escape"); assert.equal(await no, false);
  const no2 = C.confirmDialog({ title: "Remove", text: "Remove it?" }); down(document.body.querySelector(".ovl")); assert.equal(await no2, false, "the backdrop is a no");
  assert.equal(C.openLayers(), 0); assert.equal(document.activeElement, opener);
});

test("popover [.pop]: anchored, focus inside, Escape and a press outside close it and focus returns to the anchor", async (t) => {
  withDom(t); const C = await imp("components.js");
  const plus = btn("+"); document.body.append(plus); plus.focus();
  const go = btn("Create new chat");
  const p = C.popover(plus, [go, btn("Open")], { label: "Attach a chat" });
  assert.ok(p.el.classList.contains("pop")); assert.equal(p.el.getAttribute("role"), "dialog"); assert.equal(p.el.getAttribute("aria-label"), "Attach a chat");
  assert.equal(document.activeElement, go); assert.ok(p.el.dataset.side);
  press("Escape"); assert.ok(!document.body.contains(p.el)); assert.equal(document.activeElement, plus);
  const q = C.popover(plus, btn("x")); down(document.body); assert.ok(!document.body.contains(q.el)); assert.equal(C.openLayers(), 0);
});

test("placeBox: below by default, above when the room is above (it flips), right-aligned at the right edge, 8px from every edge", async () => {
  const { placeBox } = await imp("components.js");
  const r = (left, top, w = 30, hh = 30) => ({ left, top, right: left + w, bottom: top + hh });
  let p = placeBox(r(100, 100), 200, 300, 1280, 800); assert.deepEqual([p.side, p.top, p.left, p.maxHeight, p.align], ["bottom", 136, 100, 300, "start"]);
  p = placeBox(r(100, 700), 200, 300, 1280, 800); assert.equal(p.side, "top", "flips above near the bottom"); assert.equal(p.top, 700 - 300 - 6);
  p = placeBox(r(100, 500), 200, 60, 1280, 800, 6, true); assert.equal(p.side, "top", "asked to stand above: also when it would fit below"); assert.equal(placeBox(r(100, 60), 200, 60, 1280, 800, 6, true).side, "bottom", "no room above");
  p = placeBox(r(1200, 100, 40), 340, 200, 1280, 800); assert.equal(p.align, "end"); assert.equal(p.left, 1240 - 340, "its right edge on the anchor's");
  p = placeBox(r(4, 100), 380, 200, 390, 844); assert.equal(p.left, 8, "never closer than 8px");
  p = placeBox(r(100, 30), 200, 2000, 1280, 400); assert.equal(p.side, "bottom"); assert.equal(p.maxHeight, 400 - 60 - 14, "a tall box shrinks to the room");
});

test("toastStack: newest on top, three at most, a low-priority toast goes first, the same id replaces", async (t) => {
  withDom(t); const C = await imp("components.js");
  const s = C.toastStack({ label: "Notifications from Servers" });
  assert.ok(s.el.classList.contains("mtoasts")); assert.equal(s.el.getAttribute("role"), "region"); assert.equal(s.el.getAttribute("aria-live"), "polite");
  const t1 = C.toast({ from: "Studio", title: "a needs you", onDismiss: () => s.drop("a") });
  s.push("a", t1); s.push("n", C.toast({ from: "Studio", title: "Can't start", text: "refused", note: true }), { low: true }); s.push("b", C.toast({ title: "b" })); 
  assert.deepEqual(s.ids(), ["b", "n", "a"]); assert.equal(s.el.children[0].textContent, "b", "newest on top");
  s.push("c", C.toast({ title: "c" })); assert.deepEqual(s.ids(), ["c", "b", "a"], "the notice made room first");
  s.push("d", C.toast({ title: "d" })); assert.deepEqual(s.ids(), ["d", "c", "b"]); assert.equal(s.el.children.length, 3);
  s.push("b", C.toast({ title: "b again" })); assert.deepEqual(s.ids(), ["b", "d", "c"]);
  const n = C.toast({ title: "x", note: true }); assert.equal(n.getAttribute("role"), "status"); assert.ok(n.classList.contains("mtoast--note"));
  t1.querySelector(".mtoast-x").click(); assert.deepEqual(s.ids(), ["b", "d", "c"], "a gone toast's X does nothing"); s.clear(); assert.equal(s.el.children.length, 0);
});

test("the stylesheet: a rule for every overlay class, sheet 460px with 16px margins, radius and depth from tokens, 44px on touch", () => {
  for (const c of ["ovl", "sheet", "sheet-head", "sheet-body", "sheet-foot", "sheet-x", "ndlg", "ndt", "ndt-t", "ndt-x", "ndb", "ndi", "ndf", "pop", "pkb", "pkb-v", "pkb-l", "pkb-ph", "pkb-c", "pkm-ck", "mtoasts", "mtoast", "mtoast-r1", "mtoast-x", "mtoast-t", "mtoast-row", "mtoast-p", "mtoast--note", "lb", "lb-bar", "lb-btn"])
    assert.match(css, new RegExp("\\." + c + "[\\s,{:.\\[]"), "." + c);
  assert.match(css, /\.scrim, \.ovl \{[^}]*background: var\(--scrim\)[^}]*padding: max\(16px, env\(safe-area-inset-top, 0px\)\) 16px 16px/);
  assert.match(css, /\.modal, \.sheet \{[^}]*width: min\(460px, 100%\)[^}]*border-radius: var\(--r-l\)[^}]*box-shadow: var\(--sh-sheet\)/);
  assert.match(css, /\.pop \{[^}]*width: min\(340px[^}]*box-shadow: var\(--sh-pop\)/); assert.match(css, /\.menu \{[^}]*box-shadow: var\(--sh-pop\)/);
  assert.match(css, /\.ndlg \{[^}]*box-shadow: var\(--sh-pop\)/); assert.match(css, /\.mtoast \{[^}]*box-shadow: var\(--sh-pop\)/); assert.match(css, /\.lb-bar \{[^}]*box-shadow: var\(--sh-pop\)/);
  assert.match(css, /@media \(max-width: 899px\) \{[^@]*\n  \.pkb \{ min-height: 44px; \}/);
  assert.match(css, /@media \(max-width: 899px\) \{[^@]*\.mtoast-x, \.ndt-x \{ min-height: 44px; min-width: 44px;/);
  const overlayCss = css.slice(css.indexOf("/* Overlays (spec 5.6 item 14"), css.indexOf("@media (max-width: 899px) {\n  .btn"));
  assert.ok(overlayCss.length > 500); assert.doesNotMatch(overlayCss, /#[0-9a-f]{3,8}\b|rgba?\(/i, "colours only from tokens");
  const side = fs.readFileSync(path.join(ROOT, "web", "src", "sidebar.css"), "utf8"); assert.doesNotMatch(side, /\.mtoasts? \{/, "the toast rules moved to components.css");
});

test("no native <select> is left in web/src: the menu picker is the one picker", () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".js") ? [path.join(d, e.name)] : []));
  const hits = walk(path.join(ROOT, "web", "src")).filter((f) => /h\(\s*"select"/.test(fs.readFileSync(f, "utf8")));
  assert.deepEqual(hits.map((f) => path.relative(ROOT, f)), []);
  for (const f of ["ui/providers.js", "ui/claudeMemory.js"]) assert.match(fs.readFileSync(path.join(ROOT, "web", "src", f), "utf8"), /picker\(\{ options:/, f);
});

test("the lightbox keeps its behaviour: window-level keys first, Tab kept in its bar, focus back on close; the frame is the overlays' bar", () => {
  const src = fs.readFileSync(path.join(ROOT, "web", "src", "ui", "lightbox.js"), "utf8");
  assert.match(src, /window\.addEventListener\("keydown", key, true\)/); assert.match(src, /e\.key === "Tab"/); assert.match(src, /returnTo\.focus\(\)/);
  assert.match(css, /\.lb \{[^}]*z-index: 60/, "above the sheet scrim (40) and the menus (50)");
});

test("private gate (spec 4): a sheet, a dialog, a picker and a toast show no trace of a private feature", async () => {
  for (const ctx of [gate.CTX.publicServer, gate.CTX.publicDesktop]) {
    const r = await gate.render(async () => {
      const C = await imp("components.js");
      const wrap = document.createElement("div");
      const s = C.sheet({ title: "Add an SSH host", body: C.picker({ label: "Folder", options: [{ value: "", label: "Top" }] }), foot: btn("Add") });
      const d = C.dialog({ title: "Remove host", text: "Remove it from the list?" });
      const st = C.toastStack(); st.push("a", C.toast({ from: "Studio", title: "demo needs you" }));
      wrap.append(s.box, d.box, st.el);
      d.close(); s.close();
      return wrap;
    }, ctx);
    await gate.assertNoTrace(r, "overlays", ctx);
    assert.match(r.text, /Add an SSH host/);
  }
});
