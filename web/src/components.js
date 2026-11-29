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

/**
 * Segmented buttons (spec 5.6.5) [.seg]. options: [{ value, label, title? }].
 * Default: role="group" with aria-pressed (a setting). tabs: role="tablist" with role="tab" + aria-selected (it switches a view; tabpanel ids via controls(value)).
 * Both: Left/Right (and Up/Down) move, Home/End jump; in a tablist moving also chooses (automatic activation), in a group Enter/Space chooses.
 * full: the full-width variant (details panel, popover forms). label: the accessible name of the set.
 */
export function segmented({ options, value, onChange, tabs = false, full = false, label, controls }) {
  const wrap = h("div", { class: "seg" + (full ? " seg--full" : ""), role: tabs ? "tablist" : "group", "aria-label": label || null });
  let cur = value;
  const btns = () => /** @type {HTMLButtonElement[]} */ ([...wrap.children]);
  const pick = (v, focus) => {
    const changed = v !== cur;
    draw(v);
    if (focus) { const b = btns().find((x) => x.dataset.value === String(v)); if (b) b.focus(); }
    if (changed && onChange) onChange(v);
  };
  const onKey = (e, i) => {
    const n = options.length, k = e.key;
    let j = -1;
    if (k === "ArrowRight" || k === "ArrowDown") j = (i + 1) % n;
    else if (k === "ArrowLeft" || k === "ArrowUp") j = (i - 1 + n) % n;
    else if (k === "Home") j = 0;
    else if (k === "End") j = n - 1;
    if (j < 0) return;
    e.preventDefault();
    if (tabs) pick(options[j].value, true);
    else { const b = btns()[j]; if (b) b.focus(); }
  };
  const draw = (v) => {
    cur = v; wrap.textContent = "";
    options.forEach((o, i) => {
      const on = o.value === v;
      const attrs = tabs
        ? { role: "tab", "aria-selected": String(on), tabindex: on ? "0" : "-1", "aria-controls": controls ? controls(o.value) : null }
        : { "aria-pressed": String(on) };
      wrap.append(h("button", { type: "button", class: on ? "on" : null, title: o.title || null, dataset: { value: String(o.value) }, ...attrs,
        onClick: () => pick(o.value, false), onKeydown: (e) => onKey(e, i) }, o.label));
    });
  };
  draw(value); wrap.setValue = draw;
  return wrap;
}

/** Thin usage bar [.meter]: the accent until 75%, amber until 90%, red after. label: what it measures (read out with the percent). */
export function meter(pct, { small, label } = {}) {
  const p = Math.max(0, Math.min(100, Math.round(pct || 0)));
  const lvl = meterLevel(p);
  return h("span", { class: "meter" + (lvl !== "ok" ? " meter--" + lvl : "") + (small ? " meter--sm" : ""), role: "meter", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(p),
    "aria-label": (label ? label + ": " : "") + p + "% used" }, h("i", { style: { width: p + "%" } }));
}

// Buttons (spec 5.6.6) [.btn .pri .warn .ghost .sm .xs .send]. The older variant names (primary, danger, ghost, stop, armed, sm) keep their btn--* class,
// which components.css styles with the same rules, so existing screens keep working until their ticket moves them over.
const NEW_VARIANTS = new Set(["pri", "warn"]);
const btnClass = (variant, size) => "btn" + (variant ? (NEW_VARIANTS.has(variant) ? " " + variant : " btn--" + variant) : "") + (size === "sm" || size === "xs" ? " " + size : "");
/** variant: pri | warn | ghost (and the older primary | danger); size: sm | xs. */
export const button = (label, { variant, size, onClick, icon: ic, title, disabled } = {}) =>
  h("button", { class: btnClass(variant, size), type: "button", title, disabled, onClick }, ic ? icon(ic, size ? 13 : 15) : null, label);
/** The composer's Send: a 32 px accent square with an up arrow. */
export const sendButton = ({ onClick, disabled, label = "Send" } = {}) =>
  h("button", { class: "send", type: "button", "aria-label": label, title: label, disabled, onClick }, icon("send", 16));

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
/**
 * The page header every screen shares. topbar(title, ...trailing): the menu button, the title, then anything trailing (a .grow spacer goes before them).
 * topbar({ title, sub }, ...actions): the redesign's page header [.hd] (spec 5.6.16): title (16/600), optional sub line, actions at the end, sticky with a hairline;
 * the menu button comes first on narrow widths. The string form keeps today's .chat-head until each screen's ticket moves over (build choice).
 */
export function topbar(title, ...trailing) {
  const rest = trailing.filter(Boolean);
  if (title && typeof title === "object" && !title.nodeType) {
    return h("header", { class: "hd" }, menuButton(), h("div", { class: "hd-t" }, h("h2", null, title.title), title.sub ? h("span", { class: "sub" }, title.sub) : null),
      rest.length ? h("div", { class: "acts" }, ...rest) : null);
  }
  return h("header", { class: "chat-head" }, menuButton(), h("div", { class: "chat-title" }, h("b", null, title)), ...(rest.length ? [h("span", { class: "grow" }), ...rest] : []));
}
export const iconButton = (name, label, onClick) => h("button", { class: "iconbtn", type: "button", "aria-label": label, title: label, onClick }, icon(name, 18));

// ---- Status and labels (spec 5.6.3, 5.6.4) ----

