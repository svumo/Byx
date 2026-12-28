// Crosstalk: the one screen part behind Settings > Crosstalk and, in a short form, the first run's card and the short list's row (ui/firstRun.js).
// Opening it asks only the engine's memory (GET); claude runs when a button is pressed. Everything the engine sends goes in as text.
// A change runs on in the engine: the page reads GET until it ends, so no request stays open for it.
import { h, clear } from "../lib/dom.js";
import { button, switchEl, sec, item, menu, confirmDialog } from "../components.js";
import { icon } from "../lib/icons.js";
import { getJson, postJson } from "../lib/socket.js";
import { byxText } from "../lib/brand.js";
import { URL_, SETTINGS_ROUTE, TITLE, BRIEF, DETAILS, BILLED, GUARD_LABEL, GUARD_TEXT, GUARD_NEW, WORKING, stateLine, guardNote, changeText, isChanging, waitIdle, runChanges, isLater, setLater } from "../lib/crosstalk.js";

/** short: the first run's form (it can be put off, and links to Settings). onChange(): it appeared or went. */
export function createCrosstalkPanel({ short = false, nav = (hash) => { location.hash = hash; }, onChange = () => {} } = {}) {
  let v = null, busy = false, note = "", later = false, open = false, asked = false, more = false, checking = false;
  const results = new Map();
  const el = h("div", { class: "ct" + (short ? " ct--short" : " grp") });
  let asRow = false;
  let want = "";      // data-ct of the control that gets the focus back once a redraw lets it

  const hidden = () => short && (later || isLater() || !v || v.access === "read");
  async function load() {
    asked = true;
    const was = hidden(), r = await getJson(URL_);
    if (r && r.ok && Array.isArray(r.accounts)) v = r; else if (!v && !short) note = "This engine has no Crosstalk support.";
    draw(); if (was !== hidden()) onChange();
    if (!busy && v && v.access !== "read" && isChanging(v)) {      // opened while a change runs
      busy = true; results.clear(); open = true; draw();
      await waitIdle({ view: v, ...engine });
      busy = false; draw();
    }
  }
  const see = (next) => { v = next; draw(); };
  const engine = { get: () => getJson(URL_), wait: () => new Promise((r) => setTimeout(r, 1000)), onView: see };

  async function send(body) {
    const r = await postJson(URL_, body);
    if (r && r.ok) { v = r; return r; }
    return { failed: r && r.lost ? "The connection dropped. Press Check again." : (r && r.error) || "That did not work." };
  }
  async function check() {
    if (busy) return;
    busy = true; note = ""; checking = true; open = true; results.clear(); draw();
    const r = await send({ op: "check" });
    busy = false; checking = false; note = r.failed || ""; draw();
  }
  async function change(op, ids) {
    if (busy) return;
    busy = true;
    await runChanges({
      op, ids, view: v, post: (body) => postJson(URL_, body), ...engine,
      onStart: (id) => { results.set(id, { text: WORKING }); draw(); },
      onDone: (id, out) => { results.set(id, out.change ? changeText(out.change, v.folder) : { text: out.failed, bad: true }); },
    });
    busy = false; draw();
  }
  async function remove(a) {
    const yes = await confirmDialog({ title: "Remove Crosstalk from " + a.label + "?", confirm: "Remove", warn: true,
      text: [h("p", null, "The plugin is removed from this account only. Messages and settings stay in " + v.folder + ".")] });
    want = "menu:" + a.id;
    if (yes) change("remove", [a.id]); else draw();
  }
  async function guard(a, on) {
    if (busy) return;
    busy = true; draw();
    const r = await send({ op: "guard", id: a.id, on });
    busy = false; if (r.failed) results.set(a.id, { text: r.failed, bad: true }); else results.delete(a.id);
    draw();
  }

  const key = (name, node) => { node.dataset.ct = name; return node; };
  const btn = (name, label, onClick, o = {}) => key(name, button(label, { ...o, disabled: busy, onClick: () => { want = name; onClick(); } }));
  const link = (name, label, onClick) => key(name, h("button", { class: "linkbtn", type: "button", disabled: busy, onClick: () => { want = name; onClick(); } }, label));
  const p = (text, cls = "ct-p") => h("p", { class: cls }, ...byxText(text));

  function guardSwitch(a) {
    const g = a.guard;
    if (!g || g.scope === "shared") return null;
    const sw = switchEl({ checked: g.state !== "off", label: GUARD_LABEL + " for " + a.label, onChange: (on) => { want = "guard:" + a.id; guard(a, on); } });
    sw.disabled = busy || !!g.locked;
    return h("span", { class: "ct-guard" }, h("span", { "aria-hidden": "true" }, GUARD_LABEL), key("guard:" + a.id, sw));
  }
  function menuBtn(a) {
    const b = key("menu:" + a.id, h("button", { class: "iconbtn", type: "button", disabled: busy, "aria-haspopup": "menu", "aria-label": "Update or remove Crosstalk for " + a.label, title: "Update or remove" }, icon("dots", 17)));
    b.addEventListener("click", () => menu(b, [a.version ? { title: "Version " + a.version } : null, { id: "update", label: "Update" }, { id: "remove", label: "Remove" }].filter(Boolean), (it) => { want = "menu:" + a.id; if (it.id === "update") change("update", [a.id]); else remove(a); }));
    return b;
  }

  // One line per account: its name, what is there, and what can be done. The first run only installs: the guard and the menu are in Settings.
  function accountRow(a) {
    const c = a.change && !a.change.replaced ? a.change : null, result = results.get(a.id) || (c ? (c.running ? { text: WORKING } : changeText(c, v.folder)) : null);
    const words = [stateLine(a), a.billed && a.state === "not_installed" ? BILLED : "", short ? "" : guardNote(a.guard)].filter(Boolean).join(" · ");
    const acts = a.state === "not_installed" ? [btn("install:" + a.id, "Install", () => change("install", [a.id]))]
      : a.state !== "installed" || short ? []
      : [guardSwitch(a), a.guard && a.guard.scope === "shared" ? btn("update:" + a.id, "Update", () => change("update", [a.id])) : null, menuBtn(a)];
    const row = item(a.label, [...byxText(words), result && !result.bad ? h("span", { role: "status" }, " · " + result.text) : null], h("div", { class: "ct-acts" }, ...acts));
    if (result && result.bad) row.querySelector(".li-t").append(h("small", { class: "ct-bad", role: "status" }, result.text));
    row.classList.add("ct-acc"); row.dataset.account = a.id;
    return row;
  }

  function parts() {
    const checked = !!(v && v.checkedAt), rows = checked ? v.accounts : [];
    const toInstall = rows.filter((a) => a.state === "not_installed");
    const moreBtn = btn("more", more ? "Less" : "More", () => { more = !more; draw(); }, { variant: "ghost" });
    moreBtn.setAttribute("aria-expanded", String(more));
    const head = item(TITLE, byxText(BRIEF), h("div", { class: "ct-acts" },
      moreBtn,
      short ? btn("later", "Not now", () => { setLater(); later = true; want = ""; draw(); onChange(); }, { variant: "ghost" }) : null,
      !checked ? btn("check", checking ? "Checking…" : "Set up", check, { variant: "primary" })
        : toInstall.length > 1 ? btn("all", "Install in all accounts", () => change("install", toInstall.map((a) => a.id)), { variant: "primary" }) : null));
    head.classList.add("ct-head");
    if (more) head.querySelector(".li-t").append(h("ul", { class: "ct-more" }, ...DETAILS.map((t) => h("li", null, ...byxText(t)))));
    const guards = !short && rows.some((a) => a.guard && a.guard.scope !== "shared");
    return [
      head,
      ...rows.map(accountRow),
      note ? h("div", { class: "li" }, h("small", { class: "ct-bad", role: "status" }, note)) : null,
      checked ? h("div", { class: "li ct-foot" },
        h("small", null, guards ? GUARD_TEXT + (v.setup === "new" ? " " + GUARD_NEW : "") : short ? "Change this any time in " : "",
          short ? h("a", { class: "linkbtn", href: SETTINGS_ROUTE, onClick: (e) => { e.preventDefault(); nav(SETTINGS_ROUTE); } }, "Settings › Crosstalk") : null),
        link("check", checking ? "Checking…" : "Check again", check)) : null,
    ].filter(Boolean);
  }

  // A redraw while busy leaves every control disabled, so the one that was pressed is remembered until it can take the focus. When it is gone (Install
  // turns into Update), the first control of the same account does.
  function focusBack() {
    const find = (sel) => el.querySelector(sel + ":not([disabled])");
    const row = want.includes(":") ? '[data-account="' + want.slice(want.indexOf(":") + 1) + '"] [data-ct]' : "";
    const to = find('[data-ct="' + want + '"]') || (busy ? null : (row && find(row)) || find('[data-ct="check"]'));
    if (to) to.focus();
    if (to || !busy) want = "";
  }

  function draw() {
    const at = document.activeElement;
    if (at && at !== document.body) want = (el.contains(at) && at.dataset.ct) || "";      // the focus moved: leave it there
    clear(el);
    if (hidden()) return;
    if (!v) { el.append(...[short ? null : sec("Crosstalk"), note ? p(note) : null].filter(Boolean)); return; }
    if (v.access === "read") { el.append(sec("Crosstalk"), p("This device is Read only, so Crosstalk cannot be changed from here."), ...v.accounts.map((a) => item(a.label, stateLine(a)))); return; }
    if (asRow && !open) el.append(h("div", { class: "card ct-row" }, item("Crosstalk", "Let your sessions send each other messages.", btn("open", "Look at Crosstalk", () => { open = true; draw(); }))));
    else el.append(sec("Crosstalk"), h("div", { class: "card list" }, ...parts()));
    if (want) focusBack();
  }

  return {
    el,
    update() { load(); },
    /** The elements to place: none while there is nothing to show. row: the short list's one-row form. */
    view(row) {
      if (!asked) load();
      if (row !== asRow) { asRow = row; draw(); }
      return hidden() ? [] : [el];
    },
    reload: load,
  };
}
