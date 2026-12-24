// The pure side of the Library's editor (ui/libraryEditor.js): no DOM, tested in node (test/v2-library-editor-web.test.js).
// One file of a store item is edited as plain text. The server (v2/setup-adopt.js) keeps the store, refuses a save against a stale copy (409 with the newer
// hash as "current") and undoes a save from the store's history. Here: what counts as changed, what a stale save leaves the person with, which files a skill
// offers, and when an item opens read only.

const KINDS = { skill: "Skill", instructions: "Instructions", command: "Command", agent: "Agent" };
const WHERE = { plugin: "From plugin", project: "From project" };

/** Text with one kind of line end, as a text box gives it back (it turns CRLF into LF on its own, which must not count as a change). */
export const eol = (t) => String(t == null ? "" : t).replace(/\r\n?/g, "\n");
/** Was the text changed since it was loaded? Line ends alone are no change. */
export const dirty = (loaded, text) => eol(loaded) !== eol(text);

/** What a "byx:lib-edit" event (or a Library row) names, as one shape: { id, kind, name, label, where, source, description, text }, or null when it names nothing the editor knows.
 *  detail: an item id ("skill:release-notes"), or an object with that id and what the caller already knows (where: "plugin" | "project", plugin, project, description, text). */
export function itemOf(detail) {
  const o = typeof detail === "string" ? { id: detail } : detail && typeof detail === "object" ? detail : null;
  const m = o && /^([a-z]+):(.{1,400})$/.exec(String(o.id || ""));
  if (!m || !Object.hasOwn(KINDS, m[1])) return null;
  const kind = m[1], name = m[2], where = Object.hasOwn(WHERE, String(o.where || "")) ? String(o.where) : "store";
  const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
  return { id: kind + ":" + name, kind, name, label: KINDS[kind], title: str(o.title, 200) || str(o.name, 200) || name, where,
    source: where === "plugin" ? str(o.plugin, 120) : where === "project" ? str(o.project, 120) : "", description: str(o.description, 2000), text: str(o.text, 200000) };
}
/** The Library row the store may hold a copy of: a skill is a folder of that name in the store. "" for every other row. */
export const storeRowId = (row) => (row && row.kind === "skill" && typeof row.id === "string" && row.id ? "skill:" + row.id : "");
/** Is the store's copy the text this Library row shows? item: the store's row for storeRowId(row) (GET /api/v2/setup/adopt), or null.
 *  Yes only when the row is an account's skill (not only a project's), the store keeps one copy of it (no second one side by side), and at least as many
 *  accounts link that copy as the row has account folders: an account copy that was never adopted, or a project's own skill of the same name, gets no Edit here
 *  (the setup map's Edit names the exact item). */
export function rowEdits(row, item) {
  if (!storeRowId(row) || !item || typeof item !== "object") return false;
  const users = (Array.isArray(row.sources) ? row.sources : []).filter((s) => s && s.kind === "user").length;
  if (!users || (Array.isArray(item.variants) && item.variants.length)) return false;
  const linked = new Set((Array.isArray(item.using) ? item.using : []).filter((u) => u && u.variant === item.name && typeof u.account === "string").map((u) => u.account));
  return linked.size >= users;
}
/** Where the file sits in the store, for the head of the sheet (shown in mono; never a full path). */
export function storePath(item, file) {
  if (!item) return "";
  if (item.kind === "skill") return "skills/" + item.name + "/" + (file || "SKILL.md");
  if (item.kind === "instructions") return item.name + ".md";
  return (item.kind === "command" ? "commands/" : "agents/") + item.name;
}

const size = (n) => (n < 1024 ? n + " B" : n < 10240 ? (n / 1024).toFixed(1) + " KB" : Math.round(n / 1024) + " KB");
/** The files of an item the file picker offers: text files only, SKILL.md first, then by name; the open file is always among them.
 *  -> { options: [{ value, label, hint }], other } (other: how many files are not text and are left out). A picker is worth showing from two options. */
