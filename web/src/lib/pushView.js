// Pure: what the notification control shows, from facts the page can measure (browser support, permission, whether this
// browser is subscribed, whether the server can send). No DOM, unit-tested in node.

/** The server's defaults (v2/settings.js NOTIFY_DEFAULTS): what notifies before the person changes anything. */
export const NOTIFY_DEFAULTS = Object.freeze({ needsYou: true, failed: true, review: true, anyFinish: false });
// gate: a choice about a private-only feature, listed only when lib/features.js featureOn(gate, ctx) says so (spec 4; review is about Tasks).
export const NOTIFY_PREFS = [
  { key: "needsYou", label: "A chat needs you", hint: "A permission or question is waiting" },
  { key: "failed", label: "A chat fails", hint: "Sign-in or billing problems, a limit reached, errors" },
  { key: "anyFinish", label: "A chat finished", hint: "Off by default: it can be a lot" },
  { key: "review", label: "A task is ready for review", hint: "", gate: "tasks" },
];
/** The choices this screen lists: the gated ones only where featureOn(gate) is true. on(gate) -> boolean. */
export const notifyPrefsFor = (on) => NOTIFY_PREFS.filter((p) => !p.gate || on(p.gate));

/**
 * facts: { supported, secure, permission: "default"|"granted"|"denied", subscribed, server: "ok"|"unavailable"|"unknown"|"local" }  (local: the desktop app, no Web Push)
 * -> { state, text, canEnable, canDisable, canTest }
 */
export function pushView(f) {
  if (f.server === "local") return { state: "local", canEnable: false, canDisable: false, canTest: false, text: "The desktop app shows these as notifications on this computer." };      // no Web Push here (the engine tells the app)
  if (!f.supported) {
    return { state: "unsupported", canEnable: false, canDisable: false, canTest: false,
      text: f.secure === false ? "Notifications need the HTTPS tailnet address of this server. Open the console from that address instead of an http:// one." : "This browser cannot show push notifications." };
  }
  if (f.server === "unavailable") return { state: "unavailable", canEnable: false, canDisable: !!f.subscribed, canTest: false, text: "The server cannot send notifications yet: its push library is not installed. Run npm ci on the host." };
  if (f.permission === "denied") return { state: "blocked", canEnable: false, canDisable: !!f.subscribed, canTest: false, text: "Notifications are blocked for this site. Allow them in the browser's site settings, then come back." };
  if (f.subscribed) return { state: "on", canEnable: false, canDisable: true, canTest: true, text: "This browser gets a notification when something needs you." };
  return { state: "off", canEnable: true, canDisable: false, canTest: false, text: "Get a notification on this device when a chat needs you, so you do not have to keep the page open." };
}

// The desktop app's overall switch (settings notify.system, v2/push.js): on unless the person turned it off. It is their own choice, separate from the OS permission.
export const systemOn = (prefs) => !prefs || prefs.system !== false;
// Where the OS lets the desktop app show notifications, for the note under that switch (ui/notifyControl.js words it). The app cannot read that permission (the
// notification plugin answers "granted" on every desktop), so the note says who decides and where. os: "mac", "win" or anything else. canOpen: the shell can open
// that settings page (macOS and Windows, desktop/src-tauri policy::notify_settings_url).
export function systemNote(os) {
  if (os === "mac") return { where: "System Settings › Notifications", canOpen: true };
  if (os === "win") return { where: "Settings › System › Notifications", canOpen: true };
  return { where: "your system's notification settings", canOpen: false };
}
/** "mac", "win" or "other", from the browser's own idea of the platform (the desktop app runs on the computer it shows). */
export function deskOs(nav = globalThis.navigator) {
  const p = String((nav && ((nav.userAgentData && nav.userAgentData.platform) || nav.platform || nav.userAgent)) || "");
  return /mac/i.test(p) ? "mac" : /win/i.test(p) ? "win" : "other";
}

/** Human text for a failed enablePush(): its `code` is unsupported | denied | server | failed. */
export function pushError(r) {
  if (!r || r.ok) return "";
  if (r.code === "denied") return "Notifications were blocked. Allow them in the browser's site settings and try again.";
  if (r.code === "unsupported") return "This browser or address cannot show notifications (it needs HTTPS).";
  if (r.code === "server") return "The server did not accept it: " + (r.error || "no reason given") + ".";
  return "Could not turn notifications on: " + (r.error || "unknown error") + ".";
}
