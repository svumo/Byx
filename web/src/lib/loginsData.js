// Settings > Accounts: the words and the small pure helpers behind the screen (tested in node, test/v2-logins-web.test.js). The server checks everything again (v2/account-store.js).
import { termModel } from "./newChatModels.js";
import { NAME } from "./brand.js";
import { cliOf } from "./firstRun.js";

/** The three tools an account can be a login of, in the order the add form offers them. */
export const TOOLS = [
  { kind: "claude", name: "Claude", full: "Claude Code", install: "Install Claude Code (https://claude.com/claude-code), then restart the server." },
  { kind: "copilot", name: "GitHub Copilot", full: "GitHub Copilot CLI", install: "Install it with: npm i -g @github/copilot, then restart the server." },
  { kind: "codex", name: "OpenAI Codex", full: "OpenAI Codex CLI", install: "Install it with: npm i -g @openai/codex, then restart the server." },
];
export const toolOf = (kind) => TOOLS.find((t) => t.kind === kind) || TOOLS[0];
export const toolName = (kind) => toolOf(kind).name;

/**
 * Settings › Accounts when a tool is not installed on the engine's machine (GET /api/v2/logins tools[kind].found === false; each row's installed says the same).
 * missing: the kinds to show as one "Not installed" row each (the install command, Copy, Check again; never Sign in). rows: the account rows to list, without the
 * built-in Copilot and Codex rows of a tool that is not installed (they are only that tool's own default login, so the Not installed row stands for them). An
 * account the person added for such a tool stays (it can be renamed or removed), with no Sign in until the tool is there.
 */
export function splitAccounts(accounts, tools = {}) {
  const off = (k) => !!(tools && tools[k] && tools[k].found === false);
  const missing = TOOLS.map((t) => t.kind).filter(off);
  const rows = (Array.isArray(accounts) ? accounts : []).filter((a) => !(a && a.source === "builtin" && a.kind !== "claude" && (a.installed === false || off(a.kind))));
  return { rows, missing };
}
/** The install command of a tool on the engine's machine (os: "win" | "unix", from GET /api/v2/logins), the CLIs' own official ones (lib/firstRun.js CLIS). */
export function installCommand(kind, os) {
  const c = cliOf(kind); return c ? c.install[os === "win" ? "win" : "unix"] : "";
}
/** The second line of a tool's Not installed row. */
export const notInstalledText = (kind, os) => toolOf(kind).full + " is not installed on this computer. Install it in " + ((cliOf(kind) || { where: { win: "a terminal", unix: "a terminal" } }).where[os === "win" ? "win" : "unix"]) + ", then press Check again:";

/** Where an account came from, in words. */
export const SOURCE = { builtin: "Built in", env: "Set in BYX_ACCOUNTS", file: "Added here" };

/** The CLI's own sign-in command a sign-in terminal runs (src/terminals/agents/*.ts loginArgs; on a Server Codex and Copilot add their device-code flag). */
export const signInCommand = (kind) => (kind === "codex" ? "codex login" : kind === "copilot" ? "copilot login" : "claude auth login");

/** What to do once the account exists: Sign in opens a terminal that is already running the tool's own sign-in, in this account's folder only. label: the account's name. */
export function signInSteps(kind, label = "this account") {
  const who = String(label || "this account");
  const pick = "sign in with the account you want for " + who + " (not one another profile already uses)";
  if (kind === "copilot") return ["The Terminal tab opens with Copilot's sign-in already running (" + signInCommand(kind) + ").", "Open the GitHub link it shows (or enter the code it gives on github.com) and " + pick + ".", "When it says you are signed in, the terminal ends: pick " + who + " in New chat."];
  if (kind === "codex") return ["The Terminal tab opens with Codex's sign-in already running (" + signInCommand(kind) + ").", "Open the ChatGPT link it shows (or enter the device code it gives) and " + pick + ".", "When it says you are signed in, the terminal ends: pick " + who + " in New chat."];
  return ["The Terminal tab opens with Claude Code's sign-in already running (" + signInCommand(kind) + ").", "Open the link it shows (on this computer it opens by itself), " + pick + ", and paste the code back into the terminal if it asks.", "When it says you are signed in, the terminal ends: pick " + who + " in New chat."];
}

