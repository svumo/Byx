// Small building blocks used across the console. Each returns a DOM element (or a handle for menus and modals).
import { h, append } from "./lib/dom.js";
import { icon } from "./lib/icons.js";
import { meterLevel } from "./lib/group.js";
import { createArms, ARM_MS } from "./lib/armed.js";

/** status: running | idle | needs | failed | stopped */
export const statusDot = (status, title) => h("span", { class: "dot dot--" + status, title: title || status, role: "img", "aria-label": status });

/** Neutral chip with an optional small coloured dot. Pass onClick to make it a button. */
export function chip({ label, dot, dotTitle, title, onClick, disabled, on, mono }) {
  const kids = [dot ? h("span", { class: "dot", title: dotTitle || null, style: { background: dot } }) : null, label, mono ? h("span", { class: "mono" }, mono) : null];
  const props = { class: "chip" + (on ? " chip--on" : ""), title };
  if (onClick && !disabled) return h("button", { ...props, type: "button", onClick }, ...kids);
  return h("span", { ...props, "aria-disabled": disabled ? "true" : null }, ...kids);
}

/**
 * A chip button that is drawn again and again as one element: a box opened from it keeps a live anchor (its place, "a second press closes it", focus back).
 * -> draw({ label, title, onClick(el) }) gives the element.
 */
export function keptChip() {
  let act = null;
  const el = h("button", { type: "button", class: "chip" });
  el.addEventListener("click", () => act && act(el));
  return ({ label, title, onClick }) => { act = onClick; el.title = title; el.textContent = ""; append(el, [label]); return el; };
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
        onClick: () => pick(o.value, false), onKeydown: (e) => onKey(e, i) }, o.icon ? [icon(o.icon, 16), h("span", { class: "seg-t" }, o.label)] : o.label));      // an icon option: a narrow header hides the word (.seg-t) and keeps the icon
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
export const sidebarToggle = () => h("button", { class: "iconbtn sb-toggle", type: "button", "data-sb-btn": "Hide or show the sidebar", "aria-label": "Hide or show the sidebar", title: "Hide or show the sidebar (Ctrl+\\)", onClick: () => document.dispatchEvent(new CustomEvent("byx:sidebar")) }, icon("sidebar", 19));
/** The hamburger in every page header: opens the drawer on a phone, brings the sidebar back on a desktop (app.js listens for byx:sidebar). Hidden above 899px by .only-narrow unless the sidebar is folded. */
export const menuButton = () => h("button", { class: "iconbtn only-narrow", type: "button", "data-sb-btn": "Open sidebar", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("byx:sidebar")) }, icon("menu", 20));
/**
 * The page header every screen shares. topbar(title, ...trailing): the menu button, the title, then anything trailing (a .grow spacer goes before them).
 * topbar({ title, sub, subTitle }, ...actions): the redesign's page header [.hd] (spec 5.6.16): title (16/600), optional sub line (subTitle: its tooltip), actions at the end, sticky with a hairline;
 * the menu button comes first on narrow widths. The string form keeps today's .chat-head until each screen's ticket moves over (build choice).
 */
// The way back to the chat you were in, on every page that is not a chat (Fleet, Library, Settings...): "← its title", muted, where the title sits. app.js says which chat.
let backChat = () => null;
/** fn() -> { href, title } of the chat to go back to, or null. */
export function setBackChat(fn) { backChat = fn; }
function backChatLink() {
  const t = h("span", { class: "hd-backchat-t" }), a = h("a", { class: "hd-backchat", "aria-keyshortcuts": "Alt+ArrowLeft" }, h("span", { class: "hd-backchat-a", "aria-hidden": "true" }, "\u2190"), t);
  const row = h("div", { class: "hd-backrow" }, a);      // its own line above the title, on every page
  paintBack(a, backChat());
  return row;
}
function paintBack(a, c) {
  if (a.parentElement) a.parentElement.hidden = !c;
  a.hidden = !c; if (!c) return;
  a.setAttribute("href", c.href); a.title = "Back to " + c.title + " (Alt+\u2190)"; a.setAttribute("aria-label", "Back to " + c.title);
  const t = a.querySelector(".hd-backchat-t"); if (t && t.textContent !== c.title) t.textContent = c.title;
}
/** Bring every page header's back link up to date (pages are built once and kept). */
export function refreshBackChat(root = document) { const c = backChat(); for (const a of root.querySelectorAll(".hd-backchat")) paintBack(a, c); }
/**
 * The update ring on the button that opens the sidebar (app.js: while the sidebar is folded, or the narrow window's drawer is closed, and a newer desktop app version is waiting). The ring
 * itself is CSS on the app element (.app--ring-btn); this adds the words to the button's accessible name, and lets only the first visible one ring (a split view has
 * several chat headers: ring-skip hides the others'). word: "version 2.3.0 is ready", or "" to take it all away. Headers are built once and kept, so app.js calls it after each draw.
 */
