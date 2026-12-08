// Byx Desktop's window is an app, not a browser page: the WebView's own right-click menu and its browser keys (print, reload, back and forward,
// find, save, view source, zoom, devtools) are turned off here. Only installed inside Byx Desktop (main.js, lib/shell.js hasShell); a Server's
// console in a browser keeps the browser's menus and keys.
//   - Right-click: text boxes (input, textarea, contenteditable) keep the WebView's edit menu (cut, copy, paste), and so does the terminal (xterm.js
//     moves its own textarea under the pointer on a right-click, which is how its paste works). Everywhere else no menu; the app's own menus (a chat
//     row's, a project's) are drawn by the app and are not touched.
//   - Keys: the listeners sit on the window in the bubble phase and only call preventDefault on a key nobody took yet, so a key the page or xterm.js
//     handles (Ctrl+R is reverse search in a shell, F5 is a key in a TUI) still reaches it: xterm.js handles the key on its textarea first and skips a
//     key that is already prevented, which is why nothing is prevented in the capture phase.
//   - Devtools keys (F12, Ctrl+Shift+I/J/C) stay on in a debug build of the shell, which sets window.__BYX_DEVTOOLS__ (desktop/src-tauri/src/main.rs).

const TEXT_INPUTS = new Set(["", "text", "search", "url", "email", "tel", "password", "number"]);

/** True when a right-click on this element keeps the WebView's edit menu: a text box, or inside the terminal. @param {any} el */
export function keepsEditMenu(el) {
  for (let n = el; n && n.nodeType !== 9; n = n.parentNode) {
    if (n.nodeType !== 1) continue;
    const tag = String(n.tagName || "").toLowerCase();
    if (tag === "textarea") return true;
    if (tag === "input") return TEXT_INPUTS.has(String(n.getAttribute ? n.getAttribute("type") || "" : n.type || "").toLowerCase());
    if (n.isContentEditable === true || (n.getAttribute && ["", "true", "plaintext-only"].includes(String(n.getAttribute("contenteditable"))))) return true;
    if (n.classList && n.classList.contains("xterm")) return true;
  }
  return false;
}

const CTRL_KEYS = new Set(["r", "p", "f", "g", "s", "u", "o", "n", "j", "h", "+", "=", "-", "_", "0"]);      // reload, print, find, find next, save, view source, open, new window, downloads, history, zoom
const DEVTOOLS_KEYS = new Set(["i", "j", "c"]);
const BROWSER_KEYS = new Set(["BrowserBack", "BrowserForward", "BrowserRefresh", "BrowserHome", "BrowserSearch", "BrowserFavorites", "BrowserStop"]);

/** True when this key is the WebView's (a browser accelerator), not the app's. @param {any} e @param {{ devtools?: boolean }} [o] */
export function isBrowserKey(e, o = {}) {
  if (!e || typeof e.key !== "string") return false;
  const k = e.key, low = k.toLowerCase(), ctrl = !!(e.ctrlKey || e.metaKey);
  if (BROWSER_KEYS.has(k)) return true;
  if (k === "F5" || k === "F3" || k === "F7") return true;                       // reload (any modifiers), find next, caret browsing
  if (k === "F12") return !o.devtools;
  if (ctrl && e.altKey) return false;                                           // Ctrl+Alt is AltGr on Windows: a character, never a browser key
  if (ctrl && e.shiftKey && DEVTOOLS_KEYS.has(low)) return !o.devtools;
  if (ctrl && CTRL_KEYS.has(low)) return true;
  if (e.altKey && !ctrl && (k === "ArrowLeft" || k === "ArrowRight" || k === "Home")) return true;      // back, forward, home page
  return false;
}

/** Installs the guards on a window. @param {any} win @param {{ devtools?: boolean }} [o] @returns {() => void} removes them */
export function installDesktopGuard(win, o = {}) {
  const opts = { devtools: !!o.devtools };
  const menu = (/** @type {any} */ e) => { if (!e.defaultPrevented && !keepsEditMenu(e.target)) e.preventDefault(); };
  const key = (/** @type {any} */ e) => { if (!e.defaultPrevented && isBrowserKey(e, opts)) e.preventDefault(); };
  const mouse = (/** @type {any} */ e) => { if (e.button === 3 || e.button === 4) e.preventDefault(); };      // the mouse's back and forward buttons
  win.addEventListener("contextmenu", menu);
  win.addEventListener("keydown", key);
  win.addEventListener("mouseup", mouse);
  return () => { win.removeEventListener("contextmenu", menu); win.removeEventListener("keydown", key); win.removeEventListener("mouseup", mouse); };
}