/** The banner over a sign-in terminal while it runs. */
export function signInBanner(label, kind) {
  const who = String(label || "this account");
  return { title: "Sign in as " + who + ": pick the account you want for " + who + ".",
    text: "This terminal runs " + signInCommand(kind) + " in " + who + "'s own folder. If you have more than one " + toolName(kind) + " login, choose the one for " + who + " in the browser, not one another profile already uses. The login itself stays in that folder and never passes through this app." };
}

/** A Claude folder that needs no Claude login: its own settings bring a key, a key helper, Bedrock or Vertex (ownAccess on the row, GET /api/v2/logins). */
export const OWN_ACCESS = "Uses its own key or cloud sign-in";
/** Whether a row is to be shown as not signed in: the folder holds no login and brings no way in of its own. */
export const notSignedIn = (a) => !!a && a.signedIn === false && !a.ownAccess;
/** Which login an account holds, in words (Settings › Accounts rows, the found folders). a: { kind, signedIn, who, org, route, ownAccess }. */
export function identityText(a) {
  if (!a) return "";
  if (a.route) return a.route.keySet ? "API key set in this folder" : "No API key in this folder's settings";      // a routed folder (routeText): a key, never a login, and never the key itself
  if (a.signedIn === false) return a.ownAccess ? OWN_ACCESS : "Not signed in yet";
  if (a.who) return "Signed in as " + a.who + (a.org ? " (" + a.org + ")" : "");
  if (a.signedIn === true) return a.kind === "codex" ? "Signed in (Codex does not say to whom without opening its token file, so it is not shown)" : "Signed in";
  return "";
}
/**
 * A Claude folder whose own settings.json sends Claude Code to another endpoint (route: { provider, host, models, keySet } from GET /api/v2/logins, src/accounts/detect.ts
 * routeOf): { tool, models } for its row, tool the provider's name in place of "Claude Code" ("Z.ai GLM", "Custom endpoint <host>"), models the names its settings list, as one
 * line ("" when none). null for any other account.
 */
export function routeText(a) {
  const r = a && a.route; if (!r) return null;
  const models = (Array.isArray(r.models) ? r.models : []).filter((m) => typeof m === "string" && m);
  return { tool: String(r.provider || "Custom endpoint") + " (through Claude Code)", models: models.length ? "Models: " + models.join(", ") : "" };
}

/** The warning when two profiles hold the very same login (sameAs: [{ id, label }]), else "". A routed folder never is (it holds a key, not a login). */
export function sameAsText(a) {
  if (a && a.route) return "";
  const others = (a && Array.isArray(a.sameAs) ? a.sameAs : []).map((x) => x && (x.label || x.id)).filter(Boolean);
  if (!others.length) return "";
  return "This is the same login as " + others.join(" and ") + (a.who ? " (" + a.who + ")" : "") + ". They share one account and its limits: sign in again and pick a different account for " + (a.label || "this one") + ".";
}

/**
 * The banner over a sign-in terminal once it has ended, from the account's row in GET /api/v2/logins (null while it is being read).
 * { key, kind, title, text, action } like lib/termData.js termBanners (kind "e" error, "need", "i" done, "n" waiting); action "signin" offers Sign in again (only when the
 * folder really holds no login, or the same login as another account), "start" Start chat (a button: the page never starts the CLI by itself), "recheck" Check again.
 * failed: the list could not be read or has no row for the account: not known, so it is checked again, never a reason to sign in again.
 */
export function signInResult(row, label, { failed = false, retrying = false } = {}) {
  const who = String(label || (row && row.label) || "this account");
  if (failed) return retrying ? { key: "signin", kind: "n", title: "Checking which login " + who + " signed in to…", text: "", action: "" }
    : { key: "signin", kind: "n", title: "Could not check which login " + who + " has yet.", text: "Check again, or see Settings › Accounts.", action: "recheck" };
  if (!row) return { key: "signin", kind: "n", title: "Checking which login " + who + " signed in to…", text: "", action: "" };
  const others = (Array.isArray(row.sameAs) ? row.sameAs : []).map((x) => x && (x.label || x.id)).filter(Boolean);
  if (others.length) return { key: "signin", kind: "e", title: "This is the same login as " + others.join(" and ") + ".",
    text: (row.who ? "Both are signed in as " + row.who + ", so they" : "They") + " share one account and its limits. Sign in again and pick a different account for " + who + ".", action: "signin" };
  // no Claude login, and none needed: said as it is, not as a sign-in that failed (Sign in again stays, as a plain button)
  if (row.signedIn === false && row.ownAccess) return { key: "signin", kind: "i", title: who + " uses its own key or cloud sign-in.", text: "It needs no Claude sign-in: pick it in New chat.", action: "signin" };
  if (row.signedIn === false) return { key: "signin", kind: "need", title: who + " is not signed in.", text: "The sign-in ended before it finished. Sign in again to try once more.", action: "signin" };
  // a clean login: the engine turns this chat into a normal chat on the account when the sign-in ends (src/terminals/index.ts convertLogin). One it did not (signed in later, or
  // somewhere else) says so and offers Start chat
  return { ...signInReady(who, row.who), action: "start" };
}

