// App wiring: one store, one /ws connection, a hash router, and the views for the Sessions destination.
import { h } from "./lib/dom.js";
import { createStore } from "./lib/store.js";
import { migrateOldPush, navTarget } from "./lib/push.js";
import { createBus } from "./lib/bus.js";
import { createSocket, getJson, postJson } from "./lib/socket.js";
import { loadAttach, loadTerminals } from "./lib/data.js";
import { parseRoute, chatAccount, accountOrDefault } from "./lib/group.js";
import { loadAccent, saveAccent, applyAccent } from "./lib/accent.js";
import { createSidebar } from "./ui/sidebar.js";
import { createSessionView } from "./ui/sessionView.js";
import { createNewChat } from "./ui/newChat.js";
import { createPanel } from "./ui/panel.js";
import { createPlaceholder, createSettings } from "./ui/pages.js";
import { createFleet } from "./ui/fleet.js";
import { createLibrary } from "./ui/library.js";
import { openAttachPicker } from "./ui/attachPicker.js";
import { createTermView } from "./ui/termView.js";
import { isTermId, reduceTerms, termRows } from "./lib/termData.js";
import { createTasksFeed } from "./lib/tasksData.js";
import { createTasks } from "./ui/tasks.js";
import { createNewTask } from "./ui/newTask.js";
import { createNeedsYou } from "./ui/needsYou.js";
import { createProjectSettings } from "./ui/projectSettings.js";
import { createQuickChange } from "./ui/quickChange.js";
import { reduceQuick, loadQuick } from "./lib/quickData.js";
import { createWorkflows } from "./ui/workflows.js";
import { createSecurity } from "./ui/security.js";
import { setMentionSource } from "./ui/mention.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };

function readJson(s) { try { const v = JSON.parse(s); return v && typeof v === "object" ? v : {}; } catch { return {}; } }