export function fileOptions(files, current = "") {
  const list = Array.isArray(files) ? files.filter((f) => f && typeof f.file === "string" && f.file) : [];
  const text = list.filter((f) => f.text || f.file === current);
  if (current && !text.some((f) => f.file === current)) text.push({ file: current, bytes: 0, text: true });
  const rank = (f) => (f.file === "SKILL.md" ? 0 : 1);
  text.sort((a, b) => rank(a) - rank(b) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  return { options: text.map((f) => ({ value: f.file, label: f.file, hint: f.bytes ? size(f.bytes) : "" })), other: list.length - list.filter((f) => f.text || f.file === current).length };
}

/** May this be edited? item: itemOf(); res: the answer of GET /api/v2/setup/item (null: none came).
 *  -> { ok, tag, why }: tag is the head's extra label ("From plugin"), why the one sentence shown instead of Save. */
export function canEdit(item, res) {
  if (!item) return { ok: false, tag: "", why: "There is nothing here to edit." };
  if (item.where !== "store") return { ok: false, tag: WHERE[item.where], why: item.where === "plugin" ? "This comes with a plugin, so it is read only here. Updating the plugin changes it." : "This lives in a project's own folder, so it is read only here. Edit it in the project." };
  if (!res) return { ok: false, tag: "", why: "Could not reach the server." };
  if (res.device && res.access === "read") return { ok: false, tag: "Read only", why: "This device is Read only, so the text is not shown." };
  if (!res.ok) return { ok: false, tag: "", why: failText(res) };
  if (res.editable === false) return { ok: false, tag: "Read only", why: res.hash ? "This file is not text, or is over 200 KB, so it cannot be edited here." : "This file is too large to open here." };
  return { ok: true, tag: "", why: "" };
}

/** The editor's state after a file was read: text and base are what the store has. */
export const loadedState = (res) => ({ text: String((res && res.text) || ""), loaded: String((res && res.text) || ""), base: String((res && res.hash) || ""), stale: null, overwrite: false });
/** A save was refused as stale: the text stays, and the banner asks what to do. current: the hash of the newer version. */
export const staleState = (s, current) => ({ ...s, stale: { current: String(current || "") } });
/** The person's choice on the stale banner.
 *  "load": the newer version replaces the text (fresh: { text, hash } as read just now).
 *  "keep": the text stays and takes the newer version's hash as its base, so the next Save is a deliberate overwrite (Save is on even if nothing else is typed). */
export function afterStale(s, choice, fresh = null) {
  if (!s || !s.stale) return s;
  if (choice === "load") return fresh && typeof fresh.text === "string" ? loadedState(fresh) : s;
  if (choice !== "keep") return s;
  const base = String((fresh && fresh.hash) || s.stale.current || "");
  if (!base) return s;      // no newer hash to stand on: the banner stays
  return { ...s, base, loaded: fresh && typeof fresh.text === "string" ? fresh.text : s.loaded, stale: null, overwrite: true };
}
/** Is Save on? Only for an editable file with a change (or a kept text after a stale save), while nothing is being sent and no stale banner waits for an answer. */
export const canSave = (s, { editable = true, busy = false } = {}) => !!s && editable && !busy && !s.stale && (s.overwrite || dirty(s.loaded, s.text));
/** Would closing lose text? */
export const unsaved = (s, { editable = true } = {}) => !!s && editable && (s.overwrite || dirty(s.loaded, s.text));

/** The newest save of this item in the store's history (GET /api/v2/setup/adopt, newest first): what "Undo last save" undoes, or null.
 *  -> { op, what, undoable, why } */
export function lastSave(history, id) {
  const e = (Array.isArray(history) ? history : []).find((x) => x && x.type === "save" && x.status === "done" && Array.isArray(x.items) && x.items.includes(id));
  return e ? { op: String(e.op || ""), what: String(e.what || ""), undoable: !!e.undoable && !!e.op, why: String(e.why || "") } : null;
}

/** One sentence for an answer that is not ok. The server's sentences are fixed ones with a code; its two bare words are spelled out here. */
export function failText(r) {
  if (!r) return "Could not reach the server.";
  const e = String(r.error || "").trim();
  if (r.code === "stale" && !e) return "This changed since you opened it.";
  if (e === "bad text") return "This text cannot be saved: it holds a character a text file cannot.";
  if (e === "bad item" || e === "bad file") return "The store has no such file.";
  if (!e || e === "internal error") return "That did not work. Try again.";
  return /[.!?]$/.test(e) ? e : e + ".";
}
/** What the status line says after a save. */
export const savedText = (r) => (r && r.ok && r.op === "" ? "Nothing changed, so nothing was saved." : "Saved. Chats pick it up at their next start.");