/** The banner over a chat that began as a sign-in and went on as a normal chat once the login was found (info.signedInAt): short, with Hide and a quiet "Wrong account?" link. */
export function signInReady(label, who) {
  const name = String(label || "This account");
  return { key: "ready", kind: "i", title: "You're set up: " + name + " is signed in" + (who ? " as " + who : "") + ".", text: "", action: "hide" };
}
/** The same over a chat that is not running (turned into a chat at engine start, or its start failed): Start chat next to Hide. */
export function signInReadyIdle(label, who) { return { ...signInReady(label, who), action: "start-hide" }; }

// Hide on that banner, per chat, kept in this browser (localStorage) so it stays hidden after a reload. The last 200 chats are remembered.
const READY_KEY = "byx.signin.readyHidden";
const defaultStore = () => { try { return globalThis.localStorage || null; } catch { return null; } };
function hiddenIds(store) { try { const v = JSON.parse((store && store.getItem(READY_KEY)) || "[]"); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } }
export const readyHidden = (id, store = defaultStore()) => hiddenIds(store).includes(String(id));
export function hideReady(id, store = defaultStore()) {
  const ids = hiddenIds(store).filter((x) => x !== String(id)); ids.push(String(id));
  try { if (store) store.setItem(READY_KEY, JSON.stringify(ids.slice(-200))); } catch { /* storage full or off: hidden for this page only */ }
}

// ---- Find Chrome browsers (Settings › Accounts; engine: src/accounts/chrome-browsers.ts). The page shows these lines through byxText (ui/logins.js).
export const CHROME_URL = "/api/v2/logins/chrome-browsers";
export const CHROME_BUTTON = "Find Chrome browsers";
export const CHROME_HINT = "Starts Claude Code for a few seconds in each signed-in account and asks which browsers are connected. No prompt is sent.";
export const CHROME_FAILED = "Could not check for browsers. Try again.";
export const CHROME_CHANGED = "The accounts changed during the check. Try again.";
const CHROME_STATE = {
  none: "No connected browser found. Check that Chrome is open and the Claude extension is signed in to this same account.",
  unreachable: "Claude Code could not reach Chrome. Check that Chrome is open and the Claude extension is signed in to this same account, then try again.",
  auth: "The Claude extension asks for a new sign-in. Open it in Chrome and sign in to this same account, then try again.",
  signed_out: "Not checked: no Claude sign-in found in this account's folder.",
  skipped: "Not checked: this account uses an API key or another service, or its settings could not be read.",
  timeout: "Claude Code did not answer in time. Try again.",
  unsupported: "This Claude Code could not list browsers. Updating it may help.",
  not_installed: "Claude Code was not found on the computer " + NAME + " runs on.",
};
/** Whether the button shows: there is a Claude account and claude is installed. */
export const canFindChrome = (accounts, tools) => (accounts || []).some((a) => a.kind === "claude") && !(tools && tools.claude && tools.claude.found === false);
/** One browser as a line: name, OS, where it is (left out when claude does not say) and since when, in this device's local time. */
export function chromeBrowserText(b) {
  const at = b.connectedAt ? new Date(b.connectedAt) : null;
  const place = b.local === true ? "On the computer " + NAME + " runs on" : b.local === false ? "On another computer" : "";
  return [b.name || "Unnamed browser", b.os, place, at && !Number.isNaN(at.getTime()) ? "Connected since " + at.toLocaleString() : ""].filter(Boolean).join(" · ");
}
/** The lines under an account's row, from its answer ({ state, browsers }); none for an account that was not part of the check. */
export function chromeLines(r) {
  if (!r) return [];
  if (r.state === "ok") return (r.browsers || []).map(chromeBrowserText);
  return [CHROME_STATE[r.state] || CHROME_STATE.unsupported];
}

