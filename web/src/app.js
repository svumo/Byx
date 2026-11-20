// App wiring: one store, one /ws connection, a hash router, and the views for the Sessions destination.
import { h } from "./lib/dom.js";
import { icon } from "./lib/icons.js";
import { createStore } from "./lib/store.js";
import { migrateOldPush, navTarget } from "./lib/push.js";
import { createBus } from "./lib/bus.js";
import { createSocket, getJson, postJson } from "./lib/socket.js";
import { loadAttach, loadTerminals } from "./lib/data.js";
import { parseRoute, accountOrDefault, norm, groupSessions, projectItems, applyOrder } from "./lib/group.js";
import { cleanPiChats, PI_ROUTE } from "./lib/piChats.js";
import { loadAccent, saveAccent, applyAccent } from "./lib/accent.js";
import * as Theme from "./lib/theme.js";
import { readLayout, sectionOrder } from "./lib/layout.js";
import { createResizer } from "./ui/resizer.js";
import { createSidebar } from "./ui/sidebar.js";
import { createPiChatView } from "./ui/piChat.js";
import { createNewChat } from "./ui/newChat.js";
import { createPanel } from "./ui/panel.js";
import { atPath } from "./lib/filesView.js";
import { createPlaceholder, createSettings, createChangelog } from "./ui/pages.js";
import { createFleet } from "./ui/fleet.js";
import { createAccounts } from "./ui/accounts.js";
import { createLibrary } from "./ui/library.js";
import { openAttachPicker } from "./ui/attachPicker.js";
import { createTermView } from "./ui/termView.js";
import { isTermId, reduceTerms, termRows, viewAccount } from "./lib/termData.js";
import { terminalPanelData } from "./lib/termPanel.js";
import { createTasksFeed } from "./lib/tasksData.js";
import { createTasks } from "./ui/tasks.js";
import { createNewTask } from "./ui/newTask.js";
import { createNeedsYou } from "./ui/needsYou.js";
import { createProjectSettings } from "./ui/projectSettings.js";
import { createQuickChange } from "./ui/quickChange.js";
import { reduceQuick, loadQuick } from "./lib/quickData.js";
import { createWorkflows } from "./ui/workflows.js";
import { createSecurity } from "./ui/security.js";
import { createClaudeMemory } from "./ui/claudeMemory.js";
import { setMentionSource } from "./ui/mention.js";
import { bindUsageRefresh, usageRefreshed } from "./lib/usageRefresh.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };

function readSidebar(s) {
  const v = readJson(s), list = (x) => (Array.isArray(x) ? x.filter((k) => typeof k === "string") : []);
  const lay = readLayout(v);          // widths and the folded flag: only kept when they are real values
  return { collapsed: list(v.collapsed), order: list(v.order), archived: list(v.archived), archivedSkills: list(v.archivedSkills), ...(Array.isArray(v.sectionOrder) ? { sectionOrder: sectionOrder(v.sectionOrder) } : {}),
    ...(typeof v.width === "number" ? { width: lay.width } : {}), ...(typeof v.panelWidth === "number" ? { panelWidth: lay.panelWidth } : {}), ...(v.hidden === true ? { hidden: true } : {}) };
}

function readJson(s) { try { const v = JSON.parse(s); return v && typeof v === "object" ? v : {}; } catch { return {}; } }

