// Settings' sections and routes (spec 6.9): which sections each mode has, the left nav's groups, the route of each section (#/settings/<sec>),
// the old routes that moved into Settings, and the "Link your Server" callout rule. Pure: no DOM, unit-tested in node (test/v2-redesign-settings.test.js,
// test/v2-redesign-settings-server.test.js).
//
//   settingsNav({ mode, linkedCount, version })   the nav: [{ group, items: [{ sec, label, note, href }] }] for "server" (Web console) or "desktop" (Byx Desktop)
//   sectionsFor(mode)                    the section keys of that mode, in nav order
//   settingsSection(sub, mode)           the section a route shows: its own when this mode has it, else General
//   settingsHash(sec)                    "#/settings/<sec>"
//   MOVED                                old destinations that are now a Settings section: #/security is Approvals and audit
//   showLinkCallout({ mode, linked, dismissed, sec })   Desktop, nothing linked, not dismissed, and on General
//
// Build choice (R18): Connections, Safety and About are built (Servers on Desktop, Server usage on the Web console, Sign-in and security, Approvals and audit,
// Updates). Import waits for L1 and Privacy until it holds a real setting (the concept's two rows have no engine behind them), so neither is listed: a nav
// entry that leads nowhere would be a dead end.
import { showLinkCard } from "./sidebarPrefs.js";

/** Every section key Settings knows, in nav order. modes: which modes list it. */
export const SECTIONS = Object.freeze([
  { sec: "general", label: "General", group: "This app", modes: ["server", "desktop"] },
  { sec: "accounts", label: "Accounts", group: "This app", modes: ["server", "desktop"] },
  { sec: "projects", label: "Project folders", group: "This app", modes: ["server", "desktop"] },
  { sec: "shared", label: "Shared setup", group: "This app", modes: ["server", "desktop"] },
  { sec: "crosstalk", label: "Crosstalk", group: "This app", modes: ["server", "desktop"] },
  { sec: "providers", label: "Other providers", group: "This app", modes: ["server", "desktop"] },
  { sec: "flows", label: "Workflows", group: "This app", modes: ["server", "desktop"] },
  { sec: "notify", label: "Notifications", group: "This app", modes: ["server", "desktop"] },
  { sec: "voice", label: "Voice input", group: "This app", modes: ["server", "desktop"] },
  { sec: "servers", label: "Servers", group: "Connections", modes: ["desktop"] },
  { sec: "usage", label: "Server usage", group: "Connections", modes: ["server"] },
  { sec: "security", label: "Sign-in and security", group: "Safety", modes: ["server", "desktop"] },
  { sec: "approvals", label: "Approvals and audit", group: "Safety", modes: ["server", "desktop"] },
  { sec: "updates", label: "Updates", group: "About", modes: ["server", "desktop"] },
]);
export const GROUPS = Object.freeze(["This app", "Connections", "Safety", "About"]);
export const DEFAULT_SECTION = "general";
/** Destinations that moved into Settings: the old route opens (and is replaced by) this section. */
export const MOVED = Object.freeze({ security: "approvals" });

const modeOf = (m) => (m === "desktop" ? "desktop" : "server");

/** The section keys of a mode, in nav order. */
export const sectionsFor = (mode) => SECTIONS.filter((s) => s.modes.includes(modeOf(mode))).map((s) => s.sec);

export const settingsHash = (sec) => "#/settings/" + sec;

/** The section a route (its sub, e.g. "accounts") shows in this mode: a key this mode does not have (or none) is General. */
export function settingsSection(sub, mode) {
  return sectionsFor(mode).includes(String(sub || "")) ? String(sub) : DEFAULT_SECTION;
}

/**
 * The left nav: groups in order, each with its sections; a group with none in this mode is left out. linkedCount: Linked Servers (Desktop), for the "0 linked"
 * note; version: the engine's version, the note on Updates. On Desktop, Sign-in and security notes "Server" (it lives there).
 */
export function settingsNav({ mode, linkedCount = 0, version = "" } = {}) {
  const m = modeOf(mode), out = [];
  const noteOf = (sec) => (sec === "servers" && !linkedCount ? "0 linked" : sec === "security" && m === "desktop" ? "Server" : sec === "updates" ? String(version || "").slice(0, 20) : "");
  for (const group of GROUPS) {
    const items = SECTIONS.filter((s) => s.group === group && s.modes.includes(m)).map((s) => ({ sec: s.sec, label: s.label, href: settingsHash(s.sec), note: noteOf(s.sec) }));
    if (items.length) out.push({ group, items });
  }
  return out;
}

/** The "Link your Server" card in Settings: the sidebar card's rule (Desktop, not linked, not dismissed), and only under General, so it does not crowd every
 *  section (Servers has its own Link a Server; the sidebar card already asks everywhere). */
export const showLinkCallout = ({ mode, linked, dismissed, sec } = {}) => showLinkCard({ mode, linked, dismissed }) && sec === "general";