export function refreshUpdateRing(root = document, word = "") {
  let first = true;
  for (const b of root.querySelectorAll("[data-sb-btn]")) {
    const shown = typeof b.getClientRects !== "function" || b.getClientRects().length > 0;
    const on = !!word && shown && first;
    if (on) first = false;
    const base = b.getAttribute("data-sb-btn") || "";
    const label = on ? base + ". What's new: " + word : base;
    if (b.getAttribute("aria-label") !== label) b.setAttribute("aria-label", label);
    b.classList.toggle("ring-skip", !!word && shown && !on);
  }
}
export function topbar(title, ...trailing) {
  const rest = trailing.filter(Boolean);
  if (title && typeof title === "object" && !title.nodeType) {
    const back = title.back ? h("a", { class: "iconbtn hd-back", href: title.back.href, "aria-label": title.back.label, title: title.back.label }, icon("chevron", 16)) : null;      // a sub-page's way back (the chevron turned left, as the panel's own back)
    return h("header", { class: "hd" }, menuButton(), back, backChatLink(), h("div", { class: "hd-t" }, h("h2", null, title.title), title.sub ? h("span", { class: "sub", title: title.subTitle }, title.sub) : null),
      rest.length ? h("div", { class: "acts" }, ...rest) : null);
  }
  return h("header", { class: "chat-head" }, menuButton(), backChatLink(), h("div", { class: "chat-title" }, h("b", null, title)), ...(rest.length ? [h("span", { class: "grow" }), ...rest] : []));
}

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

// ---- Overlays (spec 5.6 item 14): sheets [.ovl + .sheet], dialogs [.ndlg], popovers [.pop], menus [.menu] and the menu picker [.pkb], toasts [.mtoast].
// Every open overlay is a layer: Escape and Tab go to the top layer only (a menu opened from a sheet closes alone), and a closed overlay gives focus back
// to what had it. The image lightbox (ui/lightbox.js) keeps its own window-level keys, which run first.
const layers = [];
let keysOn = null;          // the document the one keydown listener is on
function onLayerKey(e) { const top = layers[layers.length - 1]; if (top) top.key(e); }
function pushLayer(l) { layers.push(l); if (keysOn !== document) { if (keysOn) keysOn.removeEventListener("keydown", onLayerKey, true); document.addEventListener("keydown", onLayerKey, true); keysOn = document; } }
function dropLayer(l) { const i = layers.indexOf(l); if (i >= 0) layers.splice(i, 1); if (!layers.length && keysOn) { keysOn.removeEventListener("keydown", onLayerKey, true); keysOn = null; } }
/** How many overlays are open (tests, and code that must not open a second one). */
export const openLayers = () => layers.length;
const refocus = (el) => { if (el && typeof el.focus === "function" && el !== document.body && document.body.contains(el)) { try { el.focus({ preventScroll: true }); } catch { /* gone */ } } };
const stopKey = (e) => { e.preventDefault(); e.stopPropagation(); };

