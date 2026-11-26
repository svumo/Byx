// Small building blocks used across the console. Each returns a DOM element (or a handle for menus and modals).
import { h } from "./lib/dom.js";
import { icon } from "./lib/icons.js";
import { meterLevel } from "./lib/group.js";
import { createArms } from "./lib/armed.js";

/** status: running | idle | needs | failed | stopped */
export const statusDot = (status, title) => h("span", { class: "dot dot--" + status, title: title || status, role: "img", "aria-label": status });

/** Neutral chip with an optional small coloured dot. Pass onClick to make it a button. */
export function chip({ label, dot, dotTitle, title, onClick, disabled, on, mono }) {
  const kids = [dot ? h("span", { class: "dot", title: dotTitle || null, style: { background: dot } }) : null, label, mono ? h("span", { class: "mono" }, mono) : null];
  const props = { class: "chip" + (on ? " chip--on" : ""), title };
  if (onClick && !disabled) return h("button", { ...props, type: "button", onClick }, ...kids);
  return h("span", { ...props, "aria-disabled": disabled ? "true" : null }, ...kids);
}

export function switchEl({ checked, onChange, label }) {
  const b = h("button", { class: "switch", type: "button", role: "switch", "aria-checked": String(!!checked), "aria-label": label || "toggle" });
  b.addEventListener("click", () => { const v = b.getAttribute("aria-checked") !== "true"; b.setAttribute("aria-checked", String(v)); if (onChange) onChange(v); });
  return b;
}

/** options: [{ value, label }] */
export function segmented({ options, value, onChange }) {
  const wrap = h("div", { class: "seg", role: "group" });
  const draw = (v) => { wrap.textContent = ""; for (const o of options) wrap.append(h("button", { type: "button", "aria-pressed": String(o.value === v), onClick: () => { if (o.value !== v) { draw(o.value); if (onChange) onChange(o.value); } } }, o.label)); };
  draw(value); wrap.setValue = draw;
  return wrap;
}

/** Thin usage bar. Grey until 75%, amber until 90%, red after. */
export function meter(pct, { small } = {}) {
  const p = Math.max(0, Math.min(100, Math.round(pct || 0)));
  const lvl = meterLevel(p);
  return h("span", { class: "meter" + (lvl !== "ok" ? " meter--" + lvl : "") + (small ? " meter--sm" : ""), role: "img", "aria-label": p + "% used" }, h("i", { style: { width: p + "%" } }));
}

export const button = (label, { variant, onClick, icon: ic, title, disabled } = {}) =>
  h("button", { class: "btn" + (variant ? " btn--" + variant : ""), type: "button", title, disabled, onClick }, ic ? icon(ic, 15) : null, label);

/** Two-step destructive button: the first click arms it ("Confirm"), the second runs it; it disarms itself after 4s. */
export function armedButton({ label, confirmLabel = "Confirm", onConfirm, variant = "danger", arms, armKey }) {
  // With arms (lib/armed.js) and an armKey the armed state is kept outside the element, so a screen that redraws between the two presses gets a button
  // that is still armed (for the time left). Without them the button keeps its own state, as before.
  const keyed = !!arms && armKey != null, store = keyed ? arms : createArms(), key = keyed ? String(armKey) : "self";
  let timer = 0;
  const b = h("button", { class: "btn btn--" + variant, type: "button" }, label);
  const show = () => {
    clearTimeout(timer);
    const l = store.left(key);
    b.className = l > 0 ? "btn btn--armed" : "btn btn--" + variant; b.textContent = l > 0 ? confirmLabel : label;
    if (l > 0) timer = setTimeout(show, l);
  };
  b.addEventListener("click", () => {
    if (!store.armed(key)) { store.arm(key); show(); return; }
    store.disarm(key); show(); onConfirm();
  });
  show();
  return b;
}

