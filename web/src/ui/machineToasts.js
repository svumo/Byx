// "Needs you" from a Linked Server (Server switching): a toast card (components.js toast(), spec 5.6 item 14) at the bottom right with Open and Open beside, at most three at once, newest on top.
// A chat that is already on screen gets none. The same corner also says why something asked of a Server didn't happen (notice: a refused start), until dismissed; one about a chat goes when that chat is opened. (When Byx Desktop is in the tray the shell's native notification is the way; how a Server's "needs you"
// reaches the shell is not built yet.)
import { h } from "../lib/dom.js";
import { toast } from "../components.js";

const MAX = 3, MAX_NOTES = 2;      // "needs you" cards and notices are counted apart, so a notice never pushes a waiting chat's card away

/** open(id): show the chat. beside(id): open it beside the one on screen. */
export function createMachineToasts({ open, beside }) {
  const el = h("div", { class: "mtoasts", role: "region", "aria-label": "Notifications from Servers", "aria-live": "polite" });
  /** @type {{ id: string, node: HTMLElement, note?: boolean, chat?: string, here?: boolean }[]} */ let shown = [];
  // On a phone the cards are over the message box of the chat on screen, not on it: its place changes with the text in it, the cards over it and the on-screen keyboard.
  const PHONE = 899, GAP = 8, HEAD = 60;
  const sizes = typeof ResizeObserver === "function" ? new ResizeObserver(() => place()) : null;
  /** @type {Set<Element>} */ const watched = new Set();
  let bottom = "";
  function place() {
    const docks = shown.length && el.isConnected ? [...document.querySelectorAll(".dock")] : [];
    if (sizes) {      // each box is observed once: a new observation always reports, so starting over here would call place() again on every frame
      for (const d of watched) if (!docks.includes(d)) { sizes.unobserve(d); watched.delete(d); }
      for (const d of docks) if (!watched.has(d)) { watched.add(d); sizes.observe(d); }
    }
    const dock = docks.find((d) => d.offsetHeight > 0);
    const to = dock && window.innerWidth <= PHONE ? Math.max(GAP, Math.min(window.innerHeight - dock.getBoundingClientRect().top + GAP, window.innerHeight - el.offsetHeight - HEAD)) + "px" : "";
    if (to !== bottom) el.style.bottom = bottom = to;
  }
  const keepMax = (note) => { const mine = shown.filter((t) => !!t.note === note); for (const old of mine.slice(note ? MAX_NOTES : MAX)) drop(old.id); };
  const drop = (id) => { const t = shown.find((x) => x.id === id); if (t) { t.node.remove(); shown = shown.filter((x) => x !== t); } };
  return {
    el, place,
    /** arrivals: lib/machines.js needsArrivals. onScreen: the chat ids showing now. */
    add(arrivals, onScreen = []) {
      for (const { machine: m, chat: c } of arrivals) {
        if (onScreen.includes(c.id)) continue;
        drop(c.id);
        const node = toast({ from: m.name, title: c.name + " needs you", onDismiss: () => drop(c.id), actions: [
          h("button", { class: "btn btn--sm btn--primary", type: "button", onClick: () => { drop(c.id); open(c.id); } }, "Open"),
          h("button", { class: "btn btn--sm", type: "button", onClick: () => { drop(c.id); beside(c.id); } }, "Open beside")] });
        el.prepend(node); shown.unshift({ id: c.id, node });
        keepMax(false);
      }
      place();
    },
    /** A card that only tells something: from (the Server's name), title, text. The same key again replaces the card. chat: the chat it is about; here: that chat is on screen now. */
    notice({ key, from, title, text, chat = "", here = false }) {
      const id = "note:" + key;
      drop(id);
      const node = toast({ from, title, text, note: true, onDismiss: () => drop(id) });
      el.prepend(node); shown.unshift({ id, node, note: true, chat, here });
      keepMax(true); place();
    },
    /** A message was not sent (lib/outbox.js onFail) and its chat does not say so itself. queued: it waits in that chat's queue; else it is still in the box. server: "" for this computer's chats. */
    notSent({ chat, server = "", name = "", why, queued, here = false }) {
      const what = queued ? "queued message" : "message";
      this.notice({ key: "queue:" + chat, from: server || (queued ? "Queued message" : "Message"), title: "A " + what + " was not sent" + (name ? ": " + name : ""), text: why, chat, here });
    },
    /** These chats are on screen: a notice about one that was opened just now has done its work. */
    opened(/** @type {string[]} */ ids) { for (const t of [...shown]) if (t.chat) { const on = ids.includes(t.chat); if (on && !t.here) drop(t.id); else t.here = on; } place(); },
    /** A chat that is on screen, gone, or no longer waiting loses its card. keep(id) -> still worth a card. Notices stay until dismissed, or until opened(). */
    prune(keep) { for (const t of [...shown]) if (!t.note && !keep(t.id)) drop(t.id); },
    clear() { for (const t of [...shown]) drop(t.id); },
  };
}