const FOCUSABLE = "button, a[href], input, select, textarea, [tabindex]";
/** The controls Tab can reach inside root, in order. */
export function focusables(root) {
  return [...root.querySelectorAll(FOCUSABLE)].filter(ok);
  function ok(n) { return !n.disabled && n.getAttribute("tabindex") !== "-1" && !n.hidden && n.getAttribute("aria-hidden") !== "true" && (typeof n.getClientRects !== "function" || n.getClientRects().length > 0); }
}
/** Keep Tab inside box: past the last control it wraps to the first, Shift+Tab before the first wraps to the last. */
export function trapTab(e, box) {
  if (e.key !== "Tab") return;
  const f = focusables(box), last = f.length - 1, i = f.indexOf(document.activeElement);
  if (!f.length) { e.preventDefault(); return; }
  if (e.shiftKey ? i <= 0 : i < 0 || i === last) { e.preventDefault(); f[e.shiftKey ? last : 0].focus(); }
}

// A modal layer (sheet or dialog): the scrim [.ovl], focus trapped in box, Escape and a press on the scrim close, focus goes back on close.
function openModal(box, { onClose, focus, dismiss = true } = {}) {
  const returnTo = document.activeElement;
  const scrim = h("div", { class: "scrim ovl" }, box);
  let open = true;
  const layer = { key: (e) => { if (e.key === "Escape") { stopKey(e); if (dismiss) close(); } else trapTab(e, box); } };
  function close() { if (!open) return; open = false; if (watch) watch.disconnect(); dropLayer(layer); scrim.remove(); refocus(returnTo); if (onClose) onClose(); }
  scrim.addEventListener("pointerdown", (e) => { if (dismiss && e.target === scrim) close(); });
  pushLayer(layer);
  document.body.append(scrim);
  const focusFirst = () => {
    const all = focusables(box), first = (typeof focus === "function" ? focus(box) : focus ? box.querySelector(focus) : null) || all.find((n) => !n.classList.contains("sheet-x")) || all[0];
    if (first) first.focus({ preventScroll: true });
  };
  focusFirst();
  // a caller that fills or redraws the body (now or when its data comes) may remove what had focus: focus then comes back into the box
  const lost = () => { if (open && (!document.activeElement || document.activeElement === document.body)) focusFirst(); };
  Promise.resolve().then(lost);
  const watch = typeof MutationObserver === "function" ? new MutationObserver(lost) : null;
  if (watch) watch.observe(box, { childList: true, subtree: true });
  return { close, scrim, get open() { return open; } };
}

let uid = 0;
/**
 * Sheet [.ovl + .sheet]: centred, at most 460px wide (a cls such as modal--picker may widen it), a close button top right, focus trapped,
 * Escape and the backdrop close it, focus returns to what had it. body/foot: element(s). focus: a selector or (box) => element to focus first
 * (default: the first control after the close button). Returns { close, box }.
 */
export function sheet({ title, body, foot, onClose, cls, focus, label } = {}) {
  const id = "sh" + ++uid;
  let m = null;
  const x = h("button", { class: "iconbtn sheet-x", type: "button", "aria-label": "Close", title: "Close", onClick: () => m && m.close() }, icon("x", 18));
  const box = h("div", { class: "modal sheet" + (cls ? " " + cls : ""), role: "dialog", "aria-modal": "true", "aria-labelledby": title ? id : null, "aria-label": title ? null : label || null },
    h("div", { class: "modal-head sheet-head" }, h("h2", { id }, title || ""), x),
    h("div", { class: "modal-body sheet-body" }, body), foot ? h("div", { class: "modal-foot sheet-foot" }, foot) : null);
  m = openModal(box, { onClose, focus });
  return { close: m.close, box };
}
/** The older name: every in-app modal is a sheet now. */
export const modal = (o) => sheet(o);

const DLG_ICON = { "": "info", w: "warn", e: "x", ok: "check" }, DLG_KIND = { info: "", warn: "w", err: "e", error: "e" };
/**
 * In-app confirmation dialog [.ndlg]: a title bar, an icon tile with the text, then the buttons. kind: "" info, "w" warn, "e" error, "ok".
 * actions: [{ label, primary, warn, onClick, keep }]: a press closes the dialog (unless keep) and then runs onClick. text: a string or element(s).
 * onClose(action) gets the action that closed it (null for Escape, the backdrop or X).
 * Focus starts on the first button, or on the last one (the way out) for a warning. Returns { close, box }.
 */
