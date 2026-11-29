// Destinations that are not built yet get an honest placeholder, and What's new. Settings is ui/settings.js.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { topbar } from "../components.js";
import { KIND_LABEL, groupByDate, mergeChangelog } from "../lib/changelog.js";
import { getJson } from "../lib/socket.js";
import { byxText } from "../lib/brand.js";

const COMING = {
  fleet: ["Fleet", "server", "Agents by project, terminals and SSH hosts."],
  security: ["Security", "shield", "The audit log, and on a Server the panic switch."],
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

export function createChangelog() {
  const body = h("div", { class: "page-body" });
  const el = h("section", { class: "page" }, h("div", null, topbar("What's new")), body);
  let shown = "", last = 0, generatedAt = null, live = null;
  function draw(entries) {
    const sig = JSON.stringify(entries) + generatedAt;
    if (sig === shown) return;                 // update() runs on every store change; only redraw when the list changed
    shown = sig;
    body.replaceChildren(h("div", { class: "changelog" },
      h("p", { class: "set-p" }, "Every change that has been merged, newest first." + (generatedAt ? " Updated when it was last deployed, " + new Date(generatedAt).toLocaleString() + "." : "")),
      ...groupByDate(entries).map((g) => h("section", { class: "cl-day" },
        h("h2", { class: "set-h" }, g.date),
        h("ul", { class: "cl-list" }, ...g.items.map((e) => h("li", { class: "cl-item" },
          h("span", { class: "cl-kind cl-kind--" + e.kind }, KIND_LABEL[e.kind] || e.kind),
          h("span", { class: "cl-text" }, ...byxText(e.text)),
          e.pr ? h("span", { class: "cl-pr mono" }, "#" + e.pr) : null)))))));
  }
  return {
    el,
    update() {
      draw(mergeChangelog(live));              // the built-in list paints at once (live is null); the live one replaces it when it arrives
      if (Date.now() - last < 30000) return;   // at most one request every 30 s while the page is open
      last = Date.now();
      getJson("/api/v2/changelog").then((j) => {
        if (!j || !Array.isArray(j.entries) || !j.entries.length) return;
        live = j.entries; generatedAt = j.generatedAt || null;
        draw(mergeChangelog(live));
      });
    },
  };
}
