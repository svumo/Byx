// Small building blocks used across the console. Each returns a DOM element (or a handle for menus and modals).
import { h } from "./lib/dom.js";
import { icon } from "./lib/icons.js";
import { meterLevel } from "./lib/group.js";
import { usageStatus } from "./lib/usageView.js";
import { refreshUsage } from "./lib/usageRefresh.js";

/** status: running | idle | needs | failed | stopped */
export const statusDot = (status, title) => h("span", { class: "dot dot--" + status, title: title || status, role: "img", "aria-label": status });

/** Neutral chip with an optional small coloured dot. Pass onClick to make it a button. */
export function chip({ label, dot, title, onClick, disabled, on, mono }) {
  const kids = [dot ? h("span", { class: "dot", style: { background: dot } }) : null, label, mono ? h("span", { class: "mono" }, mono) : null];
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

/**
 * The small refresh icon next to a usage meter. Asks the server for a fresh poll (usage_refresh); spins while it waits. `st` is the app state (usageBusy).
 */
export const usageRefreshButton = (st) => h("button", { class: "iconbtn uref" + (st && st.usageBusy ? " uref--busy" : ""), type: "button", "aria-label": "Refresh usage", title: "Refresh the usage numbers now", disabled: !!(st && st.usageBusy), onClick: (e) => { e.stopPropagation(); refreshUsage(); } }, icon("refresh", 14));

/** A loud little label for numbers that cannot be trusted: "Stale" (warning colour) or "Signed out" (error colour), with the reason on hover. Null when all is well. */
export function staleBadge(row) {
  const s = usageStatus(row);
  if (s.level === "ok") return null;
  return h("span", { class: "ubadge ubadge--" + s.level, title: s.reason || s.label, role: "status" }, s.label);
}

export const button = (label, { variant, onClick, icon: ic, title, disabled } = {}) =>
  h("button", { class: "btn" + (variant ? " btn--" + variant : ""), type: "button", title, disabled, onClick }, ic ? icon(ic, 15) : null, label);

/** Two-step destructive button: the first click arms it ("Confirm"), the second runs it; it disarms itself after 4s. */
export function armedButton({ label, confirmLabel = "Confirm", onConfirm, variant = "danger" }) {
  let armed = false, timer = 0;
  const b = h("button", { class: "btn btn--" + variant, type: "button" }, label);
  const reset = () => { armed = false; b.className = "btn btn--" + variant; b.textContent = label; clearTimeout(timer); };
  b.addEventListener("click", () => {
    if (!armed) { armed = true; b.className = "btn btn--armed"; b.textContent = confirmLabel; timer = setTimeout(reset, 4000); return; }
    reset(); onConfirm();
  });
  return b;
}

/** The hamburger in every page header: opens the drawer on a phone, brings the sidebar back on a desktop (app.js listens for pi:sidebar). Hidden above 899px by .only-narrow unless the sidebar is folded. */
export const menuButton = () => h("button", { class: "iconbtn only-narrow", type: "button", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("pi:sidebar")) }, icon("menu", 20));
/** The page header every screen shares: the menu button, the title, then anything trailing (a .grow spacer is added before the trailing items). */
export function topbar(title, ...trailing) {
  const rest = trailing.filter(Boolean);
  return h("header", { class: "chat-head" }, menuButton(), h("div", { class: "chat-title" }, h("b", null, title)), ...(rest.length ? [h("span", { class: "grow" }), ...rest] : []));
}
export const iconButton = (name, label, onClick) => h("button", { class: "iconbtn", type: "button", "aria-label": label, title: label, onClick }, icon(name, 18));

let openMenu = null;
export function closeMenu() { if (openMenu) { openMenu.el.remove(); document.removeEventListener("pointerdown", openMenu.away, true); document.removeEventListener("keydown", openMenu.key, true); openMenu = null; } }

/**
 * Popover menu anchored to an element. items: [{ label, value, hint, dot, selected }] or { title } headings.
 * onPick(item) runs after the menu closes.
 */
export function menu(anchor, items, onPick) {
  closeMenu();
  const el = h("div", { class: "menu", role: "menu" });
  for (const it of items) {
    if (it.title) { el.append(h("div", { class: "menu-title" }, it.title)); continue; }
    el.append(h("button", { type: "button", role: "menuitem", "aria-selected": it.selected ? "true" : null, onClick: () => { closeMenu(); onPick(it); } },
      it.dot ? h("span", { class: "dot", style: { background: it.dot } }) : null, it.label, it.hint ? h("small", null, it.hint) : null));
  }
  document.body.append(el);
  const r = anchor.getBoundingClientRect(), mh = el.offsetHeight, mw = el.offsetWidth;
  const above = r.bottom + mh + 8 > innerHeight && r.top > mh + 8;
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