export function dialog({ title, text, kind = "", actions = [{ label: "OK", primary: true }], onClose, dismiss = true } = {}) {
  const id = "dl" + ++uid;
  let m = null, chosen = null;
  const btns = actions.map((a) => h("button", { type: "button", class: "btn" + (a.primary ? " btn--primary" : a.warn ? " warn" : ""), onClick: () => { chosen = a; if (!a.keep) m.close(); if (a.onClick) a.onClick(); } }, a.label));
  const paras = typeof text === "string" ? text.split("\n\n").map((t) => h("p", null, t)) : text;
  const k = kind in DLG_KIND ? DLG_KIND[kind] : kind in DLG_ICON ? kind : "";
  const box = h("div", { class: "ndlg", role: kind === "w" || kind === "e" ? "alertdialog" : "dialog", "aria-modal": "true", "aria-labelledby": id },
    h("div", { class: "ndt" }, h("span", { id, class: "ndt-t" }, title || ""), dismiss ? h("button", { class: "iconbtn ndt-x sheet-x", type: "button", "aria-label": "Close", title: "Close", onClick: () => m.close() }, icon("x", 14)) : null),
    h("div", { class: "ndb" }, h("span", { class: "ndi" + (k ? " " + k : ""), "aria-hidden": "true" }, icon(DLG_ICON[k], 18)), h("div", { class: "ndx" }, paras)),
    h("div", { class: "ndf" }, ...btns));
  m = openModal(box, { onClose: () => { if (onClose) onClose(chosen); }, dismiss, focus: () => (k === "w" && btns.length > 1 ? btns[btns.length - 1] : btns[0]) });
  return { close: m.close, box };
}
/** A yes/no dialog as a promise: true only for the confirm button (Escape, the backdrop, X and Cancel give false). */
export function confirmDialog({ title, text, confirm = "OK", cancel = "Cancel", warn = false } = {}) {
  return new Promise((resolve) => {
    dialog({ title, text, kind: warn ? "w" : "", onClose: (a) => resolve(!!(a && a.yes)), actions: [{ label: confirm, primary: !warn, warn, yes: true }, { label: cancel }] });
  });
}

/**
 * Where a floating box goes beside its anchor (pure, so it is tested without a browser). r: the anchor's rect, w/full: the box's size, then the viewport's width and height.
 * It opens below, or above when there is not room below and there is more above (it flips at the screen edge), lines up with the anchor's left edge,
 * or with its right edge when that would run off the right, and never closer than 8px to an edge. A box taller than the room shrinks (and scrolls).
 */
export function placeBox(r, w, full, innerWidth, innerHeight, gap = 6, up1 = false) {      // the viewport's size by the globals' names: the same sums as before
  const down = innerHeight - r.bottom - 14, up = r.top - 14;
  const above = (up1 && up >= 120) || (full > down && up > down), mh = Math.min(full, Math.max(120, above ? up : down));
  const end = r.left + w > innerWidth - 8 && r.right - w >= 8;
  return { top: Math.max(8, above ? r.top - mh - gap : r.bottom + gap), left: Math.max(8, Math.min(end ? r.right - w : r.left, innerWidth - w - 8)), maxHeight: mh, side: above ? "top" : "bottom", align: end ? "end" : "start" };
}
function place(anchor, el, at, rect, up = false) {
  // the box is as tall as its rows and opens on the side with room for it (or the roomier side); only a very short screen shrinks it, and it then scrolls without a bar
  // at: { x, y }: open at that point (a right click or a long press) instead of under the anchor
  const r = at ? { left: at.x, right: at.x, top: at.y, bottom: at.y } : rect || anchor.getBoundingClientRect(), full = el.offsetHeight, mw = el.offsetWidth;
  const p = placeBox(r, mw, full, innerWidth, innerHeight, 6, up), mh = p.maxHeight;
  el.style.maxHeight = mh + "px";
  el.style.top = p.top + "px"; el.style.left = p.left + "px";
  el.dataset.side = p.side;
}

