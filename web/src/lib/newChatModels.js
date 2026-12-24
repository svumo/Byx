// The new-chat screen's model choices, folder rule, start tracking and the `v2_term_create` message it sends (pure, unit-tested in node).
// A new chat is a Claude Code terminal (a Claude account takes Claude Code's own aliases: sonnet, fable, opus, haiku), a GitHub Copilot CLI terminal, an OpenAI Codex CLI terminal (Auto = the model in its own config),
// or a Claude Code terminal pointed at a provider added in Settings (which takes that provider's own model names, passed to `claude --model` as they are).
// Also what the screen shows under the composer: the Open chats button (openChatsTarget), the pick-up list (pickUpChats, pickUpBeside) and the chip row (contextChips).

import { accountModelList } from "./accounts.js";
import { labelIn, pickFrom } from "./modelList.js";
import { statusOf, sessionTitle, sessionProject, baseName, relTime } from "./group.js";
import { isMulti, chatOf } from "./mux.js";
import { tabsOf } from "./phoneTabs.js";

export const MODELS = {
  claude: [["sonnet", "Sonnet 5.5"], ["fable", "Fable 5.1"], ["opus", "Opus 5.5"], ["haiku", "Haiku"]],
  copilot: [["auto", "Auto"], ["claude-sonnet-5.5", "Claude Sonnet 5.5"], ["claude-opus-5.5", "Claude Opus 5.5"]],
  codex: [["auto", "Auto (your Codex default)"]],
};

/** The model list for an account kind ("copilot", "codex", "api:<id>" for a provider added in Settings, or anything else = Claude). */
export const modelsFor = (kind) => {
  if (typeof kind === "string" && kind.startsWith("api:")) { const l = accountModelList(kind.slice(4)); return l.length ? l : [["default", "Default"]]; }      // a provider added in Settings: its own models
  return kind === "copilot" ? MODELS.copilot : kind === "codex" ? MODELS.codex : MODELS.claude;
};

/** The localStorage key of the saved model choice for an account kind (the key the old new-chat screen used for Claude, so saved choices survive). */
export const modelStorageKey = (kind) => "byx.v2.model." + (kind === "copilot" || kind === "codex" ? kind : typeof kind === "string" && kind.startsWith("api:") ? kind : "byx-claude-code-provider");

// The Claude model names the server accepts (mirrors CLAUDE_MODEL in src/terminals/agents/claude.ts).
const CLAUDE_MODEL = /^(?:(?:sonnet|opus|haiku|fable|opusplan|default)(?:\[1m\])?|claude-[\w.\-]{1,50}(?:\[1m\])?)$/;
/** The model id to start the terminal with: `want` if it is in the list (a provider prefix such as "zai/" is ignored), else the list's first.
 *  Before the account's own list has arrived (fetched: null) a well-formed Claude name is kept for a Claude account: the server checks it. */
