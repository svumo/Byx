// The link-request banner at the top of every page of the Web console: "A Byx Desktop wants to link: <name> (<os>) · Review", from the waiting requests
// (lib/linkRequests.js; the server pushes v2_link_requests). Review opens Settings › Sign-in and security, where the approval card is; the banner is left off that page
// (build choice: the card is right there). It goes away when the request is approved, denied or runs out (a timer redraws it at the expiry). Byx Desktop never shows it.
import { h, clear } from "../lib/dom.js";
import { byxText } from "../lib/brand.js";
import { icon } from "../lib/icons.js";
import { liveRequests, nextExpiry, bannerText, onApprovalPage, LINK_ROUTE } from "../lib/linkRequests.js";

/** nav(hash): go to a page. now(): the clock (tests). */
export function createLinkBar({ nav = (/** @type {string} */ hash) => { location.hash = hash; }, now = () => Date.now() } = {}) {
  const el = h("div", { class: "link-bar", hidden: true });
  let shown = "", timer = 0, last = null;
  /** @param {{ mode?: string, linkRequests?: unknown, route?: any }} st */
  function update(st) {
    last = st;
    const live = st && st.mode !== "desktop" && !onApprovalPage(st.route) ? liveRequests(st.linkRequests, now()) : [];
    const text = String(bannerText(live));
    clearTimeout(timer); timer = 0;
    const wait = st && st.mode !== "desktop" ? nextExpiry(st.linkRequests, now()) : 0;
    if (wait) { timer = setTimeout(() => { if (last) update(last); }, wait + 50); const tm = /** @type {any} */ (timer); if (tm && typeof tm.unref === "function") tm.unref(); }      // unref: node (tests); a browser has none
    if (text === shown) return;      // unchanged: a screen reader hears it once
    shown = text; clear(el); el.hidden = !text;
    if (!text) return;
    el.append(h("div", { class: "banner link-banner", role: "status", dataset: { kind: "need" } },
      h("span", { class: "banner-ic", "aria-hidden": "true" }, icon("desktop", 15)),
      h("div", { class: "bt" }, h("b", null, .../** @type {any[]} */ (bannerText(live, byxText)))),
      h("button", { class: "btn btn--primary link-review", type: "button", onClick: () => nav(LINK_ROUTE) }, "Review")));
  }
  return { el, update };
}
