// The @ mention menu: finding the "@word" at the caret, building the lists from real data, filtering and ranking. Pure and
// DOM-free (unit-tested in node). Sources, all real: /api/projects (Projects), /api/v2/skills (Skills),
// /api/servers (SSH hosts), the Claude terminals (Agents), /api/v2/prompts (Prompts); Workflows only from a private engine and only when
// lib/features.js featureOn("workflows") says so (spec 4: public Byx shows no trace of them).
import { buildAgents, STATUS_LABEL } from "./fleet.js";
import { featureOn } from "./features.js";
import { TYPE_LABEL } from "./ticks.js";
import { projectOf } from "./group.js";
import { serverState } from "./servers.js";

export const KINDS = [["all", "All"], ["project", "Projects"], ["skill", "Skills"], ["server", "SSH hosts"], ["agent", "Agents"], ["prompt", "Prompts"]];
export const GROUP_TITLE = { project: "Projects", skill: "Skills", workflow: TYPE_LABEL.workflow, server: "SSH hosts", agent: "Agents", prompt: "Prompts" };
/** The groups of the @ menu in order (spec 6.3: Projects, Skills, Workflows (gated), Machines, Agents; then today's saved Prompts). gate: a lib/features.js ctx. */
export const mentionGroups = (gate) => Object.keys(GROUP_TITLE).filter((k) => k !== "workflow" || featureOn("workflows", gate));
export const EMPTY_TEXT = { project: "No projects found", skill: "No skills found", server: "No SSH hosts in ~/.ssh/config", agent: "No agents running", prompt: "No saved prompts yet. Add one in Library > Prompts" };

/** The "@query" the caret is in: the @ must start the text or follow whitespace, and the query stays on one line. -> { start, query } | null */
export function mentionAt(text, caret) {
  const before = String(text || "").slice(0, caret == null ? String(text || "").length : caret), at = before.lastIndexOf("@");
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1]))) return null;
  const query = before.slice(at + 1);
  return /[\r\n]/.test(query) || query.length > 40 ? null : { start: at, query };
}

/** Text after replacing the "@query" with "@name " -> { text, caret }. */
export function insertMention(text, start, caret, name) {
  const ins = "@" + name + " ";
  return { text: text.slice(0, start) + ins + text.slice(caret), caret: start + ins.length };
}

/** Text after replacing the "@query" with a saved prompt's text (no "@", no extra space) -> { text, caret }. */
export function insertPrompt(text, start, caret, body) {
  return { text: text.slice(0, start) + body + text.slice(caret), caret: start + body.length };
}

const statusTone = { running: "run", needs: "needs", idle: "idle", failed: "failed", stopped: "idle" };

/**
 * Every mentionable thing as { kind, id, name, detail, note, tone, dot }. tone colours the note (online/running green, needs amber,
 * failed red, else grey); dot is the small coloured dot (entity colours: projects teal, skills pink).
 */
