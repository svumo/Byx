// The account table as the server sends it (GET /api/v2/accounts: id, kind, color, default; the table itself lives in accounts.js
// at the server root). Loaded once at boot, before the first screen is drawn, so every screen reads the same list.
// If the server cannot be reached the last good copy (localStorage) or a built-in list is used, so the app always starts.

export const FALLBACK_COLOR = "#8a8e9c";

let list = [];

const clean = (rows) => (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r.id === "string" && r.id)
  .map((r) => {
    const kind = r.kind === "glm" || r.kind === "copilot" || r.kind === "api" ? r.kind : "claude";
    const out = { id: r.id, kind, color: typeof r.color === "string" && /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : FALLBACK_COLOR, default: !!r.default };
    if (kind === "api") {      // a provider added in Settings: its name and the model names it offers
      out.label = typeof r.label === "string" && r.label ? r.label.slice(0, 40) : r.id;
      out.models = r.models && typeof r.models === "object" ? { haiku: String(r.models.haiku || ""), sonnet: String(r.models.sonnet || ""), opus: String(r.models.opus || "") } : {};
      out.modelList = (Array.isArray(r.modelList) ? r.modelList : []).filter((m) => typeof m === "string" && m).slice(0, 300);
    }
    return out;
  });

/** Replace the list (tests call this directly; boot calls it with the server's answer). */
export function setAccounts(rows) { list = clean(rows); }

/** [{ id, kind, color, default }] in the server's order. */
export const accountList = () => list;
export const accountIds = () => list.map((a) => a.id);
export const accountColor = (id) => (list.find((a) => a.id === id) || { color: FALLBACK_COLOR }).color;
/** "claude", "glm" or "copilot"; "" for an id that is not in the table. */
export const accountKind = (id) => (list.find((a) => a.id === id) || { kind: "" }).kind;
/** The name to show for an account: a provider added in Settings has a label of its own, every other account is shown by its id. */
export const accountLabel = (id) => (list.find((a) => a.id === id) || {}).label || id;
/** The model names a provider added in Settings offers, its three aliases first (main, best, fast), then whatever its endpoint listed: [[id, id]]. */
export function accountModelList(id) {
  const a = list.find((x) => x.id === id && x.kind === "api"); if (!a) return [];
  const ids = [...new Set([a.models.sonnet, a.models.opus, a.models.haiku, ...a.modelList].filter(Boolean))];
  return ids.map((m) => [m, m]);
}
/** What the model lists are keyed by: the account's kind, and for a provider added in Settings "api:<id>" (each has its own models). */
export const modelKind = (id) => { const k = accountKind(String(id || "")); return k === "api" ? "api:" + id : k === "glm" || k === "copilot" ? k : "claude"; };
export const isKnownAccount = (id) => list.some((a) => a.id === id);
/** The account new chats start on: the one the server marks default, else the first. "" while the list is empty. */
export const defaultAccountId = () => (list.find((a) => a.default) || list[0] || { id: "" }).id;
/** A remembered choice (localStorage) if it is still an account, else the default. */
export const accountOrDefault = (id) => (isKnownAccount(id) ? id : defaultAccountId());

// Last resort when the server cannot be asked and nothing was saved: the same list the server has today (accounts.js at the server
// root is the source of truth; test/accounts.test.js fails if this copy drifts from it).
export const BUILTIN = [
  { id: "spare", kind: "claude", color: "#8b7bff", default: true },
  { id: "work", kind: "claude", color: "#5db8ff", default: false },
  { id: "personal", kind: "claude", color: "#ff8fb1", default: false },
  { id: "glm", kind: "glm", color: "#ff9d5c", default: false },
  { id: "copilot", kind: "copilot", color: "#3fb950", default: false },
];
const STORE_KEY = "pi.v2.accountTable";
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
export async function loadAccounts({ fetchFn = (...a) => fetch(...a), storage, timeoutMs = 3000, retries = 1, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const store = storage === undefined ? defaultStore() : storage;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const rows = await askServer({ fetchFn, timeoutMs });
      setAccounts(rows); if (store) keep(store, rows);
      return { accounts: list, source: "server" };
    } catch { if (attempt < retries) await wait(250); }
  }
  const old = store ? saved(store) : null;
  setAccounts(old || BUILTIN);
  return { accounts: list, source: old ? "saved" : "builtin" };
}
