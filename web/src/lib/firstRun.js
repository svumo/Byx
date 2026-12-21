// Byx Desktop's first run (spec 9), the words and the small pure helpers behind it (tested in node, test/v2-first-run-web.test.js). Desktop only: a Server's console never shows any
// of it (firstRunOn), and its engine has no /api/v2/clis. The engine only looks for the CLIs (src/desktop/clis.ts); nothing here installs one or touches a login.
//   firstRunOn(mode)                       true only for Byx Desktop's bundled console (transport.js transportMode() === "desktop")
//   CLIS / cliCards(answer, os)            the three CLI cards: found with its version, or not found with the official install command and link, in the order the engine sent
//   folderNeeded(mode, store)              the first chat on Desktop needs a folder picked on purpose (no default to home); afterwards the last one used is kept
//                                          (noteFolderPicked; also kept in memory for the page, so a webview with no working localStorage can still start chats)
//   safeExternal(url)                      the https URL a link may open in the system browser, else "" (the shell checks it again, desktop/src-tauri/src/policy.rs external_url)
//   openExternal(url, win)                 hands it to the shell's one command for that (open_external); false when it was not sent
//   linksOutside(doc, win)                 Desktop: a click on a link to another site opens it in the system browser (https only) instead of in the app's window, which may not leave
//                                          the bundled console (the shell's navigation lock refuses it and every new window anyway)
//   setupDone({ cards, accounts, sessions }) set up: a CLI is found and signed in (cliLine state "ready") and a chat exists. New chat then shows one line, not the list
//   cliSummary(cards, accounts)            that line's words: "Claude Code ready, 2 need sign-in", "Claude Code and Codex ready", "1 not installed"
//   rememberSetup(line, store) / setupLine(store)  the last set-up line, kept per browser, so a reload shows it at once instead of "Looking for…" while the engine and
//                                          the chat list answer ("" forgets it: no CLI was ready)

import { ago } from "./group.js";

/** The three CLIs, in the order the engine lists them. Install commands and links are the CLIs' own official ones. */
export const CLIS = [
  { kind: "claude", name: "Claude Code", bin: "claude", link: "https://claude.com/claude-code",
    install: { win: "irm https://claude.ai/install.ps1 | iex", unix: "curl -fsSL https://claude.ai/install.sh | bash" }, where: { win: "PowerShell", unix: "a terminal" } },
  { kind: "codex", name: "OpenAI Codex CLI", bin: "codex", link: "https://github.com/openai/codex",
    install: { win: "npm install -g @openai/codex", unix: "npm install -g @openai/codex" }, where: { win: "a terminal (needs Node.js)", unix: "a terminal (needs Node.js)" } },
  { kind: "copilot", name: "GitHub Copilot CLI", bin: "copilot", link: "https://github.com/github/copilot-cli",
    install: { win: "npm install -g @github/copilot", unix: "npm install -g @github/copilot" }, where: { win: "a terminal (needs Node.js)", unix: "a terminal (needs Node.js)" } },
];
export const cliOf = (kind) => CLIS.find((c) => c.kind === kind) || null;

export const firstRunOn = (mode) => mode === "desktop";

/** "win" or "unix", from the browser's own idea of the platform. */
export function osOf(nav = globalThis.navigator) {
  const p = String((nav && ((nav.userAgentData && nav.userAgentData.platform) || nav.platform || nav.userAgent)) || "");
  return /win/i.test(p) ? "win" : "unix";
}

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}(-[0-9A-Za-z]{1,20}(\.[0-9A-Za-z]{1,20}){0,3})?$/;      // what src/desktop/clis.ts parseVersion gives
/**
 * The cards for an /api/v2/clis answer ({ ok, clis: [{ kind, found, version }] }): one per known CLI the answer names, unknown kinds and bad rows dropped.
 * Each: { kind, name, bin, found, version, line, command, where, link }. A missing answer gives no cards.
 */
export function cliCards(answer, os = "win") {
  const rows = answer && answer.ok && Array.isArray(answer.clis) ? answer.clis : [];
  const out = [], seen = new Set();
  for (const r of rows) {
    const c = r && cliOf(r.kind); if (!c || seen.has(c.kind)) continue; seen.add(c.kind);
    const found = r.found === true, version = found && typeof r.version === "string" && VERSION.test(r.version) ? r.version : "";
    out.push({ kind: c.kind, name: c.name, bin: c.bin, found, version, link: c.link,
      line: found ? (version ? "Found, version " + version : "Found (version not known)") : "Not found on this computer",
      command: found ? "" : c.install[os === "win" ? "win" : "unix"], where: found ? "" : c.where[os === "win" ? "win" : "unix"] });
  }
  return out;
}
export const anyFound = (cards) => cards.some((c) => c.found);