/** The states a pill shows, with its class and default word. Older status names map on (running, needs, failed, stopped, ready, done). */
const PILL = { run: ["p-run", "Working"], need: ["p-need", "Needs you"], err: ["p-err", "Failed"], idle: ["p-idle", "Idle"], info: ["p-info", "Ready"] };
const PILL_ALIAS = { running: "run", working: "run", needs: "need", failed: "err", error: "err", stopped: "idle", ended: "idle", ready: "info", done: "info" };
/** Status pill [.pill .p-run|.p-need|.p-err|.p-idle|.p-info]: a 6 px dot and the word, the status colour on its tint. */
export function pill(state, text) {
  const k = PILL[state] ? state : PILL_ALIAS[state] || "idle";
  return h("span", { class: "pill " + PILL[k][0], dataset: { state: k } }, text == null ? PILL[k][1] : text);
}

/** Neutral tag [.tag]. onClick makes it a picker button ending in "▾"; warn: the amber "Pick a folder" tag [.tag.pick]. */
export function tag(text, { onClick, warn, title } = {}) {
  const cls = "tag" + (warn ? " pick" : "");
  if (onClick) return h("button", { class: cls, type: "button", title: title || null, "aria-haspopup": "menu", onClick }, text, h("span", { class: "tag-v", "aria-hidden": "true" }, " ▾"));
  return h("span", { class: cls, title: title || null }, text);
}
/** Project tag [.ptag]: the project's square (its colour, a CSS value such as var(--pc3)) and its name. onClick: a picker button. */
export function ptag(name, color, { onClick, title } = {}) {
  const kids = [h("i", { "aria-hidden": "true", style: { background: color || "var(--proj)" } }), h("span", { class: "tag-l" }, name)];
  if (onClick) return h("button", { class: "ptag", type: "button", title: title || null, "aria-haspopup": "menu", onClick }, ...kids, h("span", { class: "tag-v", "aria-hidden": "true" }, " ▾"));
  return h("span", { class: "ptag", title: title || null }, ...kids);
}
/** Location tag [.loc]: a server icon and the machine's name; off: outlined, it is not connected. */
export const loc = (name, { off } = {}) =>
  h("span", { class: "loc" + (off ? " off" : ""), title: off ? name + " (not connected)" : name }, icon("server", 12), h("span", { class: "tag-l" }, name));
/** Account chip [.acct]: the account's 8 px colour circle and its name. */
export const acct = (name, color) => h("span", { class: "acct" }, h("i", { "aria-hidden": "true", style: { background: color || "var(--rest)" } }), h("span", { class: "tag-l" }, name));

// ---- Surfaces (spec 5.6.7 to 5.6.11, 5.6.15) ----

/** Card [.card]: current gets the accent border and ring (the step you are on). list: a card of item rows [.card.list]. */
export function card(kids, { current, list, cls } = {}) {
  return h("div", { class: "card" + (list ? " list" : "") + (current ? " current" : "") + (cls ? " " + cls : "") }, kids);
}
/** Item row [.li]: the title with a small second line, then a right-side control. */
export const item = (title, sub, right) => h("div", { class: "li" }, h("div", { class: "li-t" }, h("b", null, title), sub ? h("small", null, sub) : null), right || null);
/** Key / value list [.kv]: pairs [[key, value]]; a value may be an element. */
export const kv = (pairs) => h("dl", { class: "kv" }, pairs.flatMap(([k, v]) => [h("dt", null, k), h("dd", null, v)]));
/** Section divider [.sec]: the uppercase label, a hairline to the end of the row, then any controls. */
export const sec = (label, ...controls) => h("div", { class: "sec" }, h("span", { class: "sec-l" }, label), h("span", { class: "ln", "aria-hidden": "true" }), ...controls.filter(Boolean));
/** Callout [.callout]: icon tile, title + text, one action at the end. warn: the amber kind [.callout.w] (panic switch, a desktop app wants to link). */
export function callout({ title, text, action, warn, icon: ic } = {}) {
  return h("div", { class: "callout" + (warn ? " w" : ""), role: warn ? "alert" : null },
    h("span", { class: "ic", "aria-hidden": "true" }, icon(ic || (warn ? "shield" : "info"), 16)),
    h("div", { class: "callout-t" }, h("b", null, title), text ? h("span", null, text) : null), action || null);
}
/** The kinds of banner and their class: error, needs you (the default), info, stopped. */
const BANNER = { e: "e", err: "e", error: "e", need: "", needs: "", i: "i", info: "i", n: "n", stopped: "n" };
const BANNER_ICON = { e: "info", "": "bolt", i: "info", n: "stop" };
/** Banner [.banner .e|.i|.n] under the chat header: one colour per kind, an icon, the bold lead, the text, one or two buttons. */
export function banner(kind, title, text, actions) {
  const k = BANNER[kind] ?? "";
  return h("div", { class: "banner" + (k ? " " + k : ""), role: k === "e" ? "alert" : "status", dataset: { kind: k || "need" } },
    h("span", { class: "banner-ic", "aria-hidden": "true" }, icon(BANNER_ICON[k], 15)),
    h("div", { class: "bt" }, h("b", null, title), text ? [" ", h("span", null, text)] : null),
    ...(Array.isArray(actions) ? actions : actions ? [actions] : []).slice(0, 2));
}
/** Empty state [.empt]: a bold line, one sentence, one primary action when there is one. */
export const empty = ({ title, text, action } = {}) => h("div", { class: "empt" }, h("b", null, title), text ? h("p", null, text) : null, action || null);
/** The quiet one-line empty note of a sidebar section [.sbe]. */
export const sbEmpty = (text) => h("p", { class: "sbe" }, text);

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
