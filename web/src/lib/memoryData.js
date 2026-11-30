// Memory screen: the pure helpers (DOM-free, unit-tested in node). The server contract is v2/claude-memory.js.
export const TYPE_LABEL = { user: "About you", feedback: "How to work", project: "Project", reference: "Reference" };
export const typeLabel = (t) => TYPE_LABEL[t] || (t ? String(t).slice(0, 20) : "Note");

/** Hubs split into "Everywhere" (the home folder: applies to sessions started anywhere) and "Projects", newest first, filtered by `q` on title or id. */
export function groupHubs(hubs, q = "") {
  const needle = String(q || "").trim().toLowerCase();
  const list = (hubs || []).filter((h) => !needle || h.title.toLowerCase().includes(needle) || h.id.toLowerCase().includes(needle));
  const everywhere = list.filter((h) => /^Home folder/.test(h.title)), projects = list.filter((h) => !/^Home folder/.test(h.title));
  return [everywhere.length && { key: "everywhere", label: "Everywhere", hubs: everywhere }, projects.length && { key: "projects", label: "Projects", hubs: projects }].filter(Boolean);
}

/** Notes filtered by `q` on name, description or file name; the index (MEMORY.md) always stays on top. */
export function filterNotes(notes, q = "") {
  const needle = String(q || "").trim().toLowerCase();
  return (notes || []).filter((n) => n.index || !needle || (n.name + " " + n.description + " " + n.file).toLowerCase().includes(needle));
}

export const noteCountText = (n) => n + (n === 1 ? " note" : " notes");
export const sizeText = (b) => (b < 1024 ? b + " B" : (b / 1024).toFixed(b < 10240 ? 1 : 0) + " KB");
export const isDirty = (text, original) => String(text) !== String(original);

/** A file name the server accepts (letters, digits, . _ -, ending .md) from a human title: "Usage guard!" -> "usage-guard.md". Empty when nothing usable is left. */
export function slugFile(title) {
  const base = String(title || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  return base ? base + ".md" : "";
}
/** The starting text of a new note: the same front matter Claude writes, so Claude can recall it. */
export function newNoteText({ name, description, type }) {
  const clean = (s) => String(s || "").replace(/[\r\n]+/g, " ").trim();
  return "---\nname: " + clean(name) + "\ndescription: " + clean(description) + "\nmetadata:\n  type: " + (TYPE_LABEL[type] ? type : "reference") + "\n---\n\n";
}

/** What to tell the person when a save or delete is refused (409) or fails. */
export function failText(r) {
  const e = (r && r.error) || "Could not reach the server.";
  if (r && r.current !== undefined) return e + ". Reload the note to see the latest version, then re-apply your edit.";
  return e;
}
/** One line for a history row: "3 h ago by me@example.com: edit hub/file". */
export function historyText(row, ago) { return (ago(row.at) || "now") + (row.who ? " · " + row.who : "") + " · " + String(row.subject || "").replace(/^memory: /, ""); }

// ---- R16 (spec 6.8, concept #memory): the three-column page, History and the save conflict.

/** The home-folder hub applies to sessions started anywhere: the page calls it "All projects" (build choice, the concept's word). */
export const isEverywhere = (hub) => !!hub && /^Home folder/.test(String(hub.title || ""));
export const hubLabel = (hub) => (isEverywhere(hub) ? "All projects" : String((hub && hub.title) || ""));
/** The projects column: projects newest first, then "All projects" last (as the concept draws it). */
export function orderHubs(hubs) {
  const list = (hubs || []).slice();
  const proj = list.filter((x) => !isEverywhere(x)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return [...proj, ...list.filter(isEverywhere)];
}
/** The note's title: its front-matter name, else the file name without .md. */
export const noteTitle = (n) => String((n && (n.name || String(n.file || "").replace(/\.md$/, ""))) || "");

/** Below this width the columns stack (list, then editor); matches memory.css. */
export const STACK_BELOW = 1100;
/** How many columns the page draws at a width: 3 (projects, notes, editor) from 1100 px, else 1. */
export const memColumns = (width) => (Number(width) >= STACK_BELOW ? 3 : 1);

/** "5m ago", or "just now" (relTime gives "now" or "", "5m", "3h", "2d"). */
export const agoText = (ago, at) => { const v = ago(at); return !v || v === "now" ? "just now" : v + " ago"; };
/** The line under the editor: "Saved 2h ago by sam · 2 earlier versions". history: newest first (GET /history). */
export function savedLine(history, ago) {
  const h0 = (history || [])[0];
  if (!h0) return "";
  const n = history.length - 1;
  return "Saved " + agoText(ago, h0.at) + (h0.who ? " by " + h0.who : "") + (n > 0 ? " · " + n + (n === 1 ? " earlier version" : " earlier versions") : "");
}

/** A line diff from `a` (older) to `b` (newer): [{ k: "same" | "del" | "add", t }]. LCS on lines, capped so a huge note cannot stall the page. */
export function lineDiff(a, b, cap = 400) {
  const A = String(a == null ? "" : a).replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").slice(0, cap);
  const B = String(b == null ? "" : b).replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").slice(0, cap);
  const n = A.length, m = B.length, L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ k: "same", t: A[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ k: "del", t: A[i++] });
    else out.push({ k: "add", t: B[j++] });
  }
  while (i < n) out.push({ k: "del", t: A[i++] });
  while (j < m) out.push({ k: "add", t: B[j++] });
  return out;
}
export const diffChanged = (d) => (d || []).some((x) => x.k !== "same");

/** What Save shows when it was refused (409): the note changed (or was deleted) underneath you. latest: the newest history row, when known. */
export function conflictText({ gone, latest } = {}, ago = () => "") {
  if (gone) return { title: "Not saved: this note was deleted since you opened it.", text: "Your text is still here; nothing was overwritten.", again: "Save it again" };
  const by = latest ? (latest.who ? " by " + latest.who : "") : "";
  const when = latest ? " " + agoText(ago, latest.at) : "";
  return { title: "Not saved: this note changed since you opened it.", text: (latest ? "It was saved" + when + by + ". " : "") + "Your text is still here; nothing was overwritten.", again: "Save as a new version" };
}
/** Is this failed save a conflict (the server refused it with { current })? */
export const isConflict = (r) => !!r && r.ok === false && "current" in r;

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A history row's time: "Today 20:12", "Yesterday 09:40", else "26 Nov" (and the year when it is not this year). Local time. */
export function whenText(at, now = Date.now()) {
  if (!at) return "";
  const d = new Date(at), n = new Date(now), p = (x) => String(x).padStart(2, "0");
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(n) - day(d)) / 864e5), hm = p(d.getHours()) + ":" + p(d.getMinutes());
  if (diff === 0) return "Today " + hm;
  if (diff === 1) return "Yesterday " + hm;
  return d.getDate() + " " + MON[d.getMonth()] + (d.getFullYear() !== n.getFullYear() ? " " + d.getFullYear() : "");
}