// One floating box at a time (menu, picker list or popover). closeMenu(back): back = give focus back to the anchor.
let openMenu = null;
export function closeMenu(back = false) {
  const f = openMenu; if (!f) return;
  openMenu = null; f.el.remove(); document.removeEventListener("pointerdown", f.away, true); dropLayer(f.layer);
  if (f.onClose) f.onClose();
  if (back || (document.activeElement && (document.activeElement === document.body || !document.body.contains(document.activeElement)))) refocus((typeof f.back === "function" ? f.back() : f.back) || f.anchor);
}
function float(anchor, el, { onClose, keys, at, back, up, on } = {}) {
  closeMenu();
  document.body.append(el);
  place(on || anchor, el, at, null, up);
  const away = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) closeMenu(); };
  const layer = { key: (e) => { if (e.key === "Escape") { stopKey(e); closeMenu(true); } else if (keys) keys(e); } };
  document.addEventListener("pointerdown", away, true); pushLayer(layer);
  openMenu = { el, away, layer, anchor, onClose, back };
}

const labelText = (l) => (Array.isArray(l) ? l.map(labelText).join("") : l && l.nodeType ? l.textContent : String(l == null ? "" : l)).trim();
// Arrow keys, Home/End, Enter and (for the picker) type-ahead in a menu or listbox; Tab closes it and goes on.
function listKeys(el, typeahead) {
  let buf = "", last = 0;
  return (e) => {
    const items = [...el.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="option"]')].filter((n) => !n.disabled);
    const i = items.indexOf(document.activeElement);
    const go = (j) => { e.preventDefault(); const n = items[(j + items.length) % items.length]; if (n) n.focus({ preventScroll: false }); };
    if (e.key === "Tab") return closeMenu();
    if (e.key === "ArrowDown") return go(i + 1);
    if (e.key === "ArrowUp") return go(i < 0 ? items.length - 1 : i - 1);
    if (e.key === "Home" || e.key === "PageUp") return go(0);
    if (e.key === "End" || e.key === "PageDown") return go(items.length - 1);
    if (e.key === "Enter" && i >= 0) { e.preventDefault(); items[i].click(); return; }
    if (typeahead && e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key !== " " || buf)) {
      const now = Date.now(); buf = now - last > 700 ? e.key.toLowerCase() : buf + e.key.toLowerCase(); last = now;
      const from = buf.length > 1 ? Math.max(i, 0) : i + 1;
      for (let k = 0; k < items.length; k++) { const n = items[(from + k) % items.length]; if (labelText(n.querySelector(".menu-l") || n).toLowerCase().startsWith(buf)) { e.preventDefault(); n.focus({ preventScroll: false }); return; } }
    }
  };
}
/**
 * Popover menu anchored to an element. items: [{ label, value, hint, dot, selected, disabled }], { title } headings or { note } sentences (not focusable).
 * icon: a named icon (lib/icons.js) before the label. arm: the words an item shows after a first press; only the second press picks it.
 * A check item ({ check: true | false }) is a menuitemcheckbox with the picker's check mark (.menu-ck); with keep it stays open and flips in place (item.check
 * is the new state when onPick runs), so several can be changed in one go.
 * onPick(item) runs after the menu closes (or, for a keep item, after it flips). Arrows, Home/End and Enter move and pick; Escape closes and gives focus back to the anchor.
 * opts.at: { x, y }: open at that point (a right click or a long press); focus still goes back to the anchor.
 * opts.back: the element (or a function that gives it, looked up when the menu closes) that gets the focus back when the anchor itself cannot hold it.
 */
