// The account table as the server sends it (GET /api/v2/accounts: id, kind, label, color, default, and who: the email a login is signed in as when its folder says so, or signedIn: true for a Codex or routed Claude login, which has no email to show; the table itself lives in accounts.js
// at the server root: the Claude config folders from BYX_ACCOUNTS or data/accounts.json, plus "default" for Claude's own default, Copilot CLI, Codex CLI, any further Copilot or Codex logins, and providers added in Settings).
// Loaded once at boot, before the first screen is drawn, so every screen reads the same list.
// If the server cannot be reached the last good copy (localStorage) or a built-in list is used, so the app always starts.

import { relist } from "./modelList.js";
import { request } from "./transport.js";      // the engine's address and auth (lib/transport.js): the page's own origin on a Server, the engine's base URL in Byx Desktop

export const FALLBACK_COLOR = "#8a8e9c";

/** A colour for an id: FNV-1a hash -> hue, fixed saturation and lightness, as #rrggbb. The same function as colorFor() in accounts.js at the server root (a test checks they agree). */
export function colorFor(id) {
  let hsh = 2166136261;
  for (const ch of String(id)) { hsh ^= ch.codePointAt(0); hsh = Math.imul(hsh, 16777619) >>> 0; }
  const hue = hsh % 360, s = 0.62, l = 0.64, a = s * Math.min(l, 1 - l);
  const f = (n) => { const k = (n + hue / 30) % 12, c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); return Math.round(255 * c).toString(16).padStart(2, "0"); };
  return "#" + f(0) + f(8) + f(4);
}

let list = [];

const clean = (rows) => (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r.id === "string" && r.id)
  .map((r) => {
    const kind = r.kind === "copilot" || r.kind === "codex" || r.kind === "api" ? r.kind : "claude";
    const out = { id: r.id, kind, label: typeof r.label === "string" && r.label ? r.label.slice(0, 40) : r.id, color: typeof r.color === "string" && /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : FALLBACK_COLOR, default: !!r.default };
    if (kind !== "api" && typeof r.who === "string" && r.who) out.who = r.who.slice(0, 200);      // the email (or user name) the login is signed in as, to tell two accounts of one tool apart
    if (kind !== "api" && r.signedIn === true) out.signedIn = true;      // a Codex or routed Claude login that is signed in: it has no email to say so
    if (kind === "claude" && r.signedIn === false && !out.who) out.signedIn = false;      // a Claude folder with no login in it: New chat says "Not signed in" (an older Server never sends it)
    if ((kind === "copilot" || kind === "codex") && r.installed === false) out.installed = false;      // its CLI is not on the engine's machine (v2/account-store.js markInstalled): New chat leaves it out
    // a Claude folder whose own settings.json sends Claude Code to another endpoint (accounts.js route: Z.ai's GLM, say): its provider's name and the model names it lists
    if (kind === "claude" && r.route && typeof r.route === "object") out.route = { provider: String(r.route.provider || "Custom endpoint").slice(0, 80), models: (Array.isArray(r.route.models) ? r.route.models : []).filter((m) => typeof m === "string" && m).slice(0, 50) };
    if (kind === "api") {      // a provider added in Settings: the model names it offers
      out.models = r.models && typeof r.models === "object" ? { haiku: String(r.models.haiku || ""), sonnet: String(r.models.sonnet || ""), opus: String(r.models.opus || "") } : {};
      out.modelList = (Array.isArray(r.modelList) ? r.modelList : []).filter((m) => typeof m === "string" && m).slice(0, 300);
    }
    return out;
  });

/** Replace the list (tests call this directly; boot calls it with the server's answer). */
export function setAccounts(rows) { list = clean(rows); }

/** [{ id, kind, label, color, default, who?, signedIn? }] in the server's order. */
/** The email (or user name) an account is signed in as, "" when not known. */
export const accountWho = (id) => (list.find((a) => a.id === id) || {}).who || "";
/** The small text under an account in a menu: who it is signed in as, or that it is not signed in. */
export const accountHint = (a) => (a && a.who) || (a && a.signedIn === false ? "Not signed in" : "");
export const accountList = () => list;
export const accountIds = () => list.map((a) => a.id);
/** The accounts New chat may offer: every one but a Copilot or Codex account whose CLI is not installed on the engine's machine (Settings › Accounts shows those as
 *  "Not installed", with the install command). A chat already running on one keeps its name and colour from accountList(). */
