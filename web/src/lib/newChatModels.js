// The new-chat screen's model choices, folder rule, start tracking and the `v2_term_create` message it sends (pure, unit-tested in node).
// A new chat is a Claude Code terminal (a Claude account takes Claude Code's own aliases: sonnet, fable, opus, haiku), a GitHub Copilot CLI terminal, an OpenAI Codex CLI terminal (Auto = the model in its own config),
// or a Claude Code terminal pointed at a provider added in Settings (which takes that provider's own model names, passed to `claude --model` as they are).

import { accountModelList } from "./accounts.js";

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

/** The model id to start the terminal with: `want` if it is in the list (a provider prefix such as "zai/" is ignored), else the list's first. */
export function termModel(kind, want) {
  const list = modelsFor(kind), raw = String(want == null ? "" : want);
  if (list.some((m) => m[0] === raw)) return raw;                       // an exact match first: some providers' own ids have a slash (vendor/model)
  const id = raw.replace(/^[\w-]+\//, "");
  return list.some((m) => m[0] === id) ? id : list[0][0];
}

/** The label of a model id (the id itself when it is not in the list). */
export const modelLabel = (kind, id) => (modelsFor(kind).find((m) => m[0] === id) || [])[1] || String(id || "");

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
 *   text, images: the first message
 *   project: the chosen folder path, "" for the default (home) folder; anything starting with "~" other than "~" itself is refused
 *   plan: "Plan first" (the terminal starts in plan mode)
 *   rid: the request id the answer will carry
 */
export function newChatMessage({ text = "", images = [], name = "", account, kind, project = "", model, plan = false, rid } = {}) {
  if (String(project).startsWith("~") && project !== "~") throw new Error("a folder starting with ~ cannot be sent");
  // A new chat asks before it edits or runs anything ("default"; the mode chip in the chat can change it). Plan first starts in plan mode.
  const msg = { type: "v2_term_create", account, model: termModel(kind, model), permissionMode: plan ? "plan" : "default", name: String(name || "New chat").slice(0, 40) };
  if (rid !== undefined) msg.rid = rid;
  if (project && project !== "~") msg.cwd = project; else msg.project = "~";     // no folder chosen = the home folder
  if (text) msg.text = text;
  if (images && images.length) msg.images = images;
  return msg;
}
