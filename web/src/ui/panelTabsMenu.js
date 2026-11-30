// The panel tab row's own menu (lib/panelTabs.js has the rules): which tabs this chat shows, with checks, then "Reset to default" and "Change default for new
// chats…" (Settings › General, Panel tabs). Opened by a right click or a long press on a tab row (the WebView's own Back / Refresh / Print menu does not show
// there, and only there), and by the row's "⋯" button for the keyboard. Used by the details panel (ui/panel.js) and each split window (ui/mux.js).
import { menu } from "../components.js";
import { HIDEABLE, hasOwn, hiddenFor } from "../lib/panelTabs.js";

/**
 * The menu's items. withChat: the split window's row, where Chat is listed, checked and greyed (it cannot be hidden). after: items that go last (the panel's
 * "Move this tab to" rows).
 */
export function panelTabsItems(prefs, id, { withChat = false, after = [] } = {}) {
  const hidden = hiddenFor(prefs, id);
  return [
    { title: "Show in this chat" },
    ...(withChat ? [{ label: "Chat", value: "chat", check: true, disabled: true, hint: "always" }] : []),
    ...HIDEABLE.map(([t, label]) => ({ label, value: t, check: !hidden.includes(t), keep: true, act: "toggle" })),
    { title: "Default" },
    { label: "Reset to default", value: "reset", act: "reset", disabled: !hasOwn(prefs, id), hint: hasOwn(prefs, id) ? "" : "in use" },
    { label: "Change default for new chats\u2026", value: "settings", act: "settings" },
    ...after,
  ];
}

/**
 * The "Move this tab to" rows at the end of the menu, the same for the details panel (its panes) and a split window (a window of its own on a side).
 * places: [{ label, value, hint }]; a picked row comes back through openPanelTabsMenu's onOther (act "move").
 */
export const moveItems = (places) => (places.length ? [{ title: "Move this tab to" }, ...places.map((p) => ({ ...p, act: "move" }))] : []);

/**
 * Open the menu. tp: the app's panel tab prefs ({ get(), toggle(id, tab, show), reset(id), openSettings() }, app.js). at: { x, y } for a right click or long press.
 * onOther(item): a picked item from after.
 */
export function openPanelTabsMenu(anchor, tp, id, { at, withChat = false, after = [], onOther = () => {} } = {}) {
  return menu(anchor, panelTabsItems(tp.get(), id, { withChat, after }), (it) => {
    if (it.act === "toggle") tp.toggle(id, it.value, it.check);
    else if (it.act === "reset") tp.reset(id);
    else if (it.act === "settings") tp.openSettings();
    else onOther(it);
  }, at ? { at } : {});
}

/**
 * A right click, the context-menu key or a long press (550 ms, one finger) on row opens(at). Only this row's native menu is replaced (preventDefault here);
 * the tap that ends a long press does not also press the tab under the finger.
 */
export function wireRowMenu(row, open) {
  let hold = 0, held = 0;
  row.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (held && Date.now() - held < 800) return;      // the long press already opened it
    const r = row.getBoundingClientRect();
    open(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: r.left + 16, y: r.bottom });
  });
  const stop = () => { clearTimeout(hold); hold = 0; };
  row.addEventListener("touchstart", (e) => {
    if (!e.touches || e.touches.length !== 1) return stop();
    const t = e.touches[0], at = { x: t.clientX, y: t.clientY };
    stop(); hold = setTimeout(() => { hold = 0; held = Date.now(); open(at); }, 550);
  }, { passive: true });
  row.addEventListener("touchmove", stop, { passive: true });
  row.addEventListener("touchend", (e) => { stop(); if (held && Date.now() - held < 2000) { e.preventDefault(); held = 0; } });
  row.addEventListener("touchcancel", stop, { passive: true });
}