export function menu(anchor, items, onPick, { at, back, onClose } = {}) {
  const el = h("div", { class: "menu", role: "menu" });
  for (const it of items) {
    if (it.title) { el.append(h("div", { class: "menu-title" }, it.title)); continue; }
    if (it.note) { el.append(h("div", { class: "menu-note" }, it.note)); continue; }
    const isCk = typeof it.check === "boolean", ck = isCk ? h("span", { class: "menu-ck", "aria-hidden": "true" }, it.check ? icon("check", 14) : null) : null;
    const label = h("span", { class: "menu-l" }, it.label), arms = it.arm ? createArms() : null;
    const b = h("button", { type: "button", role: isCk ? "menuitemcheckbox" : "menuitem", class: it.cls || null, "aria-checked": isCk ? String(it.check) : null, "aria-selected": it.selected ? "true" : null, disabled: it.disabled ? true : null,
      onClick: () => {
        if (it.disabled) return;
        if (it.arm && !arms.armed("x")) {      // two presses (lib/armed.js): the first only arms it, the menu stays
          arms.arm("x"); b.classList.add("menu-armed"); label.textContent = it.arm;
          setTimeout(() => { if (!arms.armed("x")) { b.classList.remove("menu-armed"); label.textContent = it.label; } }, ARM_MS + 50);
          return;
        }
        if (isCk && it.keep) { it.check = !it.check; b.setAttribute("aria-checked", String(it.check)); ck.textContent = ""; if (it.check) ck.append(icon("check", 14)); onPick(it); return; }
        closeMenu(true); onPick(it);
      } },
      ck, it.icon ? icon(it.icon, 15) : null, it.dot ? h("span", { class: "dot", style: { background: it.dot } }) : null, label, it.hint ? h("small", null, it.hint) : null);
    el.append(b);
  }
  float(anchor, el, { keys: listKeys(el, false), at, back, onClose });
  const first = el.querySelector('[role="menuitem"][aria-selected="true"]') || [...el.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')].find((n) => !n.disabled);
  if (first) first.focus({ preventScroll: true });
  return el;
}

/**
 * Popover [.pop]: a box of any content anchored to an element (the split view's "+"), 340px wide at most, flips at the screen edge,
 * Escape or a press outside closes it and focus goes back to the anchor. Returns { el, close }.
 */
export function popover(anchor, content, { label, cls, onClose, up = false, on = anchor } = {}) {      // on: the element it lines up with, when that is not the button. up: above the anchor whenever there is some room (what stands under it must stay in sight)
  const el = h("div", { class: "pop" + (cls ? " " + cls : ""), role: "dialog", "aria-label": label || null }, content);
  float(anchor, el, { onClose, up, on, keys: (e) => { if (e.key === "Tab") { const f = focusables(el); if (f.length && (e.shiftKey ? f.indexOf(document.activeElement) <= 0 : f.indexOf(document.activeElement) === f.length - 1)) closeMenu(); } } });
  const f = focusables(el); if (f[0]) f[0].focus({ preventScroll: true });
  // Content that arrives or grows after the box opened: it is measured and placed again, else it keeps the height it had then. An anchor that has left the page since
  // (its row was drawn again) has no rect: the last one it had stands.
  let rect = on.getBoundingClientRect();
  const again = () => {
    if (!openMenu || openMenu.el !== el) return;
    const now = on.getBoundingClientRect(); if (now.width || now.height) rect = now;
    const top = el.scrollTop; el.style.maxHeight = ""; place(on, el, null, rect, up); el.scrollTop = top;
  };
  return { el, place: again, close: (back = true) => { if (openMenu && openMenu.el === el) closeMenu(back); } };
}

/**
 * The menu picker [.pkb]: a field button that opens a listbox with a check on the chosen row; the one picker for forms and Settings (in place of
 * a native <select>). options: [{ value, label, hint, dot }]. Like a select it has .value and fires "change"; onChange(value, option) too.
 * On the button ArrowDown/ArrowUp (or Enter/Space, a click) open it; in the list arrows, Home/End, type-ahead, Enter pick, Escape closes.
 * Returns the button; setValue(v) and setOptions(list) change it without firing "change".
 */
export function picker({ options = [], value, onChange, label, placeholder = "Choose", name, cls, disabled } = {}) {
  let opts = options, cur = value == null ? "" : String(value);
  const vEl = h("span", { class: "pkb-v" });
  const btn = h("button", { type: "button", class: "pkb" + (cls ? " " + cls : ""), name: name || null, "aria-haspopup": "listbox", "aria-expanded": "false", disabled: disabled ? true : null },
    vEl, h("i", { class: "pkb-c", "aria-hidden": "true" }, "▾"));
  const find = (v) => opts.find((o) => String(o.value) === v);
  const show = () => {
    const o = find(cur);
    vEl.textContent = "";
    if (o && o.dot) vEl.append(h("i", { class: "sq", style: { background: o.dot } }));
    vEl.append(h("span", { class: "pkb-l" + (o ? "" : " pkb-ph") }, o ? o.label : placeholder));
    btn.value = cur;
    btn.setAttribute("aria-label", (label ? label + ": " : "") + (o ? labelText(o.label) : placeholder));
  };
  const choose = (o) => {
    closeMenu(true);
    const v = String(o.value); if (v === cur) return;
    cur = v; show();
    btn.dispatchEvent(new CustomEvent("change", { bubbles: true }));
    if (onChange) onChange(o.value, o);
  };
  const open = () => {
    if (btn.disabled) return;
    if (openMenu && openMenu.anchor === btn) { closeMenu(true); return; }
    const list = h("div", { class: "menu pkm", role: "listbox", "aria-label": label || null });
    for (const o of opts) {
      const on = String(o.value) === cur;
      list.append(h("button", { type: "button", role: "option", "aria-selected": on ? "true" : "false", "data-value": String(o.value), disabled: o.disabled ? true : null, onClick: () => choose(o) },
        h("span", { class: "pkm-ck", "aria-hidden": "true" }, on ? icon("check", 14) : null), o.dot ? h("span", { class: "dot", style: { background: o.dot } }) : null,
        h("span", { class: "menu-l" }, o.label), o.hint ? h("small", null, o.hint) : null));
    }
    float(btn, list, { onClose: () => btn.setAttribute("aria-expanded", "false"), keys: listKeys(list, true) });
    btn.setAttribute("aria-expanded", "true");
    const first = list.querySelector('[role="option"][aria-selected="true"]') || list.querySelector('[role="option"]');
    if (first) first.focus({ preventScroll: true });
  };
  btn.addEventListener("click", open);
  btn.addEventListener("keydown", (e) => { if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !(openMenu && openMenu.anchor === btn)) { e.preventDefault(); e.stopPropagation(); open(); } });
  show();
  return Object.assign(btn, {
    setValue(v) { cur = v == null ? "" : String(v); show(); },
    setOptions(list) { opts = list; show(); },
  });
}