/** The sidebar toggle for the chat screens, shown at every width: takes the left side away for room (a phone: closes the drawer) and brings it back. Ctrl+\ does the same (app.js). */
export const sidebarToggle = () => h("button", { class: "iconbtn sb-toggle", type: "button", "aria-label": "Hide or show the sidebar", title: "Hide or show the sidebar (Ctrl+\\)", onClick: () => document.dispatchEvent(new CustomEvent("byx:sidebar")) }, icon("sidebar", 19));
/** The hamburger in every page header: opens the drawer on a phone, brings the sidebar back on a desktop (app.js listens for byx:sidebar). Hidden above 899px by .only-narrow unless the sidebar is folded. */
export const menuButton = () => h("button", { class: "iconbtn only-narrow", type: "button", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("byx:sidebar")) }, icon("menu", 20));
/** The page header every screen shares: the menu button, the title, then anything trailing (a .grow spacer is added before the trailing items). */
export function topbar(title, ...trailing) {
  const rest = trailing.filter(Boolean);
  return h("header", { class: "chat-head" }, menuButton(), h("div", { class: "chat-title" }, h("b", null, title)), ...(rest.length ? [h("span", { class: "grow" }), ...rest] : []));
}
export const iconButton = (name, label, onClick) => h("button", { class: "iconbtn", type: "button", "aria-label": label, title: label, onClick }, icon(name, 18));

let openMenu = null;
export function closeMenu() { if (openMenu) { openMenu.el.remove(); document.removeEventListener("pointerdown", openMenu.away, true); document.removeEventListener("keydown", openMenu.key, true); openMenu = null; } }

/**
 * Popover menu anchored to an element. items: [{ label, value, hint, dot, selected }], { title } headings or { note } sentences (not focusable).
 * onPick(item) runs after the menu closes.
 */
export function menu(anchor, items, onPick) {
  closeMenu();
  const el = h("div", { class: "menu", role: "menu" });
  for (const it of items) {
    if (it.title) { el.append(h("div", { class: "menu-title" }, it.title)); continue; }
    if (it.note) { el.append(h("div", { class: "menu-note" }, it.note)); continue; }
    el.append(h("button", { type: "button", role: "menuitem", class: it.cls || null, "aria-selected": it.selected ? "true" : null, onClick: () => { closeMenu(); onPick(it); } },
      it.dot ? h("span", { class: "dot", style: { background: it.dot } }) : null, h("span", { class: "menu-l" }, it.label), it.hint ? h("small", null, it.hint) : null));
  }
  document.body.append(el);
  // the menu is as tall as its rows and opens on the side with room for it (or the roomier side); only a very short screen shrinks it, and it then scrolls without a bar
  const r = anchor.getBoundingClientRect(), full = el.offsetHeight, mw = el.offsetWidth, down = innerHeight - r.bottom - 14, up = r.top - 14;
  const above = full > down && up > down, mh = Math.min(full, Math.max(120, above ? up : down));
  el.style.maxHeight = mh + "px";
  el.style.top = Math.max(8, above ? r.top - mh - 6 : r.bottom + 6) + "px";
  el.style.left = Math.max(8, Math.min(r.left, innerWidth - mw - 8)) + "px";
  const away = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) closeMenu(); };
  const key = (e) => { if (e.key === "Escape") closeMenu(); };
  document.addEventListener("pointerdown", away, true); document.addEventListener("keydown", key, true);
  openMenu = { el, away, key };
  return el;
}

/** Centered modal. content: element(s); returns { close }. */
export function modal({ title, body, foot, onClose }) {
  const scrim = h("div", { class: "scrim" });
  const close = () => { scrim.remove(); document.removeEventListener("keydown", key, true); if (onClose) onClose(); };
  const key = (e) => { if (e.key === "Escape") close(); };
  const box = h("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": title },
    h("div", { class: "modal-head" }, h("h2", null, title), h("button", { class: "iconbtn", type: "button", "aria-label": "Close", onClick: close }, icon("x", 18))),
    h("div", { class: "modal-body" }, body), foot ? h("div", { class: "modal-foot" }, foot) : null);
  scrim.append(box);
  scrim.addEventListener("pointerdown", (e) => { if (e.target === scrim) close(); });
  document.addEventListener("keydown", key, true);
  document.body.append(scrim);
  return { close, box };
}