const PICKED = "byx.v2.folderPicked";
// The pick, for this page's life, too: with no localStorage (missing, or it throws) the stored flag can never be read back, and without this no chat could
// ever be started on Desktop. A pick then lasts until the window reloads.
let pickedHere = false;
/** True while Desktop's first chat still needs a folder picked on purpose. A Server keeps its default folder as before. */
export function folderNeeded(mode, store) {
  if (!firstRunOn(mode) || pickedHere) return false;
  try { return !store || store.getItem(PICKED) !== "1"; } catch { return true; }
}
export function noteFolderPicked(store) { pickedHere = true; try { if (store) store.setItem(PICKED, "1"); } catch { /* no storage: kept for this page only */ } }
/** Tests only: forget the in-memory pick. */
export function forgetFolderPickedHere() { pickedHere = false; }

/** The URL a link may open outside the app: https only, a real host name (no IP address, no localhost, no user:password), at most 2048 characters. Else "". */
export function safeExternal(url) {
  const s = String(url == null ? "" : url);
  if (!s || s.length > 2048 || /[\s\x00-\x1f\x7f]/.test(s)) return "";
  let u; try { u = new URL(s); } catch { return ""; }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || u.username || u.password || !host || !host.includes(".")) return "";
  if (host === "localhost" || host.endsWith(".localhost") || /^[\d.]+$/.test(host) || host.startsWith("[")) return "";
  return u.href;
}

/** Desktop: clicks (and middle clicks) on a link off the app's own origin never navigate the window; an https one goes to openExternal. Any other link (http, mailto)
 *  is not opened: it is copied to the clipboard instead and its tooltip says so. Returns the remover. */
export function linksOutside(doc = globalThis.document, win = globalThis) {
  const on = (e) => {
    const a = e.target && typeof e.target.closest === "function" ? e.target.closest("a[href]") : null;
    if (!a || e.defaultPrevented) return;
    let u; try { u = new URL(a.getAttribute("href"), win.location.href); } catch { return; }
    if (u.origin === win.location.origin) return;      // the console's own #/ routes
    e.preventDefault();
    if (openExternal(u.href, win)) return;
    a.title = "Only https links open in your browser. This one was copied: " + u.href.slice(0, 200);
    try { Promise.resolve(win.navigator.clipboard.writeText(u.href)).catch(() => {}); } catch { /* no clipboard: the tooltip still says why */ }
  };
  doc.addEventListener("click", on, true); doc.addEventListener("auxclick", on, true);
  return () => { doc.removeEventListener("click", on, true); doc.removeEventListener("auxclick", on, true); };
}

/** Asks the shell to open url in the system browser. Only on Desktop, only a safeExternal URL; the shell checks it again. */
export function openExternal(url, win = globalThis) {
  const ok = safeExternal(url), ipc = win && win.__TAURI_INTERNALS__;
  if (!ok || !ipc || typeof ipc.invoke !== "function") return false;
  try { Promise.resolve(ipc.invoke("open_external", { url: ok })).catch(() => {}); } catch { return false; }
  return true;
}

/** The full first run (the three CLI cards) shows on Byx Desktop until the first chat exists; afterwards New chat keeps a short "CLIs on this computer" list. */
export const isFirstRun = (mode, sessions) => firstRunOn(mode) && !(sessions || []).some(Boolean);

// A group of project rows (ui/projectRows.js) shows this many; the rest sit behind "Show N more".
export const ROWS_SHOWN = 8;
export const cutRows = (rows, all) => ({ shown: all ? rows : rows.slice(0, ROWS_SHOWN), more: Math.max(0, rows.length - ROWS_SHOWN) });
/** A project row's one small tag: the chats run there and when, else the branch, else the project file; "" for none. */
export function projectTag(p, now = Date.now()) {
  if (!p) return "";
  if (p.chats > 0) return [p.chats + (p.chats === 1 ? " chat" : " chats"), ago(p.lastActive, now)].filter(Boolean).join(" · ");
  return p.branch || p.file || (p.signals || []).find((s) => s !== ".git" && s !== "history") || "";
}

