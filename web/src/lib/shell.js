// Byx Desktop's shell, from the console: the few commands its window may call (desktop/src-tauri/src/main.rs; build.rs lists them and capabilities/default.json
// grants them, nothing else). Through Tauri's own IPC object, which the webview always has (withGlobalTauri stays off, so there is no window.__TAURI__).
// In a browser (a Server's console) there is no shell: hasShell() is false and the Settings rows that need it are not drawn.
//   start_at_login           -> bool   whether Byx starts at login, in the tray
//   set_start_at_login {on}  -> bool   turns it on or off; the setting the OS now has
//   quit_app                            Quit, as the tray's: the shell asks first when chats are running
//   window_control {action}             the title bar (ui/titleBar.js): minimize, toggle_maximize, close (to the tray) or drag; the window has no OS frame
//   open_notify_settings                the OS's own notification settings (macOS System Settings › Notifications, Windows Settings › Notifications); an error elsewhere
//   pick_folder              -> string | null   the OS's own folder dialog (Browse…): the chosen folder, null when cancelled
//   update_status            -> { auto, version, notes, phase, percent, error }   what the shell knows about a newer version: local, no network request (lib/updateNotice.js)
//   install_update                      "Download and install": no argument (the shell reads its own update channel again and decides); the shell asks the person first
//   set_update_check {on}    -> bool   the automatic look for a newer version on or off (Settings › Updates); the saved value
import { transportMode } from "./transport.js";

/** @returns {{ invoke: (cmd: string, args?: Record<string, unknown>) => Promise<any> } | null} */
const ipc = () => {
  const t = /** @type {any} */ (globalThis).__TAURI_INTERNALS__;
  return t && typeof t.invoke === "function" ? t : null;
};

/** True inside Byx Desktop's window. */
export const hasShell = () => transportMode() === "desktop" && !!ipc();

/** @param {string} cmd @param {Record<string, unknown>} [args] @returns {Promise<any>} */
function call(cmd, args) {
  const t = hasShell() ? ipc() : null;
  return t ? t.invoke(cmd, args || {}) : Promise.reject(new Error("not in the desktop app"));
}

/** @returns {Promise<boolean>} */
export const startAtLogin = () => call("start_at_login").then((v) => v === true);
/** @param {boolean} on @returns {Promise<boolean>} */
export const setStartAtLogin = (on) => call("set_start_at_login", { on: !!on }).then((v) => v === true);
/** @returns {Promise<void>} */
export const quitApp = () => call("quit_app").then(() => {});
/** @param {"minimize" | "toggle_maximize" | "close" | "drag"} action @returns {Promise<void>} */
export const windowControl = (action) => call("window_control", { action }).then(() => {});
/** @returns {Promise<void>} */
export const openNotifySettings = () => call("open_notify_settings").then(() => {});
/** The chosen folder, "" when the dialog was cancelled. @returns {Promise<string>} */
export const pickFolder = () => call("pick_folder").then((v) => (typeof v === "string" ? v : ""));
/** What the shell knows about updates (lib/updateNotice.js cleans it). @returns {Promise<any>} */
export const updateStatus = () => call("update_status");
/** @returns {Promise<void>} */
export const installUpdate = () => call("install_update").then(() => {});
/** @param {boolean} on @returns {Promise<boolean>} */
export const setUpdateCheck = (on) => call("set_update_check", { on: !!on }).then((v) => v === true);
/** The update notice's view of the shell (lib/updateNotice.js). */
export const updateShell = { has: hasShell, status: updateStatus, install: installUpdate, setAuto: setUpdateCheck };
