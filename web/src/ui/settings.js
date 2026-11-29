// Settings (spec 6.9, concept #prefs): the shell and the "This app" sections.
//   Shell: a left nav (180 px, sticky; the groups of lib/settingsNav.js with small notes such as "0 linked") and the section on the right. Each section has
//   its own route, #/settings/<sec> (#/settings is General). At 899 px and below the nav is a horizontal row of tabs without the group labels (settings.css).
//   Byx Desktop, nothing linked and the Link card not dismissed: the "Link your Server" callout on top of every section but Servers.
//   Sections: General (ui/settingsGeneral.js), Accounts (ui/logins.js), Shared setup (ui/sharedSetup.js), Other providers (ui/providers.js),
//   Notifications (ui/notifyControl.js), and on Byx Desktop Servers (ui/linkedServers.js, as today). Server usage keeps its own page (#/settings/usage, ui/usage.js).
// Each section is one persistent element (a half-typed form survives a redraw); only the one on screen is updated, so a section loads its data when it is opened.
import { h } from "../lib/dom.js";
import { topbar, switchEl, callout, card, item } from "../components.js";
import { transportMode } from "../lib/transport.js";
import { desktopLinks } from "../lib/linkedServers.js";
import { gateCtx } from "../lib/features.js";
import { LINK_HIDE_KEY } from "../lib/sidebarPrefs.js";
import { settingsNav, settingsSection, showLinkCallout, settingsHash } from "../lib/settingsNav.js";
import { createGeneral } from "./settingsGeneral.js";
import { createLogins } from "./logins.js";
import { createSharedSetup } from "./sharedSetup.js";
import { createProviders } from "./providers.js";
import { createNotifyControl } from "./notifyControl.js";
import { createLinkedServers } from "./linkedServers.js";

const linkDismissed = () => { try { return localStorage.getItem(LINK_HIDE_KEY) === "1"; } catch { return false; } };

// switching: { get(), set(on) } in Byx Desktop only (app.js), else null: the Linked Servers switch (Server switching, lib/machines.js), off by default.
export function createSettings({ getAccent, onAccent, getTheme = () => "dark", onTheme = () => {}, ws = null, bus = null, nav = undefined, onAccountsChanged = () => {}, switching = null, mode: fixedMode = null, desktop = undefined }) {
  const navEl = h("nav", { class: "snav", "aria-label": "Settings sections" });
  const top = h("div", { class: "set-top" }), slot = h("div", { class: "set-slot" });
  const main = h("div", { class: "set-main" }, top, slot);
  const body = h("div", { class: "page-body settings" }, h("div", { class: "set" }, navEl, main));
  const el = h("section", { class: "page" }, topbar({ title: "Settings" }), body);
  let gate = gateCtx(null);

  const general = createGeneral({ getAccent, onAccent, getTheme, onTheme, ...(desktop === undefined ? {} : { desktop }) });
  const logins = createLogins({ ws, bus, nav, onChanged: onAccountsChanged });      // the logins of Claude Code, Copilot and Codex: v2/account-store.js
  const shared = createSharedSetup();                                               // one setup for all of the accounts: v2/shared-setup.js
  const providers = createProviders({ onChanged: onAccountsChanged });              // other providers: v2/custom-providers.js
  const notify = createNotifyControl({ getGate: () => gate });
  // Byx Desktop only: Link a Server and the Linked Servers (ui/linkedServers.js, R18 redraws it); a Server's own console has none
  const links = (fixedMode || transportMode()) === "desktop" ? desktopLinks() : null, linked = links ? createLinkedServers(links) : null;
  const switchSec = switching ? h("div", { class: "grp" }, h("h3", null, "Servers in the sidebar"),
    card([item("Show Servers in the sidebar (preview)", "The sidebar lists This computer and the Servers this app is linked to, and New chat can pick where a chat runs.", switchEl({ checked: switching.get(), label: "Show Linked Servers in the sidebar", onChange: (v) => switching.set(v) }))], { list: true })) : null;
  const servers = linked ? { el: h("div", { class: "set-servers" }, linked.el, ...(switchSec ? [switchSec] : [])), update() { linked.update(); } } : null;

  let lastNotify = 0, lastApp = 0;
  const SECTIONS = {
    general: { el: general.el, update(st) { general.update(st); if (Date.now() - lastApp > 4000) { lastApp = Date.now(); general.refresh(); } } },
    accounts: { el: logins.el, update() { logins.update(); } },
    shared: { el: shared.el, update() { shared.update(); } },
    providers: { el: providers.el, update() { providers.update(); } },
    notify: { el: notify.el, update() { if (Date.now() - lastNotify > 4000) { lastNotify = Date.now(); notify.refresh(true); } } },      // checked at most every 4 s
    ...(servers ? { servers } : {}),
  };

  let navSig = "", shownSec = "";
  function drawNav(groups, sec) {
    const sig = JSON.stringify([groups, sec]);
    if (sig === navSig) return;
    navSig = sig;
    navEl.replaceChildren(...groups.flatMap((g) => [h("span", { class: "g" }, g.group), ...g.items.map((it) => h("a", {
      href: it.href, class: it.sec === sec ? "on" : null, "aria-current": it.sec === sec ? "page" : null, dataset: { sec: it.sec } }, h("span", null, it.label), it.note ? h("small", null, it.note) : null))]));
    const on = navEl.querySelector("a.on");
    if (on && on.scrollIntoView && typeof matchMedia === "function" && matchMedia("(max-width: 899px)").matches) on.scrollIntoView({ block: "nearest", inline: "nearest" });      // the tab row keeps the open section in view
  }
  let calloutShown = null;
  function drawCallout(show) {
    if (show === calloutShown) return;
    calloutShown = show;
    top.replaceChildren(...(show ? [callout({ icon: "server", title: "Link your Server", text: "See its chats here and start chats on it. About a minute.", action: h("a", { class: "btn btn--primary", href: settingsHash("servers") }, "Link a Server") })] : []));
  }

  return {
    el,
    /** st: the app state (route.sub: the section; mode, linked, features: spec 2 and 4; termMax: the engine's terminal cap). */
    update(st = /** @type {any} */ ({})) {
      const mode = fixedMode || (st.mode === "desktop" ? "desktop" : st.mode === "server" ? "server" : transportMode() === "desktop" ? "desktop" : "server");
      gate = gateCtx({ features: st.features, mode, linked: !!st.linked, switchOn: false });
      let sec = settingsSection(st.route && st.route.sub, mode);
      if (!SECTIONS[sec]) sec = "general";
      drawNav(settingsNav({ mode, linkedCount: st.linked ? 1 : 0 }), sec);
      drawCallout(showLinkCallout({ mode, linked: !!st.linked, dismissed: linkDismissed(), sec }));
      if (shownSec !== sec) { shownSec = sec; slot.replaceChildren(SECTIONS[sec].el); slot.dataset.sec = sec; }
      SECTIONS[sec].update(st);
    },
  };
}
