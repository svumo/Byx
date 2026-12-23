// Settings > Accounts > "Share my setup between accounts": the words and small helpers. Server side: v2/shared-setup.js.
export const ITEMS = [
  { key: "instructions", label: "Instructions", hint: "One set of standing instructions: CLAUDE.md for Claude, AGENTS.md for Codex, copilot-instructions.md for Copilot." },
  { key: "skills", label: "Skills", hint: "The same skills folder in every account." },
  { key: "commands", label: "Commands", hint: "Slash commands (Claude Code only)." },
  { key: "agents", label: "Agents", hint: "Sub-agents (Claude Code only)." },
  { key: "mcp", label: "MCP servers", hint: "Passed to each chat when it starts. Nothing is written into a tool's own folder." },
  { key: "memory", label: "Project memory", hint: "What Claude has learned about each project, the same on every Claude account. Kept in your memory store." },
];

const WORDS = {
  shared: ["Shared", "ok"],
  missing: ["Not linked yet", "idle"],
  own: ["Has its own, kept", "idle"],
  "linked-other": ["Your own link, kept", "idle"],
  broken: ["A broken link of yours, kept", "idle"],
  "no-source": ["Nothing to share yet", "idle"],
};
/** [text, tone] for one item of one account. */
export const stateWord = (s) => WORDS[s] || [String(s || ""), "idle"];

/** The line under the tickbox: what is on, in a sentence. */
export function summaryLine(v) {
  if (!v || !v.enabled) return "Off. Each account keeps only what is in its own folder.";
  const rows = (v.accounts || []).flatMap((a) => a.rows || []);
  const shared = rows.filter((r) => r.state === "shared").length, kept = rows.filter((r) => ["own", "linked-other", "broken"].includes(r.state)).length, todo = rows.filter((r) => r.state === "missing").length;
  const parts = [shared + " linked"]; if (kept) parts.push(kept + " kept as they were"); if (todo) parts.push(todo + " could not be linked");
  return "On. " + parts.join(", ") + ".";
}

/** What the server did on a change, as one sentence. */
export function resultLine(r) {
  if (!r) return "";
  const bits = [];
  if (r.linked) bits.push("Linked " + r.linked + (r.linked === 1 ? " item" : " items"));
  if (r.removed) bits.push("Removed " + r.removed + (r.removed === 1 ? " link" : " links") + " (your files were left alone)");
  if (r.kept) bits.push(r.kept + " already there, left as they were");
  if (r.problems && r.problems.length) bits.push(r.problems.length + " could not be linked: " + r.problems[0].error);
  return bits.length ? bits.join(". ") + "." : "Nothing to change.";
}

/** One MCP server's line: which tools get it, and why one does not. */
export function mcpTools(s) {
  const t = []; if (s.claude) t.push("Claude"); if (s.copilot) t.push("Copilot"); if (s.codex) t.push("Codex");
  return t.length ? t.join(", ") : "none";
}
/** Accounts that have their own instruction file and so can seed the shared one. */
export const importable = (v) => (v && v.enabled && !v.sources.instructions ? (v.accounts || []).filter((a) => a.rows.some((r) => r.item === "instructions" && r.state === "own")) : []);
export const itemName = (k) => (ITEMS.find((i) => i.key === k) || { label: k }).label;

// ---- Project memory (Claude accounts): one line per account, in counts. m: { store, shared, own, files, other, missing } from the server.
const projects = (n) => n + (n === 1 ? " project" : " projects");
/** The lines for one account: [[text, tone], ...]. */
export function memoryWords(m) {
  if (!m) return [];
  if (!m.store) return [["No memory store yet. Create it on the Memory page.", "idle"]];
  const out = [];
  if (m.shared) out.push(["Shared (" + projects(m.shared) + ")", "ok"]);
  if (m.own) out.push([m.own === 1 ? "1 project has its own notes, kept" : m.own + " projects have their own notes, kept", "idle"]);
  if (m.files) out.push([m.files === 1 ? "1 project has other files, kept" : m.files + " projects have other files, kept", "idle"]);      // a memory folder with no notes in it, only something else: nothing to merge
  if (m.other) out.push([projects(m.other) + " with your own link, kept", "idle"]);
  if (m.missing) out.push([projects(m.missing) + " not linked yet", "idle"]);
  return out.length ? out : [["Linked when a chat starts in a project", "idle"]];
}
/** "Merge into shared" is offered for an account that has notes of its own. */
export const mergeable = (m) => !!(m && m.store && m.own > 0);
/** What a merge did, as one line. */
export function mergeLine(r) {
  const n = (r && r.merged) || 0, both = (r && r.both) || 0;
  let t = "Merged " + n + (n === 1 ? " note." : " notes.");
  if (both) t += " " + both + " kept under both names.";
  if (r && r.problems && r.problems.length) t += " " + r.problems.length + " could not be merged: " + r.problems[0].error + ".";
  return t;
}
/** What switching Project memory off did. A link Byx made and could not remove is said, with why. */
export const memoryOffLine = (r) => {
  const n = (r && r.memoryRemoved) || 0, bad = ((r && r.problems) || []).filter((p) => p.item === "memory");
  return "Removed " + n + (n === 1 ? " link" : " links") + ". The notes stay in your memory store." + (bad.length ? " " + bad.length + " could not be removed: " + bad[0].error + "." : "");
};
