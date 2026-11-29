// Destinations that are not built yet get an honest placeholder, and Settings has the accent colour picker.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { PRESETS, tok, DEFAULT_ACCENT, presetName } from "../lib/accent.js";
import { createNotifyControl } from "./notifyControl.js";
import { segmented, topbar, switchEl } from "../components.js";
import { THEMES, LABELS } from "../lib/theme.js";
import { CHANGELOG, KIND_LABEL, groupByDate, mergeChangelog } from "../lib/changelog.js";
import { getJson } from "../lib/socket.js";
import { lockup, byxText } from "../lib/brand.js";
import { createProviders } from "./providers.js";
import { createLogins } from "./logins.js";
import { createDesktopApp } from "./desktopApp.js";
import { hasShell } from "../lib/shell.js";
import { transportMode } from "../lib/transport.js";
import { desktopLinks } from "../lib/linkedServers.js";
import { createLinkedServers } from "./linkedServers.js";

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

// switching: { get(), set(on) } in Byx Desktop only (app.js), else null: the Linked Servers switch (Server switching, lib/machines.js), off by default.
export function createSettings({ getAccent, onAccent, getTheme = () => "dark", onTheme = () => {}, ws = null, bus = null, nav = undefined, onAccountsChanged = () => {}, switching = null }) {
  const body = h("div", { class: "page-body settings" });
  const head = h("div", null, topbar("Settings"));
  const el = h("section", { class: "page" }, head, body);
  // Appearance, then notifications. Each part is its own element so redrawing one never disturbs another.
  const about = h("div", { class: "set-sec set-brand" }, lockup(48), h("p", { class: "set-p" }, "A private console for your own machines: your Claude Code terminals and SSH hosts in one place."));
  const appear = h("div", { class: "set-sec" });
  const logins = createLogins({ ws, bus, nav, onChanged: onAccountsChanged });      // the logins of Claude Code, Copilot and Codex (Settings): v2/account-store.js
  const loginSec = h("div", { class: "set-sec" }, logins.el);
  // Byx Desktop only: Link a Server and the Linked Servers (ui/linkedServers.js); a Server's own console has none
  const links = transportMode() === "desktop" ? desktopLinks() : null, linked = links ? createLinkedServers(links) : null;
  body.append(about, ...(linked ? [linked.el] : []), loginSec, appear);
  const providers = createProviders({});      // other providers (Settings): v2/custom-providers.js
  const provSec = h("div", { class: "set-sec" }, providers.el);
  function draw() {
    const mode = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";      // the swatches show the accent as this theme draws it
    const cur = getAccent(), t = tok(cur, mode), custom = presetName(cur) === "Custom";
    appear.replaceChildren(
      h("h2", { class: "set-h" }, "Appearance"),
      h("p", { class: "set-p" }, "Theme. System follows your device and switches with it."),
      h("div", { class: "set-theme" }, segmented({ options: THEMES.map((v) => ({ value: v, label: LABELS[v] })), value: getTheme(), onChange: (v) => onTheme(v) })),
      h("p", { class: "set-p" }, "The accent colour is used for buttons, selection and links. Status colours never change: running is always green, idle grey, needs you amber, failed red."),
      h("div", { class: "swatches", role: "radiogroup", "aria-label": "Accent colour" },
        ...PRESETS.map((p) => { const on = p.hex.toLowerCase() === cur.toLowerCase(); return h("button", { type: "button", class: "swatch" + (on ? " on" : ""), role: "radio", "aria-checked": String(on), title: p.name, onClick: () => { onAccent(p.hex); draw(); } }, h("span", { class: "sw", style: { background: tok(p.hex, mode).acc } }), h("span", null, p.name)); }),
        // a saved accent that is no longer a preset (one of the old nine, or set elsewhere) still applies and shows as Custom
        ...(custom ? [h("button", { type: "button", class: "swatch on", role: "radio", "aria-checked": "true", title: "Custom " + cur }, h("span", { class: "sw", style: { background: t.acc } }), h("span", null, "Custom"))] : [])),
      h("div", { class: "set-read mono" }, "Using " + t.acc + " · " + (t.onAcc === "#ffffff" ? "white" : "ink") + " text contrast " + t.contrast + ":1" + (t.acc.toLowerCase() !== cur.toLowerCase() ? " (darkened from " + cur + " so text stays readable)" : "")),
      h("div", { class: "set-prev" }, h("button", { class: "btn btn--primary", type: "button" }, "Primary action"), h("span", { class: "pill pill--running" }, h("span", { class: "dot dot--running" }), "Running"), h("span", { class: "pill pill--idle" }, h("span", { class: "dot dot--idle" }), "Idle"),
        h("span", { class: "pill", style: { background: "var(--bg3)", color: "var(--warn)" } }, h("span", { class: "dot dot--needs" }), "Needs you"), h("span", { class: "pill", style: { background: "var(--bg3)", color: "var(--err)" } }, h("span", { class: "dot dot--failed" }), "Failed")),
      h("div", null, h("button", { class: "btn btn--ghost", type: "button", onClick: () => { onAccent(DEFAULT_ACCENT); draw(); } }, "Reset to green")),
      h("p", { class: "set-p set-note" }, "Saved on the server for your login, so your phone and desktop match. This browser keeps a copy so the page paints in your colour before the server answers."));
  }
  const notify = createNotifyControl(); let last = 0;   // notifications live under the appearance section; checked at most every 4 s
  // Server usage: its own page (ui/usage.js), so the live samples only run while someone looks at it
  const usageSec = h("div", { class: "set-sec" }, h("h2", { class: "set-h" }, "Server usage"),
    h("p", { class: "set-p" }, "How loaded this machine is: CPU, memory, disks, network, the busiest programs and what the terminals use."),
    h("div", null, h("a", { class: "btn", href: "#/settings/usage" }, icon("server", 15), "Open server usage")));
  const app = hasShell() ? createDesktopApp() : null;      // Byx Desktop only: start at login and Quit (ui/desktopApp.js)
  // Server switching (Byx Desktop only): a preview switch, kept in this browser, that puts the Linked Servers above into the sidebar
  const switchSec = switching ? h("div", { class: "set-sec" }, h("h2", { class: "set-h" }, "Servers in the sidebar"),
    h("div", { class: "set-row" }, h("span", { class: "grow" }, "Show Servers in the sidebar (preview)"), switchEl({ checked: switching.get(), label: "Show Linked Servers in the sidebar", onChange: (v) => switching.set(v) })),
    h("p", { class: "set-p set-note" }, "The sidebar's Servers section lists This computer and the Servers this app is linked to, their chats carry a location tag, and New session can pick where a chat runs. Link a Server above first.")) : null;
  body.append(notify.el, ...(app ? [app.el] : []), provSec, usageSec);
  if (switchSec) body.append(switchSec);
  return { el, update() { draw(); logins.update(); providers.update(); if (linked) linked.update(); if (Date.now() - last > 4000) { last = Date.now(); notify.refresh(true); if (app) app.refresh(); } } };
}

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
