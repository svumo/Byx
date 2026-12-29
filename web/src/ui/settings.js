// Settings (spec 6.9, concept #prefs): the shell and the "This app" sections.
//   Shell: a left nav (180 px, sticky; the groups of lib/settingsNav.js with small notes such as "0 linked") and the section on the right. Each section has
//   its own route, #/settings/<sec> (#/settings is General). At 899 px and below the nav is a horizontal row of tabs without the group labels (settings.css).
//   Byx Desktop, nothing linked and the Link card not dismissed: the "Link your Server" card under General, with its own dismiss (the sidebar card's key).
//   Sections: General (ui/settingsGeneral.js), Accounts (ui/logins.js), Project folders (ui/settingsProjects.js), Shared setup (ui/sharedSetup.js), Other providers (ui/providers.js),
//   Notifications (ui/notifyControl.js, and the Sound group under it, ui/soundControl.js), Voice input (ui/settingsVoice.js); Connections: Servers on Byx Desktop (ui/linkedServers.js), Server usage on the Web console (ui/usage.js, live only while open);
//   Safety: Sign-in and security, Approvals and audit (ui/security.js: the old Security page's parts; #/security opens Approvals and audit); About: Updates.
// Each section is one persistent element (a half-typed form survives a redraw); only the one on screen is updated, so a section loads its data when it is opened.
import { h } from "../lib/dom.js";
import { topbar, switchEl, callout, card, item } from "../components.js";
import { transportMode } from "../lib/transport.js";
import { desktopLinks } from "../lib/linkedServers.js";
import { gateCtx, featureOn, privateSwitchOn } from "../lib/features.js";
import { getJson } from "../lib/socket.js";
import { linkDismissed, dismissLink, LINK_HIDE_EVENT, LINK_COPY } from "../lib/sidebarPrefs.js";
import { icon } from "../lib/icons.js";
import { settingsNav, settingsSection, showLinkCallout, settingsHash } from "../lib/settingsNav.js";
import { createGeneral } from "./settingsGeneral.js";
import { createLogins } from "./logins.js";
import { createSharedSetup } from "./sharedSetup.js";
import { createCrosstalkPanel } from "./crosstalk.js";
import { createProviders } from "./providers.js";
import { createFlowsSettings } from "./settingsFlows.js";
import { createNotifyControl } from "./notifyControl.js";
import { createSoundControl } from "./soundControl.js";
import { createLinkedServers } from "./linkedServers.js";
import { createSecurity } from "./security.js";
import { createUsage } from "./usage.js";
import { createUpdates } from "./settingsUpdates.js";
import { createPanelTabsSettings } from "./settingsPanelTabs.js";
import { createProjectFolders } from "./settingsProjects.js";
import { createVoiceSettings } from "./settingsVoice.js";


