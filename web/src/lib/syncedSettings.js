// The settings kept on the server per login, so the phone and the desktop match: the accent, the theme, the sidebar layout and which panel tabs each chat shows
// (v2/settings.js). One place for the three things each of them does:
//   cached   every value has a copy in this browser's storage, read before anything draws so the first paint is right (cached, accent(), theme());
//   set      a change made here is cached, shown, and sent to the server: setAccent, setTheme, setSidebar, setPanelTabs with save = true. The sidebar sends only
//            the keys that changed, because the server merges per key and another device may have written one this page still holds an old copy of;
//   heard    the server's copy (GET /api/v2/settings at the start, v2_settings on every connect) is cached and shown, and never sent back.
// A value equal to the one showing does nothing, so the server's own copy coming back draws nothing and sends nothing.
// Learning (the chats' plain sentences) is off until chosen: only a real true or false from the server changes it, so a server that could not save it undoes nothing.
// The sidebar layout, Learning and the panel tabs are part of the app state (state.get().sidebar, .panelTabs: the views read them there); the accent and the theme are kept here.
// The open chat tabs are shared too, by their own rules (lib/tabsSync.js: nothing is sent before the server's copy was heard).
import { loadAccent, saveAccent, applyAccent } from "./accent.js";
import * as Theme from "./theme.js";
import { readLayout, sectionOrder } from "./layout.js";
import { readPanelTabs, savePanelTabs, CACHE_KEY as PANEL_TABS_KEY } from "./panelTabs.js";

export const SIDEBAR_KEY = "byx.v2.sidebar";
export const LEARNING_KEY = "byx.v2.learning";

function readJson(s) { try { const v = JSON.parse(s); return v && typeof v === "object" ? v : {}; } catch { return {}; } }

/** The sidebar layout from its cached text: only the lists and sizes that are real values are kept. */
export function readSidebar(s) {
  const v = readJson(s), list = (x) => (Array.isArray(x) ? x.filter((k) => typeof k === "string") : []);
  const lay = readLayout(v);          // widths and the folded flag: only kept when they are real values
  return { collapsed: list(v.collapsed), order: list(v.order), archived: list(v.archived), archivedSkills: list(v.archivedSkills), serverOrder: list(v.serverOrder), serverFolders: list(v.serverFolders), serverIn: list(v.serverIn), projectColors: list(v.projectColors), machineOrder: list(v.machineOrder), spaces: list(v.spaces), pinned: list(v.pinned), ...(Array.isArray(v.sectionOrder) ? { sectionOrder: sectionOrder(v.sectionOrder) } : {}),
    ...(typeof v.width === "number" ? { width: lay.width } : {}), ...(typeof v.panelWidth === "number" ? { panelWidth: lay.panelWidth } : {}), ...(v.hidden === true ? { hidden: true } : {}) };
}

/**
 * storage: this browser's (localStorage). post(patch): sends a part of the settings to the server. state: { get, set } of the app state, for sidebar and panelTabs
 * (first asked when a value is set or heard, so it can be made after this). onLook(): the accent or the theme changed (Settings draws its pickers again).
 * Making it applies the cached accent to the page and follows the system theme from then on.
 */
export function createSyncedSettings({ storage, post, state, win = window, doc = document, onLook = () => {} }) {
  const root = doc.documentElement;
  const cache = { get(k) { try { return storage.getItem(k) ?? ""; } catch { return ""; } }, set(k, v) { try { storage.setItem(k, v); } catch { /* ignore */ } } };
  let accent = loadAccent(storage), theme = Theme.load(storage);
  const resolved = () => (root.getAttribute("data-theme") === "light" ? "light" : "dark");      // the theme actually showing (system resolves to one of these)
  applyAccent(root, accent, resolved());
  Theme.followSystem(() => theme, (t) => applyAccent(root, accent, t), win, doc);

  // The accent lives on the server per login (so phone and desktop match); the browser's copy stays as the first-paint fallback.
  function setAccent(hex, save) {
    accent = hex; saveAccent(storage, hex); applyAccent(root, hex, resolved());
    if (save) post({ accent: hex });
    onLook();
  }
  function setTheme(t, save) {
    theme = Theme.normalize(t); Theme.save(storage, theme);
    const r = Theme.apply(root, theme, !win.matchMedia || win.matchMedia("(prefers-color-scheme: dark)").matches, doc.querySelector("meta[name=theme-color]"));
    applyAccent(root, accent, r);          // the accent tints differ per theme
    if (save) post({ theme });
    onLook();
  }
  function setSidebar(next, save) {
    const cur = state.get().sidebar;
    if (JSON.stringify(next) === JSON.stringify(cur)) return;
    cache.set(SIDEBAR_KEY, JSON.stringify(next));
    state.set({ sidebar: next });
    if (!save) return;
    // only the keys that changed: the store merges per key, and another device may have written one this page still holds an old copy of (Fleet's shared tree)
    const changed = {}; for (const k of Object.keys(next || {})) if (JSON.stringify(next[k]) !== JSON.stringify((cur || {})[k])) changed[k] = next[k];
    if (Object.keys(changed).length) post({ sidebar: changed });
  }
  // which panel tabs each chat shows (lib/panelTabs.js): the details panel, each split window and Settings › General share these
  function setPanelTabs(next, save) {
    if (savePanelTabs(next) === savePanelTabs(state.get().panelTabs)) return;
    cache.set(PANEL_TABS_KEY, savePanelTabs(next));
    state.set({ panelTabs: next });
    if (save) post({ panelTabs: { def: next.def, chats: next.chats } });
  }
  function setLearning(on, save) {
    if (!!on === !!state.get().learning) return;
    cache.set(LEARNING_KEY, on ? "1" : "0");
    state.set({ learning: !!on });
    if (save) post({ learning: !!on });
    onLook();
  }
  /** The server's copy of the settings (or nothing, when it did not answer): what differs from what shows is cached and shown. */
  function heard(s) {
    const a = s && s.accent;
    if (a && a.toLowerCase() !== accent.toLowerCase()) setAccent(a, false);
    if (s && s.theme && Theme.normalize(s.theme) !== theme) setTheme(s.theme, false);
    if (s && s.sidebar) setSidebar({ ...state.get().sidebar, ...s.sidebar }, false);
    if (s && typeof s.learning === "boolean") setLearning(s.learning, false);
    if (s && s.panelTabs) setPanelTabs(readPanelTabs(s.panelTabs), false);
  }
  return {
    /** The browser's copies for the first paint: the app state starts from these. */
    cached: () => ({ learning: cache.get(LEARNING_KEY) === "1", sidebar: readSidebar(cache.get(SIDEBAR_KEY)), panelTabs: readPanelTabs(cache.get(PANEL_TABS_KEY)) }),
    accent: () => accent, theme: () => theme, resolved,
    setAccent, setTheme, setSidebar, setPanelTabs, setLearning, heard,
  };
}