// The projects found on this computer (GET /api/projects/discover), for the first run and Settings › Project folders (ui/discoverList.js).
export const RECENT_MS = 30 * 24 * 3600 * 1000;
/** { git, plain, notAdded }: the candidates of an answer split by kind, and how many folders were not added. */
export function groupCandidates(answer) {
  const rows = answer && answer.ok && Array.isArray(answer.candidates) ? answer.candidates.filter((c) => c && typeof c.path === "string") : [];
  return { git: rows.filter((c) => c.kind === "git"), plain: rows.filter((c) => c.kind === "plain"), notAdded: (answer && answer.ok && Number(answer.notAdded)) || 0 };
}
/** The paths ticked to begin with: worked in within the last 30 days (and a folder already added stays ticked). */
export const defaultTicks = (candidates, now = Date.now()) => new Set((candidates || []).filter((c) => (c.lastActive > 0 && now - c.lastActive <= RECENT_MS) || (c.listed && !c.auto)).map((c) => c.path));
export const addLabel = (n) => "Add " + n + (n === 1 ? " project" : " projects");
/** The add-many request. On the first run an unticked repo that would list itself is hidden; later, ticking only adds. */
export function addBody(candidates, ticks, first) {
  return { op: "add-many", paths: candidates.filter((c) => ticks.has(c.path)).map((c) => c.path), hide: first ? candidates.filter((c) => c.auto && !ticks.has(c.path)).map((c) => c.path) : [] };
}

/**
 * One row of the short list (New chat after the first run): { title, sub, found, state }. accounts: [{ kind, who, signedIn }] (the account table), counted for a found CLI.
 * Found: "claude · 2.4.1 · 3 accounts"; not found: "codex · not found" (the row then offers How to install).
 * state: "missing" (not found), "ready" (an account of its kind says who it is signed in as, or signedIn where there is no email to show (Codex, a routed Claude folder),
 * or for claude there is a provider, kind "api"), else "signin".
 */
export function cliLine(card, accounts = []) {
  if (!card) return null;
  const own = card.found ? (accounts || []).filter((a) => a && (a.kind === card.kind || (card.kind === "claude" && a.kind === "api"))) : [];
  const n = own.length, state = !card.found ? "missing" : own.some((a) => a.kind === "api" || a.who || a.signedIn === true) ? "ready" : "signin";
  const parts = card.found ? [card.bin, card.version || "version not known", n ? n + (n === 1 ? " account" : " accounts") : ""] : [card.bin, "not found"];
  return { title: card.name, sub: parts.filter(Boolean).join(" · "), found: card.found, state };
}

const SETUP_LINE = "byx.v2.setupLine";
const pageStore = () => { try { return globalThis.localStorage || null; } catch { return null; } };
export function rememberSetup(line, store = pageStore()) { try { if (!store) return; if (line) store.setItem(SETUP_LINE, String(line).slice(0, 200)); else store.removeItem(SETUP_LINE); } catch { /* no storage */ } }
export function setupLine(store = pageStore()) { try { return (store && store.getItem(SETUP_LINE)) || ""; } catch { return ""; } }

/** Set up: at least one CLI found and signed in (cliLine "ready") and at least one chat. New chat then swaps the short list for one line (cliSummary). */
export function setupDone({ cards = [], accounts = [], sessions = [] } = {}) {
  if (!(sessions || []).some(Boolean)) return false;
  return (cards || []).some((c) => { const l = cliLine(c, accounts); return !!l && l.state === "ready"; });
}

// The short names the one line uses (the cards keep the full ones)
const SHORT = { claude: "Claude Code", codex: "Codex", copilot: "Copilot" };
const andList = (a) => (a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1]);
/** The one line after setup: the ready CLIs by name, then how many need sign-in and how many are not installed. "" for no cards. */
export function cliSummary(cards = [], accounts = []) {
  const rows = (cards || []).filter(Boolean).map((c) => ({ c, l: cliLine(c, accounts) }));
  const ready = rows.filter((r) => r.l.state === "ready").map((r) => SHORT[r.c.kind] || r.c.name);
  const signin = rows.filter((r) => r.l.state === "signin").length, missing = rows.filter((r) => r.l.state === "missing").length;
  return [ready.length ? andList(ready) + " ready" : "", signin ? signin + (signin === 1 ? " needs" : " need") + " sign-in" : "", missing ? missing + " not installed" : ""].filter(Boolean).join(", ");
}
