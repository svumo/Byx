// The socket-lost banner over every screen (spec 6.16, concept #states "Server unreachable"): the error banner() with today's words,
// at the top of the main column, drawn only while the page has no socket (lib/connState.js). It redraws only when it changes, so a screen reader
// hears the alert once, not on every store update.
import { h, clear } from "../lib/dom.js";
import { banner } from "../components.js";
import { connBannerText } from "../lib/connState.js";

export function createConnBar() {
  const el = h("div", { class: "conn-bar", hidden: true });
  let shown = "";
  /** @param {{ connLost?: boolean }} st */
  function update(st) {
    const t = connBannerText(!!(st && st.connLost));
    if (t === shown) return;
    shown = t;
    clear(el);
    if (t) el.append(banner("e", "", t));
    el.hidden = !t;
  }
  return { el, update };
}
