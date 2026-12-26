// Crosstalk: the one screen part behind Settings > Crosstalk and, in a short form, the first run's card and the short list's row (ui/firstRun.js).
// Opening it asks only the engine's memory (GET); claude runs when a button is pressed. Everything the engine sends goes in as text.
import { h, clear } from "../lib/dom.js";
import { button, switchEl, sec, item, confirmDialog } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { byxText } from "../lib/brand.js";
import { URL_, SETTINGS_ROUTE, WARNING, BILLED, GUARD_TEXT, SETUP_NOTE, RESTART, SHARED_GUARD, OFF_COMMANDS, LOCKED, stateLine, guardLine, isLater, setLater } from "../lib/crosstalk.js";

/** short: the first run's form (it can be put off, and links to Settings). onChange(): it appeared or went. */
export function createCrosstalkPanel({ short = false, nav = (hash) => { location.hash = hash; }, onChange = () => {} } = {}) {
  let v = null, busy = false, note = "", later = false, open = false, asked = false;
  const results = new Map();
  const el = h("div", { class: "ct" + (short ? " ct--short" : " grp") });
  let asRow = false;

  const hidden = () => short && (later || isLater() || !v || v.access === "read");
  async function load() {
    asked = true;
    const was = hidden(), r = await getJson(URL_);
    if (r && r.ok && Array.isArray(r.accounts)) v = r; else if (!v && !short) note = "This engine has no Crosstalk support.";
    draw(); if (was !== hidden()) onChange();
  }

  async function send(body) {
    const r = await postJson(URL_, body);
    if (r && r.ok) { v = r; return r; }
    return { failed: (r && r.error) || "That did not work." };
  }
  async function check() {
    if (busy) return;
    busy = true; note = "Checking…"; open = true; draw();
    const r = await send({ op: "check" });
    busy = false; note = r.failed || "Checked just now."; draw();
  }
  async function change(op, ids) {
    if (busy) return;
    busy = true;
    for (const id of ids) {
      results.set(id, { text: "Working…" }); draw();
      const r = await send({ op, id });
      const res = r.result;
      results.set(id, r.failed || !res.ok ? { text: r.failed || res.error || "That did not work.", bad: true }
        : { text: RESTART + (op === "remove" ? " Messages and settings stay in " + v.folder + "." : "") });
    }
    busy = false; draw();
  }
  async function remove(a) {
    const yes = await confirmDialog({ title: "Remove Crosstalk from " + a.label + "?", confirm: "Remove", warn: true,
      text: [h("p", null, "The plugin is removed from this account only. Messages and settings stay in " + v.folder + ".")] });
    if (yes) change("remove", [a.id]);
  }
  async function guard(a, on) {
    if (busy) return;
    busy = true; draw();
    const r = await send({ op: "guard", id: a.id, on });
    busy = false; results.set(a.id, r.failed ? { text: r.failed, bad: true } : { text: "Usage guard " + (on ? "on" : "off") + " for " + a.label + "." }); draw();
  }

  const key = (name, node) => { node.dataset.ct = name; return node; };
  const btn = (name, label, onClick, o = {}) => key(name, button(label, { ...o, disabled: busy, onClick }));
  const p = (text, cls = "ct-p") => h("p", { class: cls }, ...byxText(text));

  function guardPart(a) {
    const g = a.guard;
    if (!g) return [];
    if (g.scope === "shared") return [p(guardLine(g)), p(SHARED_GUARD), ...OFF_COMMANDS.map((c) => h("code", { class: "mono ct-cmd" }, c))];
    const sw = switchEl({ checked: g.state !== "off", label: "Usage guard for " + a.label, onChange: (on) => guard(a, on) });
    sw.disabled = busy || !!g.locked;
    key("guard:" + a.id, sw);
    return [h("div", { class: "ct-guard" }, h("span", null, guardLine(g)), sw), p(GUARD_TEXT + (SETUP_NOTE[v.setup] ? " " + SETUP_NOTE[v.setup] : "")), g.locked ? p(LOCKED[g.locked] || "") : null];
  }

  function accountRow(a) {
    const installed = a.state === "installed", result = results.get(a.id);
    return h("div", { class: "ct-acc", dataset: { account: a.id } },
      h("div", { class: "ct-h" }, h("b", null, a.label), h("span", { class: "ct-state" }, ...byxText(stateLine(a)))),
      a.billed ? p(BILLED) : null,
      h("div", { class: "chipsrow" },
        a.state === "not_installed" ? btn("install:" + a.id, "Install", () => change("install", [a.id])) : null,
        installed ? btn("update:" + a.id, "Update", () => change("update", [a.id])) : null,
        installed ? btn("remove:" + a.id, "Remove", () => remove(a), { variant: "ghost" }) : null),
      ...guardPart(a),
      result ? h("p", { class: "ct-p" + (result.bad ? " ct-bad" : ""), role: "status" }, result.text) : null);
  }

  function parts() {
    const checked = !!(v && v.checkedAt), rows = v && checked ? v.accounts : [];
    const toInstall = rows.filter((a) => a.state === "not_installed");
    return [
      ...WARNING.map((t) => p(t)),
      h("div", { class: "chipsrow" },
        btn("check", checked ? "Check again" : "Set up Crosstalk", check, { variant: checked ? undefined : "primary" }),
        toInstall.length > 1 ? btn("all", "Install in all accounts", () => change("install", toInstall.map((a) => a.id)), { variant: "primary" }) : null,
        short ? btn("later", "Not now", () => { setLater(); later = true; draw(); onChange(); }, { variant: "ghost" }) : null),
      note ? h("p", { class: "ct-p", role: "status" }, note) : null,
      checked && !short ? p("Last checked " + new Date(v.checkedAt).toLocaleTimeString() + ".") : null,
      ...rows.map(accountRow),
      short ? h("a", { class: "linkbtn ct-link", href: SETTINGS_ROUTE, onClick: (e) => { e.preventDefault(); nav(SETTINGS_ROUTE); } }, "Settings › Crosstalk") : null,
    ].filter(Boolean);
  }

  function draw() {
    const at = document.activeElement, focus = at && at.dataset && el.contains(at) ? at.dataset.ct : "";
    clear(el);
    if (hidden()) return;
    if (!v) { el.append(...[short ? null : sec("Crosstalk"), note ? p(note) : null].filter(Boolean)); return; }
    if (v.access === "read") { el.append(sec("Crosstalk"), p("This device is Read only, so Crosstalk cannot be changed from here."), ...v.accounts.map((a) => item(a.label, stateLine(a)))); return; }
    if (asRow && !open) el.append(h("div", { class: "card ct-row" }, item("Crosstalk", "Let your sessions send each other messages.", btn("open", "Look at Crosstalk", () => { open = true; draw(); }))));
    else el.append(sec("Crosstalk"), h("div", { class: "card ct-c" }, ...parts()));
    if (focus) { const b = el.querySelector('[data-ct="' + focus + '"]'); if (b) b.focus(); }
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