export function buildMentionItems({ projects = [], skills = [], servers = [], terminals = [], v2terms = [], prompts = [], workflows = [] } = {}) {
  const items = [];
  for (const w of workflows || []) {
    if (!w || !(w.name || w.id)) continue;
    const n = Array.isArray(w.steps) ? w.steps.length : Number(w.steps) || 0;
    items.push({ kind: "workflow", id: String(w.id || w.name), name: String(w.name || w.id), detail: n ? n + " step" + (n === 1 ? "" : "s") : String(w.description || ""), note: "", tone: "", dot: "var(--tx2)" });
  }
  for (const p of prompts) {
    const first = String(p.body || "").split(/\r?\n/).find((l) => l.trim()) || "";
    items.push({ kind: "prompt", id: p.id, name: p.title, detail: first.trim().slice(0, 120), body: p.body, note: "", tone: "", dot: "var(--tx2)" });
  }
  for (const p of projects) {
    items.push({ kind: "project", id: p.name, name: p.name, detail: p.path || "", note: "", tone: "", dot: "var(--proj)" });
  }
  for (const s of skills) {
    const proj = (s.sources || []).filter((x) => x && x.kind === "project").map((x) => x.root);
    items.push({ kind: "skill", id: s.id, name: s.name || s.id, detail: s.description || "", note: proj.length ? proj[0] + (proj.length > 1 ? " +" + (proj.length - 1) : "") : "", tone: "", dot: "var(--skill)" });
  }
  for (const s of servers) {
    const { ok, tried } = serverState(s);
    items.push({ kind: "server", id: s.alias, name: s.alias, detail: (s.user ? s.user + "@" : "") + (s.host || s.alias), note: ok ? "reachable" : tried ? "not reachable" : "not checked", tone: ok ? "run" : tried ? "failed" : "idle", dot: ok ? "var(--live)" : tried ? "var(--err)" : "var(--rest)" });
  }
  const seen = new Set();
  const agents = buildAgents({ terminals });
  for (const t of v2terms) if (t && t.id && !agents.some((a) => a.id === t.id)) agents.push({ id: t.id, title: t.title || t.name || "Claude terminal", cwd: t.cwd || "", pid: null, account: t.account || "", status: ({ running: "running", needs_you: "needs", failed: "failed", stopped: "stopped" })[t.status] || "idle" });
  for (const a of agents) {
    if (seen.has(a.key || a.id)) continue; seen.add(a.key || a.id);
    if (a.status === "stopped") continue;                                   // stopped agents cannot be asked anything
    const p = projectOf(a.cwd, projects), bits = [a.pid ? "PID " + a.pid : "", p ? p.name : "", a.account].filter(Boolean);
    items.push({ kind: "agent", id: a.id, name: a.title, detail: bits.join(" · "), note: (STATUS_LABEL[a.status] || a.status).toLowerCase(), tone: statusTone[a.status] || "idle", dot: a.status === "running" ? "var(--live)" : a.status === "needs" ? "var(--warn)" : a.status === "failed" ? "var(--err)" : "var(--rest)", running: a.status === "running" });
  }
  return items;
}

const rank = (it, q) => {
  const n = it.name.toLowerCase();
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  if (n.split(/[\s\-_/.,]+/).some((w) => w.startsWith(q))) return 2;
  if (n.includes(q)) return 3;
  if ((it.detail || "").toLowerCase().includes(q)) return 4;
  return -1;
};

/**
 * -> { sections: [{ kind, title, rows }], rows: flat list in display order, counts: { kind: n } }.
 * "All" shows the best few of each list; one list shows more. A query that ends in a space after a complete name matches nothing,
 * so the menu closes once a mention has been inserted and you carry on typing.
 */
export function filterMentions(items, { kind = "all", query = "", groups = null } = {}) {
  const q = String(query).toLowerCase(), trimmed = q.trim();
  const counts = {}; const done = /\s$/.test(q) && items.some((i) => i.name.toLowerCase() === trimmed);
  const scored = items.map((it) => ({ it, r: trimmed ? rank(it, trimmed) : 0 })).filter((x) => x.r >= 0 && !done);
  for (const x of scored) counts[x.it.kind] = (counts[x.it.kind] || 0) + 1;
  const sections = [];
  const order = groups || Object.keys(GROUP_TITLE).filter((k) => k !== "workflow");      // no groups given: never the gated one
  for (const k of order) {
    if (kind !== "all" && kind !== k) continue;
    const all = scored.filter((x) => x.it.kind === k).sort((a, b) => a.r - b.r).map((x) => x.it), cap = kind === "all" ? 5 : 30, rows = all.slice(0, cap);
    if (rows.length) sections.push({ kind: k, title: GROUP_TITLE[k], rows, more: all.length - rows.length });
  }
  return { sections, rows: sections.flatMap((s) => s.rows), counts };
}

/**
 * Keyboard in the composer's @ and / menus (the caret stays in the text box): the next selected row for a key, or -1 when the menu does not take it.
 * ArrowDown / ArrowUp wrap, PageDown / PageUp jump 5 and stop at the ends. Home and End stay with the text box (they move the caret).
 */
export function menuMove(sel, n, key) {
  if (!n) return -1;
  const s = Math.min(Math.max(0, sel | 0), n - 1);
  if (key === "ArrowDown") return (s + 1) % n;
  if (key === "ArrowUp") return (s + n - 1) % n;
  if (key === "PageDown") return Math.min(n - 1, s + 5);
  if (key === "PageUp") return Math.max(0, s - 5);
  return -1;
}
