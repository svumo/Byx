// Settings' sections and routes (spec 6.9): which sections each mode has, the left nav's groups, the route of each section (#/settings/<sec>),
// and the "Link your Server" callout rule. Pure: no DOM, unit-tested in node (test/v2-redesign-settings.test.js).
//
//   settingsNav({ mode, linkedCount })   the nav: [{ group, items: [{ sec, label, note, href }] }] for "server" (Web console) or "desktop" (Byx Desktop)
//   sectionsFor(mode)                    the section keys of that mode, in nav order
//   settingsSection(sub, mode)           the section a route shows: its own when this mode has it, else General
//   settingsHash(sec)                    "#/settings/<sec>"
//   showLinkCallout({ mode, linked, dismissed, sec })   Desktop, nothing linked, not dismissed, and not already on Servers
//
// Build choice (R17): this ticket builds the "This app" group and keeps the two Connections pages that exist today (Servers on Desktop: the Linked Servers
// as they are; Server usage on the Web console: today's own page at #/settings/usage). Safety and About (Sign-in and security, Approvals and audit, Updates)
// come with R18, and Import with L1, so they are not listed yet: a nav entry that leads nowhere would be a dead end.
import { showLinkCard } from "./sidebarPrefs.js";

/** Every section key Settings knows, in nav order. mode: which modes list it; page: it is drawn by a page of its own (not inside the Settings shell). */
export const SECTIONS = Object.freeze([
  { sec: "general", label: "General", group: "This app", modes: ["server", "desktop"] },
  { sec: "accounts", label: "Accounts", group: "This app", modes: ["server", "desktop"] },
  { sec: "shared", label: "Shared setup", group: "This app", modes: ["server", "desktop"] },
  { sec: "providers", label: "Other providers", group: "This app", modes: ["server", "desktop"] },
  { sec: "notify", label: "Notifications", group: "This app", modes: ["server", "desktop"] },
  { sec: "servers", label: "Servers", group: "Connections", modes: ["desktop"] },
  { sec: "usage", label: "Server usage", group: "Connections", modes: ["server"], page: true },
]);
export const GROUPS = Object.freeze(["This app", "Connections", "Safety", "About"]);
export const DEFAULT_SECTION = "general";

const modeOf = (m) => (m === "desktop" ? "desktop" : "server");

/** The section keys of a mode, in nav order. */
export const sectionsFor = (mode) => SECTIONS.filter((s) => s.modes.includes(modeOf(mode))).map((s) => s.sec);

export const settingsHash = (sec) => "#/settings/" + sec;

/** The section a route (its sub, e.g. "accounts") shows in this mode: a key this mode does not have (or none) is General. */
export function settingsSection(sub, mode) {
  return sectionsFor(mode).includes(String(sub || "")) ? String(sub) : DEFAULT_SECTION;
}

/** The left nav: groups in order, each with its sections; a group with none in this mode is left out. linkedCount: Linked Servers (Desktop), for the "0 linked" note. */
export function settingsNav({ mode, linkedCount = 0 } = {}) {
  const m = modeOf(mode), out = [];
  for (const group of GROUPS) {
    const items = SECTIONS.filter((s) => s.group === group && s.modes.includes(m)).map((s) => ({
      sec: s.sec, label: s.label, href: settingsHash(s.sec),
      note: s.sec === "servers" && !linkedCount ? "0 linked" : "",
    }));
    if (items.length) out.push({ group, items });
  }
  return out;
}

/** The "Link your Server" callout on top of a Settings section: the sidebar card's rule (Desktop, not linked, not dismissed), and never on Servers itself. */
export const showLinkCallout = ({ mode, linked, dismissed, sec } = {}) => showLinkCard({ mode, linked, dismissed }) && sec !== "servers";
