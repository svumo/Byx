// The / menu and the / guard of the chat composer (DOM-free, unit-tested in node). The catalogue is lib/slashCatalog.js.
import { ROWS } from "./slashCatalog.js";
import { featureOn } from "./features.js";

/** Claude Code's own /btw: a side question the running chat answers without stopping its turn (owner, 2026-11-29: public, done natively; it is typed into
 * the chat's own terminal like any command). Not in the version-pinned catalogue: it is offered through lib/features.js featureOn("btw"). */
export const BTW_ROW = Object.freeze({ tool: "claude", name: "/btw", aliases: [], args: "<question>", what: "Ask about this chat without interrupting it", kind: "turn", tr: "passArg", note: "Claude answers on the side; the turn carries on.", p: 1, argReq: true, btw: true });
/** Is this message a /btw side question (it goes in at once, even while a turn runs)? */
export const isBtw = (text) => /^\/btw\s+\S/.test(String(text || "").trim());

const TOOL = { cl: "claude", co: "codex", cp: "copilot" };
/** The tool a chat runs, from its account kind: "claude" | "codex" | "copilot" (glm and custom providers run in Claude Code). */
export const toolOfKind = (kind) => { const k = String(kind || ""); return k.startsWith("copilot") ? "copilot" : k.startsWith("codex") ? "codex" : "claude"; };

let byTool = null;
function table() {
  if (byTool) return byTool;
  byTool = { claude: [], codex: [], copilot: [] };
  for (const r of ROWS) {
    const row = { tool: TOOL[r[0]], name: r[1], aliases: r[2] ? r[2].split(" ") : [], args: r[3], what: r[4], kind: r[5], tr: r[6], note: r[7], p: r[8], argReq: !!r[9] };
    if (byTool[row.tool]) byTool[row.tool].push(row);
  }
  return byTool;
}
/** Every catalogue row of a tool (hidden ones too), for lookups. */
export const catalogue = (tool) => table()[tool] || [];

/** The command being typed: the composer starts with "/" and the caret is still in the first word. -> { query } or null. */
export function slashAt(text, caret) {
  const t = String(text || "");
  if (!t.startsWith("/")) return null;
  const end = t.search(/\s/), stop = end < 0 ? t.length : end;
  if (caret == null || caret > stop || caret < 1) return null;
  return { query: t.slice(1, stop) };
}

/** Rows the menu can offer for a tool: the catalogue minus the hidden ones, plus the person's skills (Claude: /name). */
export function slashRows(tool, skills = []) {
  const rows = catalogue(tool).filter((r) => r.tr !== "hide" && !/^Alias of /.test(r.what));      // an alias row is found through its command's aliases
  if (tool === "claude") {
    if (featureOn("btw", null) && !rows.some((r) => r.name === BTW_ROW.name)) rows.push({ ...BTW_ROW });
    const have = new Set(rows.map((r) => r.name));
    for (const s of skills || []) {
      const name = "/" + String((s && (s.name || s.id)) || "").trim();
      if (name.length < 2 || /\s/.test(name) || have.has(name)) continue;
      have.add(name); rows.push({ tool, name, aliases: [], args: "", what: String((s && (s.description || s.desc)) || "Skill").slice(0, 110), kind: "turn", tr: "pass", note: "", p: 2, argReq: false, skill: true });
    }
  }
  return rows;
}

/** Filter and order: name or alias starts with the query, then a word of the name starts with it, then the description contains it; ties by priority, then name. */
export function filterSlash(rows, query) {
  const q = String(query || "").toLowerCase().replace(/^\//, "");
  const score = (r) => {
    const names = [r.name, ...r.aliases].map((n) => n.slice(1).toLowerCase());
    if (!q) return 3;
    if (names.some((n) => n === q)) return 0;
    if (names.some((n) => n.startsWith(q))) return 1;
    if (names.some((n) => n.split(/[-:_]/).some((w) => w.startsWith(q)))) return 2;
    if (r.what.toLowerCase().includes(q)) return 4;
    return -1;
  };
  return rows.map((r) => ({ r, s: score(r) })).filter((x) => x.s >= 0).sort((a, b) => a.s - b.s || a.r.p - b.r.p || a.r.name.localeCompare(b.r.name)).map((x) => x.r);
}

/** The / menu's groups (spec 6.3): the tool's own commands, then the person's skills. rows: filterSlash's answer (its order is kept inside a group). */
export function slashGroups(tool, rows) {
  const label = { claude: "Claude Code", codex: "Codex", copilot: "Copilot CLI" }[tool] || String(tool || "Commands");
  const cmds = (rows || []).filter((r) => !r.skill), skills = (rows || []).filter((r) => r.skill);
  return [cmds.length && { key: "cmd", title: label, rows: cmds }, skills.length && { key: "skill", title: "Your skills", rows: skills }].filter(Boolean);
}

/** The label of a row's badge in the menu. */
export function badgeOf(r) {
  if (r.skill) return { text: "Skill", tone: "skill" };
  if (r.tr === "block") return { text: "Opens in Terminal", tone: "warn" };
  if (r.tr === "passArg") return { text: "Needs an argument", tone: "" };
  if (r.tr === "native") return { text: "Built-in control", tone: "acc" };
  return { text: { instant: "Prints", state: "Changes the session", turn: "Uses a turn", pickerBare: "Prints", exit: "Ends the terminal", other: "" }[r.kind] || "", tone: "" };
}

/**
 * Should this message go into the terminal as it is? A message that does not start with "/" always may. For a known command:
 *  hide -> refused; block -> refused, use the Terminal tab; passArg / a command that opens a menu without arguments -> needs its argument; pictures never ride
 *  with a command (they are written in front of the text, so the command would no longer start the message). An unknown /word (a custom command or skill) goes through.
 * -> { ok: true } | { ok: false, why, terminal?: true }
 */
export function checkSlash(tool, text, { images = 0, files = 0 } = {}) {
  const t = String(text || "").trim();
  const m = /^\/([\w:.\-]+)(?:\s+([\s\S]*))?$/.exec(t);
  if (!m) return { ok: true };
  const name = "/" + m[1], args = (m[2] || "").trim();
  if (images > 0) return { ok: false, why: "A " + name + " command cannot carry pictures. Send the pictures in a message of their own." };
  if (files > 0) return { ok: false, why: "A " + name + " command cannot carry files. Send the files in a message of their own." };
  const r = catalogue(tool).find((x) => x.name === name || x.aliases.includes(name)) || (tool === "claude" && name === BTW_ROW.name ? BTW_ROW : null);
  if (!r) return { ok: true };
  if (r.tr === "hide") return { ok: false, why: name + " is not sent from the chat" + (r.note ? ": " + r.note : ".") };
  if (r.tr === "block") return { ok: false, terminal: true, why: name + " opens a full-screen menu in the terminal. Use it in the Terminal tab." };
  if (!args && (r.tr === "passArg" || r.argReq || r.kind === "pickerBare" || (r.tr === "native" && (r.kind === "picker" || r.kind === "pickerBare"))))
    return { ok: false, terminal: r.kind === "picker" || r.kind === "pickerBare", why: name + " needs " + (r.args ? "an argument: " + name + " " + r.args : "an argument") + (r.tr === "native" && r.note ? ". Or: " + r.note : "") };
  return { ok: true };
}