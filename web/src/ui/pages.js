// Destinations that are not built yet get an honest placeholder, and What's new. Settings is ui/settings.js.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { topbar, card, item, empty } from "../components.js";
import { mergeChangelog, visibleChangelog, releaseRows } from "../lib/changelog.js";
import { gateCtx, featureOn, privateSwitchOn } from "../lib/features.js";
import { getJson } from "../lib/socket.js";
import { byxText } from "../lib/brand.js";

const COMING = {
  fleet: ["Fleet", "server", "Agents by project, terminals and SSH hosts."],
};


export function createPlaceholder() {
  const body = h("div", { class: "page-body" });
  const head = h("div");
  const el = h("section", { class: "page" }, head, body);
  return {
    el,
    update(st) {
      const [title, ic, text] = COMING[st.route.dest] || ["", "chat", ""];
      head.replaceChildren(topbar(title));
      body.replaceChildren(h("div", { class: "soon" }, h("span", { class: "soon-i" }, icon(ic, 28)), h("h1", null, title), h("p", null, text), h("p", { class: "soon-s" }, "Not built yet.")));
    },
  };
}

// Settings lives in ui/settings.js (R17); re-exported here for the callers that import it from the pages module.
export { createSettings } from "./settings.js";

/**
 * What's new (#/changelog, opened from the bolt in the sidebar footer; spec 6.11, concept #changelog): one card list, one row per day ("1.3.1 · 28 Nov" when
 * that day names a release, else the day), its line the day's changes joined with " · ". Entries about a private feature are dropped unless lib/features.js
 * featureOn() allows it here (spec 4). The live list (GET /api/v2/changelog) is merged over the built-in one (lib/changelog.js mergeChangelog).
 */
const FIX_WORD = { fix: "Fixed: ", internal: "Under the hood: " };
export function createChangelog() {
  const body = h("div", { class: "page-body" });
  const el = h("section", { class: "page page--changelog" }, topbar({ title: "What's new", sub: "Every merged change, newest first", back: { href: "#/settings/updates", label: "Back to Updates" } }), body);
  let shown = "", last = 0, generatedAt = null, live = null, gate = gateCtx(null);
  const summary = (items) => h("span", { class: "cl-sum" }, ...items.flatMap((e, i) => [i ? " · " : null, FIX_WORD[e.kind] || null, ...byxText(e.text), e.pr ? h("span", { class: "cl-pr" }, " #" + e.pr) : null]));
  function draw() {
    const entries = visibleChangelog(mergeChangelog(live), (name) => featureOn(name, gate));
    const sig = JSON.stringify(entries) + generatedAt;
    if (sig === shown) return;                 // update() runs on every store change; only redraw when the list changed
    shown = sig;
    const rows = releaseRows(entries);
    body.replaceChildren(h("div", { class: "changelog" },
      rows.length ? card(rows.map((r) => item(r.label, summary(r.items))), { list: true, cls: "cl-card" }) : empty({ title: "Nothing to show yet", text: "Changes appear here once they are merged." }),
      generatedAt ? h("p", { class: "cl-gen" }, "Updated when it was last deployed, " + new Date(generatedAt).toLocaleString() + ".") : null));
  }
  return {
    el,
    update(st = {}) {
      gate = gateCtx({ features: st.features, mode: st.mode, linked: !!st.linked, switchOn: privateSwitchOn(globalThis.localStorage) });
      draw();                                  // the built-in list paints at once (live is null); the live one replaces it when it arrives
      if (Date.now() - last < 30000) return;   // at most one request every 30 s while the page is open
      last = Date.now();
      getJson("/api/v2/changelog").then((j) => {
        if (!j || !Array.isArray(j.entries) || !j.entries.length) return;
        live = j.entries; generatedAt = j.generatedAt || null;
        draw();
      });
    },
  };
}
