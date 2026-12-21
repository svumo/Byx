// Destinations that are not built yet get an honest placeholder, and What's new. Settings is ui/settings.js.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { topbar, card, item, empty, button } from "../components.js";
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

/** The words of the update banner's working line, for the phase the shell says. percent: 0-100 or null when the size is not known. */
export function updateWords(phase, percent) {
  if (phase === "checking") return "Checking";
  if (phase === "asking") return "Waiting for your answer";
  if (phase === "downloading") return percent === null || percent === undefined ? "Downloading" : "Downloading " + percent + "%";
  if (phase === "installing") return "Installing";
  return "";
}

/**
 * The banner at the top of What's new while the desktop app knows a newer version (lib/updateNotice.js): which version is ready, what changed (the shell's short notes, as plain text only),
 * and Download and install, which asks before it stops anything. While it works: a disabled button, a progress bar and the words; after a failure a plain sentence and Try again.
 * It is its own element and is updated in place, so a progress tick never redraws the list under it. updates: the notice; null in a Server's console (no banner).
 */
export function createUpdateBanner(updates) {
  const title = h("b", { class: "upd-t" }), notes = h("p", { class: "upd-notes" });
  const fill = h("i"), bar = h("div", { class: "upd-bar", role: "progressbar", "aria-label": "Download progress", "aria-valuemin": "0", "aria-valuemax": "100", hidden: true }, fill);
  const words = h("span", { class: "upd-w", "aria-hidden": "true" });
  const err = h("p", { class: "upd-err set-err", role: "alert", hidden: true });
  const live = h("p", { class: "upd-live", "aria-live": "polite" });      // announces the phase, never each percent
  const btn = button("Download and install", { variant: "primary", onClick: () => { btn.disabled = true; updates.install(); } });
  const el = h("section", { class: "card upd", "aria-label": "Update", hidden: true }, title, notes, bar, h("div", { class: "upd-row" }, btn, words), err, live);
  let lastPhase = "";
  function update() {
    const s = updates && updates.get();
    if (!s || !s.version) { el.hidden = true; lastPhase = ""; return; }
    el.hidden = false;
    const t = "Version " + s.version + " is ready";
    if (title.textContent !== t) title.textContent = t;
    if (notes.dataset.text !== s.notes) { notes.dataset.text = s.notes; notes.replaceChildren(...byxText(s.notes)); }
    notes.hidden = !s.notes;
    const busy = s.phase !== "idle" && s.phase !== "failed", working = s.phase === "downloading" || s.phase === "installing";
    btn.disabled = busy;
    btn.textContent = s.phase === "failed" ? "Try again" : "Download and install";
    bar.hidden = !working;
    bar.classList.toggle("upd-bar--wait", working && (s.phase === "installing" || s.percent === null));
    if (s.phase === "downloading" && s.percent !== null) { bar.setAttribute("aria-valuenow", String(s.percent)); fill.style.width = s.percent + "%"; }
    else { bar.removeAttribute("aria-valuenow"); fill.style.width = ""; }
    const w = updateWords(s.phase, s.percent);
    if (words.textContent !== w) words.textContent = w;
    err.hidden = s.phase !== "failed" || !s.error;
    if (err.textContent !== s.error) err.textContent = s.error;
    if (s.phase !== lastPhase) { lastPhase = s.phase; live.textContent = s.phase === "failed" ? s.error : updateWords(s.phase, null); }
  }
  if (updates) updates.subscribe(update);
  update();
  return { el, update };
}

export function createChangelog({ updates = null } = {}) {
  const body = h("div", { class: "page-body" });
  const el = h("section", { class: "page page--changelog" }, topbar({ title: "What's new", sub: "Every merged change, newest first", back: { href: "#/settings/updates", label: "Back to Updates" } }), body);
  const banner = createUpdateBanner(updates), listEl = h("div", { class: "cl-list" });
  body.append(h("div", { class: "changelog" }, banner.el, listEl));
  let shown = "", last = 0, generatedAt = null, live = null, gate = gateCtx(null);
  const summary = (items) => h("span", { class: "cl-sum" }, ...items.flatMap((e, i) => [i ? " · " : null, FIX_WORD[e.kind] || null, ...byxText(e.text), e.pr ? h("span", { class: "cl-pr" }, " #" + e.pr) : null]));
  function draw() {
    const entries = visibleChangelog(mergeChangelog(live), (name) => featureOn(name, gate));
    const sig = JSON.stringify(entries) + generatedAt;
    if (sig === shown) return;                 // update() runs on every store change; only redraw when the list changed
    shown = sig;
    const rows = releaseRows(entries);
    listEl.replaceChildren(
      rows.length ? card(rows.map((r) => item(r.label, summary(r.items))), { list: true, cls: "cl-card" }) : empty({ title: "Nothing to show yet", text: "Changes appear here once they are merged." }),
      generatedAt ? h("p", { class: "cl-gen" }, "Updated when it was last deployed, " + new Date(generatedAt).toLocaleString() + ".") : null);
  }
  return {
    el,
    update(st = {}) {
      gate = gateCtx({ features: st.features, mode: st.mode, linked: !!st.linked, switchOn: privateSwitchOn(globalThis.localStorage) });
      banner.update();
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
