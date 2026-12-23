// App wiring: one store, one /ws connection, a hash router, and the views for the Sessions destination.
import { chatRow } from "./lib/chatRow.js";
import { setBackChat, refreshBackChat, refreshUpdateRing } from "./components.js";
import { setChatNames, chatName } from "./lib/group.js";
import { h } from "./lib/dom.js";
import { setProjectColors } from "./lib/projColor.js";
import { icon } from "./lib/icons.js";
import { createStore } from "./lib/store.js";
import { migrateOldPush, navTarget } from "./lib/push.js";
import { createBus } from "./lib/bus.js";
import { createSocket, getJson, postJson } from "./lib/socket.js";
import { putList, forgetAsked } from "./lib/modelList.js";
import { loadAccounts } from "./lib/accounts.js";
import { createTabsSync } from "./lib/tabsSync.js";
import { loadAttach, loadTerminals } from "./lib/data.js";
import { parseRoute, accountOrDefault, norm, groupSessions, projectItems, applyOrder, newChatHash } from "./lib/group.js";
import { trapTab } from "./components.js";
import { createMux } from "./ui/mux.js";
import { openAttachPopover } from "./ui/quickNew.js";
import { tabOf as muxTabOf, readMux, saveMux, shareMux, adoptShared, isMulti, allIds as muxAll, endSplit as muxEnd, open as muxOpen, addTab as muxAddTab, activate as muxActivate, close as muxClose, closeTab as muxCloseTab, moveWin as muxMoveWin, openAt as muxOpenAt, moveTab as muxMoveTab, splitTabAt as muxSplitTab, mergeWindow as muxMerge, follow as muxFollow, prune as muxPrune, setTab as muxSetTab, groupsOf as muxGroups, openTab as muxOpenTab, openPanel as muxOpenPanel, chatOf as muxChatOf, popRecent, keep as muxKeep, previewOf, soloPreview } from "./lib/mux.js";
import { takePreview } from "./lib/preview.js";
import { cleanEarlierChats, EARLIER_ROUTE } from "./lib/earlierChats.js";
import { loadAccent, saveAccent, applyAccent } from "./lib/accent.js";
import * as Theme from "./lib/theme.js";
import { startViewportHeight } from "./lib/viewportHeight.js";
import { readLayout, sectionOrder } from "./lib/layout.js";
import { createResizer, setWidthVar } from "./ui/resizer.js";
import { createSidebar } from "./ui/sidebar.js";
import { createEarlierChatView } from "./ui/earlierChat.js";
import { createSyncedChatView } from "./ui/syncedChat.js";
import { cleanSynced, SYNCED_ROUTE, syncedTitle, parseSyncedId } from "./lib/syncedChats.js";
import { createNewChat } from "./ui/newChat.js";
import { createPanelActions } from "./lib/panelActions.js";
import { createPanel } from "./ui/panel.js";
import { atPath } from "./lib/filesView.js";
import { createPlaceholder, createChangelog } from "./ui/pages.js";
import { createSettings } from "./ui/settings.js";
import { createFlowsPage } from "./ui/flows.js";
import { createFleet } from "./ui/fleet.js";
import { createLibrary } from "./ui/library.js";
import { createClaudeMemory } from "./ui/claudeMemory.js";
import { openAttachPicker } from "./ui/attachPicker.js";
import { createTermView } from "./ui/termView.js";
import { createOutbox, createOutboxes, outboxGoneNotice } from "./lib/outbox.js";
import { isTermId, reduceTerms, termRows, viewAccount } from "./lib/termData.js";
import { terminalPanelData } from "./lib/termPanel.js";
import { setMentionSource } from "./ui/mention.js";
import { composerFiles, setAttachOpener } from "./ui/composer.js";
import { filesOf } from "./lib/fileAttach.js";
import { seen } from "./lib/seen.js";
import { createDoneSound, sharedSoundPrefs } from "./lib/doneSound.js";
import { SETTLE_MS } from "./lib/activity.js";
import { playChime, unlockAudio, canPlayNow, releaseAudio } from "./lib/chime.js";
import { transportMode } from "./lib/transport.js";
import { createUpdateNotice } from "./lib/updateNotice.js";
import { updateShell } from "./lib/shell.js";
import { SETTING_KEY as SWITCH_KEY, MOCK_KEY, switchingAvailable, switchingOn, mockOn, createMachines, remoteRows, remoteSeenTerms, remoteKeep, remoteKeepBase, remoteCounts, remoteIds, pendingRemoteIds, isRemoteId, findRemote, needsCount, machineOf } from "./lib/machines.js";
import { createMockProvider } from "./lib/machinesMock.js";
import { desktopLinks, engineSyncPrefs, OLD_SYNC_KEY } from "./lib/linkedServers.js";
import { gateCtx, privateSwitchOn, serverLinked, serverOrigin } from "./lib/features.js";
import { createServerPages, serverNav, chatActions, ROUTE as SERVER_PAGE } from "./lib/serverPages.js";
import { createServerPage, openServerSheet } from "./ui/serverPage.js";
import { createRemoteChat } from "./ui/remoteChat.js";
import { createMachineToasts } from "./ui/machineToasts.js";
import { createConnBar } from "./ui/connBar.js";
import { createLinkBar } from "./ui/linkBar.js";
import { createPhoneTabs } from "./ui/phoneTabs.js";
import { closeOnPhone, entryOf as phoneEntryOf } from "./lib/phoneTabs.js";
import { nextConnLost } from "./lib/connState.js";
import { readPanelTabs, savePanelTabs, setChatTab, resetChat, setDefault as setTabsDefault, hiddenFor, CACHE_KEY as PANEL_TABS_KEY } from "./lib/panelTabs.js";
import { settingsHash } from "./lib/settingsNav.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };

function readSidebar(s) {
  const v = readJson(s), list = (x) => (Array.isArray(x) ? x.filter((k) => typeof k === "string") : []);
  const lay = readLayout(v);          // widths and the folded flag: only kept when they are real values
  return { collapsed: list(v.collapsed), order: list(v.order), archived: list(v.archived), archivedSkills: list(v.archivedSkills), serverOrder: list(v.serverOrder), serverFolders: list(v.serverFolders), serverIn: list(v.serverIn), projectColors: list(v.projectColors), machineOrder: list(v.machineOrder), spaces: list(v.spaces), ...(Array.isArray(v.sectionOrder) ? { sectionOrder: sectionOrder(v.sectionOrder) } : {}),
    ...(typeof v.width === "number" ? { width: lay.width } : {}), ...(typeof v.panelWidth === "number" ? { panelWidth: lay.panelWidth } : {}), ...(v.hidden === true ? { hidden: true } : {}) };
}

function readJson(s) { try { const v = JSON.parse(s); return v && typeof v === "object" ? v : {}; } catch { return {}; } }

