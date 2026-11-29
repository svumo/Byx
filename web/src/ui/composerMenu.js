// The menu of a composer's @ and / lists [.cmenu, concept .menu .mh .mi]: grouped rows in one box above the composer (below it when there is no room above,
// as on the New chat screen). The caret stays in the text box: it owns the keyboard (arrows move, Enter or Tab picks, Esc closes) and points at the row
// it would pick with aria-activedescendant, so a screen reader follows the menu while you type. The callers (mention.js, slash.js) decide what the rows are.
import { h } from "../lib/dom.js";

let uid = 0;

/**
 * ta: the textarea; host: () => the composer box the menu sits on; label: the list's accessible name.
 * Returns { draw(sections, sel, onPick, opts), close(), isOpen(), el() }. sections: [{ title, rows: [{ name, detail, badge, tone, off, dot }], more }].
 */
export function createComposerMenu(ta, host, label) {
  const id = "cm" + ++uid;
  let box = null;
  const close = () => {
    if (box) { box.remove(); box = null; }
    if (ta.getAttribute("aria-controls") !== id) return;          // the text box's other menu (@ or /) is the open one: leave its state alone
    ta.setAttribute("aria-expanded", "false"); ta.removeAttribute("aria-activedescendant"); ta.removeAttribute("aria-controls");
  };
  ta.setAttribute("aria-autocomplete", "list"); ta.setAttribute("aria-expanded", "false");

  /** Above the composer when the list fits there or there is more room above than below; else below it. */
  function place(c) {
    if (!box || typeof c.getBoundingClientRect !== "function") return;
    const r = c.getBoundingClientRect(), need = Math.min(box.scrollHeight || 260, 260), up = r.top - 12, down = (globalThis.innerHeight || 800) - r.bottom - 12;
    box.classList.toggle("down", up < need && down > up);
  }

  function draw(sections, sel, onPick, { empty = "", foot = null } = {}) {
    const c = host(); if (!c) return close();
    if (!box) {
      box = h("div", { class: "cmenu", id, role: "listbox", "aria-label": label });
      box.addEventListener("mousedown", (e) => e.preventDefault());      // a press on a row must not take the focus out of the text box
      c.append(box);
    }
    const kids = []; let i = 0, cur = null;
    for (const s of sections) {
      const gid = id + "-g" + kids.length;
      const rows = s.rows.map((r) => {
        const idx = i++, on = idx === sel;
        const row = h("div", { class: "mi" + (on ? " on" : "") + (r.off ? " off" : ""), id: id + "-" + idx, role: "option", "aria-selected": String(on), title: r.title || null, onClick: () => onPick(r) },
          r.dot ? h("i", { class: "mi-dot", "aria-hidden": "true", style: { background: r.dot } }) : null,
          h("b", null, r.label || r.name), h("span", null, r.detail || ""),
          r.badge ? h("em", { class: "mi-b" + (r.tone === "warn" ? " warn" : "") }, r.badge) : null);      // the dot carries a status colour; the badge text stays --tx2 (contrast)
        if (on) cur = row;
        return row;
      });
      kids.push(h("div", { class: "mg", role: "group", "aria-labelledby": gid }, h("div", { class: "mh", id: gid }, s.title, s.more ? h("small", null, " +" + s.more + " more, type to narrow") : null), ...rows));
    }
    if (!i && empty) kids.push(h("div", { class: "mempty" }, empty));
    if (foot) kids.push(h("div", { class: "mfoot" }, foot));
    box.replaceChildren(...kids);
    ta.setAttribute("aria-expanded", "true"); ta.setAttribute("aria-controls", id);
    if (cur) { ta.setAttribute("aria-activedescendant", cur.id); if (typeof cur.scrollIntoView === "function") cur.scrollIntoView({ block: "nearest" }); }
    else ta.removeAttribute("aria-activedescendant");
    place(c);
  }

  return { draw, close, isOpen: () => !!box, el: () => box };
}