/**
 * Toast stack [.mtoasts]: bottom right, newest on top, at most max (three) at once; a full stack drops its oldest low-priority toast first, then its oldest.
 * push(id, node, { low }) shows node (the same id again replaces it); drop(id), clear(), ids().
 */
export function toastStack({ label = "Notifications", max = 3 } = {}) {
  const el = h("div", { class: "mtoasts", role: "region", "aria-label": label, "aria-live": "polite" });
  /** @type {{ id: string, node: any, low?: boolean }[]} */ let shown = [];
  const drop = (id) => { const t = shown.find((x) => x.id === id); if (t) { t.node.remove(); shown = shown.filter((x) => x !== t); } };
  return {
    el,
    push(id, node, { low = false } = {}) {
      drop(id); el.prepend(node); shown.unshift({ id, node, low });
      while (shown.length > max) { const old = shown.slice(1).reverse(); drop((old.find((t) => t.low) || old[0]).id); }
      return node;
    },
    drop, clear() { for (const t of [...shown]) drop(t.id); }, ids: () => shown.map((t) => t.id),
  };
}
/** One toast card [.mtoast]: a small head (icon + from + dismiss), the bold line, an optional sentence and buttons. */
export function toast({ from, icon: ic = "server", title, text, actions, onDismiss, note } = {}) {
  return h("div", { class: "mtoast" + (note ? " mtoast--note" : ""), role: note ? "status" : null },
    h("div", { class: "mtoast-r1" }, ic ? icon(ic, 13) : null, h("span", { class: "grow" }, from || ""), onDismiss ? h("button", { class: "iconbtn mtoast-x", type: "button", "aria-label": "Dismiss", title: "Dismiss", onClick: onDismiss }, icon("x", 13)) : null),
    h("b", { class: "mtoast-t" }, title), text ? h("p", { class: "mtoast-p" }, text) : null, actions && actions.length ? h("div", { class: "mtoast-row" }, ...actions) : null);
}