// ---- Set up Chrome and Open Chrome (Byx Desktop; engine: src/accounts/chrome-profiles.ts, chrome-open.ts). Shown through byxText (ui/logins.js).
export const CHROME_PROFILE_URL = "/api/v2/logins/chrome-profile";
export const CHROME_DESKTOP_ONLY = "Opening a Chrome profile for an account works in " + NAME + " Desktop only.";
const CHROME_RESULT = {
  connected: "Chrome is open and the Claude extension connected.",
  listed: "Chrome was asked to open. This account has a connected browser now.",
  already: "Chrome was asked to open. This account already had a connected browser.",
  not_yet: "Chrome was asked to open. No connection yet: check the Claude extension in that window, or press Open sign-in page.",
  signin: "The Claude extension asks for a new sign-in. Open it in that Chrome profile and sign in.",
  no_extension: "That profile has no Claude extension yet. Press Get the extension.",
  unchecked: "Chrome was asked to open. " + NAME + " could not check the connection for this account.",
  opened: "Chrome was asked to open that page.",
  no_match: "No Chrome profile is set up for this account.",
  profile_gone: "That Chrome profile is gone. Press Change and pick another.",
  shared: "Another account with a different login uses that Chrome profile. Press Change and pick another.",
  unsupported: "Chrome setup is not supported here: it needs the normal Google Chrome with its data folder in the usual place, not Snap, Flatpak, Chromium or WSL.",
  no_chrome: "Google Chrome was not found on this computer.",
  unreadable: "Chrome's list of profiles could not be read.",
  no_app: NAME + " Desktop is still connecting. Try again in a moment.",
  no_answer: NAME + " Desktop did not answer. Try again.",
  stopped: "The check was stopped.",
  changed: "The account or its Chrome profile changed, so Chrome was not opened. Try again.",
  failed: "Chrome could not be opened. Try again.",
};
export const chromeResultText = (code) => CHROME_RESULT[code] || CHROME_RESULT.failed;
/** A call that did not do what was asked: `otherwise` is said when Byx gave no reason of its own that fits. A lost request never shows the browser's own words. */
export function chromeFailText(r, otherwise) {
  if (!r || r.lost) return NAME + " did not answer. Try again.";
  if (r.code === "shared" && r.by) return "That profile is used by " + r.by + ", which holds a different login.";
  return (r.code && r.code !== "failed" && CHROME_RESULT[r.code]) || otherwise;
}
export const CHROME_NOT_SAVED = "The profile could not be saved. Try again.";
export const CHROME_NOT_FORGOTTEN = "The profile could not be removed. Try again.";
/** The profile to preselect: the only one with the account's email, else none. */
export function suggestProfile(profiles, email) {
  const e = String(email || "").trim().toLowerCase();
  const hits = e ? (profiles || []).filter((p) => String(p.email || "").toLowerCase() === e) : [];
  return hits.length === 1 ? hits[0].folder : "";
}
export const chromeProfileText = (p) => [p.name, p.email, p.extension ? "has the Claude extension" : "no Claude extension"].filter(Boolean).join(" · ");
/** What to check when signing in. It asks; it never says the extension is signed out. */
export const chromeSignInText = (a) => "In that Chrome window, sign in to claude.ai and to the Claude extension" + (a.who ? " as " + a.who : " with this account's login") + (a.org ? ", organization " + a.org : "") + ". Use the same account in both.";
/** Whether an account's row gets the Chrome buttons: a Claude account on a Claude login. */
export const takesChrome = (a) => (a.kind === "claude" || !a.kind) && !a.route && !a.ownAccess;

/** The body that adds a folder found on this computer as an account (POST /api/v2/logins). */
export const adoptBody = (f, label) => ({ op: "adopt", kind: f.kind, folder: f.folder, label: String(label || f.label || "").trim() });

/** The folder a new account gets: ~/.claude-<name> (a guess at the server's short name, for the hint only; the server picks the real one). */
export function newFolderHint(kind, label) {
  const s = String(label || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 14) || "name";
  return "~/." + (kind === "codex" || kind === "copilot" ? kind : "claude") + "-" + s;
}

