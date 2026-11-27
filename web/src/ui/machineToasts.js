// "Needs you" from a Linked Server (Server switching): a small card at the bottom right with Open and Open beside, at most three at once, newest on top.
// A chat that is already on screen gets none. The same corner also says why something asked of a Server didn't happen (notice: a refused start), until dismissed. (When Byx Desktop is in the tray the shell's native notification is the way; how a Server's "needs you"
// reaches the shell is not built yet.)
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";

const MAX = 3, MAX_NOTES = 2;      // "needs you" cards and notices are counted apart, so a notice never pushes a waiting chat's card away

/** open(id): show the chat. beside(id): open it beside the one on screen. */
export function createMachineToasts({ open, beside }) {
  const el = h("div", { class: "mtoasts", role: "region", "aria-label": "Notifications from Servers", "aria-live": "polite" });
  /** @type {{ id: string, node: HTMLElement, note?: boolean }[]} */ let shown = [];
  const keepMax = (note) => { const mine = shown.filter((t) => !!t.note === note); for (const old of mine.slice(note ? MAX_NOTES : MAX)) drop(old.id); };
  const drop = (id) => { const t = shown.find((x) => x.id === id); if (t) { t.node.remove(); shown = shown.filter((x) => x !== t); } };
  return {
    el,
    /** arrivals: lib/machines.js needsArrivals. onScreen: the chat ids showing now. */
    add(arrivals, onScreen = []) {
      for (const { machine: m, chat: c } of arrivals) {
        if (onScreen.includes(c.id)) continue;
        drop(c.id);
        const node = h("div", { class: "mtoast" },
          h("div", { class: "mtoast-r1" }, icon("server", 13), h("span", { class: "grow" }, m.name), h("button", { class: "iconbtn mtoast-x", type: "button", "aria-label": "Dismiss", title: "Dismiss", onClick: () => drop(c.id) }, icon("x", 13))),
          h("b", { class: "mtoast-t" }, c.name + " needs you"),
          h("div", { class: "mtoast-row" },
            h("button", { class: "btn btn--sm btn--primary", type: "button", onClick: () => { drop(c.id); open(c.id); } }, "Open"),
            h("button", { class: "btn btn--sm", type: "button", onClick: () => { drop(c.id); beside(c.id); } }, "Open beside")));
        el.prepend(node); shown.unshift({ id: c.id, node });
        keepMax(false);
      }
    },
    /** A card that only tells something: from (the Server's name), title, text. The same key again replaces the card. */
    notice({ key, from, title, text }) {
      const id = "note:" + key;
      drop(id);
      const node = h("div", { class: "mtoast mtoast--note", role: "status" },
        h("div", { class: "mtoast-r1" }, icon("server", 13), h("span", { class: "grow" }, from), h("button", { class: "iconbtn mtoast-x", type: "button", "aria-label": "Dismiss", title: "Dismiss", onClick: () => drop(id) }, icon("x", 13))),
        h("b", { class: "mtoast-t" }, title), h("p", { class: "mtoast-p" }, text));
      el.prepend(node); shown.unshift({ id, node, note: true });
      keepMax(true);
    },
    /** A chat that is on screen, gone, or no longer waiting loses its card. keep(id) -> still worth a card. Notices stay until dismissed. */
    prune(keep) { for (const t of [...shown]) if (!t.note && !keep(t.id)) drop(t.id); },
    clear() { for (const t of [...shown]) drop(t.id); },
  };
}