export function start(root) {
  let accent = loadAccent(localStorage);
  applyAccent(document.documentElement, accent);

  const store = createStore({
    route: parseRoute(location.hash), sessions: [], folders: {}, projects: [], servers: [], usage: null, usageSections: [], usageAll: [], chatRuns: {}, attach: {}, terms: {},
    v2terms: [], termAccounts: [], termsLoaded: false,   // Claude terminals from the terminal bridge (v2_term_*); `terms` above is Fleet's GET /api/terminals
    tasks: [], taskCounts: null, taskLoad: null, tasksReady: false, projectCfg: null,
    quick: [],                                           // Quick change list (quick_all / quick_update)
    chatAcc: readJson(ls.get("pi.v2.chatAcc", "{}")),
    account: accountOrDefault(ls.get("pi.v2.account", "")), conn: "connecting", panel: ls.get("pi.v2.panel", "1") === "1", loaded: false,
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
      if (m.type === "ver") { if (ver === null) ver = m.v; else if (m.v !== ver) { if (!views.chat.composer.hasContent() && !views.fresh.composer.hasContent()) location.reload(); } return; }
      if (m.type === "wf_chat_run") { store.set({ chatRuns: { ...store.get().chatRuns, [m.chatId]: { runId: m.runId, workflowId: m.workflowId, name: m.name } } }); return; }
      if (typeof m.type === "string" && m.type.startsWith("wf_")) { bus.emit(m.type, m); return; }   // the rest of the workflow traffic (wf_event, wf_run_done, wf_changed) belongs to the Workflows screen
      if (m.type === "sessions") {
        // The account is chosen when a chat is created. Once a chat has a session file, move the record from the id to the file
        // (ids change when the server restarts, files do not).
        const map = { ...store.get().chatAcc }; let changed = false;
        for (const s of m.sessions) if (s.file && map[s.id] && !map[s.file]) { map[s.file] = map[s.id]; changed = true; }
        if (changed) { ls.set("pi.v2.chatAcc", JSON.stringify(map)); }
        store.set({ sessions: m.sessions, folders: m.folders || {}, loaded: true, ...(changed ? { chatAcc: map } : {}) });
      } else if (m.type === "usage") {
        store.set({ usage: m, usageSections: m.sections || store.get().usageSections });
      } else if (m.type === "usage_all") {
        store.set({ usageAll: m.accounts || [] });
      } else if (m.type === "v2_settings") {
        const a = m.settings && m.settings.accent;
        if (a && a.toLowerCase() !== accent.toLowerCase()) setAccent(a, false);
      } else if (m.type === "attach_note" || m.type === "attach_pending") {
        if (m.type === "attach_note") refreshAttach();
        for (const n of m.type === "attach_pending" ? m.pending || [] : [m]) views.chat.attachNote(n);
        return;
      }
      bus.emit(m.type, m);
      if (m.id != null) views.chat.handle(m);
    },
  });

  const nav = (hash) => { location.hash = hash; };
  const newChat = (projectPath) => nav("#/new" + (projectPath ? "?project=" + encodeURIComponent(projectPath) : ""));

  // The sidebar footer shows the account you are acting as: the open chat's (as chosen at creation), else the one new chats start on.
  const viewState = () => {
    const st = store.get(), session = st.route.dest === "sessions" && st.route.id ? st.sessions.find((s) => s.id === st.route.id) : null;
    const own = session ? chatAccount(st.chatAcc, session) : null, term = isTermId(st.route.id) ? st.v2terms.find((t) => t.id === st.route.id) : null;
    return { ...st, sessions: [...st.sessions, ...termRows(st.v2terms)], account: term && term.account ? term.account : own && own.known ? own.acc : accountOrDefault(ls.get("pi.v2.account", "")) };
  };
  const sidebar = createSidebar({ store: { get: viewState }, nav, newChat, refreshLists: () => loadLists() });
  const openAttach = (session, tab) => openAttachPicker({ ws, getState: () => store.get(), session, tab, onApplied: refreshAttach });
  const panel = createPanel({ openAttach });
  const views = {
    chat: createSessionView({ ws, bus, onTogglePanel: () => { const v = !store.get().panel; ls.set("pi.v2.panel", v ? "1" : "0"); store.set({ panel: v }); } }),
    fresh: createNewChat({
      ws, bus, getState: () => store.get(), nav,
      rememberAccount(id, acc) { const map = { ...store.get().chatAcc, [id]: acc }; ls.set("pi.v2.chatAcc", JSON.stringify(map)); store.set({ chatAcc: map }); },
      noteFor(id, kind, text) { views.chat.flash(id, kind, text); },
    }),
    term: createTermView({ ws, bus, getState: () => store.get(), nav, refreshTerms }),
    fleet: createFleet({ ws, getState: () => store.get(), setState: (p) => store.set(p), nav, openAttach, refreshAttach, refreshTerms, refreshLists: () => loadLists() }),
    workflows: createWorkflows({ ws, bus, getState: () => store.get(), setState: (p) => store.set(p), nav }),
    library: createLibrary({ ws, getState: () => store.get(), setState: (p) => store.set(p), openAttach, refreshAttach }),
    tasks: createTasks({ ws, getState: () => store.get() }),
    newtask: createNewTask({ ws, getState: () => store.get(), setState: (p) => store.set(p) }),
    needs: createNeedsYou({ getState: () => store.get(), onChanged: () => feed.refresh() }),
    security: createSecurity({ getState: () => store.get() }),
    project: createProjectSettings({ ws, getState: () => store.get(), setState: (p) => store.set(p) }),
    soon: createPlaceholder(),
    settings: createSettings({ getAccent: () => accent, onAccent: (hex) => setAccent(hex, true) }),
  };
  // The accent lives on the server per login (so phone and desktop match); localStorage stays as the first-paint fallback.
  function setAccent(hex, save) {
    accent = hex; saveAccent(localStorage, hex); applyAccent(document.documentElement, hex);
    if (save) postJson("/api/v2/settings", { accent: hex });
    if (store.get().route.dest === "settings") views.settings.update(store.get());
  }
  views.chat.bindStore(() => store.get());
  setMentionSource({ ws, getState: () => store.get() });

  const main = h("main", { class: "main", id: "main" });
  const scrim = h("div", { class: "sb-scrim", onClick: () => app.classList.remove("app--drawer") });
  const app = h("div", { class: "app" }, sidebar.el, scrim, main, panel.el);
  const quick = createQuickChange({ getState: () => store.get(), setState: (p) => store.set(p), rows: (st) => [...st.sessions, ...termRows(st.v2terms)] });
  app.append(quick.el);
  root.replaceChildren(app);
  document.addEventListener("pi:sidebar", () => app.classList.toggle("app--drawer"));

  let shown = null;
  function show(key) { if (shown !== key) { if (shown && views[shown].hide) views[shown].hide(); shown = key; main.replaceChildren(views[key].el); } }

  function render(st) {
    const r = st.route;
    let key = ["tasks", "needs", "newtask", "project"].includes(r.dest) ? r.dest : r.dest === "sessions" ? (r.draft ? "fresh" : isTermId(r.id) ? "term" : "chat") : r.dest === "settings" ? "settings" : r.dest === "fleet" ? "fleet" : r.dest === "library" ? "library" : r.dest === "workflows" ? "workflows" : r.dest === "security" ? "security" : "soon";
    // Sessions with no chat chosen: open the one you had last, else the first live one, else the new-chat screen.
    if (key === "chat" && !r.id && st.loaded) {
      const last = ls.get("pi.v2.last", ""), pick = st.sessions.find((s) => s.id === last) || st.sessions.find((s) => s.alive !== false) || st.sessions[0];
      location.replace(pick ? "#/sessions/" + encodeURIComponent(pick.id) : "#/new"); return;
    }
    if (key === "chat" && r.id) ls.set("pi.v2.last", r.id);
    show(key);
    views[key].update(st);
    const session = key === "chat" ? st.sessions.find((s) => s.id === r.id) : null;
    sidebar.draw(viewState());
    quick.update(st);
    const showPanel = key === "chat" && !!session && st.panel;
    app.classList.toggle("app--panel", showPanel);
    if (showPanel) panel.draw(st, session);
    const tsum = key === "term" ? st.v2terms.find((t) => t.id === r.id) : null;
    document.title = (key === "chat" && session ? (session.name || "Chat") + " · " : tsum ? (tsum.title || tsum.name || "Terminal") + " · " : "") + "Pi Console v2";
  }
  store.subscribe(render);
  addEventListener("hashchange", () => { app.classList.remove("app--drawer"); store.set({ route: parseRoute(location.hash) }); });

  async function refreshAttach() { const d = await loadAttach(); if (d) store.set({ attach: d }); }
  async function refreshTerms() { const t = await loadTerminals(); if (t && JSON.stringify(t) !== JSON.stringify(store.get().terms)) store.set({ terms: t }); }   // unchanged answers do not redraw the whole app
  async function loadLists() {
    const [p, s] = await Promise.all([getJson("/api/projects"), getJson("/api/servers")]);
    store.set({ projects: (p && p.projects) || store.get().projects, servers: (s && s.servers) || store.get().servers });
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
  getJson("/api/v2/settings").then((j) => { const a = j && j.settings && j.settings.accent; if (a && a.toLowerCase() !== accent.toLowerCase()) setAccent(a, false); });
  setInterval(() => { const id = store.get().route.id; if (id && !isTermId(id)) ws.send({ type: "usage", id }); }, 15000);
  render(store.get());
  return { store, ws };
}