export function start(root) {
  let queuedAny = () => false;
  let accent = loadAccent(localStorage), theme = Theme.load(localStorage);
  const resolved = () => document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";      // the theme actually showing (system resolves to one of these)
  applyAccent(document.documentElement, accent, resolved());
  Theme.followSystem(() => theme, (t) => applyAccent(document.documentElement, accent, t));

  const store = createStore({
    route: parseRoute(location.hash), earlierChats: [], synced: { devices: [], records: [] }, projects: [], servers: [], attach: {}, terms: {},
    serverPages: {},      // Byx Desktop: each switched-on Linked Server's own pages, by its address (lib/serverPages.js)
    v2terms: [], termAccounts: [], termModes: [], termMax: 0, termsLoaded: false,   // Claude terminals from the terminal bridge (v2_term_*); `terms` above is Fleet's GET /api/terminals. Chats are exactly these terminals (termRows(v2terms) where a screen wants chat rows); earlierChats is the read-only history
    mux: readMux(ls.get("byx.v2.mux", "")),             // the split view: which chats are open side by side (lib/mux.js), kept per browser
    panelTabs: readPanelTabs(ls.get(PANEL_TABS_KEY, "")),   // which panel tabs each chat shows (lib/panelTabs.js): saved on the server per login like the sidebar, cached here for the first paint
    sidebar: readSidebar(ls.get("byx.v2.sidebar", "")),   // folded projects and their order: saved on the server per login, cached here so the first paint is right
    account: accountOrDefault(ls.get("byx.v2.account", "")), conn: "connecting", connLost: false, panel: ls.get("byx.v2.panel", "1") === "1", splitPanel: ls.get("byx.v2.splitPanel", "0") === "1",
    mode: transportMode() === "desktop" ? "desktop" : "server", linked: false, deviceName: "", features: [],      // Byx Desktop or a Server's Web console (spec 2); linked: Desktop has a Linked Server (the sidebar's Link card); features: the engine's private capabilities (spec 4, empty in public)
    updateRing: "",      // Byx Desktop: the newer version waiting that nobody has looked at (lib/updateNotice.js): the What's new bolt rings while it is set, "" otherwise
    linkRequests: [],      // a Server's Web console: Byx Desktops waiting to link (lib/linkRequests.js: the banner, the Settings badge)
    switching: false, machines: [], machinesLoaded: false,      // machinesLoaded: the provider's first push has arrived (or there is no provider). Server switching (Byx Desktop, behind a setting): the Linked Servers and their chats (lib/machines.js); off = none of it shows
  });
  const bus = createBus();
  // Byx Desktop: the Linked Servers (Settings and Server switching share them); the per-Server Sync choice and state are the engine's (sync-desktop.js, v2/sync-out.js)
  const syncPrefs = transportMode() === "desktop" ? engineSyncPrefs({ get: () => getJson("/api/v2/sync-out"), post: (b) => postJson("/api/v2/sync-out", b) }) : null;
  desktopLinks(globalThis, syncPrefs || undefined);
  try { localStorage.removeItem(OLD_SYNC_KEY); } catch { /* no storage */ }      // the window's old copy of the choice (it never sent anything): the engine keeps it now
  let ver = null;

  const ws = createSocket({
    onState: (conn) => { store.set({ conn, connLost: nextConnLost(store.get().connLost, conn) });      // connLost: the socket-lost banner over every screen (ui/connBar.js, spec 6.16)
      if (conn === "open") { forgetAsked(""); loadFlowsOn(); ws.send({ type: "v2_term_list" }); if (syncPrefs) syncPrefs.load(); loadLinkRequests(); } },
    onMessage(m) {
      if (typeof m.type === "string" && m.type.startsWith("v2_term_")) {
        const prev = store.get().v2terms, next = reduceTerms(prev, m);
        const list = m.type === "v2_term_list" ? { termsLoaded: true, termAccounts: m.accounts || [], termModes: m.modes || [], termMax: (m.capacity && m.capacity.max) || 0 } : null;
        const st = store.get(), same = !!list && st.termsLoaded && JSON.stringify([prev, st.termAccounts, st.termModes, st.termMax]) === JSON.stringify([next, list.termAccounts, list.termModes, list.termMax]);
        if ((next !== prev || list) && !same) store.set({ v2terms: next, ...list });     // the 20 s list poll answering what we already have does not redraw the whole app
        if (m.type === "v2_term_state" && !prev.some((t) => t.id === m.id)) ws.send({ type: "v2_term_list" });   // a terminal we have not heard of: fetch the full list
        bus.emit(m.type, m); return;
      }
      if (m.type === "v2_denied") putList("", m);      // a refused Refresh of a model list
      if (m.type === "v2_models") { putList("", m); return; }      // this computer's model lists: the pickers and chips listen (lib/modelList.js)
      // the account table changed, here or on another page, or an account signed in: read it again (that also asks for each model list once more) and redraw what lists accounts
      if (m.type === "v2_accounts_changed") loadAccounts().catch(() => {}).then(() => store.set({ accountsAt: Date.now() }));
      if (m.type === "v2_link_requests") { if (Array.isArray(m.pending)) store.set({ linkRequests: m.pending }); return; }      // a Byx Desktop asked to link, or a request was answered (v2/security.js)
      if (m.type === "v2_sync_out") { if (syncPrefs) syncPrefs.apply(m.servers); return; }      // the engine's Sync state for each Linked Server
      if (m.type === "ver") { if (ver === null) ver = m.v; else if (m.v !== ver) { if (!views.fresh.composer.hasContent() && !views.term.composer.hasContent() && !views.mux.hasContent() && !queuedAny()) location.reload(); } return; }
      if (m.type === "v2_settings") {
        const a = m.settings && m.settings.accent;
        if (a && a.toLowerCase() !== accent.toLowerCase()) setAccent(a, false);
        if (m.settings && m.settings.theme && Theme.normalize(m.settings.theme) !== theme) setTheme(m.settings.theme, false);
        if (m.settings && m.settings.sidebar) setSidebar({ ...store.get().sidebar, ...m.settings.sidebar }, false);
        if (m.settings && m.settings.panelTabs) setPanelTabs(readPanelTabs(m.settings.panelTabs), false);
        if (m.settings) tabsSync.heard(m.settings.tabs || null);
      } else if (m.type === "v2_tabs") {
        tabsSync.heard(m.tabs || null);
      } else if (m.type === "attach_note" || m.type === "attach_pending") {
        if (m.type === "attach_note") refreshAttach();
        for (const n of m.type === "attach_pending" ? m.pending || [] : [m]) if (isTermId(String(n.chat))) { views.term.attachNote(n); views.mux.attachNote(n); }     // a terminal chat's chips are drawn by its own view
        return;
      }
      bus.emit(m.type, m);
    },
  });

  const nav = (hash) => { location.hash = hash; };
  // Flows on this computer: whether their switch is on (the sidebar entry)
  const setFlowsOn = (on) => { if (!!on !== !!store.get().flowsOn) store.set({ flowsOn: !!on }); };
  function loadFlowsOn() { getJson("/api/v2/flows").then((j) => { if (j && j.ok) setFlowsOn(j.enabled); }, () => {}); }
  // newChat(path): a new chat in that folder. newChat("") (the sidebar's New session): a fresh one in the default folder, never the folder picked last time (that one is easy to miss).
  // newChat(path, { space, on }): the chat goes into that Space once it has started (New chat in a Space's or a chat's menu); on: a Linked Server, then path is its project name.
  const newChat = (projectPath, { space = "", on = "" } = {}) => nav(newChatHash(projectPath, { space, on }));

  // ---- the multiplexer: several chats open at once, one window each. State and rules in lib/mux.js (saved per browser); the windows are drawn by ui/mux.js.
  const hashOf = (id) => "#/sessions/" + encodeURIComponent(muxChatOf(id));      // a panel window (lib/mux.js panelRef) routes to its chat
  const setMux = (next, extra) => { if (next === store.get().mux && !extra) return; const before = shareMux(store.get().mux), now = shareMux(next); ls.set("byx.v2.mux", saveMux(next)); store.set({ mux: next, ...(extra || {}) }); if (now !== before) tabsSync.changed(); };
  // The open tabs are shared through the server (v2/settings.js tabs): every browser of this login, phone and desktop, shows the same chats open. The phone reads the
  // same state as one row of tabs (lib/phoneTabs.js). Window sizes stay per browser (lib/mux.js shareMux leaves them out, adoptShared keeps ours). Nothing is sent before the server's copy was heard, so a stale page cannot overwrite it.
  const tabsSync = createTabsSync({ read: () => shareMux(store.get().mux), apply: (raw) => setMux(adoptShared(store.get().mux, raw)), post: (tabs) => postJson("/api/v2/settings", { tabs }) });
  // Moves the page to a chat and changes the windows in one step (the route is set with them, so nothing draws a half-changed state while the hash event is on its way).
  const go = (hash, next) => { location.hash = hash; setMux(next, { route: parseRoute(hash) }); };
  // ---- which panel tabs each chat shows (lib/panelTabs.js): the details panel, each split window and Settings › General share these
  function setPanelTabs(next, save) {
    if (savePanelTabs(next) === savePanelTabs(store.get().panelTabs)) return;
    ls.set(PANEL_TABS_KEY, savePanelTabs(next));
    store.set({ panelTabs: next });
    if (save) postJson("/api/v2/settings", { panelTabs: { def: next.def, chats: next.chats } });
  }
  const tabPrefs = {
    get: () => store.get().panelTabs,
    set: (next) => setPanelTabs(next, true),
    toggle(id, tab, show) {
      setPanelTabs(setChatTab(store.get().panelTabs, id, tab, show), true);
      const m = store.get().mux;      // the split window was showing the tab just hidden: it shows Chat from now on (and stays there when the tab comes back)
      if (!show && hiddenFor(store.get().panelTabs, id).includes(tab) && muxTabOf(m, id) === tab) setMux(muxSetTab(m, id, "chat"));
    },
    reset: (id) => setPanelTabs(resetChat(store.get().panelTabs, id), true),
    setDefault: (def, mode) => setPanelTabs(setTabsDefault(store.get().panelTabs, def, mode, store.get().v2terms.map((t) => t.id)), true),
    // "Change default for new chats…": Settings › General, scrolled to the Panel tabs card
    openSettings() { nav(settingsHash("general")); setTimeout(() => { const c = document.getElementById("set-panel-tabs"); if (c && c.scrollIntoView) c.scrollIntoView({ block: "start" }); const f = c && c.querySelector("button.switch:not([disabled])"); if (f) f.focus({ preventScroll: true }); }, 60); },
  };
  const curChat = () => { const r = store.get().route; return r.dest === "sessions" && (isTermId(r.id) || (store.get().switching && isRemoteId(r.id))) ? r.id : ""; };
  // into: the chat of a window that takes the new chat as another of its tabs; without it the chat opens in a window of its own (a full view makes it a tab of the focused window).
  function openBeside(id, into) { const st = store.get(); go(hashOf(id), into ? muxAddTab(st.mux, id, into) : muxOpen(st.mux, id, curChat())); }
  // Open: the chat as another tab of that window (from one chat on screen: one window holding both, lib/mux.js openTab)
  function openHere(id, into) { const st = store.get(); go(hashOf(id), muxOpenTab(st.mux, id, curChat(), into)); }
  // The "+" popover (ui/quickNew.js, spec 6.4): Create new chat (the quick start form), then Recent with Open (here) and Beside (a window of its own).
  // into: the chat of the window it belongs to (a window's +, the split header's "+ Attach a chat"); none: the chat header's Split button on one chat.
  function besideMenu(anchor, into) {
    const st = store.get(), taken = isMulti(st.mux) ? muxAll(st.mux) : [curChat()];
    const near = (st.v2terms || []).find((t) => t.id === (into || curChat())), cwd = near ? near.cwd || "" : "";
    openAttachPopover(anchor, { ws, bus, getState: () => store.get(), rows: popRecent(chatRows(st), taken), project: cwd, account: near ? near.account || "" : "",
      onOpen: (id) => openHere(id, into), onBeside: (id) => openBeside(id), onStarted: (id, beside) => (beside ? openBeside(id) : openHere(id, into)), remoteStart: store.get().switching ? remoteStart : null, sessionOf,
      setLayout: (patch) => setSidebar({ ...store.get().sidebar, ...patch }, true) });
  }
  const muxCb = {
    onFocus: (id) => { const m = store.get().mux; if (isMulti(m) && m.focus !== id) go(hashOf(id), { ...m, focus: id }); },
    onClose: (id) => { const r = muxClose(store.get().mux, id); if (r.last) go(hashOf(r.last), r.mux); else setMux(r.mux); },
    onWinMove: (id, toId, side) => { const m = muxMoveWin(store.get().mux, id, toId, side); if (m !== store.get().mux) go(hashOf(m.focus), m); },
    onLayout: (tree) => setMux({ ...store.get().mux, tree }),
    // a panel tab dragged out of a window's tab row, or moved from its menu: that panel in a window of its own (lib/mux.js openPanel; the chat's hidden tabs never open)
    onPanel: (id, tab, toId, side, before) => { const cur = store.get().mux, m = muxOpenPanel(cur, id, tab, toId, side, { hidden: hiddenFor(store.get().panelTabs, id), before }); if (m !== cur) go(hashOf(m.focus), m); },
    onChatDrop: (id, toId, side) => { const cur = store.get().mux, m = side ? muxOpenAt(cur, id, toId, side) : muxAddTab(cur, id, toId); if (m !== cur) go(hashOf(id), m); },
    // dragged tabs and windows: the moved chat takes focus, so the route follows it (an unchanged state is a refused drop: nothing happens)
    onTabMove: (id, toId, before) => { const m = muxMoveTab(store.get().mux, id, toId, before); if (m !== store.get().mux) go(hashOf(m.focus), m); },
    onTabSplit: (id, nearId, side) => { const m = muxSplitTab(store.get().mux, id, nearId, side); if (m !== store.get().mux) go(hashOf(m.focus), m); },
    onMerge: (id, toId) => { const m = muxMerge(store.get().mux, id, toId); if (m !== store.get().mux) go(hashOf(m.focus), m); },
    onTab: (id, tab) => setMux(muxSetTab(store.get().mux, id, tab)),
    onTabSelect: (id) => { const m = muxActivate(store.get().mux, id); if (m !== store.get().mux) go(hashOf(id), m); },
    onTabClose: (id) => { const r = muxCloseTab(store.get().mux, id); if (r.last) go(hashOf(r.last), r.mux); else setMux(r.mux); },
    onTabAdd: (anchor, id) => besideMenu(anchor, id),
    onExit: () => { const m = store.get().mux; go(hashOf(m.focus || m.ids[0]), muxEnd(m)); },
  };
  function flashAny(id, kind, text) { if (!views.mux.flashFor(id, kind, text)) views.term.flashFor(id, kind, text); }

  // ---- Server switching (Byx Desktop only, behind the Settings switch; lib/machines.js). The Linked Servers come from the shell's links (lib/linkedServers.js
  // createLinkedProvider, the same one Settings shows); a developer's dev flag swaps in the made-up ones (lib/machinesMock.js) instead.
  let machines = null;
  const machineActions = { list: () => store.get().machines, retry: (id) => { if (machines) machines.retry(id); }, setSync: (id, on, o) => { if (machines) machines.setSync(id, on, o); },
    setImages: (id, on) => { if (machines) machines.setImages(id, on); }, resumeSync: (id) => { if (machines) machines.resumeSync(id); },
    // an ssh host under a Linked Server: a new chat on it through that Server (lib/machines.js startRefusal says why not), a refusal said in the toast corner
    startChat: (id, ssh) => { if (!machines) return; const m = machineOf(store.get().machines, id); machines.startChat(id, { ssh }).then((r) => { if (r.ok) nav(hashOf(r.id)); else toasts.notice({ key: "start:" + id + ":" + ssh, from: m ? m.name : "Server", title: "Can't start a chat on " + ssh, text: r.error }); }); },
    saveTree: (id, list) => (machines && machines.saveTree ? machines.saveTree(id, list) : Promise.resolve(false)),      // Fleet's machine tree, kept on that Server (ui/fleetTree.js)
    link: () => nav("#/settings/servers") };      // Link a Server lives in Settings (ui/linkedServers.js)
  // New session's "where" chip on a Linked Server (ui/newChat.js): the chat starts there
  // One connected Server's chats for a chat view on it (lib/linkedServers.js session); null while switching is off or for the dev flag's made-up Servers
  const sessionOf = (id) => (machines && machines.session ? machines.session(id) : null);
  // A Linked Server's own pages (lib/serverPages.js): asked of each Server whose switch is on in Settings › Servers; they open as that Server's page in a frame (ui/serverPage.js),
  // which gets the device's access token for that Server from the shell (tokenFor) and nothing else.
  const tokenFor = (origin, fresh) => { const l = desktopLinks(); return l ? l.shell.accessToken(origin, !!fresh) : Promise.reject(new Error("not in the desktop app")); };
  const srvPages = createServerPages({ sessionOf, storage: localStorage, onChange: (got) => store.set({ serverPages: got }) });
  let pagesFor = null;
  store.subscribe((st) => { const list = st.switching ? st.machines : []; if (list !== pagesFor) { pagesFor = list; srvPages.update(list); } });
  const serverSheet = (m, a) => (term) => openServerSheet({ machine: m, action: a, term, tokenFor, nav, onChanged: (o) => srvPages.refresh(o), theme: resolved, accent: () => accent });
  const remoteStart = (id, ask) => (machines ? machines.startChat(id, ask) : Promise.resolve({ ok: false, error: "Server switching is off." }));
  // Open beside from a toast: beside the chat on screen, else beside the last chat you had open (else it just opens)
  const besideLast = (id) => { const last = ls.get("byx.v2.last", ""), cur = curChat() || (isTermId(last) && store.get().v2terms.some((t) => t.id === last) ? last : ""); if (!cur) nav(hashOf(id)); else go(hashOf(id), muxOpen(store.get().mux, id, cur)); };
  const toasts = createMachineToasts({ open: (id) => nav(hashOf(id)), beside: besideLast });
  // Queued follow-ups (lib/outbox.js): one outbox for the chats here and one per Linked Server, so a queued message is sent when its chat finishes even while another one is on screen.
  // One that could not be sent while its chat was not on screen is a card with the reason; the message stays in that chat's queue with Retry.
  const notSent = (key, from, title, why) => toasts.notice({ key: "queue:" + key, from, title: "A queued message was not sent" + (title ? ": " + title : ""), text: why });
  const outbox = createOutbox({ call: (m, ms) => ws.call(m, ms), terms: () => { const st = store.get(); return st.termsLoaded && st.conn === "open" ? st.v2terms || [] : null; },
    onFail: (id, why) => { const t = (store.get().v2terms || []).find((x) => x.id === id); notSent(id, "Queued message", chatName(id) || (t && t.name) || "", why); } });
  const outboxes = createOutboxes((mid) => createOutbox({ call: (m, ms) => { const s = sessionOf(mid); return s ? s.ws.call(m, ms) : Promise.resolve({ ok: false, error: "not connected" }); }, terms: () => { const s = sessionOf(mid); return s && s.open() ? s.terms() : null; },
    onFail: (id, why) => { const s = sessionOf(mid), t = s && s.terms().find((x) => x.id === id), m = machineOf(store.get().machines, mid); notSent(mid + "~" + id, m ? m.name : "Server", (t && t.name) || "", why); } }));
  queuedAny = () => [outbox, ...outboxes.all()].some((x) => x.queue.ids().length > 0);      // a new server version does not reload the page over messages still waiting to be sent
  const outboxFor = (mid) => outboxes.for(mid);
  // A terminal list that changed runs its outbox once: a paused or failed queue has no timer, so this is what drops (and says) the queue of a chat that was closed while no view drew.
  // A Server that was unlinked or revoked this device, or Server switching turned off, takes its outbox with it: its queued messages are dropped and said, and no longer hold a reload back.
  let boxTerms = null, boxMachines = null; const boxNames = new Map();
  store.subscribe((st) => {
    if (st.v2terms !== boxTerms) { boxTerms = st.v2terms; outbox.pump(); }
    const list = st.switching ? st.machines : [];
    if (list === boxMachines) return; boxMachines = list;
    for (const m of list) boxNames.set(m.id, m.name);
    if (!st.switching || st.machinesLoaded) {
      const gone = outboxes.keepOnly((mid) => st.switching && serverLinked(machineOf(list, mid))).map((g) => { const name = boxNames.get(g.id) || "Server"; boxNames.delete(g.id); return { name, dropped: g.dropped }; });
      const note = outboxGoneNotice(gone, st.switching); if (note) toasts.notice({ key: "queue-gone", ...note });
    }
    for (const b of outboxes.all()) b.pump();
  });
  function applySwitching() {
    const on = switchingOn({ mode: transportMode(), setting: ls.get(SWITCH_KEY, "") });
    if (on === !!machines) return;
    if (machines) { machines.stop(); machines = null; toasts.clear(); try { delete globalThis.__byxMockServers; } catch { /* ignore */ } store.set({ switching: false, machines: [], machinesLoaded: false }); return; }
    const links = desktopLinks(), provider = mockOn({ on, flag: ls.get(MOCK_KEY, "") }) ? createMockProvider() : links ? links.provider : null;
    if (provider && "sim" in provider) globalThis.__byxMockServers = provider.sim;      // dev only: try the states by hand (needs(), drop(), back(), offline(), revoke())
    machines = createMachines({ provider, onChange: (list, arrivals) => { store.set({ machines: list, machinesLoaded: true }); if (arrivals.length) toasts.add(arrivals, onScreenIds()); } });
    store.set({ switching: true, machinesLoaded: !provider }); machines.start();      // no provider: nothing will ever arrive, so saved Server tabs close at once
  }
  // The chat rows every list shows: this computer's terminals, then (switching on) the Linked Servers' chats with their location (lib/machines.js remoteRows).
  function chatRows(st) { return st.switching ? [...termRows(st.v2terms), ...remoteRows(st.machines)] : termRows(st.v2terms); }
  function onScreenIds() { const st = store.get(); return isMulti(st.mux) ? muxGroups(st.mux).map((g) => g.active) : st.route.dest === "sessions" && st.route.id ? [st.route.id] : []; }

  // The sidebar footer shows the account you are acting as: the open terminal chat's own, else the one new chats start on.
  const viewState = () => {
    const st = store.get();
    return { ...st, gate: gateCtx({ features: st.features, mode: st.mode, linked: st.linked, switchOn: privateSwitchOn(localStorage) }), sessions: chatRows(st), serverNav: st.switching ? serverNav(st.machines, st.serverPages, localStorage) : [], account: viewAccount({ routeId: st.route.id, terms: st.v2terms, own: null, fallback: accountOrDefault(ls.get("byx.v2.account", "")) }) };
  };
  // the sidebar's right-click "move to project": the server keeps it with the chat and tells every page (v2_term_state)
  const setChatProject = async (id, project) => {
    const r = await ws.call({ type: "v2_term_project", id, project });
    if (!r || r.type !== "v2_term_ack" || r.ok === false) { flashAny(id, "err", "Could not move the chat: " + ((r && r.error) || "the server did not answer")); return; }
    ws.send({ type: "v2_term_list" });
  };
  // The polls. An idle window should not wake up for nothing: each one skips while the page is hidden and they all run once when it shows again,
  // and an answer that changed nothing does not redraw. loadLists still redraws every time, so the sidebar's "5m" times stay current to the minute.
  let missed = false;
  const poll = (/** @type {() => unknown} */ fn) => () => { if (document.visibilityState === "hidden") missed = true; else fn(); };
  // Byx Desktop's update notice (lib/updateNotice.js): asks the shell what it knows (no network request), nothing at all in a Server's browser console. The ring is the store's updateRing.
  const updates = createUpdateNotice({ shell: updateShell, storage: { getItem: (k) => ls.get(k, null), setItem: (k, v) => ls.set(k, v) }, poll, viewing: () => store.get().route.dest === "changelog" && document.visibilityState !== "hidden" });
  updates.subscribe(() => { const v = updates.ring() ? updates.ringVersion() : ""; if (v !== store.get().updateRing) store.set({ updateRing: v }); });
  const sidebar = createSidebar({ store: { get: viewState }, nav, newChat, openBeside, keepChat, machines: machineActions, setChatProject, refreshLists: () => loadLists(), setLayout: (patch) => setSidebar({ ...store.get().sidebar, ...patch }, true), createProject });
  const openAttach = (session, tab, project) => openAttachPicker({ ws, getState: () => store.get(), session, tab, project, onApplied: refreshAttach });
  setAttachOpener(openAttach);      // the composer's "+ Attach" (R9)
  const panelActions = createPanelActions({ ws, bus, nav });      // the details panel's Compact now, Carry on, New chat in this folder and Copy path
  const inSplit = () => app.classList.contains("app--mux");      // the panel follows the split view's focused window (its Files' "use in chat" goes there too)
  const panel = createPanel({ openAttach, useFile: (rel) => { if (inSplit()) views.mux.insertFocused(atPath(rel)); else views.term.composer.insertText(atPath(rel)); }, web: { send: (m) => ws.send(m), on: (t, fn) => bus.on(t, fn) }, tabPrefs, actions: panelActions, refreshAttach });
  const togglePanel = () => { const v = !store.get().panel; ls.set("byx.v2.panel", v ? "1" : "0"); store.set({ panel: v }); };
  // the split view has its own switch for the panel (off until turned on there; remembered apart from the single chat's)
  const toggleSplitPanel = () => { const v = !store.get().splitPanel; ls.set("byx.v2.splitPanel", v ? "1" : "0"); store.set({ splitPanel: v }); };
  // Below 1100px the details panel is a slide-over (not remembered: a narrow window must not open with the chat covered): the same button opens it, the scrim, Esc or X close it.
  const narrowPanel = matchMedia("(max-width: 1099px)"); let sheet = false, sheetFor = null;
  // R10: opening moves the focus into the drawer (its chosen tab); closing gives it back to the Details button that opened it (the header redraws it, so it is found again).
  let sheetFrom = null;
  const detailsButton = () => main.querySelector('.chd-acts button[aria-expanded], button[aria-label^="Details"], .mux-panel');
  const setSheet = (v) => {
    if (sheet === v) return;
    if (v) sheetFrom = document.activeElement;
    sheet = v; render(store.get());
    if (v) { if (!shownPanel.focusTabs()) shownPanel.el.querySelector(".panel-x")?.focus(); return; }
    const back = sheetFrom && sheetFrom.isConnected && !shownPanel.el.contains(sheetFrom) ? sheetFrom : detailsButton(); sheetFrom = null;
    if (back && back.focus) back.focus();
  };
  const onTogglePanel = () => { if (narrowPanel.matches) setSheet(!sheet); else if (inSplit()) toggleSplitPanel(); else togglePanel(); };
  let lastStats = "";
  const views = {
    earlier: createEarlierChatView({ ws, bus, getState: () => store.get(), nav, noteFor(id, kind, text) { flashAny(id, kind, text); } }),
    synced: createSyncedChatView({ getState: () => store.get(), nav, refreshSynced: () => loadSynced(), noteFor(id, kind, text) { flashAny(id, kind, text); } }),      // a record a Byx Desktop synced here (read-only)
    fresh: createNewChat({ ws, bus, getState: () => store.get(), nav, remoteStart, sessionOf, setLayout: (patch) => setSidebar({ ...store.get().sidebar, ...patch }, true), onProjects: (list) => store.set({ projects: list }) }),
    term: createTermView({ ws, bus, getState: () => store.get(), outbox: () => outbox, nav, refreshTerms, onTogglePanel, onSplit: besideMenu, panelOpen: () => (narrowPanel.matches ? sheet : !!store.get().panel), setStats: (id, stats) => { const k = id + "|" + JSON.stringify(stats); if (k !== lastStats) { lastStats = k; store.set({ termStats: { id, stats } }); } } }),      // the Context tab reads these; an update that changed nothing does not redraw the app
    mux: createMux({ ws, bus, getState: () => store.get(), outbox: () => outbox, outboxFor, nav, refreshTerms, openAttach, web: { send: (m) => ws.send(m), on: (t, fn) => bus.on(t, fn) }, cb: muxCb, retry: machineActions.retry, pairAgain: machineActions.link, sessionOf, tabPrefs, actions: panelActions, refreshAttach,
      onTogglePanel: () => onTogglePanel(), panelOpen: () => (narrowPanel.matches ? sheet : !!store.get().splitPanel) }),      // the Context tab reads these; an update that changed nothing does not redraw the app
    fleet: createFleet({ ws, getState: () => store.get(), nav, refreshTerms, refreshLists: () => loadLists(), refreshSynced: () => loadSynced(), setLayout: (p) => setLayout(p), machines: machineActions }),
    library: createLibrary({ getState: () => store.get(), setState: (p) => store.set(p), openAttach, refreshAttach, setLayout: (patch) => setSidebar({ ...store.get().sidebar, ...patch }, true), sessionOf }),
    memory: createClaudeMemory({ layout: () => store.get().sidebar, setLayout: (p) => setLayout(p) }),      // layout: Memory sets a project's colour too
    changelog: createChangelog({ updates }),
    soon: createPlaceholder(),
    flows: createFlowsPage({ bus, nav, onChanged: setFlowsOn }),
    srv: createServerPage({ getState: () => store.get(), tokenFor, storage: localStorage, onChanged: (o) => srvPages.refresh(o), nav, theme: resolved, accent: () => accent }),      // a Linked Server's own page (Byx Desktop)
    // a chat on a Linked Server (Server switching): connected, the same chat view as a chat here, pointed at that Server through the paired device's token and tickets
    remote: createRemoteChat({ getState: () => store.get(), outboxFor, onSplit: besideMenu, retry: machineActions.retry, pairAgain: machineActions.link, sessionOf, nav, onTogglePanel, panelOpen: () => (narrowPanel.matches ? sheet : !!store.get().panel),
      setStats: (id, stats) => { const k = "remote|" + id + "|" + JSON.stringify(stats); if (k !== lastStats) { lastStats = k; store.set({ remoteStatsAt: Date.now() }); } },
      chatActions: (mid) => { const st = store.get(), m = machineOf(st.machines, mid); return m ? chatActions(m, st.serverPages, localStorage).map((a) => ({ id: a.id, label: a.label, run: serverSheet(m, a) })) : []; } }),
    settings: createSettings({ onFlows: setFlowsOn, updates, getAccent: () => accent, onAccent: (hex) => setAccent(hex, true), getTheme: () => theme, onTheme: (t) => setTheme(t, true), ws, bus, nav, onAccountsChanged: () => store.set({ accountsAt: Date.now() }), onProjects: (list) => store.set({ projects: list }),
      panelTabs: { tp: tabPrefs, existing: () => store.get().v2terms.map((t) => t.id) },
      switching: switchingAvailable(transportMode()) ? { get: () => ls.get(SWITCH_KEY, "") === "1", set: (v) => { ls.set(SWITCH_KEY, v ? "1" : "0"); applySwitching(); } } : null,
      extras: switchingAvailable(transportMode()) ? { storage: localStorage, sidebarOn: () => ls.get(SWITCH_KEY, "") === "1",
        changed: () => { pagesFor = null; store.set({ serverPagesAt: Date.now() }); },      // the store's subscriber asks (or drops) that Server's pages again
        shown: (origin) => { const st = store.get(); return serverNav((st.machines || []).filter((m) => serverOrigin(m) === origin), st.serverPages, localStorage).map((x) => x.label); } } : null }),
  };
  // The accent lives on the server per login (so phone and desktop match); localStorage stays as the first-paint fallback.
  function setSidebar(next, save) {
    const cur = store.get().sidebar;
    if (JSON.stringify(next) === JSON.stringify(cur)) return;
    ls.set("byx.v2.sidebar", JSON.stringify(next));
    store.set({ sidebar: next });
    if (!save) return;
    // only the keys that changed: the store merges per key, and another device may have written one this page still holds an old copy of (Fleet's shared tree)
    const changed = {}; for (const k of Object.keys(next || {})) if (JSON.stringify(next[k]) !== JSON.stringify((cur || {})[k])) changed[k] = next[k];
    if (Object.keys(changed).length) postJson("/api/v2/settings", { sidebar: changed });
  }
  // "+" on Projects: the server makes the folder under the projects root and git-inits it. The new project goes to the top so it is not folded away.
  async function createProject(name) {
    const r = await postJson("/api/projects/new", { name });
    if (r && r.ok && r.project) {
      const keys = applyOrder(projectItems(groupSessions(chatRows(store.get()), [...store.get().projects, r.project])), store.get().sidebar.order).map((i) => i.key);      // the rows the sidebar groups (a project only Servers have keeps its place)
      const key = norm(r.project.path);
      setSidebar({ ...store.get().sidebar, order: [key, ...keys.filter((k) => k !== key)] }, true);
      store.set({ projects: [...store.get().projects.filter((p) => p.path !== r.project.path), r.project] });
      loadLists();
    }
    return r;
  }
  function setTheme(t, save) {
    theme = Theme.normalize(t); Theme.save(localStorage, theme);
    const r = Theme.apply(document.documentElement, theme, !window.matchMedia || window.matchMedia("(prefers-color-scheme: dark)").matches, document.querySelector("meta[name=theme-color]"));
    applyAccent(document.documentElement, accent, r);          // the accent tints differ per theme
    if (save) postJson("/api/v2/settings", { theme });
    if (store.get().route.dest === "settings") views.settings.update(store.get());
  }
  function setAccent(hex, save) {
    accent = hex; saveAccent(localStorage, hex); applyAccent(document.documentElement, hex, resolved());
    if (save) postJson("/api/v2/settings", { accent: hex });
    if (store.get().route.dest === "settings") views.settings.update(store.get());
  }
  setMentionSource({ ws, getState: () => store.get() });

  const main = h("main", { class: "main", id: "main" });
  const connBar = createConnBar();
  // Phone chat tabs (under 600 px, 2+ chats open; lib/phoneTabs.js): the split view's windows as one sideways row. A tab picks its chat, the X closes it (with its panel windows), the + is the recent-chats popover.
  const phoneTabs = createPhoneTabs({
    onSelect: (id) => { const m = store.get().mux; go(hashOf(id), muxActivate(m, phoneEntryOf(m, id))); },
    onClose: (id) => { const r = closeOnPhone(store.get().mux, id); if (r.last) go(hashOf(r.last), r.mux); else setMux(r.mux); },
    onAdd: (anchor) => besideMenu(anchor, store.get().mux.focus),
  });
  const linkBar = createLinkBar({ nav });      // "A Byx Desktop wants to link: … · Review" over every screen of the Web console (ui/linkBar.js)      // "Not connected to the server. Try again in a moment." over whichever screen is shown
  const scrim = h("div", { class: "sb-scrim", onClick: () => setDrawer(false) });
  const sheetScrim = h("div", { class: "pn-scrim", onClick: () => setSheet(false) });
  const sheetClose = h("button", { class: "iconbtn panel-x", type: "button", "aria-label": "Close details", title: "Close", onClick: () => setSheet(false) }, icon("x", 18));
  panel.head.append(sheetClose);
  // A chat on a Linked Server gets its own details panel, pointed at that Server (its Files and Terminate go there; no Browser tab: that is this computer's live browser).
  // One panel shows at a time, in the same place; the drawer's close button moves with it.
  const rpanel = createPanel({ useFile: (rel) => views.remote.composer.insertText(atPath(rel)), net: views.remote.net, omit: ["web"] });
  let shownPanel = panel;
  const usePanel = (p) => { if (shownPanel === p) return; shownPanel.el.replaceWith(p.el); p.head.append(sheetClose); shownPanel = p; };
  const app = h("div", { class: "app" }, sidebar.el, scrim, main, sheetScrim, panel.el, toasts.el);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && sheet && !e.defaultPrevented) { setSheet(false); return; }
    if (sheet && e.key === "Tab" && app.classList.contains("app--sheet") && shownPanel.el.contains(document.activeElement)) trapTab(e, shownPanel.el);      // the drawer covers the chat: Tab stays in it until it closes
  });
  if (narrowPanel.addEventListener) narrowPanel.addEventListener("change", () => { if (sheet && !narrowPanel.matches) setSheet(false); });
  const setLayout = (patch) => setSidebar({ ...store.get().sidebar, ...patch }, true);
  const rzSidebar = createResizer({ kind: "sidebar", app, getWidth: () => readLayout(store.get().sidebar).width, onCommit: (w) => setLayout({ width: w }), onHide: () => setLayout({ hidden: true }) });
  const rzPanel = createResizer({ kind: "panel", app, getWidth: () => readLayout(store.get().sidebar).panelWidth, onCommit: (w) => setLayout({ panelWidth: w }) });
  app.append(rzSidebar.el, rzPanel.el);
  // Two panes side by side need room: the panel asks for a minimum width when a tab goes to a right-hand pane (ui/panel.js); a panel already that wide is left alone.
  document.addEventListener("byx:panel-min", (e) => { const want = e.detail && e.detail.width; if (typeof want === "number" && want > readLayout(store.get().sidebar).panelWidth) setLayout({ panelWidth: want }); });
  // A picture or file pasted while no text field has focus goes to the chat on screen (the focused split window first), as if it was pasted into its message box.
  document.addEventListener("paste", (e) => {
    const t = e.target, editable = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || "")) || !!(t && t.closest && t.closest(".xterm"));
    const files = filesOf(e.clipboardData);
    if (editable || !files.length) return;
    const all = [...document.querySelectorAll(".tchat .composer, .chat .composer")].filter((c) => c.offsetParent !== null && composerFiles.has(c));
    const target = all.find((c) => c.closest(".mwin--focus")) || all[0];
    if (!target) return;
    e.preventDefault(); composerFiles.get(target)(files);
  });
  root.replaceChildren(app);
  // The menu button: on a phone it opens the drawer; on a desktop it brings back a sidebar that was folded away.
  const phone = window.matchMedia ? window.matchMedia("(max-width: 899px)") : { matches: false };
  startViewportHeight(window, document.documentElement, () => { for (const t of document.querySelectorAll(".composer .ta")) t.dispatchEvent(new Event("kb-change")); });      // a phone: the app is as tall as what shows above the on-screen keyboard
  addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === "\\" && !(e.target.closest && e.target.closest(".raw-screen"))) { e.preventDefault(); document.dispatchEvent(new CustomEvent("byx:sidebar")); } });      // Ctrl+\ : more room, and back
  addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && (e.code === "KeyB" || e.key === "b" || e.key === "B") && !(e.getModifierState && e.getModifierState("AltGraph") && e.key.length === 1 && !/^b$/i.test(e.key)) && !(e.target.closest && e.target.closest(".raw-screen"))) { e.preventDefault(); onTogglePanel(); } });      // Ctrl+Alt+B : the details pane, the right side's Ctrl+\\ (not when AltGr+B types a character, as on a Hungarian keyboard)
  // The drawer (899 px and below, spec 6.1): the menu button opens it with a scrim; navigation, the scrim and Esc close it, and focus goes back to the menu button.
  let drawerFrom = null;
  // The update ring moves to the button that opens the sidebar while the sidebar is out of sight: folded (a wide window) or a closed drawer (a narrow one). Never the bolt and a button together.
  const syncRing = () => {
    const closed = phone.matches ? !app.classList.contains("app--drawer") : readLayout(store.get().sidebar).hidden;
    const v = store.get().updateRing, on = !!v && closed;
    app.classList.toggle("app--ring-btn", on);
    refreshUpdateRing(app, on ? "version " + v + " is ready" : "");
  };
  const syncInert = () => { sidebar.el.inert = !!phone.matches && !app.classList.contains("app--drawer"); syncRing(); };      // a closed drawer is off screen: Tab skips it
  const setDrawer = (on) => {
    if (on === app.classList.contains("app--drawer")) return;
    app.classList.toggle("app--drawer", on); syncInert();
    if (on) { drawerFrom = document.activeElement; const first = sidebar.el.querySelector(".sb-new"); if (first) first.focus(); }
    else { const back = drawerFrom && drawerFrom.isConnected ? drawerFrom : main.querySelector(".only-narrow"); drawerFrom = null; if (back && back.focus) back.focus(); }
  };
  document.addEventListener("byx:sidebar", () => { if (phone.matches) setDrawer(!app.classList.contains("app--drawer")); else setLayout({ hidden: !readLayout(store.get().sidebar).hidden }); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && app.classList.contains("app--drawer") && !e.defaultPrevented) setDrawer(false); });
  // Ctrl/⌘K from anywhere (ui/sidebar.js focuses the search): on a phone the drawer opens first, a folded sidebar comes back
  document.addEventListener("byx:search-focus", () => { if (phone.matches) { if (!app.classList.contains("app--drawer")) drawerFrom = document.activeElement; app.classList.add("app--drawer"); syncInert(); } else if (readLayout(store.get().sidebar).hidden) setLayout({ hidden: false }); });

  let shown = null, lastRouteId = null;
  syncInert();
  if (phone.addEventListener) phone.addEventListener("change", () => { syncInert(); render(store.get()); });
  // The split view shows from 600 px up (below 1100 px its windows stack, split.css); a phone shows the one chat the route names, a wider window brings the split back
  const muxOff = window.matchMedia ? window.matchMedia("(max-width: 599px)") : { matches: false };
  if (muxOff.addEventListener) muxOff.addEventListener("change", () => render(store.get()));
  // The chat in preview has an italic title: its tab in the split, or the title of the one chat on screen. One style rule, so redraws keep it.
  const previewStyle = document.head.appendChild(document.createElement("style"));
  let previewSig = "";
  function paintPreview(st) {
    const r = st.route, cur = r && r.dest === "sessions" ? r.id : "", p = previewOf(st.mux, cur), multi = isMulti(st.mux), sig = p + "|" + multi;
    if (sig === previewSig) return; previewSig = sig;
    const q = p && typeof CSS !== "undefined" && CSS.escape ? CSS.escape(p) : "";
    previewStyle.textContent = !q ? "" : multi ? '.ctab[data-id="' + q + '"] .ctab-t{font-style:italic;font-weight:450}' : ".chat-title > b{font-style:italic;font-weight:500}";
  }
  /** Keep the chat in preview (double click, typing in it, or Keep in its menu). */
  function keepChat(id) { const m = store.get().mux; const next = muxKeep(m, id); if (next !== m) setMux(next); }
  // typing in the chat in preview keeps it: a key that writes something, inside the chat's composer or its terminal (not the sidebar, a menu or a dialog)
  document.addEventListener("keydown", (e) => {
    const st = store.get(); if (!st.mux || !st.mux.preview || e.ctrlKey || e.metaKey || e.altKey || !(e.key.length === 1 || e.key === "Enter" || e.key === "Backspace")) return;
    const t = /** @type {HTMLElement} */ (e.target); if (!t || !t.closest || t.closest(".sidebar, .menu, .modal, dialog, .cmdk")) return;
    if (!(t.matches("textarea, input, [contenteditable=true]") || t.closest(".raw-screen, .xterm"))) return;
    const r = st.route, cur = r && r.dest === "sessions" ? r.id : "", p = previewOf(st.mux, cur);
    const win = isMulti(st.mux) && t.closest(".mwin"), here = win ? ((win.querySelector(".ctab.on") || {}).dataset || {}).id : cur;      // the chat whose window holds the key
    if (p && here === p) keepChat(p);
  }, true);
  function show(key) { if (shown !== key) { if (shown && views[shown].hide) views[shown].hide(); shown = key; main.replaceChildren(connBar.el, linkBar.el, phoneTabs.el, views[key].el); if (views[key].composer) views[key].composer.refit(); } refreshBackChat(views[key].el); }

  // byx.dev.soundTrace = "1" (set by the browser test): what the sound decided and why is kept in window.__byxSoundTrace, with the claim path in use, so two tabs that disagree can be read afterwards
  const traceSound = (() => { try { return localStorage.getItem("byx.dev.soundTrace") === "1"; } catch { return false; } })();
  const doneSound = createDoneSound(traceSound ? { settleMs: SETTLE_MS, trace: (e) => { const a = window.__byxSoundTrace || (window.__byxSoundTrace = []); a.push(e); if (a.length > 300) a.shift(); } } : { settleMs: SETTLE_MS }), soundPrefs = sharedSoundPrefs();      // the prefs are kept in memory (they change on a switch or a "storage" event), never parsed on a key or a render
  // The chats this tab shows while someone is looking at it, told to the other tabs of the browser (so only the tab that is looked at keeps a chat quiet): on every draw, and when the window gains or loses focus
  // or is hidden. It is a Web Locks state held for as long as it is true (no heartbeat, no expiry), so it does not depend on when a message reaches which tab.
  let shownNow = [];
  const publishView = () => { try { doneSound.viewing(soundPrefs.get().on && document.visibilityState === "visible" && document.hasFocus() ? shownNow : []); } catch { /* the sound is optional */ } };
  window.addEventListener("focus", publishView); window.addEventListener("blur", publishView); window.addEventListener("pagehide", publishView); document.addEventListener("visibilitychange", publishView);
  soundPrefs.subscribe((p) => { if (!p.on) { releaseAudio(); publishView(); } });      // the switch went off (here or in another tab): the audio context is closed
  unlockAudio(document, () => soundPrefs.get().on);      // audio is only made when the setting is on (the test button and the switch make it themselves)

  let settleTimer = 0;
  function render(st) {
    connBar.update(st); paintPreview(st); linkBar.update(st);
    const r = st.route;
    if (r.redirect) { location.replace(r.redirect); return; }      // a destination that moved (#/security is Settings › Approvals and audit): the address bar follows, then this draws again
    let key = r.dest === SERVER_PAGE ? "srv" : r.dest === "sessions" ? (r.draft ? "fresh" : "term") : r.dest === EARLIER_ROUTE ? "earlier" : r.dest === SYNCED_ROUTE ? "synced" : r.dest === "settings" ? "settings" : r.dest === "changelog" ? "changelog" : r.dest === "fleet" ? "fleet" : r.dest === "library" ? "library" : r.dest === "memory" ? "memory" : r.dest === "flows" ? "flows" : "soon";      // Server usage and Security are Settings sections (spec 6.9)
    // Sessions with no terminal chosen (or an id that is not a terminal, such as an old bookmark): open the one you had last, else the first live one, else the new-chat screen.
    if (key === "term" && st.switching && isRemoteId(r.id)) key = "remote";      // a chat on a Linked Server
    if (key === "term" && !isTermId(r.id) && st.termsLoaded) {
      const last = ls.get("byx.v2.last", ""), pick = st.v2terms.find((t) => t.id === last) || st.v2terms.find((t) => t.status !== "stopped") || st.v2terms[0];
      location.replace(pick ? "#/sessions/" + encodeURIComponent(pick.id) : "#/new"); return;
    }
    if (key === "term" && isTermId(r.id)) ls.set("byx.v2.last", r.id);
    // Two or more chats open (the split view's state). Opening another chat from the sidebar or a link puts it in the focused window; a chat that no longer exists closes its window.
    // The windows change first, then this draws again. From 600 px they are drawn side by side (key "mux"); a phone under 600 px shows the one chat the route names, with the chats as phone tabs.
    const routeChanged = lastRouteId !== r.id; lastRouteId = r.id;
    const asPreview = routeChanged && (key === "term" || key === "remote") ? takePreview(r.id) : false;      // one click on a sidebar row: open it in preview (lib/preview.js)
    if (routeChanged && (key === "term" || key === "remote") && !isMulti(st.mux)) { const sp = soloPreview(st.mux, r.id, asPreview); if (sp !== st.mux) { setMux(sp); return; } }
    if ((key === "term" || key === "remote") && isMulti(st.mux)) {
      let next = routeChanged ? muxFollow(st.mux, r.id, asPreview) : st.mux;
      // a Linked Server chat is closed when its Server lists it no more; one from a Server not listed yet waits, but only until the provider's first push
      // (machinesLoaded): after that a Server that is not listed is gone, and so are its windows
      const pending = st.switching ? pendingRemoteIds(muxAll(next), st.machines, st.machinesLoaded) : [];
      if (st.termsLoaded) { const p = muxPrune(next, [...st.v2terms.map((t) => t.id), ...(st.switching ? remoteIds(st.machines) : []), ...pending], (id) => hiddenFor(st.panelTabs, id)); if (p.mux !== next) { next = p.mux; if (p.last) { go(hashOf(p.last), next); return; } } }
      if (next !== st.mux) { setMux(next); return; }
      if (!muxOff.matches) key = "mux";
    }
    // What is on screen counts as viewed: the one chat, or the active tab of every split window. A chat that finishes anywhere else is "ready to view".
    const onScreen = key === "term" || key === "remote" ? [r.id] : key === "mux" ? muxGroups(st.mux).map((g) => g.active).filter(Boolean) : [];
    // one list for ready: this computer's terminals and the connected Linked Servers' chats (same ids as their rows); a Server that is away, or a list that has not arrived, keeps what it had (remoteKeep)
    const remoteSeen = st.switching ? { keep: remoteKeep(st.machines, st.machinesLoaded, st.termsLoaded), keepBase: remoteKeepBase(st.machines, st.machinesLoaded) } : {};
    const seenTerms = st.switching ? [...st.v2terms, ...remoteSeenTerms(st.machines)] : st.v2terms;
    seen.observe(seenTerms, onScreen, document.visibilityState !== "hidden", { ...remoteSeen, complete: st.termsLoaded && (!st.switching || st.machinesLoaded) });
    // The optional chime when a chat stops working (Settings › Notifications › Sound, this device only): off or not loaded yet, it only keeps up with the statuses, so turning it on dings for nothing old
    const sndNow = st.termsLoaded ? soundPrefs.get() : null, lookedAt = document.visibilityState === "visible" && document.hasFocus();
    shownNow = onScreen; publishView();
    if (!sndNow || !sndNow.on) doneSound.prime(seenTerms);
    else doneSound.observe(seenTerms, onScreen, lookedAt, { alsoViewed: sndNow.alsoViewed, canPlay: canPlayNow }).then((ids) => { if (ids.length) playChime(); }, () => {});
    // a chat whose background work just ended dings and shows Ready only once it has stayed stopped (SETTLE_MS): draw again when the next one is due, as no update may come
    const due = [seen.nextDue(), sndNow && sndNow.on ? doneSound.nextDue() : null].filter((d) => d !== null);
    clearTimeout(settleTimer); settleTimer = due.length ? setTimeout(() => render(store.get()), Math.min(...due) + 50) : 0;
    if (st.switching) toasts.prune((id) => { const x = findRemote(st.machines, id); return !!x && x.chat.status === "needs_you" && x.machine.status === "connected" && !onScreen.includes(id); });
    show(key);
    if (muxOff.matches && (key === "term" || key === "remote") && isMulti(st.mux)) phoneTabs.update(st, r.id); else phoneTabs.hide();
    if (key === "mux") views.mux.update(st, st.mux); else views[key].update(st);
    sidebar.draw(viewState());
    // The right panel is the terminal chat's: drawn from its summary (termAsSession) and the server's terminal and browser status.
    const rp = key === "remote" ? views.remote.panel() : null;      // a chat on a Linked Server, open here: its panel is drawn from that Server's summaries
    // the split view: the focused window's chat (a panel window counts as its chat; a chat on a Linked Server has no panel here)
    const muxChat = key === "mux" ? muxChatOf(st.mux.focus) : "";
    const tpanel = key === "term" ? terminalPanelData(st, r.id) : rp ? rp.td : muxChat ? terminalPanelData(st, muxChat) : null;
    usePanel(rp ? rpanel : panel);
    const showPanel = !!tpanel && (key === "mux" ? !!st.splitPanel : st.panel);
    app.classList.toggle("app--mux", key === "mux");
    if (sheet && sheetFor == null) sheetFor = r.id;                             // opened on this chat
    if (sheet && (!tpanel || sheetFor !== r.id)) sheet = false;                  // another chat or another page: the slide-over closes
    if (!sheet) sheetFor = null;
    const sheetOn = sheet && !!tpanel && narrowPanel.matches;
    app.classList.toggle("app--panel", showPanel); app.classList.toggle("app--sheet", sheetOn);
    const lay = readLayout(st.sidebar);
    setWidthVar(app, "--sidebar-w", lay.width); setWidthVar(app, "--panel-w", lay.panelWidth);
    app.classList.toggle("app--sb-off", lay.hidden); rzSidebar.set(lay.width); rzPanel.set(lay.panelWidth);
    if (showPanel || sheetOn) {
      if (rp) rpanel.draw(rp.st, rp.session, rp.td);
      else if (muxChat) { const t = chatRow(st, muxChat).title; panel.draw(st, t ? { ...tpanel.session, name: t } : tpanel.session, tpanel); }      // the name the window's tab shows (a renamed chat too)
      else panel.draw(st, tpanel.session, tpanel);
    }
    const tsum = key === "term" || key === "mux" ? st.v2terms.find((t) => t.id === r.id) : null;
    const rsum = key === "remote" || key === "mux" ? findRemote(st.machines, r.id) : null;
    const earlier = key === "earlier" ? (st.earlierChats || []).find((c) => c.id === r.id) : null;
    const sp = key === "synced" ? parseSyncedId(r.id) : null, synced = sp ? (st.synced.records || []).find((x) => x.deviceId === sp.deviceId && x.cli === sp.cli && x.sid === sp.sid) : null;
    const waiting = seen.count(remoteCounts(st.switching ? st.machines : [])) + (st.v2terms || []).filter((t) => t.status === "needs_you").length + (st.switching ? st.machines.reduce((n, m) => n + needsCount(m), 0) : 0);
    document.title = (waiting ? "(" + waiting + ") " : "") + (earlier ? (earlier.name || "Earlier chat") + " (read-only) · " : synced ? syncedTitle(synced) + " (synced, read-only) · " : tsum ? (tsum.title || tsum.name || "Terminal") + " · " : rsum ? rsum.chat.name + " · " + rsum.machine.name + " · " : "") + "Byx";
    syncRing();
  }
  // project colours: refreshed before any screen draws, only when the layout or the project list really changed
  let pcSig = null; setProjectColors(store.get().sidebar || {}, store.get().projects);
  store.subscribe((st) => { const lay = st.sidebar || {}; if (pcSig && pcSig[0] === lay.projectColors && pcSig[1] === st.projects) return; pcSig = [lay.projectColors, st.projects]; setProjectColors(lay, st.projects); });
  let namesSig = null;      // the names given to chats (lib/group.js setChatNames), read before each draw
  store.subscribe((st) => { const n = (st.sidebar || {}).names; if (n !== namesSig) { namesSig = n; setChatNames(n); } });
  // Back to chat (components.js setBackChat): off a chat, the page header offers the last chat you were in; Alt+Left goes there too.
  let lastChat = ls.get("byx.v2.last", "") || "";
  store.subscribe((st) => { const r = st.route; if (r && r.dest === "sessions" && r.id) lastChat = r.id; });
  const backTarget = () => {
    const st = store.get(), r = st.route || {};
    if (!lastChat || (r.dest === "sessions" && (r.id || r.draft))) return null;
    const row = chatRow(st, lastChat); if (!row || !row.title || (!row.s && !row.loc)) return null;
    const t = row.title.length > 32 ? row.title.slice(0, 31).trimEnd() + "\u2026" : row.title;
    return { href: hashOf(lastChat), title: t };
  };
  setBackChat(backTarget);
  let backSig = "";
  store.subscribe(() => { const b = backTarget(), sig = b ? b.href + "|" + b.title : ""; if (sig !== backSig) { backSig = sig; refreshBackChat(); } });
  document.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.key !== "ArrowLeft") return;
    if (store.get().mode !== "desktop") return;      // in a browser Alt+Left is the browser's own Back: only Byx Desktop, which has no Back, uses it for the last chat
    const t = /** @type {HTMLElement} */ (e.target); if (t && t.matches && t.matches("textarea, input, [contenteditable=true]")) return;
    const b = backTarget(); if (!b) return;
    e.preventDefault(); nav(b.href);
  });
  store.subscribe((st) => { if (st.route.dest === "changelog") updates.look(); });      // opening What's new is looking at the update: the ring stops (the banner stays)
  store.subscribe(render);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { render(store.get()); updates.look(); } });      // coming back to the tab marks the chat on screen as viewed (and What's new, when it is the page)
  addEventListener("hashchange", () => { if (app.classList.contains("app--drawer")) { app.classList.remove("app--drawer"); drawerFrom = null; syncInert(); } store.set({ route: parseRoute(location.hash) }); refreshLinked(); });

  async function refreshAttach() { const d = await loadAttach(); if (d && JSON.stringify(d) !== JSON.stringify(store.get().attach)) store.set({ attach: d }); }
  async function refreshTerms() { const t = await loadTerminals(); if (t && JSON.stringify(t) !== JSON.stringify(store.get().terms)) { store.set({ terms: t }); return true; } return false; }   // unchanged answers do not redraw the whole app
  // Byx Desktop: is a Server linked? (the sidebar's Link card shows only while none is). Asked with the lists and after each page change (linking happens in Settings).
  // this computer's name as the shell reports it: the machine groups' tag in the sidebar
  const pcNameOf = (r) => (r && typeof r.deviceName === "string" ? r.deviceName.trim().slice(0, 40) : "");
  async function refreshLinked() {
    const links = store.get().mode === "desktop" ? desktopLinks() : null;
    if (!links) return;
    try { const r = await links.shell.links(); const on = !!(r && Array.isArray(r.servers) && r.servers.length), dn = pcNameOf(r); if (on !== store.get().linked || dn !== store.get().deviceName) store.set({ linked: on, deviceName: dn }); } catch { /* the shell did not answer: leave it */ }
  }
  async function loadLists() {
    refreshLinked();
    const [p, s, e] = await Promise.all([getJson("/api/projects"), getJson("/api/servers"), getJson("/api/v2/earlier-chats")]);
    const earlierChats = e && e.ok ? cleanEarlierChats(e.chats) : store.get().earlierChats;
    store.set({ projects: (p && p.projects) || store.get().projects, servers: (s && s.servers) || store.get().servers, ...(JSON.stringify(earlierChats) !== JSON.stringify(store.get().earlierChats) ? { earlierChats } : {}) });
  }
  // Synced from devices (a Server only: the desktop profile answers 404 and the list stays empty). Asked with the other lists, and again after a delete.
  // A Server's Web console: the waiting link requests (the desktop profile has none to show). Asked at the start, when the socket opens and with the lists; pushed in between.
  async function loadLinkRequests() {
    if (store.get().mode === "desktop") return;
    const j = await getJson("/api/v2/security/link-requests");
    if (j && j.ok && Array.isArray(j.pending) && JSON.stringify(j.pending) !== JSON.stringify(store.get().linkRequests)) store.set({ linkRequests: j.pending });
  }
  async function loadSynced() { const j = await getJson("/api/v2/synced"); const next = cleanSynced(j); if (JSON.stringify(next) !== JSON.stringify(store.get().synced)) store.set({ synced: next }); }
  loadLists(); loadSynced();
  // Web push: the worker (scope /) asks an open window to go to the notification's screen when it cannot navigate it itself; a device that
  // had notifications on at the old /v2/ scope is moved to the new one.
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (e) => { const to = navTarget(e.data, location.origin); if (to) location.hash = to; });
    migrateOldPush();
  }
  refreshAttach(); refreshTerms();
  const termList = () => ws.send({ type: "v2_term_list" });
  setInterval(poll(() => { loadLists(); loadSynced(); loadLinkRequests(); }), 60000);
  setInterval(poll(refreshAttach), 30000);
  setInterval(poll(termList), 20000);
  setInterval(poll(() => { if (store.get().route.dest === "fleet") refreshTerms().then((drawn) => { if (!drawn) render(store.get()); }); }), 10000);     // Fleet's "up" times and "last active" keep moving while it is open
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && missed) { missed = false; loadLists(); loadSynced(); refreshAttach(); termList(); if (store.get().route.dest === "fleet") refreshTerms(); } });
  getJson("/api/v2/settings").then((j) => { const s = j && j.settings, a = s && s.accent; if (a && a.toLowerCase() !== accent.toLowerCase()) setAccent(a, false); if (s && s.theme && Theme.normalize(s.theme) !== theme) setTheme(s.theme, false); if (s && s.sidebar) setSidebar({ ...store.get().sidebar, ...s.sidebar }, false); if (s && s.panelTabs) setPanelTabs(readPanelTabs(s.panelTabs), false); });
  applySwitching();
  render(store.get());
  updates.start();      // Byx Desktop only: asks on load, when the window gets the focus and every 5 minutes (a hidden window skips); every second while an update is being worked on
  return { store, ws };
}
