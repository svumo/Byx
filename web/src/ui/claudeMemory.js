// Memory: browse and edit the master Claude memory (the notes every Claude session reads), one folder per project.
// Sources: GET /api/v2/claude-memory (hubs), /notes, /note, /history, /search and POST /note { op: save|delete|restore } (v2/claude-memory.js).
// Three levels: projects -> notes in one project -> one note in an editor. Saves are refused when the note changed underneath you (409), never overwritten.
// Everything from the server goes in as text nodes (notes are plain text here; nothing is rendered as markup).
import { menuButton } from "../components.js";
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { getJson, postJson } from "../lib/socket.js";
import { relTime } from "../lib/group.js";
import { typeLabel, groupHubs, filterNotes, noteCountText, sizeText, isDirty, slugFile, newNoteText, failText, historyText, TYPE_LABEL } from "../lib/memoryData.js";

// workflow: an embedded Library view of workflow memory (project and step memory, where each applies, suggested additions), shown under the "Workflow memory" switch.
const KEEP = "pi.v2.memory.mode";
const keep = { get() { try { return localStorage.getItem(KEEP) === "workflow" ? "workflow" : "notes"; } catch { return "notes"; } }, set(v) { try { localStorage.setItem(KEEP, v); } catch { /* ignore */ } } };
export function createClaudeMemory({ workflow = null } = {}) {
  let hubs = null, head = "", available = true, hub = null, notes = null, note = null, q = "", hits = null, err = "", info = "", busy = false, adding = false, newForm = { name: "", description: "", type: "reference" }, hist = null, viewing = null, confirmDel = false, loading = false, warned = false, stale = false;
  const body = h("div", { class: "mm-body" });
  const sub = h("span");
  const refresh = h("button", { class: "iconbtn", type: "button", "aria-label": "Refresh", title: "Refresh", onClick: () => reload() }, icon("refresh", 18));
  let mode = workflow ? keep.get() : "notes", lastSt = null;
  const modeBtn = (id, label) => h("button", { type: "button", "aria-pressed": String(mode === id), onClick: () => setMode(id) }, label);
  const modes = workflow ? h("div", { class: "seg mm-modes", role: "group", "aria-label": "What to show" }, modeBtn("notes", "Notes"), modeBtn("workflow", "Workflow memory")) : null;
  const head$ = h("header", { class: "page-head" },
    menuButton(),
    h("div", { class: "page-title" }, h("b", null, "Memory"), sub), h("span", { class: "grow" }), modes, refresh);
  const pageBody = h("div", { class: "page-body mm-page" }, body);
  const el = h("section", { class: "page memory", "aria-label": "Memory" }, head$, pageBody, ...(workflow ? [workflow.el] : []));
  function setMode(m) {
    mode = m; keep.set(m);
    if (modes) for (const b of modes.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.textContent === (m === "workflow" ? "Workflow memory" : "Notes")));
    pageBody.hidden = m === "workflow"; refresh.hidden = m === "workflow"; if (workflow) workflow.el.hidden = m !== "workflow";
    sub.textContent = m === "workflow" ? "Project and step memory, and which chats use each" : sub.dataset.notes || "The notes Claude remembers";
    if (m === "workflow" && lastSt) workflow.update(lastSt);
  }
  if (workflow) { pageBody.hidden = mode === "workflow"; refresh.hidden = mode === "workflow"; workflow.el.hidden = mode !== "workflow"; }

  const ago = (ms) => relTime(ms);
  const url = (p, params) => "/api/v2/claude-memory" + p + (params ? "?" + new URLSearchParams(params) : "");

  async function loadHubs() {
    if (loading) return; loading = true;
    const r = await getJson(url(""));
    loading = false;
    if (r && r.ok) { hubs = r.hubs; head = r.head || ""; available = r.available; err = ""; } else err = hubs ? "Could not refresh. Showing what was loaded." : "Could not load memory from the server.";
    draw();
  }
  async function openHub(h0) { hub = h0; notes = null; note = null; hist = null; viewing = null; adding = false; err = ""; info = ""; q = ""; hits = null; draw(); await loadNotes(); }
  async function loadNotes() {
    const r = await getJson(url("/notes", { hub: hub.id }));
    if (r && r.ok) { notes = r.notes; err = ""; } else err = "Could not load the notes.";
    draw();
  }
  async function openNote(file, isNew = false, text = "") {
    err = ""; info = ""; hist = null; viewing = null; confirmDel = false;
    if (isNew) { note = { file, text, orig: "", hash: null, isNew: true }; adding = false; draw(); return; }
    const r = await getJson(url("/note", { hub: hub.id, file }));
    if (r && r.ok) note = { file, text: r.text, orig: r.text, hash: r.hash, isNew: false, updatedAt: r.updatedAt }; else err = "Could not open that note.";
    draw();
  }
  // Unsaved edits are never dropped by one tap: the first tap on Back or Refresh warns, the second discards.
  const dirty = () => !!note && isDirty(note.text, note.orig);
  function guarded(action) {
    if (dirty() && !warned) { warned = true; err = "You have unsaved edits. Tap again to discard them."; draw(); return; }
    warned = false; err = ""; action();
  }
  async function reload() {
    guarded(async () => {
      if (note && !note.isNew) { await openNote(note.file); return; }
      if (hub) { await loadNotes(); return; }
      await loadHubs();
    });
  }
  async function save() {
    if (busy || !note) return; busy = true; err = ""; info = ""; draw();
    const r = await postJson(url("/note"), { op: "save", hub: hub.id, file: note.file, text: note.text, base: note.hash });
    busy = false;
    if (r && r.ok) { note = { ...note, orig: note.text.replace(/\r\n/g, "\n").replace(/\n?$/, "\n"), text: note.text.replace(/\r\n/g, "\n").replace(/\n?$/, "\n"), hash: r.hash, isNew: false }; info = r.committed ? "Saved. Every session picks it up on its next sync." : "Saved on the server (the git commit is pending). Every session picks it up on its next sync."; hist = null; loadNotes(); loadHubs(); }
    else err = failText(r);
    draw();
  }
  async function remove() {
    if (busy || !note) return; busy = true; err = ""; draw();
    const r = await postJson(url("/note"), { op: "delete", hub: hub.id, file: note.file, base: note.hash });
    busy = false;
    if (r && r.ok) { note = null; confirmDel = false; info = "Deleted."; await loadNotes(); loadHubs(); return; }
    err = failText(r); draw();
  }
  async function showHistory() {
    if (hist) { hist = null; viewing = null; draw(); return; }
    hist = []; draw();
    const r = await getJson(url("/history", { hub: hub.id, file: note.file }));
    hist = r && r.ok ? r.history : null; if (!hist) err = "Could not load the history.";
    draw();
  }
  async function viewVersion(commit) {
    const r = await getJson(url("/note", { hub: hub.id, file: note.file, commit }));
    if (r && r.ok) viewing = { commit, text: r.text }; else err = "Could not load that version.";
    draw();
  }
  async function restore(commit) {
    if (busy) return; busy = true; err = ""; draw();
    const r = await postJson(url("/note"), { op: "restore", hub: hub.id, file: note.file, commit, base: note.hash });
    busy = false;
    if (r && r.ok) { viewing = null; hist = null; await openNote(note.file); info = "Restored."; draw(); loadNotes(); return; }
    err = failText(r); draw();
  }
  async function runSearch(text) {
    q = text;
    if (q.trim().length < 2) { hits = null; draw(); return; }
    const r = await getJson(url("/search", { q }));
    if (q === text) { hits = r && r.ok ? r.hits : null; draw(); }
  }
  const back = () => guarded(() => {
    if (note) { note = null; hist = null; viewing = null; confirmDel = false; err = ""; info = ""; draw(); return; }
    hub = null; notes = null; adding = false; q = ""; err = ""; info = ""; draw();
  });

  const crumb = () => h("div", { class: "mm-crumb" },
    h("button", { class: "btn btn--ghost mm-back", type: "button", onClick: back }, "‹ " + (note ? hub.title : "All projects")),
    h("span", { class: "mm-where mono" }, note ? note.file : hub.title));
  const status = () => [err ? h("div", { class: "qc-err", role: "alert" }, err) : null, info ? h("div", { class: "mm-info", role: "status" }, info) : null];

  function drawHubs() {
    const search = h("input", { class: "mm-search", type: "search", name: "memory-search", placeholder: "Search all notes", "aria-label": "Search all notes", autocomplete: "off" });
    search.value = q; search.addEventListener("input", () => runSearch(search.value));
    const kids = [search];
    if (hits) {
      kids.push(h("div", { class: "mm-list" }, ...(hits.length ? hits.map((x) => h("button", { class: "mm-row", type: "button", onClick: async () => { await openHub(hubs.find((y) => y.id === x.hub) || { id: x.hub, title: x.title }); await openNote(x.file); } },
        h("span", { class: "mm-main" }, h("span", { class: "mm-t" }, x.name), h("span", { class: "mm-d" }, x.title + (x.description ? " · " + x.description : ""))), icon("chevron", 16))) : [h("div", { class: "mm-empty" }, "No notes match that.")])));
      return kids;
    }
    if (!hubs) return [...kids, h("div", { class: "mm-empty" }, err || "Loading…")];
    if (!available) return [...kids, h("div", { class: "mm-empty" }, "The memory store was not found on this host (expected ~/claude-memory, or PI_WEB_CLAUDE_MEMORY).")];
    const groups = groupHubs(hubs);
    if (!groups.length) kids.push(h("div", { class: "mm-empty" }, "No memory yet."));
    for (const g of groups) kids.push(h("div", { class: "mm-sec" }, h("span", { class: "sec-title" }, g.label)), h("div", { class: "mm-list" }, ...g.hubs.map((x) => h("button", { class: "mm-row", type: "button", onClick: () => openHub(x) },
      h("span", { class: "mm-main" }, h("span", { class: "mm-t" }, x.title), h("span", { class: "mm-d mono" }, noteCountText(x.notes) + " · updated " + (ago(x.updatedAt) || "now"))), icon("chevron", 16)))));
    return kids;
  }

  function drawNotes() {
    const kids = [crumb(), ...status()];
    if (adding) {
      const name = h("input", { class: "mm-input", type: "text", name: "note-name", placeholder: "Title, e.g. Usage guard", "aria-label": "Note title", autocomplete: "off" }), desc = h("input", { class: "mm-input", type: "text", name: "note-desc", placeholder: "One line: when is this useful?", "aria-label": "One-line description", autocomplete: "off" });
      const type = h("select", { class: "mm-input", name: "note-type", "aria-label": "Type" }, ...Object.entries(TYPE_LABEL).map(([k, v]) => h("option", { value: k }, v)));
      name.value = newForm.name; desc.value = newForm.description; type.value = newForm.type;
      const go = h("button", { class: "btn btn--primary", type: "button", onClick: () => { const f = slugFile(name.value); if (!f) { err = "Give the note a title."; draw(); return; } if ((notes || []).some((n) => n.file === f)) { err = "A note called " + f + " already exists here."; draw(); return; } newForm = { name: name.value, description: desc.value, type: type.value }; openNote(f, true, newNoteText(newForm)); } }, "Create and edit");
      kids.push(h("div", { class: "mm-card" }, h("b", null, "New note in " + hub.title), name, desc, type, h("div", { class: "mm-btns" }, go, h("button", { class: "btn btn--ghost", type: "button", onClick: () => { adding = false; err = ""; draw(); } }, "Cancel"))));
    } else kids.push(h("div", { class: "mm-btns" }, h("button", { class: "btn", type: "button", onClick: () => { adding = true; err = ""; info = ""; draw(); } }, "New note")));
    const filter = h("input", { class: "mm-search", type: "search", name: "note-filter", placeholder: "Filter these notes", "aria-label": "Filter notes", autocomplete: "off" });
    filter.value = q; filter.addEventListener("input", () => { q = filter.value; const pos = filter.selectionStart; draw(); const again = body.querySelector(".mm-search"); if (again) { again.focus(); again.setSelectionRange(pos, pos); } });
    kids.push(filter);
    if (!notes) kids.push(h("div", { class: "mm-empty" }, "Loading…"));
    else {
      const shown = filterNotes(notes, q);
      kids.push(h("div", { class: "mm-list" }, ...(shown.length ? shown.map((n) => h("button", { class: "mm-row", type: "button", onClick: () => openNote(n.file) },
        h("span", { class: "mm-main" }, h("span", { class: "mm-t" }, n.name), n.description ? h("span", { class: "mm-d" }, n.description) : null),
        h("span", { class: "mm-meta mono" }, n.index ? "index" : typeLabel(n.type), " · ", ago(n.updatedAt) || "now"), icon("chevron", 16))) : [h("div", { class: "mm-empty" }, "No notes match that.")])));
    }
    return kids;
  }

  function drawNote() {
    const kids = [crumb(), ...status()];
    const area = h("textarea", { class: "mm-text mono", name: "note-text", spellcheck: "false", autocapitalize: "off", "aria-label": "Note text (" + note.file + ")", readonly: viewing ? true : null });
    area.value = viewing ? viewing.text : note.text;
    area.addEventListener("input", () => { note.text = area.value; warned = false; saveBtn.disabled = busy || !isDirty(note.text, note.orig); discardBtn.hidden = !isDirty(note.text, note.orig); });
    const saveBtn = h("button", { class: "btn btn--primary", type: "button", disabled: busy || !isDirty(note.text, note.orig) || viewing ? true : null, onClick: save }, busy ? "Saving…" : note.isNew ? "Create note" : "Save");
    const discardBtn = h("button", { class: "btn btn--ghost", type: "button", hidden: !isDirty(note.text, note.orig) || null, onClick: () => { note.text = note.orig; draw(); } }, "Discard edits");
    const del = confirmDel
      ? [h("button", { class: "btn btn--armed", type: "button", disabled: busy || null, onClick: remove }, "Delete for good"), h("button", { class: "btn btn--ghost", type: "button", onClick: () => { confirmDel = false; draw(); } }, "Keep it")]
      : [h("button", { class: "btn btn--danger", type: "button", disabled: note.isNew || note.file === "MEMORY.md" || null, title: note.file === "MEMORY.md" ? "The index cannot be deleted" : "", onClick: () => { confirmDel = true; draw(); } }, "Delete")];
    kids.push(h("div", { class: "mm-meta2 mono" }, note.isNew ? "New note (not saved yet)" : (sizeText(new Blob([note.text]).size) + (note.updatedAt ? " · changed " + (ago(note.updatedAt) || "now") + " ago" : ""))));
    if (viewing) kids.push(h("div", { class: "mm-view" }, h("span", null, "Viewing version " + viewing.commit + " (read only)."), h("button", { class: "btn qc-btnsm", type: "button", disabled: busy || null, onClick: () => restore(viewing.commit) }, "Restore this version"), h("button", { class: "btn btn--ghost qc-btnsm", type: "button", onClick: () => { viewing = null; draw(); } }, "Back to current")));
    const closeBtn = h("button", { class: "btn", type: "button", title: "Back to the notes (asks first if you have unsaved edits)", onClick: back }, "Close");
    kids.push(area, h("div", { class: "mm-btns" }, saveBtn, discardBtn, h("span", { class: "grow" }), closeBtn, ...(note.isNew ? [] : [h("button", { class: "btn", type: "button", onClick: showHistory }, hist ? "Hide history" : "History")]), ...del));
    if (hist) kids.push(h("div", { class: "mm-list" }, ...(hist.length ? hist.map((row) => h("div", { class: "mm-row mm-row--hist" }, h("span", { class: "mm-main" }, h("span", { class: "mm-t mono" }, row.commit), h("span", { class: "mm-d" }, historyText(row, ago))),
      h("button", { class: "btn btn--ghost qc-btnsm", type: "button", onClick: () => viewVersion(row.commit) }, "View"))) : [h("div", { class: "mm-empty" }, "No history yet.")])));
    kids.push(h("p", { class: "mm-foot" }, "Edits are saved to the master copy on this host and committed to git. PCs pick them up the next time memory-sync runs (every Claude launch and exit)."));
    return kids;
  }

  function draw() {
    sub.dataset.notes = hubs ? hubs.reduce((n, x) => n + x.notes, 0) + " notes in " + hubs.length + " projects" + (head ? " · store " + head : "") : "The notes Claude remembers";
    if (mode !== "workflow") sub.textContent = sub.dataset.notes;
    refresh.disabled = busy;
    clear(body);
    put(body, ...(note ? drawNote() : hub ? drawNotes() : [...(err && !hubs ? [] : status()), ...drawHubs()]));
  }

  return {
    el,
    update(st) {                                                                  // first show, and again each time you come back to the screen
      lastSt = st || lastSt;
      if ((!hubs || stale) && !loading) { stale = false; loadHubs(); }
      if (workflow && mode === "workflow" && lastSt) workflow.update(lastSt);
    },
    hide() { stale = true; },
  };
}
