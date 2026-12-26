// Crosstalk: the one screen part behind Settings > Crosstalk and, in a short form, the first run's card and the short list's row (ui/firstRun.js).
// Opening it asks only the engine's memory (GET); claude runs when a button is pressed. Everything the engine sends goes in as text.
// A change runs on in the engine: the page reads GET until it ends, so no request stays open for it.
import { h, clear } from "../lib/dom.js";
import { button, switchEl, sec, item, confirmDialog } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { byxText } from "../lib/brand.js";
import { URL_, SETTINGS_ROUTE, WARNING, BRIEF, BILLED, GUARD_TEXT, SETUP_NOTE, RESTART, SHARED_GUARD, OFF_COMMANDS, LOCKED, WORKING, stateLine, guardLine, changeText, isChanging, waitIdle, runChanges, isLater, setLater } from "../lib/crosstalk.js";

/** short: the first run's form (it can be put off, and links to Settings). onChange(): it appeared or went. */
export function createCrosstalkPanel({ short = false, nav = (hash) => { location.hash = hash; }, onChange = () => {} } = {}) {
  let v = null, busy = false, note = "", later = false, open = false, asked = false, more = false;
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
    busy = true; note = "Checking…"; open = true; results.clear(); draw();
    const r = await send({ op: "check" });
    busy = false; note = r.failed || "Checked just now."; draw();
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
    if (yes) change("remove", [a.id]); else want = "";
  }
  async function guard(a, on) {
    if (busy) return;
    busy = true; draw();
    const r = await send({ op: "guard", id: a.id, on });
    busy = false; results.set(a.id, r.failed ? { text: r.failed, bad: true } : { text: "Usage guard " + (on ? "on" : "off") + " for " + a.label + "." }); draw();
  }

  const key = (name, node) => { node.dataset.ct = name; return node; };
  const btn = (name, label, onClick, o = {}) => key(name, button(label, { ...o, disabled: busy, onClick: () => { want = name; onClick(); } }));
  const p = (text, cls = "ct-p") => h("p", { class: cls }, ...byxText(text));

  function guardPart(a) {
    const g = a.guard;
    if (!g) return [];
    if (g.scope === "shared") return [p(guardLine(g)), p(SHARED_GUARD), ...OFF_COMMANDS.map((c) => h("code", { class: "mono ct-cmd" }, c))];
    const sw = switchEl({ checked: g.state !== "off", label: "Usage guard for " + a.label, onChange: (on) => { want = "guard:" + a.id; guard(a, on); } });
    sw.disabled = busy || !!g.locked;
    key("guard:" + a.id, sw);
    return [h("div", { class: "ct-guard" }, h("span", null, guardLine(g)), sw), p(GUARD_TEXT + (v.setup === "new" ? " " + SETUP_NOTE.new : "")), g.locked ? p(LOCKED[g.locked] || "") : null];
  }

  function accountRow(a) {
    const installed = a.state === "installed", c = a.change;
    const result = results.get(a.id) || (c ? (c.running ? { text: WORKING } : changeText(c, v.folder)) : null);
    return h("div", { class: "ct-acc", dataset: { account: a.id } },
      h("div", { class: "ct-h" }, h("b", null, a.label), h("span", { class: "ct-state" }, ...byxText(stateLine(a)))),
      a.billed ? p(BILLED) : null,
      h("div", { class: "chipsrow" },
        a.state === "not_installed" ? btn("install:" + a.id, "Install", () => change("install", [a.id])) : null,
        installed ? btn("update:" + a.id, "Update", () => change("update", [a.id])) : null,
        installed ? btn("remove:" + a.id, "Remove", () => remove(a), { variant: "ghost" }) : null),
      ...(short ? [] : guardPart(a)),      // the first run only installs: the guard is in Settings
      result ? h("p", { class: "ct-p" + (result.bad ? " ct-bad" : ""), role: "status" }, result.text) : null);
  }

  function moreBtn() {
    const b = btn("more", more ? "Less" : "More", () => { more = !more; draw(); }, { variant: "ghost" });
    b.setAttribute("aria-expanded", String(more));
    return b;
  }

  function parts() {
    const checked = !!(v && v.checkedAt), rows = v && checked ? v.accounts : [];
    const toInstall = rows.filter((a) => a.state === "not_installed");
    return [
      ...(short ? BRIEF : WARNING).map((t) => p(t)),
      ...(short && more ? WARNING.slice(2).map((t) => p(t)) : []),
      h("div", { class: "chipsrow" },
        btn("check", checked ? "Check again" : "Set up Crosstalk", check, { variant: checked ? undefined : "primary" }),
        toInstall.length > 1 ? btn("all", "Install in all accounts", () => change("install", toInstall.map((a) => a.id)), { variant: "primary" }) : null,
        short ? btn("later", "Not now", () => { setLater(); later = true; want = ""; draw(); onChange(); }, { variant: "ghost" }) : null,
        short ? moreBtn() : null),
      note ? h("p", { class: "ct-p", role: "status" }, note) : null,
      checked && !short ? p("Last checked " + new Date(v.checkedAt).toLocaleTimeString() + ".") : null,
      ...rows.map(accountRow),
      short ? h("a", { class: "linkbtn ct-link", href: SETTINGS_ROUTE, onClick: (e) => { e.preventDefault(); nav(SETTINGS_ROUTE); } }, "Settings › Crosstalk") : null,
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
    else el.append(sec("Crosstalk"), h("div", { class: "card ct-c" }, ...parts()));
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
