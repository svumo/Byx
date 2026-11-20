// The new-chat screen's model choices, folder rule, start tracking and the `v2_term_create` message it sends (pure, unit-tested in node).
// A new chat is always a Claude Code terminal. A Claude account takes Claude Code's own aliases (sonnet, fable, opus, haiku);
// the glm account (Claude Code pointed at Z.ai) takes the Z.ai ids, which are passed to `claude --model` as they are.

import { accountModelList } from "./accounts.js";

export const MODELS = {
  claude: [["sonnet", "Sonnet 5.5"], ["fable", "Fable 5.1"], ["opus", "Opus 5.5"], ["haiku", "Haiku"]],
  glm: [["glm-5.3", "GLM 5.3"], ["glm-5.3-flash", "GLM 5.3 Flash"], ["glm-5.3-highspeed", "GLM 5.3 Highspeed"], ["glm-5.2", "GLM 5.2"], ["glm-5.2-highspeed", "GLM 5.2 Highspeed"]],
  copilot: [["auto", "Auto"], ["claude-sonnet-5.5", "Claude Sonnet 5.5"], ["claude-opus-5.5", "Claude Opus 5.5"]],
};

/** The model list for an account kind ("glm", "copilot", "api:<id>" for a provider added in Settings, or anything else = Claude). */
export const modelsFor = (kind) => {
  if (typeof kind === "string" && kind.startsWith("api:")) { const l = accountModelList(kind.slice(4)); return l.length ? l : [["default", "Default"]]; }      // a provider added in Settings: its own models
  return kind === "glm" ? MODELS.glm : kind === "copilot" ? MODELS.copilot : MODELS.claude;
};

/** The localStorage key of the saved model choice for an account kind (the keys the old new-chat screen used, so saved choices survive). */
export const modelStorageKey = (kind) => "pi.v2.model." + (kind === "glm" ? "zai" : kind === "copilot" ? "copilot" : typeof kind === "string" && kind.startsWith("api:") ? kind : "pi-claude-code-provider");

/** The model id to start the terminal with: `want` if it belongs to this kind's list (a provider prefix such as "zai/" is ignored), else the list's first. */
export function termModel(kind, want) {
  const list = modelsFor(kind), raw = String(want == null ? "" : want);
  if (list.some((m) => m[0] === raw)) return raw;                       // an exact match first: some providers' own ids have a slash (vendor/model)
  const id = raw.replace(/^[\w-]+\//, "");
  return list.some((m) => m[0] === id) ? id : list[0][0];
}

/** The label of a model id for a kind (the id itself when it is not in the list). */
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
 * Which account a new chat starts on.
 *   pref:     "auto" (the default) or an account id the person picked
 *   accounts: [{ id, kind }]; usage: usageMap (id -> { pct, pct7d, error, stale, signedOut }); limit: the stop point (the usage guard's, 93)
 * "auto" = the Claude account with the most room (the fuller of its 5h and 7-day windows, lowest wins; accounts without fresh numbers are skipped).
 * A picked account at or over the limit is swapped for the one with the most room, when that one is under it, and `note` says so.
 * A glm (Z.ai) pick is kept as is. -> { account, note }
 */
// A chat can start only a workflow with a manual or inbox trigger (the server refuses the rest), so the chip offers only those:
// a project's scheduled jobs (a weekly check on a cron trigger) stay off it.
export const chatStartable = (w) => !!w && (w.triggers || []).some((t) => t && (t.kind === "manual" || t.kind === "inbox"));

export function chooseAccount({ pref = "auto", accounts = [], usage = {}, limit = 93, fallback = "" } = {}) {
  const worst = (id) => { const u = usage[id]; if (!u || u.error || u.stale || u.signedOut) return null; const v = [u.pct, u.pct7d].filter((x) => typeof x === "number"); return v.length ? Math.max(...v) : null; };
  const claude = accounts.filter((a) => a && a.kind === "claude");
  const best = claude.map((a) => ({ id: a.id, p: worst(a.id) })).filter((x) => x.p !== null).sort((a, b) => a.p - b.p || a.id.localeCompare(b.id))[0] || null;
  const picked = accounts.find((a) => a && a.id === pref);
  if (!picked) return { account: best ? best.id : fallback || (claude[0] && claude[0].id) || "", note: "" };
  if (picked.kind !== "claude") return { account: picked.id, note: "" };
  const p = worst(picked.id);
  if (p !== null && p >= limit && best && best.id !== picked.id && best.p < limit) return { account: best.id, note: picked.id + " is at " + p + "% of its limit, so this chat starts on " + best.id + " (" + best.p + "%)." };
  return { account: picked.id, note: "" };
}

/**
 * The ws message that starts a new chat.
 *   text, images: the first message (left out for a workflow chat, whose text goes to the workflow engine instead)
 *   project: the chosen folder path, "" for the default (home) folder; anything starting with "~" other than "~" itself is refused
 *   plan: "Plan first" (the terminal starts in plan mode); a workflow chat never starts in plan mode
 *   rid: the request id the answer will carry
 */
export function newChatMessage({ text = "", images = [], name = "", account, kind, project = "", model, plan = false, workflow = false, rid } = {}) {
  if (String(project).startsWith("~") && project !== "~") throw new Error("a folder starting with ~ cannot be sent");
  // A new chat runs without permission prompts (bypass; the mode chip in the chat can change it). Plan first is the one exception.
  const msg = { type: "v2_term_create", account, model: termModel(kind, model), permissionMode: plan && !workflow ? "plan" : "bypassPermissions", name: String(name || "New chat").slice(0, 40) };
  if (rid !== undefined) msg.rid = rid;
  if (project && project !== "~") msg.cwd = project; else msg.project = "~";     // no folder chosen = the home folder
  if (!workflow) { if (text) msg.text = text; if (images && images.length) msg.images = images; }
  return msg;
}
