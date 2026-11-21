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
