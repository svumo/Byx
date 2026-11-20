import "./tokens.css";
import "./components.css";
import "./app.css";
import "./screens.css";
import "./tasks.css";
import "./quick.css";
import "./workflows.css";
import "./security.css";
import "./memory.css";
import "./web.css";
import { start } from "./app.js";
import { applyStoredTheme } from "./lib/theme.js";
import { loadAccounts } from "./lib/accounts.js";

// The account table (colours, the default account, the new-chat menu) comes from the server. loadAccounts never rejects and falls back to
// the last saved list or a built-in one, so the app starts either way.
applyStoredTheme();   // before anything renders: the page paints in the chosen theme, not dark first
loadAccounts().catch(() => {}).then(() => start(document.getElementById("app")));
