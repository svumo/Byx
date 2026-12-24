import "./tokens.css";
import "./components.css";
import "./shell.css";
import "./sidebar.css";
import "./chat.css";
import "./composer.css";
import "./details.css";
import "./split.css";
import "./newchat.css";
import "./pages.css";
import "./fleet.css";
import "./library.css";
import "./setup.css";
import "./memory.css";
import "./settings.css";
import "./states.css";
import "./web.css";
import { start } from "./app.js";
import { applyStoredTheme } from "./lib/theme.js";
import { loadAccounts } from "./lib/accounts.js";
import { configure, readDesktopConfig, transportMode } from "./lib/transport.js";
import { linksOutside } from "./lib/firstRun.js";
import { hasShell } from "./lib/shell.js";
import { createTitleBar } from "./ui/titleBar.js";
import { installDesktopGuard } from "./lib/desktopGuard.js";
import { caretIdle } from "./lib/caretIdle.js";

// The account table (colours, the default account, the new-chat menu) comes from the server. loadAccounts never rejects and falls back to
// the last saved list or a built-in one, so the app starts either way.
applyStoredTheme();   // before anything renders: the page paints in the chosen theme, not dark first
// Byx Desktop's shell hands over the engine's address and launch secret before this runs (lib/transport.js); a Server's page has none and keeps its own origin.
// A malformed hand-off stops here with a sentence, instead of a console that cannot reach its engine.
try { configure(readDesktopConfig(window)); }
catch (e) { const app = document.getElementById("app"); if (app) app.textContent = String((e && e.message) || e); throw e; }
if (transportMode() === "desktop") linksOutside(document, window);      // links to other sites open in the system browser, never in the app's window
// Byx Desktop's window has no OS frame: the console draws the title bar (drag, and the three window buttons).
if (hasShell()) { document.body.classList.add("has-tb"); document.body.prepend(createTitleBar().el); }
// Byx Desktop: no WebView right-click menu outside text boxes and the terminal, no browser keys (print, reload, back, devtools in a release build; lib/desktopGuard.js)
if (hasShell()) installDesktopGuard(window, { devtools: /** @type {any} */ (window).__BYX_DEVTOOLS__ === true });
// Byx Desktop: a focused box's caret stops blinking after a few idle seconds, so an idle window stops repainting (B14, lib/caretIdle.js)
if (transportMode() === "desktop") caretIdle(document, window);
loadAccounts().catch(() => {}).then(() => start(document.getElementById("app")));