/** "" when the add form can be sent, else a sentence. `rows` are the accounts already listed. */
export function addIssue({ kind, label } = {}, rows = []) {
  if (!TOOLS.some((t) => t.kind === kind)) return "Pick the tool first.";
  const l = String(label || "").replace(/\s+/g, " ").trim();
  if (!l) return "Give the account a name, for example Work.";
  if (l.length > 40) return "Keep the name to 40 characters.";
  if (rows.some((r) => r.kind === kind && String(r.label).toLowerCase() === l.toLowerCase())) return "You already have a " + toolName(kind) + " account called " + l + ". Pick another name so you can tell them apart.";
  return "";
}

/** The body of the add call. The folder is left out unless one was typed (Byx then makes its own). */
export function addBody({ kind, label, dir }) { const b = { op: "add", kind, label: String(label || "").trim() }; if (String(dir || "").trim()) b.dir = String(dir).trim(); return b; }

/** The ws message that opens a sign-in terminal for an account (signIn: the CLI's own sign-in command in that account's folder, not a chat): the home folder, no first message. */
export function signInMessage({ id, kind, label, rid }) {
  return { type: "v2_term_create", signIn: true, account: id, model: termModel(kind, ""), permissionMode: "default", name: ("Sign in: " + String(label || id)).slice(0, 40), project: "~", rid };
}
/** Where that chat opens: its Terminal tab. */
/** "Sign in again" on a chat: an ended sign-in chat runs its sign-in again in the same chat (Resume: src/terminals/index.ts resume), so no second one is made. null: open the
 *  account's sign-in terminal (signInMessage; the engine opens the one that still runs when there is one). */
export const signInAgain = (s) => (s && s.source === "login" && !s.live && s.id ? { type: "v2_term_resume", id: s.id } : null);
/** The id of the account's sign-in chat that is still running, from the chat list (state.v2terms), or "": Sign in again on another chat of the account opens that one. */
export function liveSignIn(terms, account) {
  const t = (Array.isArray(terms) ? terms : []).find((x) => x && x.source === "login" && x.live && (x.account || "") === (account || ""));
  return t && t.id ? String(t.id) : "";
}
/** Whether a chat's banner says which login its account holds (an ended sign-in chat, or a chat that began as a sign-in): it is read again when the accounts change. */
export const followsAccounts = (s) => !!s && ((s.source === "login" && !s.live) || !!s.signedInAt);
/**
 * A reload that waits while something is being typed: ask() runs `run` now, or once `open()` is false again (closed() is called on every redraw). One reload for any number
 * of asks. Settings > Accounts uses it so a change on another page does not rebuild a rename box or the add form under the person's hands.
 */
export function deferWhile(open, run) {
  let waiting = false;
  return {
    ask() { if (open()) { waiting = true; return false; } waiting = false; run(); return true; },
    closed() { if (!waiting || open()) return false; waiting = false; run(); return true; },
    waiting: () => waiting,
  };
}
export const SIGNIN_WAIT_MS = 20000;
/** The one sign-in a page waits for: begin(id) -> its rid; take(rid) -> the account id when it is the answer waited for, else ""; no answer in ms: onTimeout(id), and Sign in can be pressed again. */
export function signInWait({ ms = SIGNIN_WAIT_MS, onTimeout = () => {}, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now } = {}) {
  let cur = null, n = 0;
  const end = () => { if (cur) clearTimer(cur.timer); cur = null; };
  return {
    begin(id) { end(); const rid = "signin-" + (++n) + "-" + now(); cur = { id, rid, timer: setTimer(() => { if (cur && cur.rid === rid) { cur = null; onTimeout(id); } }, ms) }; return rid; },
    take(rid) { if (!cur || cur.rid !== rid) return ""; const id = cur.id; end(); return id; },
    cancel: end, busy: () => !!cur,
  };
}
export const signInHash = (terminalId) => "#/sessions/" + encodeURIComponent(terminalId) + "?tab=term";

/** One line for a just-added account's card: what it starts with. shared: { enabled, linked, problems } from the add answer (v2/index.js); nothing from an older server. */
export function startsWithText(shared) {
  if (!shared) return "";
  if (!shared.enabled) return "This account starts empty: no instructions, skills or MCP servers yet. To give every account the same ones, turn on Share my setup between accounts in Settings, under Shared setup.";
  if (shared.problems && shared.problems.length) return "Shared setup is on, but something could not be linked into this account: " + shared.problems[0] + ".";
  return "Shared setup is on" + (shared.linked ? ": " + shared.linked + (shared.linked === 1 ? " item was" : " items were") + " linked into this account" : ", and nothing needed linking into this account yet") + ". What every account shares is in Settings, under Shared setup.";
}