export function start(root) {
  let accent = loadAccent(localStorage), theme = Theme.load(localStorage);
  const resolved = () => document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";      // the theme actually showing (system resolves to one of these)
  applyAccent(document.documentElement, accent, resolved());
  Theme.followSystem(() => theme, (t) => applyAccent(document.documentElement, accent, t));

  const store = createStore({
    route: parseRoute(location.hash), piChats: [], projects: [], servers: [], usageSections: [], usageAll: [], usageAt: 0, usageStale: false, usageNote: "", usageBusy: false, chatRuns: {}, attach: {}, terms: {},
    v2terms: [], termAccounts: [], termsLoaded: false,   // Claude terminals from the terminal bridge (v2_term_*); `terms` above is Fleet's GET /api/terminals. Chats are exactly these terminals (termRows(v2terms) where a screen wants chat rows); piChats is the read-only history
    tasks: [], taskCounts: null, taskLoad: null, tasksReady: false, projectCfg: null,
    quick: [],                                           // Quick change list (quick_all / quick_update)
    sidebar: readSidebar(ls.get("pi.v2.sidebar", "")),   // folded projects and their order: saved on the server per login, cached here so the first paint is right
    account: accountOrDefault(ls.get("pi.v2.account", "")), conn: "connecting", panel: ls.get("pi.v2.panel", "1") === "1",
  });
  const bus = createBus();
  let ver = null;
  const wsProxy = { send: (m) => ws.send(m), call: (m, ms) => ws.call(m, ms) };   // `ws` below is not assigned yet when the feed is built
  const feed = createTasksFeed({ store, ws: wsProxy });

  const ws = createSocket({
    onState: (conn) => { store.set({ conn }); if (conn === "open") { ws.send({ type: "v2_term_list" }); feed.sync(); ws.send({ type: "v2_quick_sync" }); } },
    onMessage(m) {
      if (m.type === "quick_update" || m.type === "quick_all") { store.set({ quick: reduceQuick(store.get().quick, m) }); return; }
      if (typeof m.type === "string" && m.type.startsWith("v2_term_")) {
        const prev = store.get().v2terms, next = reduceTerms(prev, m);
        if (next !== prev || m.type === "v2_term_list") store.set({ v2terms: next, ...(m.type === "v2_term_list" ? { termsLoaded: true, termAccounts: m.accounts || [] } : {}) });
        if (m.type === "v2_term_state" && !prev.some((t) => t.id === m.id)) ws.send({ type: "v2_term_list" });   // a terminal we have not heard of: fetch the full list
        bus.emit(m.type, m); return;
      }
      if (feed.handle(m)) return;
      if (m.type === "ver") { if (ver === null) ver = m.v; else if (m.v !== ver) { if (!views.fresh.composer.hasContent() && !views.term.composer.hasContent()) location.reload(); } return; }
      if (m.type === "wf_chat_run") { store.set({ chatRuns: { ...store.get().chatRuns, [m.chatId]: { runId: m.runId, workflowId: m.workflowId, name: m.name } } }); return; }
      // A run started from a chat that is now waiting on you (questions, an approval): the chat's run chip says so and opens the run page.
      if (m.type === "wf_event" && m.chatId && m.ev && ["approval", "approval_done"].includes(m.ev.type)) {
        const cur = store.get().chatRuns[m.chatId] || { runId: m.runId, name: "Workflow" };
        if (cur.runId === m.runId) store.set({ chatRuns: { ...store.get().chatRuns, [m.chatId]: { ...cur, waiting: m.ev.type === "approval" ? (m.ev.kind === "questions" ? "questions" : m.ev.kind === "blocked" ? "blocked" : "approval") : "" } } });
      }
      if (typeof m.type === "string" && m.type.startsWith("wf_")) { bus.emit(m.type, m); return; }   // the rest of the workflow traffic (wf_event, wf_run_done, wf_changed) belongs to the Workflows screen
      if (m.type === "usage_all") {
        store.set({ usageAll: m.accounts || [], usageAt: m.at || 0, usageStale: !!m.stale, usageNote: m.note || "" });     // a note comes with a too-soon refresh ("just refreshed ..."); a real update clears it
      } else if (m.type === "usage_refresh_result") {
        usageRefreshed(m);
      } else if (m.type === "v2_settings") {
        const a = m.settings && m.settings.accent;
        if (a && a.toLowerCase() !== accent.toLowerCase()) setAccent(a, false);
        if (m.settings && m.settings.theme && Theme.normalize(m.settings.theme) !== theme) setTheme(m.settings.theme, false);
        if (m.settings && m.settings.sidebar) setSidebar({ ...store.get().sidebar, ...m.settings.sidebar }, false);
      } else if (m.type === "attach_note" || m.type === "attach_pending") {
        if (m.type === "attach_note") refreshAttach();
        for (const n of m.type === "attach_pending" ? m.pending || [] : [m]) if (isTermId(String(n.chat))) views.term.attachNote(n);     // a terminal chat's chips are drawn by its own view
        return;
      }
      bus.emit(m.type, m);
    },
  });

  bindUsageRefresh({ send: (m) => ws.send(m), store });          // the Refresh buttons (Fleet, chat header, sidebar) send usage_refresh through here

  const nav = (hash) => { location.hash = hash; };
  const newChat = (projectPath) => nav("#/new" + (projectPath ? "?project=" + encodeURIComponent(projectPath) : ""));

  // The sidebar footer shows the account you are acting as: the open terminal chat's own, else the one new chats start on.
  const viewState = () => {
    const st = store.get();
    return { ...st, sessions: termRows(st.v2terms), account: viewAccount({ routeId: st.route.id, terms: st.v2terms, own: null, fallback: accountOrDefault(ls.get("pi.v2.account", "")) }) };
  };
  const sidebar = createSidebar({ store: { get: viewState }, nav, newChat, refreshLists: () => loadLists(), setLayout: (patch) => setSidebar({ ...store.get().sidebar, ...patch }, true), createProject });
  const openAttach = (session, tab) => openAttachPicker({ ws, getState: () => store.get(), session, tab, onApplied: refreshAttach });
  const panel = createPanel({ openAttach, useFile: (rel) => views.term.composer.insertText(atPath(rel)), web: { send: (m) => ws.send(m), on: (t, fn) => bus.on(t, fn) } });
  const togglePanel = () => { const v = !store.get().panel; ls.set("pi.v2.panel", v ? "1" : "0"); store.set({ panel: v }); };
  // Below 1100px the details panel is a slide-over (not remembered: a narrow window must not open with the chat covered): the same button opens it, the scrim, Esc or X close it.
  const narrowPanel = matchMedia("(max-width: 1099px)"); let sheet = false, sheetFor = null;
  const setSheet = (v) => { if (sheet === v) return; sheet = v; render(store.get()); };
  const onTogglePanel = () => { if (narrowPanel.matches) setSheet(!sheet); else togglePanel(); };
  let lastStats = "";
  const views = {
    earlier: createPiChatView({ ws, bus, getState: () => store.get(), nav, noteFor(id, kind, text) { views.term.flashFor(id, kind, text); } }),
    fresh: createNewChat({
      ws, bus, getState: () => store.get(), nav,
      noteFor(id, kind, text) { views.term.flashFor(id, kind, text); },
    }),
    term: createTermView({ ws, bus, getState: () => store.get(), nav, refreshTerms, onTogglePanel, setStats: (id, stats) => { const k = id + "|" + JSON.stringify(stats); if (k !== lastStats) { lastStats = k; store.set({ termStats: { id, stats } }); } } }),      // the Context tab reads these; an update that changed nothing does not redraw the app
    fleet: createFleet({ ws, getState: () => store.get(), nav, refreshTerms, refreshLists: () => loadLists() }),
    workflows: createWorkflows({ ws, bus, getState: () => store.get(), setState: (p) => store.set(p), nav }),
    library: createLibrary({ ws, getState: () => store.get(), setState: (p) => store.set(p), openAttach, refreshAttach, setLayout: (patch) => setSidebar({ ...store.get().sidebar, ...patch }, true) }),
    tasks: createTasks({ ws, getState: () => store.get() }),
    newtask: createNewTask({ ws, getState: () => store.get(), setState: (p) => store.set(p) }),
    needs: createNeedsYou({ getState: () => store.get(), onChanged: () => feed.refresh() }),
    security: createSecurity({ getState: () => store.get() }),
    memory: createClaudeMemory({ workflow: createLibrary({ ws, getState: () => store.get(), setState: (p) => store.set(p), openAttach, refreshAttach, tabs: ["memory"], embedded: true }) }),
    project: createProjectSettings({ ws, getState: () => store.get(), setState: (p) => store.set(p) }),
    changelog: createChangelog(),
    soon: createPlaceholder(),
    settings: createSettings({ accounts: createAccounts({ getState: () => store.get(), refreshTerms, onProvidersChanged: () => store.set({ acctRev: Date.now() }) }), getAccent: () => accent, onAccent: (hex) => setAccent(hex, true), getTheme: () => theme, onTheme: (t) => setTheme(t, true) }),
  };
  // The accent lives on the server per login (so phone and desktop match); localStorage stays as the first-paint fallback.
  function setSidebar(next, save) {
    const cur = store.get().sidebar;
    if (JSON.stringify(next) === JSON.stringify(cur)) return;
    ls.set("pi.v2.sidebar", JSON.stringify(next));
    store.set({ sidebar: next });
    if (save) postJson("/api/v2/settings", { sidebar: next });
  }
  // "+" on Projects: the server makes the folder under the projects root and git-inits it. The new project goes to the top so it is not folded away.
  async function createProject(name) {
    const r = await postJson("/api/projects/new", { name });
    if (r && r.ok && r.project) {
      const keys = applyOrder(projectItems(groupSessions(termRows(store.get().v2terms), [...store.get().projects, r.project])), store.get().sidebar.order).map((i) => i.key);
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
  const scrim = h("div", { class: "sb-scrim", onClick: () => app.classList.remove("app--drawer") });
  const sheetScrim = h("div", { class: "pn-scrim", onClick: () => setSheet(false) });
  const sheetClose = h("button", { class: "iconbtn panel-x", type: "button", "aria-label": "Close details", title: "Close", onClick: () => setSheet(false) }, icon("x", 18));
  panel.el.prepend(sheetClose);
  const app = h("div", { class: "app" }, sidebar.el, scrim, main, sheetScrim, panel.el);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && sheet) setSheet(false); });
  if (narrowPanel.addEventListener) narrowPanel.addEventListener("change", () => { if (sheet && !narrowPanel.matches) setSheet(false); });
  const setLayout = (patch) => setSidebar({ ...store.get().sidebar, ...patch }, true);
  const rzSidebar = createResizer({ kind: "sidebar", app, getWidth: () => readLayout(store.get().sidebar).width, onCommit: (w) => setLayout({ width: w }) });
  const rzPanel = createResizer({ kind: "panel", app, getWidth: () => readLayout(store.get().sidebar).panelWidth, onCommit: (w) => setLayout({ panelWidth: w }) });
  app.append(rzSidebar.el, rzPanel.el);
  // Two panes side by side need room: the panel asks for a minimum width when a tab goes to a right-hand pane (ui/panel.js); a panel already that wide is left alone.
  document.addEventListener("pi:panel-min", (e) => { const want = e.detail && e.detail.width; if (typeof want === "number" && want > readLayout(store.get().sidebar).panelWidth) setLayout({ panelWidth: want }); });
  const quick = createQuickChange({ getState: () => store.get(), setState: (p) => store.set(p), rows: (st) => termRows(st.v2terms) });
  app.append(quick.el);
  root.replaceChildren(app);
  // The menu button: on a phone it opens the drawer; on a desktop it brings back a sidebar that was folded away.
  const phone = window.matchMedia ? window.matchMedia("(max-width: 899px)") : { matches: false };
  document.addEventListener("pi:sidebar", () => { if (phone.matches) app.classList.toggle("app--drawer"); else setLayout({ hidden: !readLayout(store.get().sidebar).hidden }); });

  let shown = null;
  function show(key) { if (shown !== key) { if (shown && views[shown].hide) views[shown].hide(); shown = key; main.replaceChildren(views[key].el); } }

  function render(st) {
    const r = st.route;
    let key = ["tasks", "needs", "newtask", "project"].includes(r.dest) ? r.dest : r.dest === "sessions" ? (r.draft ? "fresh" : "term") : r.dest === PI_ROUTE ? "earlier" : r.dest === "settings" ? "settings" : r.dest === "changelog" ? "changelog" : r.dest === "fleet" ? "fleet" : r.dest === "library" ? "library" : r.dest === "workflows" ? "workflows" : r.dest === "security" ? "security" : r.dest === "memory" ? "memory" : "soon";
    // Sessions with no terminal chosen (or an id that is not a terminal, such as an old bookmark): open the one you had last, else the first live one, else the new-chat screen.
    if (key === "term" && !isTermId(r.id) && st.termsLoaded) {
      const last = ls.get("pi.v2.last", ""), pick = st.v2terms.find((t) => t.id === last) || st.v2terms.find((t) => t.status !== "stopped") || st.v2terms[0];
      location.replace(pick ? "#/sessions/" + encodeURIComponent(pick.id) : "#/new"); return;
    }
    if (key === "term" && isTermId(r.id)) ls.set("pi.v2.last", r.id);
    show(key);
    views[key].update(st);
    sidebar.draw(viewState());
    quick.update(st);
    // The right panel is the terminal chat's: drawn from its summary (termAsSession) and the server's terminal and browser status.
    const tpanel = key === "term" ? terminalPanelData(st, r.id) : null;
    const showPanel = !!tpanel && st.panel;
    if (sheet && sheetFor == null) sheetFor = r.id;                             // opened on this chat
    if (sheet && (!tpanel || sheetFor !== r.id)) sheet = false;                  // another chat or another page: the slide-over closes
    if (!sheet) sheetFor = null;
    const sheetOn = sheet && !!tpanel && narrowPanel.matches;
    app.classList.toggle("app--panel", showPanel); app.classList.toggle("app--sheet", sheetOn);
    const lay = readLayout(st.sidebar);
    app.style.setProperty("--sidebar-w", lay.width + "px"); app.style.setProperty("--panel-w", lay.panelWidth + "px");
    app.classList.toggle("app--sb-off", lay.hidden); rzSidebar.set(lay.width); rzPanel.set(lay.panelWidth);
    if (showPanel || sheetOn) panel.draw(st, tpanel.session, tpanel);
    const tsum = key === "term" ? st.v2terms.find((t) => t.id === r.id) : null;
    const earlier = key === "earlier" ? (st.piChats || []).find((c) => c.id === r.id) : null;
    document.title = (earlier ? (earlier.name || "Earlier chat") + " (read-only) · " : tsum ? (tsum.title || tsum.name || "Terminal") + " · " : "") + "Byx";
  }
  store.subscribe(render);
  addEventListener("hashchange", () => { app.classList.remove("app--drawer"); store.set({ route: parseRoute(location.hash) }); });

  async function refreshAttach() { const d = await loadAttach(); if (d) store.set({ attach: d }); }
  async function refreshTerms() { const t = await loadTerminals(); if (t && JSON.stringify(t) !== JSON.stringify(store.get().terms)) store.set({ terms: t }); }   // unchanged answers do not redraw the whole app
  async function loadLists() {
    const [p, s, e] = await Promise.all([getJson("/api/projects"), getJson("/api/servers"), getJson("/api/v2/pi-chats")]);
    const piChats = e && e.ok ? cleanPiChats(e.chats) : store.get().piChats;
    store.set({ projects: (p && p.projects) || store.get().projects, servers: (s && s.servers) || store.get().servers, ...(JSON.stringify(piChats) !== JSON.stringify(store.get().piChats) ? { piChats } : {}) });
  }
  loadLists(); setInterval(loadLists, 60000);
  // Web push: the worker (scope /) asks an open window to go to the notification's screen when it cannot navigate it itself; a device that
  // had notifications on at the old /v2/ scope is moved to the new one.
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (e) => { const to = navTarget(e.data, location.origin); if (to) location.hash = to; });
    migrateOldPush();
  }
  refreshAttach(); refreshTerms(); feed.start();
  loadQuick().then((l) => { if (l && !store.get().quick.length) store.set({ quick: l }); });          // first paint; the ws keeps it live
  setInterval(refreshAttach, 30000);
  setInterval(() => { if (document.visibilityState !== "hidden") ws.send({ type: "v2_term_list" }); }, 20000);
  setInterval(() => { if (document.visibilityState !== "hidden" && store.get().route.dest === "fleet") refreshTerms(); }, 10000);
  getJson("/api/v2/settings").then((j) => { const s = j && j.settings, a = s && s.accent; if (a && a.toLowerCase() !== accent.toLowerCase()) setAccent(a, false); if (s && s.theme && Theme.normalize(s.theme) !== theme) setTheme(s.theme, false); if (s && s.sidebar) setSidebar({ ...store.get().sidebar, ...s.sidebar }, false); });
  render(store.get());
  return { store, ws };
}