export function termModel(kind, want, fetched = null) {
  if (fetched) return pickFrom(fetched, String(want == null ? "" : want));      // the account's own list (lib/modelList.js): a saved id that is gone falls back to the default
  const list = modelsFor(kind), raw = String(want == null ? "" : want);
  if (list.some((m) => m[0] === raw) || (kind === "claude" && CLAUDE_MODEL.test(raw))) return raw;      // an exact match first: some providers' own ids have a slash (vendor/model)
  const id = raw.replace(/^[\w-]+\//, "");
  return list.some((m) => m[0] === id) ? id : list[0][0];
}

/** The label of a model id (the id itself when it is not in the list). */
export const modelLabel = (kind, id, fetched = null) => labelIn(fetched, id) || (modelsFor(kind).find((m) => m[0] === id) || [])[1] || String(id || "");

// ---- the folder. The server (v2/terminal-bridge.js cwdFor) starts a terminal only in the home folder or inside a project it lists.
const slash = (p) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** "" for a folder the server will accept (none chosen = home, "~", or a path inside one of `projects` [{ path }]); else a sentence saying what is wrong. */
export function folderIssue(project, projects) {
  const p = String(project || "").trim();
  if (!p || p === "~") return "";
  if (p.startsWith("~")) return "\"" + p + "\" is not a folder this server can start a terminal in. Pick a project, or the default folder.";
  const want = slash(p);
  if ((projects || []).some((x) => x && x.path && (want === slash(x.path) || want.startsWith(slash(x.path) + "/")))) return "";
  return "\"" + p + "\" is not one of this server's projects, so a terminal cannot start there. Pick a project, or the default folder.";
}

// ---- one start at a time. The screen sends one v2_term_create with a request id of its own, and only the answer carrying that id may open a chat.
/**
 * begin() -> { rid, entry } for a new start, or { busy: true } while one is still waiting (past `timeoutMs` it counts as lost).
 * claim(m) -> the entry when `m` is the v2_term_created answer to the pending start (and ends it), else null.
 * failure(m) -> the entry when `m` is a v2_term_error that ends the pending start (ours by rid, or one that names no request), else null.
 * expire() -> the entry when the pending start has waited too long, else null. abort() -> the entry (socket lost) or null.
 */
export function createStartTracker({ now = Date.now, timeoutMs = 20000 } = {}) {
  let cur = null, seq = 0;
  const take = () => { const e = cur; cur = null; return e; };
  return {
    begin(extra = {}) {
      if (cur && now() - cur.at < timeoutMs) return { busy: true };
      cur = { ...extra, rid: "nc" + (++seq) + "-" + now().toString(36), at: now() };
      return { rid: cur.rid, entry: cur };
    },
    pending: () => cur,
    claim(m) { return cur && m && m.type === "v2_term_created" && m.rid === cur.rid ? take() : null; },
    failure(m) {
      if (!cur || !m || m.type !== "v2_term_error") return null;
      if (m.rid !== undefined) return m.rid === cur.rid ? take() : null;
      return !m.op || m.op === "create" ? take() : null;
    },
    expire() { return cur && now() - cur.at >= timeoutMs ? take() : null; },
    abort: take,
  };
}

/**
 * The ws message that starts a new chat.
 *   text, images, files: the first message (files: the ids of New chat's uploads, lib/fileAttach.js)
 *   project: the chosen folder path, "" for the default (home) folder; anything starting with "~" other than "~" itself is refused
 *   plan: "Plan first" (the terminal starts in plan mode)
 *   permission: the permission mode to start in when not planning ("default" when not given; the split view's quick start form picks it)
 *   rid: the request id the answer will carry
 */
export function newChatMessage({ text = "", images = [], files = [], name = "", account, kind, project = "", model, plan = false, permission = "", rid, list = null } = {}) {
  if (String(project).startsWith("~") && project !== "~") throw new Error("a folder starting with ~ cannot be sent");
  // A new chat asks before it edits or runs anything ("default"; the mode chip in the chat can change it). Plan first starts in plan mode.
  const msg = { type: "v2_term_create", account, model: termModel(kind, model, list), permissionMode: plan ? "plan" : permission || "default", name: String(name || "New chat").slice(0, 40) };
  if (rid !== undefined) msg.rid = rid;
  if (project && project !== "~") msg.cwd = project; else msg.project = "~";     // no folder chosen = the home folder
  if (text) msg.text = text;
  if (images && images.length) msg.images = images;
  if (files && files.length) msg.files = files;
  return msg;
}

// ---- what the New chat screen shows around the composer (spec 6.2)

/** "Pick up where you left off": at most this many chats (build choice: 5). */
export const PICKUP_MAX = 5;
const PICKUP = { needs: [0, "need", "Needs you"], running: [1, "run", "Working"], ready: [2, "info", "Ready"] };
const lastOf = (s) => (s && (s.lastAt || s.started)) || 0;
/**
 * The chats New chat offers to pick up: only those that are running, need you or are ready (finished while you were away), needs-you first, then
 * working, then ready, each kind newest first; at most `max`. -> [{ id, title, sub, pill, word, status }] (pill: the components.pill state).
 */
export function pickUpChats(sessions, { projects = [], max = PICKUP_MAX, now = Date.now() } = {}) {
  return (sessions || []).filter(Boolean).map((s) => ({ s, st: statusOf(s) })).filter((x) => PICKUP[x.st])
    .sort((a, b) => PICKUP[a.st][0] - PICKUP[b.st][0] || lastOf(b.s) - lastOf(a.s))
    .slice(0, Math.max(0, max))
    .map(({ s, st }) => {
      const p = sessionProject(s, projects), at = lastOf(s);
      return { id: s.id, title: sessionTitle(s), sub: [p ? p.name : baseName(s.cwd) || "Default folder", s.acc || "", at ? relTime(at, now) : ""].filter(Boolean).join(" · "), pill: PICKUP[st][1], word: PICKUP[st][2], status: st };
    });
}

/**
 * The "Open chats" button above the pick-up list: back to the chat tabs that are open. mux: the split view (lib/mux.js, st.mux); last: the last chat shown (app.js keeps it in localStorage); sessions: the chat rows.
 * open: with a split, its tabs (lib/phoneTabs.js tabsOf, the phone reads the same) that are still chats; without one, the last chat if it still exists.
 * id: the focused open chat, else the first open one; with none open, the newest chat that is running or needs you. null when there is nowhere to go.
 * running: the chats running now (all of them). label: "Open chats (3 running)", "Open chats (2 open)" with none running; "Open chat (1 running)" / "Open chat" only
 * when one chat is open (or targeted) and at most one runs.
 * loaded: false while the chat list has not arrived yet (a phone opening the page): the saved tabs and last chat are trusted as they are, so the button shows at once
 * (no running count yet); it is checked against the real list as soon as that arrives.
 * -> null | { id, open: [ids], running, label }
 */
export function openChatsTarget({ mux = null, last = "", sessions = [], loaded = true } = {}) {
  if (!loaded) sessions = [...(mux && isMulti(mux) ? tabsOf(mux, "").map((t) => t.id) : []), ...(last ? [last] : [])].map((id) => ({ id }));
  const rows = (sessions || []).filter((s) => s && s.id), live = new Set(rows.map((s) => s.id));
  const open = mux && isMulti(mux) ? tabsOf(mux, "").map((t) => t.id).filter((id) => live.has(id)) : last && live.has(last) ? [last] : [];
  const focus = mux && mux.focus ? chatOf(mux.focus) : "";
  let id = open.includes(focus) ? focus : open[0] || "";
  if (!id) { const busy = rows.filter((s) => { const st = statusOf(s); return st === "running" || st === "needs"; }).sort((a, b) => lastOf(b) - lastOf(a))[0]; id = busy ? busy.id : ""; }
  if (!id) return null;
  const running = rows.filter((s) => statusOf(s) === "running").length, n = Math.max(open.length, 1);
  const word = n > 1 || running > 1 ? "Open chats" : "Open chat";      // never "Open chat (3 running)"
  return { id, open, running, label: running ? word + " (" + running + " running)" : n > 1 ? word + " (" + n + " open)" : word };
}

/** The pick-up list beside the Open chats button: at most this many rows (build choice: 3). */
export const PICKUP_BESIDE = 3;
/** The pick-up rows with the button showing (target not null): without the chat the button opens and the tabs it brings back (target.open), then at most 3. */
export function pickUpBeside(rows, target) {
  if (!target) return rows || [];
  const skip = new Set([target.id, ...(target.open || [])]);
  return (rows || []).filter((r) => r && !skip.has(r.id)).slice(0, PICKUP_BESIDE);
}

/** The line under the chips while Desktop's first chat still needs its folder picked. */
export const PICK_FIRST = "Pick the folder this chat works in first.";

/**
 * The chip row under the composer, per mode. mode: "desktop" for the desktop app, anything else for a Server's Web console.
 * switching: Server switching is on (Desktop), so the machine chip is a menu. folderNeeded: Desktop's first chat has no folder yet. folder: the folder's name ("" = default).
 * spaces ([{ id, name }]) and space (an id): with at least one Space there is a Space chip after the folder, "Space: <name>" or "Space: none" (an id not in spaces).
 * -> [{ key, label, menu, warn }]: machine, folder, (space), worktree, permissions. Worktree and permissions are shown, not chosen, here (the chat's own mode chip changes them).
 */
export function contextChips({ mode, switching = false, folderNeeded = false, folder = "", spaces = [], space = "" } = {}) {
  const desk = mode === "desktop", sp = (spaces || []).find((x) => x.id === space);
  return [
    { key: "machine", label: desk ? "This computer" : "On the Server", menu: desk && !!switching, warn: false },
    { key: "folder", label: desk && folderNeeded ? "Pick a folder" : "Folder: " + (folder || "Default folder"), menu: true, warn: desk && !!folderNeeded },
    ...(spaces && spaces.length ? [{ key: "space", label: "Space: " + (sp ? sp.name : "none"), menu: true, warn: false }] : []),
    { key: "worktree", label: "Worktree off", menu: false, warn: false },
    { key: "perm", label: "Permissions: Asks first", menu: true, warn: false },
  ];
}