// switching: { get(), set(on) } in Byx Desktop only (app.js), else null: the Linked Servers switch (Server switching, lib/machines.js), off by default.
// serverRows: a private build's rows under each Linked Server (ui/linkedServers.js); public Byx passes none.
// extras: Byx Desktop's per-Server switch for a Server's extra features (ui/linkedServers.js extras; app.js), else null.
// onProjects(list): the project list after Settings › Project folders changed it (app.js puts it in the store).
// updates: the update notice (lib/updateNotice.js; Byx Desktop only): the Updates section's switch for the automatic check.
// panelTabs: { tp, existing } (app.js): the Panel tabs card under General (ui/settingsPanelTabs.js), which tabs a new chat shows; none = no card.
export function createSettings({ getAccent, onAccent, getTheme = () => "dark", onTheme = () => {}, ws = null, bus = null, nav = undefined, onAccountsChanged = () => {}, switching = null, mode: fixedMode = null, desktop = undefined, serverRows = [], panelTabs = null, extras = null, onProjects = () => {}, updates: updateNotice = null, onFlows = () => {}, getLearning = () => false, onLearning = null }) {
  const navEl = h("nav", { class: "snav", "aria-label": "Settings sections" });
  const slot = h("div", { class: "set-slot" }), linkSlot = h("div", { class: "set-linkslot" });
  const main = h("div", { class: "set-main" }, slot, linkSlot);
  const body = h("div", { class: "page-body settings" }, h("div", { class: "set" }, navEl, main));
  const el = h("section", { class: "page" }, topbar({ title: "Settings" }), body);
  let gate = gateCtx(null);

  const general = createGeneral({ getAccent, onAccent, getTheme, onTheme, getLearning, onLearning, ...(desktop === undefined ? {} : { desktop }) });
  const ptabs = panelTabs ? createPanelTabsSettings(panelTabs) : null;
  const generalEl = ptabs ? h("div", { class: "set-gen" }, general.el, ptabs.el) : general.el;
  const logins = createLogins({ ws, bus, nav, onChanged: onAccountsChanged });      // the logins of Claude Code, Copilot and Codex: v2/account-store.js
  const folders = createProjectFolders({ onProjects });                            // where projects are looked for: project-folders.js
  const shared = createSharedSetup();                                               // one setup for all of the accounts: v2/shared-setup.js
  const crosstalk = createCrosstalkPanel();                                        // the Crosstalk plugin per account: v2/crosstalk.js
  const providers = createProviders({ onChanged: onAccountsChanged });              // other providers: v2/custom-providers.js
  const flows = createFlowsSettings({ onChanged: onFlows });                        // Flows: the switch and their API keys (v2/flows/)
  const notify = createNotifyControl({ getGate: () => gate });
  const sound = createSoundControl();                                               // an optional chime when a chat finishes: this device only (lib/doneSound.js)
  const notifyEl = h("div", { class: "set-notify" }, notify.el, sound.el);
  const voice = createVoiceSettings();                                              // speech to text on this machine: v2/voice.js
  // Byx Desktop only: Link a Server and the Linked Servers (ui/linkedServers.js, R18 redraws it); a Server's own console has none
  const modeAtStart = (fixedMode || transportMode()) === "desktop" ? "desktop" : "server";
  let lastSt = /** @type {any} */ (null);
  const links = modeAtStart === "desktop" ? desktopLinks() : null, linked = links ? createLinkedServers({ ...links, serverRows, extras, onChange: () => { if (lastSt) api.update(lastSt); } }) : null;
  const security = createSecurity({ mode: modeAtStart, links: () => (links ? links.provider.entries().map((e) => ({ name: e.name || "", origin: e.origin, state: e.state })) : []), on: (cap) => featureOn(cap, gate) });
  const usage = modeAtStart === "server" && ws && bus ? createUsage({ ws, bus, ...(nav ? { nav } : {}) }) : null;      // Server usage: the Web console only (spec 2)
  let version = "", helloAsked = false;
  const updates = createUpdates({ mode: modeAtStart, getVersion: () => version, notice: updateNotice });
  const switchSec = switching ? h("div", { class: "grp" }, h("h3", null, "Servers in the sidebar"),
    card([item("Show Servers in the sidebar (preview)", "The sidebar lists This computer and the Servers this app is linked to, and New chat can pick where a chat runs.", switchEl({ checked: switching.get(), label: "Show Linked Servers in the sidebar", onChange: (v) => switching.set(v) }))], { list: true })) : null;
  const servers = linked ? { el: h("div", { class: "set-servers" }, linked.el, ...(switchSec ? [switchSec] : [])), update() { linked.update(); } } : null;

  let lastNotify = 0, lastApp = 0, flowsSeen = null, ctSeen = null;
  const SECTIONS = {
    general: { el: generalEl, update(st) { general.update(st); if (ptabs) ptabs.update(); if (Date.now() - lastApp > 4000) { lastApp = Date.now(); general.refresh(); } } },
    accounts: { el: logins.el, update() { logins.update(); } },
    projects: { el: folders.el, update() { folders.update(); }, hide() { folders.hide(); } },
    shared: { el: shared.el, update() { shared.update(); } },
    crosstalk: { el: crosstalk.el, update(st) { if (ctSeen !== st.route) { ctSeen = st.route; crosstalk.update(); } } },      // read once each time the section is opened
    providers: { el: providers.el, update() { providers.update(); } },
    flows: { el: flows.el, update(st) { if (flowsSeen !== st.route) { flowsSeen = st.route; flows.update(); } } },      // read once each time the section is opened
    notify: { el: notifyEl, update() { if (Date.now() - lastNotify > 4000) { lastNotify = Date.now(); notify.refresh(true); } } },      // checked at most every 4 s
    voice: { el: voice.el, update() { voice.update(); }, hide() { voice.hide(); } },
    ...(servers ? { servers } : {}),
    ...(usage ? { usage } : {}),
    security: security.signIn,
    approvals: security.approvals,
    updates,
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
  // The Link card's Settings copy: on General only, under the section (the sidebar card already asks on every screen), with its own dismiss, which is the
  // sidebar card's (one key, lib/sidebarPrefs.js dismissLink), so hiding it in either place hides both.
  let calloutShown = null;
  const hideCallout = () => { dismissLink(); drawCallout(false); };
  try { globalThis.addEventListener(LINK_HIDE_EVENT, () => drawCallout(false)); } catch { /* no window events */ }
  function drawCallout(show) {
    if (show === calloutShown) return;
    calloutShown = show;
    const card = show ? h("div", { class: "set-link", role: "region", "aria-label": LINK_COPY.title },
      callout({ icon: "server", title: LINK_COPY.title, text: LINK_COPY.text, action: h("button", { class: "iconbtn set-link-x", type: "button", "aria-label": "Dismiss", title: LINK_COPY.later, onClick: hideCallout }, icon("x", 14)) }),
      h("div", { class: "set-link-acts" }, h("a", { class: "btn btn--primary", href: settingsHash("servers") }, "Link a Server"), h("button", { class: "btn btn--ghost", type: "button", onClick: hideCallout }, "Not now")),
      h("p", { class: "set-link-later" }, LINK_COPY.later)) : null;
    linkSlot.replaceChildren(...(card ? [card] : []));
  }

  const api = {
    el,
    /** st: the app state (route.sub: the section; mode, linked, features: spec 2 and 4; termMax: the engine's terminal cap). */
    update(st = /** @type {any} */ ({})) {
      const mode = fixedMode || (st.mode === "desktop" ? "desktop" : st.mode === "server" ? "server" : transportMode() === "desktop" ? "desktop" : "server");
      lastSt = st;
      gate = gateCtx({ features: st.features, mode, linked: !!st.linked, switchOn: privateSwitchOn(globalThis.localStorage) });
      if (!helloAsked) { helloAsked = true; getJson("/api/hello").then((r) => { if (r && typeof r.version === "string" && r.version !== version) { version = r.version; if (lastSt) api.update(lastSt); } }, () => {}); }      // the version for Updates (and its nav note)
      let sec = settingsSection(st.route && st.route.sub, mode);
      if (!SECTIONS[sec]) sec = "general";
      drawNav(settingsNav({ mode, linkedCount: linked ? linked.linkedCount() : st.linked ? 1 : 0, version }), sec);
      drawCallout(showLinkCallout({ mode, linked: !!st.linked, dismissed: linkDismissed(), sec }));
      if (shownSec !== sec) { const prev = /** @type {any} */ (SECTIONS)[shownSec]; if (prev && prev.hide) prev.hide(); shownSec = sec; slot.replaceChildren(SECTIONS[sec].el); slot.dataset.sec = sec; }
      SECTIONS[sec].update(st);
    },
    /** Settings left the screen: the open section stops what it runs (Server usage's live samples, the security refresh). */
    hide() { const cur = /** @type {any} */ (SECTIONS)[shownSec]; if (cur && cur.hide) cur.hide(); shownSec = ""; },
  };
  return api;
}