export const startableAccounts = () => list.filter((a) => a.installed !== false);
export const accountColor = (id) => (list.find((a) => a.id === id) || { color: FALLBACK_COLOR }).color;
/** "claude", "copilot", "codex" or "api"; "" for an id that is not in the table. */
export const accountKind = (id) => (list.find((a) => a.id === id) || { kind: "" }).kind;
/** The name to show for an account (its label; the id for an id that is not in the table). */
/** The tool a kind of account runs, for a sentence: "Claude", "Copilot" or "Codex" (a provider added in Settings runs in Claude Code). */
export const toolWord = (kind) => (kind === "copilot" || String(kind).startsWith("copilot") ? "Copilot" : kind === "codex" || String(kind).startsWith("codex") ? "Codex" : "Claude");
export const toolFull = (kind) => ({ Claude: "Claude Code", Copilot: "GitHub Copilot CLI", Codex: "OpenAI Codex CLI" }[toolWord(kind)]);
export const accountLabel = (id) => (list.find((a) => a.id === id) || {}).label || id;
/** The model names a provider added in Settings offers, its three aliases first (main, best, fast), then whatever its endpoint listed: [[id, id]].
 *  A routed Claude folder (route): the model names its settings.json lists (model, modelPicker), in that order. */
export function accountModelList(id) {
  const r = list.find((x) => x.id === id && x.kind === "claude" && x.route); if (r) return r.route.models.map((m) => [m, m]);
  const a = list.find((x) => x.id === id && x.kind === "api"); if (!a) return [];
  const ids = [...new Set([a.models.sonnet, a.models.opus, a.models.haiku, ...a.modelList].filter(Boolean))];
  return ids.map((m) => [m, m]);
}
/** The provider a routed Claude folder is sent to ("Z.ai GLM", "Custom endpoint <host>"), "" for any other account. */
export const accountRoute = (id) => ((list.find((a) => a.id === id) || {}).route || { provider: "" }).provider;
/** What the model lists are keyed by: the account's kind, and for a provider added in Settings "api:<id>" (each has its own models). A routed Claude folder is keyed like
 *  a provider ("api:<id>"): it takes its endpoint's model names (glm-…), not Claude's aliases, and the server checks it the same way (v2/term-ops.js kindOf). */
export const modelKind = (id) => { const k = accountKind(String(id || "")); return k === "api" || (k === "claude" && accountRoute(String(id || ""))) ? "api:" + id : k === "copilot" || k === "codex" ? k : "claude"; };
export const isKnownAccount = (id) => list.some((a) => a.id === id);
/** The account new chats start on: the one the server marks default, else the first. "" while the list is empty. */
export const defaultAccountId = () => (list.find((a) => a.default) || list[0] || { id: "" }).id;
/** A remembered choice (localStorage) if it is still an account New chat can start on, else the default (a remembered Copilot account whose CLI is gone is not). */
export const accountOrDefault = (id) => (startableAccounts().some((a) => a.id === id) ? id : defaultAccountId());

// Last resort when the server cannot be asked and nothing was saved: the same default the server has (accounts.js at the server
// root is the source of truth; test/accounts.test.js fails if this copy drifts from it).
export const BUILTIN = [
  { id: "default", kind: "claude", label: "Claude", color: colorFor("default"), default: true },
];
const STORE_KEY = "byx.v2.accountTable";
const defaultStore = () => { try { return globalThis.localStorage || null; } catch { return null; } };
const saved = (store) => { try { const rows = clean(JSON.parse(store.getItem(STORE_KEY))); return rows.length ? rows : null; } catch { return null; } };
const keep = (store, rows) => { try { store.setItem(STORE_KEY, JSON.stringify(rows)); } catch { /* private window or full: the list still works for this visit */ } };

async function askServer({ fetchFn, timeoutMs }) {
  const r = await fetchFn("/api/v2/accounts", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error("accounts: HTTP " + r.status);
  const j = await r.json();
  const rows = j && j.ok ? clean(j.accounts) : [];
  if (!rows.length) throw new Error("accounts: empty answer");
  return rows;
}

/**
 * Load the account table before the first screen is drawn. Never rejects and never leaves the list empty:
 * the server's answer (3 s limit, one retry), else the last good list saved in localStorage, else the built-in list.
 * Resolves with the list and where it came from: "server", "saved" or "builtin". The options are for tests.
 */
export async function loadAccounts({ fetchFn = (...a) => request(...a), storage, timeoutMs = 3000, retries = 1, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const store = storage === undefined ? defaultStore() : storage;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const rows = await askServer({ fetchFn, timeoutMs });
      setAccounts(rows); relist(); if (store) keep(store, rows);
      return { accounts: list, source: "server" };
    } catch { if (attempt < retries) await wait(250); }
  }
  const old = store ? saved(store) : null;
  setAccounts(old || BUILTIN);
  return { accounts: list, source: old ? "saved" : "builtin" };
}
