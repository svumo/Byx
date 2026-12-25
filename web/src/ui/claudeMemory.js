// Memory (spec 6.8, concept #memory; R16 rewrite): browse and edit the master Claude memory (the notes every Claude session reads), one folder per project.
// Sources: GET /api/v2/claude-memory (hubs), /notes, /note, /history, /search and POST /note { op: save|delete|restore } (v2/claude-memory.js).
// Three columns from 1100 px: projects with counts (a square in the project colour, "All projects" last), the notes (title, one-line summary, when), and the
// editor (title, project tag, History, Save; "Saved ... by ... · N earlier versions · Restore"). Search sits in the header. Below 1100 px they stack: the
// projects as one row that scrolls sideways, the list, then the editor. Keyboard: arrows move in a list, Enter opens a note and puts the caret in the editor,
// Esc in the editor goes back to that note's row. Saves are refused when the note changed underneath you (409), never overwritten: the conflict banner keeps
// your text and offers Compare and Save as a new version. A build may add a second tab (opts.extra; public Byx adds none). No Import button until Import
// exists (board L1). Everything from the server goes in as text nodes (notes are plain text here; nothing is rendered as markup).
import { topbar, segmented, tag, ptag, banner, empty, picker } from "../components.js";
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { getJson, postJson } from "../lib/socket.js";
import { relTime } from "../lib/group.js";
import { projColor } from "../lib/projColor.js";
import { featureOn } from "../lib/features.js";
import { typeLabel, filterNotes, noteCountText, sizeText, isDirty, slugFile, newNoteText, failText, TYPE_LABEL,
  orderHubs, hubLabel, isEverywhere, noteTitle, savedLine, agoText, lineDiff, diffChanged, conflictText, isConflict, whenText, STACK_BELOW } from "../lib/memoryData.js";

import { credentialLinks, secretHints, prefillFrom } from "../lib/credentialsView.js";
import { byxText } from "../lib/brand.js";
import { isReduced, readOnlyLine } from "../lib/readOnlyView.js";
import { renderMarkdown } from "../lib/markdown.js";
import { projectForHub } from "../lib/projColor.js";
import { projectColourMenu } from "./projColourMenu.js";

const SUB = "What every chat reads, per project. Saving never overwrites a note that changed underneath you.";
// Library > Credentials from a note: "credential: <name>" opens that entry in the Library; a line that looks like it holds a value gets a warning and "Turn this into a
// credential", which opens a new entry with a name and a note (never the value). The note itself is never changed automatically. (ui/library.js reads the hand-off.)
const LIB_HANDOFF = "byx.v2.lib.handoff";
const toLibrary = (what) => { try { sessionStorage.setItem(LIB_HANDOFF, JSON.stringify(what)); } catch { /* no storage: the Library opens on its own tab */ } location.hash = "#/library"; };
const norm = (t) => String(t).replace(/\r\n/g, "\n").replace(/\n?$/, "\n");
const wide = () => { try { return typeof matchMedia === "function" && matchMedia("(min-width: " + STACK_BELOW + "px)").matches; } catch { return false; } };

/**
 * opts.extra: a second tab a build adds beside Notes: { gate, label, body(): Node, update?(st) }. It shows only while featureOn(gate) holds for the Server.
 */
export function createClaudeMemory({ extra = null, layout = null, setLayout = null } = {}) {
  let hubs = null, available = true, hub = null, notes = null, note = null, q = "", hits = null, err = "", info = "", busy = false, adding = false,
    newForm = { name: "", description: "", type: "reference" }, hist = null, histOpen = false, viewing = null, confirmDel = false, loading = false, warned = false,
    stale = false, conflict = null, comparing = false, tab = "notes", gate = null, focusNext = "", folder = "", creating = false, reduced = null;      // reduced: the last answer when this device is Read only (counts, no notes)
  const ago = (ms) => relTime(ms);
  const url = (p, params) => "/api/v2/claude-memory" + p + (params ? "?" + new URLSearchParams(params) : "");

  // Every read goes through here: an answer without the notes (a Read only device) puts the page in that state, and the next whole answer takes it out again.
  async function get(path) {
    const r = await getJson(path);
    if (isReduced(r)) { reduced = r; draw(); return null; }
    if (r && r.ok) reduced = null;
    return r;
  }

  const search = h("input", { class: "field mm-q", type: "search", name: "memory-search", placeholder: "Search notes", "aria-label": "Search all notes", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false" });
  search.addEventListener("input", () => runSearch(search.value));
  const refresh = h("button", { class: "iconbtn", type: "button", "aria-label": "Refresh", title: "Refresh", onClick: () => reload() }, icon("refresh", 18));
  const headSlot = h("div", { class: "mm-head" });
  const body = h("div", { class: "mm-main" });
  const el = h("section", { class: "page memory", "aria-label": "Memory" }, headSlot, body);

  const extraOn = () => !!extra && featureOn(extra.gate, gate);
  const extraName = () => (extra && extra.label) || "More";

  // ---- loading
  async function loadHubs() {
    if (loading) return; loading = true;
    const r = await get(url(""));
    loading = false;
    if (r && r.ok) { hubs = r.hubs || []; available = r.available !== false; folder = typeof r.folder === "string" ? r.folder : ""; err = ""; } else err = hubs ? "Could not refresh. Showing what was loaded." : "Could not load memory from the server.";
    if (hubs && !hub && hubs.length) { await openHub(orderHubs(hubs)[0]); return; }
    if (hub && hubs) hub = hubs.find((x) => x.id === hub.id) || hub;
    draw();
  }
  async function openHub(h0, { auto = true } = {}) {
    hub = h0; notes = null; note = null; hist = null; histOpen = false; viewing = null; adding = false; conflict = null; comparing = false; err = ""; info = ""; draw();
    await loadNotes();
    if (auto && !note && wide() && notes && notes.length) { const first = notes.find((n) => !n.index) || notes[0]; await openNote(first.file); }
  }
  async function loadNotes() {
    const r = await get(url("/notes", { hub: hub.id }));
    if (r && r.ok) { notes = r.notes || []; } else err = "Could not load the notes.";
    draw();
  }
  async function loadHistory() {
    if (!note || note.isNew) return;
    const r = await get(url("/history", { hub: hub.id, file: note.file }));
    hist = r && r.ok ? r.history || [] : null;
    draw();
  }
  async function openNote(file, { isNew = false, text = "", focus = false } = {}) {
    err = ""; info = ""; hist = null; histOpen = false; viewing = null; confirmDel = false; conflict = null; comparing = false; warned = false;
    if (isNew) { note = { file, text, orig: "", hash: null, isNew: true }; adding = false; focusNext = "editor"; draw(); return; }
    const r = await get(url("/note", { hub: hub.id, file }));
    if (r && r.ok) note = { file, text: r.text, orig: r.text, hash: r.hash, isNew: false, updatedAt: r.updatedAt }; else err = "Could not open that note.";
    if (focus) focusNext = "editor";
    draw(); loadHistory();
    if (!wide()) { const ed = body.querySelector(".mm-ed"); if (ed && ed.scrollIntoView) ed.scrollIntoView({ block: "start" }); }
  }

  // Unsaved edits are never dropped by one tap: the first tap on another note, project, Close or Refresh warns, the second discards.
  const dirty = () => !!note && isDirty(note.text, note.orig);
  function guarded(action) {
    if (dirty() && !warned) { warned = true; err = "You have unsaved edits. Tap again to discard them."; draw(); return; }
    warned = false; err = ""; action();
  }
  const reload = () => guarded(async () => {
    if (note && !note.isNew) { await openNote(note.file); return; }
    if (hub) { await loadNotes(); return; }
    await loadHubs();
  });
  const pickHub = (x) => guarded(() => { q = ""; hits = null; search.value = ""; openHub(x); });
  const pickNote = (file, focus) => { if (note && note.file === file && !note.isNew) { if (focus) { focusNext = "editor"; draw(); } return; } guarded(() => openNote(file, { focus })); };
  const close = () => guarded(() => { const f = note && note.file; note = null; hist = null; histOpen = false; viewing = null; conflict = null; confirmDel = false; err = ""; info = ""; focusNext = f ? "row:" + f : ""; draw(); });

  // ---- writes
  async function save(base = note && note.hash) {
    if (busy || !note) return; busy = true; err = ""; info = ""; draw();
    const r = await postJson(url("/note"), { op: "save", hub: hub.id, file: note.file, text: note.text, base });
    busy = false;
    if (r && r.ok) {
      note = { ...note, orig: norm(note.text), text: norm(note.text), hash: r.hash, isNew: false, updatedAt: Date.now() }; conflict = null; comparing = false;
      info = r.committed ? "Saved. Every session picks it up on its next sync." : "Saved on the server (the git commit is pending). Every session picks it up on its next sync.";
      loadNotes(); loadHistory(); loadHubsQuiet(); draw(); return;
    }
    if (isConflict(r)) { conflict = { gone: r.current === null, latest: null, theirs: null }; comparing = false; draw(); await loadConflict(); return; }
    err = failText(r); draw();
  }
  // The conflict: who saved it last and what it says now, so the person can compare before they decide. Their own text stays in the editor.
  async function loadConflict() {
    if (!conflict) return;
    const [hr, nr] = await Promise.all([get(url("/history", { hub: hub.id, file: note.file })), conflict.gone ? null : get(url("/note", { hub: hub.id, file: note.file }))]);
    if (!conflict) return;
    if (hr && hr.ok && hr.history && hr.history[0]) conflict.latest = hr.history[0];
    if (nr && nr.ok) conflict.theirs = { text: nr.text, hash: nr.hash };
    draw();
  }
  async function loadHubsQuiet() { const r = await get(url("")); if (r && r.ok) { hubs = r.hubs || hubs; draw(); } }
  async function remove() {
    if (busy || !note) return; busy = true; err = ""; draw();
    const r = await postJson(url("/note"), { op: "delete", hub: hub.id, file: note.file, base: note.hash });
    busy = false;
    if (r && r.ok) { note = null; confirmDel = false; hist = null; info = "Deleted."; await loadNotes(); loadHubsQuiet(); return; }
    if (isConflict(r)) { confirmDel = false; conflict = { gone: r.current === null, latest: null, theirs: null }; draw(); await loadConflict(); return; }
    err = failText(r); draw();
  }
  async function viewVersion(commit) {
    if (viewing && viewing.commit === commit) { viewing = null; draw(); return; }
    const r = await get(url("/note", { hub: hub.id, file: note.file, commit }));
    if (r && r.ok) viewing = { commit, text: r.text }; else err = "Could not load that version.";
    draw();
  }
  async function restore(commit) {
    if (busy) return; busy = true; err = ""; draw();
    const r = await postJson(url("/note"), { op: "restore", hub: hub.id, file: note.file, commit, base: note.hash });
    busy = false;
    if (r && r.ok) { await openNote(note.file); info = "Restored. The old text is saved as a new version; nothing is lost."; draw(); loadNotes(); return; }
    err = failText(r); draw();
  }
  async function runSearch(text) {
    q = text;
    if (q.trim().length < 2) { hits = null; draw(); return; }
    const r = await get(url("/search", { q }));
    if (q === text) { hits = r && r.ok ? r.hits || [] : null; draw(); }
  }

  // ---- keyboard: arrows move between the rows of a list (Home/End too)
  function arrows(e, sel) {
    const k = e.key; if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(k)) return;
    const list = e.currentTarget && e.currentTarget.parentNode ? [...e.currentTarget.parentNode.querySelectorAll(sel)] : [];
    const i = list.indexOf(e.currentTarget); if (i < 0) return;
    const j = k === "Home" ? 0 : k === "End" ? list.length - 1 : Math.max(0, Math.min(list.length - 1, i + (k === "ArrowDown" ? 1 : -1)));
    e.preventDefault(); if (list[j] && list[j].focus) list[j].focus();
  }

  // A project's colour, set from here as from the sidebar (right click a project, or the colour button by its name). Only a real project (one with a folder)
  // has a colour to set; "All projects" and folders that are not projects have none.
  // Every hub gets a colour: a hub that is a Byx project's (lib/projColor.js projectForHub) shares that project's colour everywhere; any other hub keeps its own,
  // saved under "memory-hub:<id>" in the same list, so it shows only here.
  const hubKey = (x) => { if (!x || isEverywhere(x)) return ""; const p = projectForHub(x.id, x.title); return p ? p.path : "memory-hub:" + x.id; };
  const hubColour = (x) => (isEverywhere(x) ? "var(--tx3)" : projColor(hubKey(x)));
  const colourPath = (x) => (layout && setLayout ? hubKey(x) : "");
  function colourMenu(anchor, x, at) {
    const path = colourPath(x); if (!path) return false;
    const p = projectForHub(x.id, x.title);
    return projectColourMenu(anchor, { name: p ? p.name || x.title : hubLabel(x), path, layout: layout(), setLayout: (q) => { setLayout(q); setTimeout(draw, 0); }, at });
  }
  // ---- columns
  function hubsCol() {
    return h("nav", { class: "card mm-hubs", "aria-label": "Projects" }, ...orderHubs(hubs).map((x) => {
      const on = !!hub && hub.id === x.id;
      return h("button", { class: "mm-hub" + (on ? " on" : ""), type: "button", "aria-current": on ? "true" : null, title: x.title, dataset: { hub: x.id },
        onClick: () => { if (!on) pickHub(x); }, onKeydown: (e) => arrows(e, ".mm-hub"),
        onContextmenu: (e) => { if (colourPath(x)) { e.preventDefault(); colourMenu(e.currentTarget, x); } } },
      h("i", { class: "mm-sq", "aria-hidden": "true", style: { background: hubColour(x) } }), h("b", null, hubLabel(x)), h("span", { "aria-label": noteCountText(x.notes) }, String(x.notes)));
    }));
  }
  const noteRow = (n, extra) => {
    const on = !!note && !note.isNew && note.file === n.file && (!extra || extra.hub === (hub && hub.id));
    return h("button", { class: "mm-note" + (on ? " on" : ""), type: "button", "aria-current": on ? "true" : null, dataset: { file: n.file },
      onClick: () => (extra ? openHit(extra, false) : pickNote(n.file, false)),
      onKeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); if (extra) openHit(extra, true); else pickNote(n.file, true); return; } arrows(e, ".mm-note"); } },
    h("span", { class: "mm-nt" }, h("b", null, noteTitle(n)), h("small", null, extra ? hubLabel({ title: extra.title }) + (n.description ? " · " + n.description : "") : n.description || (n.index ? "The index Claude reads first" : typeLabel(n.type)))),
    extra ? null : h("span", { class: "muted mm-when" }, n.index ? "index" : agoText(ago, n.updatedAt)));
  };
  const openHit = (x, focus) => guarded(async () => { const target = hubs.find((y) => y.id === x.hub) || { id: x.hub, title: x.title, notes: 0 }; q = ""; hits = null; search.value = ""; await openHub(target, { auto: false }); await openNote(x.file, { focus }); });

  function notesCol() {
    if (hits) {
      return h("div", { class: "mm-notes" }, h("div", { class: "mm-colh" }, h("b", null, "Search results"), tag(String(hits.length))),
        h("div", { class: "card list mm-list", role: "group", "aria-label": "Search results" }, ...(hits.length ? hits.map((x) => noteRow(x, x)) : [h("p", { class: "mm-empty" }, "No notes match that.")])));
    }
    const shown = notes ? filterNotes(notes, "") : null;
    return h("div", { class: "mm-notes" },
      h("div", { class: "mm-colh mm-colh--hub" }, h("b", null, hub ? hubLabel(hub) : "Notes"), notes ? tag(String(notes.length)) : null,
        colourPath(hub) ? h("button", { class: "mm-colour", type: "button", title: "Project colour", "aria-label": "Colour of " + hub.title, onClick: (e) => colourMenu(e.currentTarget, hub) }, h("i", { class: "mm-sq", "aria-hidden": "true", style: { background: hubColour(hub) } }), "Colour") : null,
        h("span", { class: "grow" }),
        hub ? h("button", { class: "btn sm", type: "button", onClick: () => guarded(() => { adding = true; note = null; err = ""; info = ""; draw(); }) }, "New note") : null),
      h("div", { class: "card list mm-list", role: "group", "aria-label": "Notes" + (hub ? " in " + hubLabel(hub) : "") },
        ...(!shown ? [h("p", { class: "mm-empty" }, "Loading…")] : shown.length ? shown.map((n) => noteRow(n)) : [h("p", { class: "mm-empty" }, "No notes here yet.")])));
  }

  function newCard() {
    const name = h("input", { class: "field", type: "text", name: "note-name", placeholder: "Title, e.g. Release checklist", "aria-label": "Note title", autocomplete: "off" });
    const desc = h("input", { class: "field", type: "text", name: "note-desc", placeholder: "One line: when is this useful?", "aria-label": "One-line description", autocomplete: "off" });
    const type = picker({ options: Object.entries(TYPE_LABEL).map(([k, v]) => ({ value: k, label: v })), value: newForm.type, label: "Type", name: "note-type" });
    name.value = newForm.name; desc.value = newForm.description;
    const go = h("button", { class: "btn pri", type: "button", onClick: () => {
      const f = slugFile(name.value);
      if (!f) { err = "Give the note a title."; draw(); return; }
      if ((notes || []).some((n) => n.file === f)) { err = "A note called " + f + " already exists here."; draw(); return; }
      newForm = { name: name.value, description: desc.value, type: type.value }; openNote(f, { isNew: true, text: newNoteText(newForm) });
    } }, "Create and edit");
    return h("div", { class: "card det mm-edcard" }, h("div", { class: "det-h" }, h("b", null, "New note"), ptag(hubLabel(hub), hubColour(hub))),
      h("label", { class: "fl" }, "Title", name), h("label", { class: "fl" }, "When it is useful", desc), h("div", { class: "fl" }, "Type", type),
      h("div", { class: "popa" }, h("button", { class: "btn", type: "button", onClick: () => { adding = false; err = ""; draw(); } }, "Cancel"), go));
  }

  function diffView(d) {
    return h("div", { class: "editor mm-diff", role: "region", "aria-label": "Changes" }, ...d.map((x) => h("span", { class: "mm-dl" + (x.k === "del" ? " del" : x.k === "add" ? " add" : "") },
      h("span", { class: "mm-dm", "aria-hidden": "true" }, x.k === "del" ? "-" : x.k === "add" ? "+" : " "), x.k === "del" ? h("span", { class: "mm-vh" }, "removed: ") : x.k === "add" ? h("span", { class: "mm-vh" }, "added: ") : null, x.t || " ")));
  }

  function historyCard() {
    const title = noteTitle((notes || []).find((n) => n.file === note.file) || { file: note.file });
    const rows = hist === null ? [h("p", { class: "mm-empty" }, "Loading…")] : hist.length ? hist.map((row, i) => h("div", { class: "li mm-hrow" + (viewing && viewing.commit === row.commit ? " on" : "") },
      h("div", { class: "li-t" }, h("b", null, whenText(row.at)), h("small", null, (row.who ? "by " + row.who + " · " : "") + String(row.subject || "").replace(/^memory: /, ""))),
      i === 0 ? tag("Now") : h("span", { class: "mm-hb" },
        h("button", { class: "btn sm ghost", type: "button", "aria-pressed": viewing && viewing.commit === row.commit ? "true" : "false", onClick: () => viewVersion(row.commit) }, "View"),
        h("button", { class: "btn sm", type: "button", disabled: busy || null, onClick: () => restore(row.commit) }, "Restore")))) : [h("p", { class: "mm-empty" }, "No earlier versions yet.")];
    const kids = [h("div", { class: "det-h" }, h("b", null, "History · " + title), h("button", { class: "btn sm ghost", type: "button", onClick: () => { histOpen = false; viewing = null; focusNext = "editor"; draw(); } }, "Back to the note")),
      h("div", { class: "card list" }, ...rows)];
    if (viewing) { const d = lineDiff(viewing.text, note.orig); kids.push(diffChanged(d) ? diffView(d) : h("p", { class: "lnote" }, "This version is the same as the current text.")); }
    kids.push(h("span", { class: "muted mm-small" }, "Restore saves the old text as a new version; nothing is lost."));
    return h("div", { class: "card det mm-edcard" }, ...kids);
  }

  // Under the note: its credential links, and the warning when a line looks like it holds a value (Library > Credentials).
  function credentialBits(title) {
    const out = [], links = credentialLinks(note.text), hints = secretHints(note.text);
    if (links.length) out.push(h("div", { class: "mm-creds" }, h("span", { class: "muted mm-small" }, "Credentials:"),
      ...links.map((n) => h("button", { class: "linkbtn mm-small", type: "button", title: "Open " + n + " in Library > Credentials", onClick: () => toLibrary({ select: n }) }, "credential: " + n))));
    if (hints.length) {
      const first = hints[0], where = hints.map((x) => "line " + x.line).slice(0, 4).join(", ") + (hints.length > 4 ? " and more" : "");
      out.push(h("div", { class: "mm-secret" }, banner("need", "This note may hold a secret value (" + first.kind + ", " + where + ").",
        byxText("Notes are read by every chat and kept in git. Keep the value in your password manager and write credential: <name> here instead. Byx never edits the note for you."),
        [h("button", { class: "btn sm", type: "button", onClick: () => toLibrary({ prefill: prefillFrom(first, title) }) }, "Turn this into a credential")])));
    }
    return out;
  }
  // Switching Edit / Preview keeps the reader at the same place: the scroll position as a fraction of the old view, applied to the new one (no focus jump).
  let viewAt = 0, pageAt = [];
  const scrollers = (el) => { const out = []; for (let p = el; p; p = p.parentElement) if (p.scrollTop) out.push([p, p.scrollTop]); const se = document.scrollingElement; if (se && se.scrollTop) out.push([se, se.scrollTop]); return out; };
  function keepViewAt() {
    const el = body.querySelector(".mm-prev, .mm-text"); if (!el) return;
    const apply = () => { el.scrollTop = viewAt * Math.max(0, el.scrollHeight - el.clientHeight); };
    const page = () => { for (const [p, t] of pageAt) p.scrollTop = t; };      // the page around it stays put too
    apply(); page(); requestAnimationFrame(() => { apply(); page(); });
    if (el.tagName === "TEXTAREA") { try { el.setSelectionRange(0, 0); } catch { /* ignore */ } }
  }
  function memView() { try { return localStorage.getItem("byx.v2.mem.view") || "edit"; } catch { return "edit"; } }
  function setMemView(v) { try { localStorage.setItem("byx.v2.mem.view", v); } catch { /* ignore */ } }
  function previewOf(text) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text || "");
    const box = h("div", { class: "mm-prev", tabindex: "0", role: "region", "aria-label": "Note preview" });
    if (m) box.append(h("div", { class: "mm-front mono" }, m[1]));
    const md = h("div", { class: "mm-md" }); renderMarkdown(h, md, m ? text.slice(m[0].length) : text || "", { noteLinks: true }); box.append(md);
    box.addEventListener("click", (e) => {
      const a = e.target.closest && e.target.closest("a"); if (!a) return;
      const href = a.getAttribute("href") || "";
      if (/^[^:/?#]+\.md$/i.test(href)) { e.preventDefault(); const hit = (notes || []).find((x) => x.file === href); if (hit) pickNote(hit.file, false); }      // never a page load: a note that is not here just does nothing
    });
    return box;
  }
  function editorCard() {
    const n = (notes || []).find((x) => x.file === note.file);
    const title = note.isNew ? noteTitle({ name: newForm.name, file: note.file }) : noteTitle(n || { file: note.file });
    // Edit | Preview (remembered): Preview draws the note as formatted markdown, its front matter as a small muted block, and a link to another note
    // in this project ([x](other.md)) opens that note. A new note, or a note in conflict, is always edited.
    const canPreview = !note.isNew && !conflict, showPreview = canPreview && memView() === "preview";
    const viewSeg = canPreview ? h("div", { class: "mm-view", role: "group", "aria-label": "Show the note as" },
      ...[["edit", "Edit"], ["preview", "Preview"]].map(([k, l]) => h("button", { type: "button", class: "mm-vbtn" + ((showPreview ? "preview" : "edit") === k ? " on" : ""), "aria-pressed": String((showPreview ? "preview" : "edit") === k), onClick: () => { const cur = body.querySelector(".mm-prev, .mm-text"); pageAt = scrollers(body); viewAt = cur && cur.scrollHeight > cur.clientHeight ? cur.scrollTop / (cur.scrollHeight - cur.clientHeight) : 0; setMemView(k); focusNext = ""; draw(); keepViewAt(); } }, l))) : null;
    const area = h("textarea", { class: "mm-text", name: "note-text", spellcheck: "false", autocapitalize: "off", "aria-label": "Note text (" + note.file + ")" });
    area.value = note.text;
    const saveBtn = h("button", { class: "btn pri", type: "button", disabled: busy || !isDirty(note.text, note.orig) || null, onClick: () => save() }, busy ? "Saving…" : note.isNew ? "Create note" : "Save");
    const discard = h("button", { class: "btn ghost", type: "button", hidden: !dirty() || null, onClick: () => { note.text = note.orig; conflict = null; comparing = false; draw(); } }, "Discard edits");
    area.addEventListener("input", () => { note.text = area.value; warned = false; saveBtn.disabled = busy || !isDirty(note.text, note.orig); discard.hidden = !dirty(); });
    area.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); const row = [...body.querySelectorAll(".mm-note")].find((r) => r.dataset.file === note.file); if (row) row.focus(); } else if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); if (dirty()) save(); } });
    const kids = [h("div", { class: "det-h" }, h("b", null, title), ptag(hubLabel(hub), hubColour(hub)), viewSeg,
      note.isNew ? null : h("button", { class: "btn", type: "button", onClick: () => { histOpen = true; viewing = null; if (!hist) loadHistory(); draw(); } }, "History"), saveBtn)];
    if (conflict) {
      const c = conflictText(conflict, ago);
      const acts = [conflict.gone ? null : h("button", { class: "btn sm", type: "button", "aria-pressed": comparing ? "true" : "false", disabled: !conflict.theirs || null, onClick: () => { comparing = !comparing; draw(); } }, comparing ? "Hide changes" : "Compare"),
        h("button", { class: "btn sm", type: "button", disabled: busy || (!conflict.gone && !conflict.theirs) || null, onClick: () => save(conflict.gone ? null : conflict.theirs.hash) }, c.again)].filter(Boolean);
      kids.push(h("div", { class: "mm-conflict" }, banner("need", c.title, c.text, acts)));
      if (comparing && conflict.theirs) { kids.push(h("span", { class: "muted mm-small" }, "From the saved text (-) to yours (+)")); kids.push(diffView(lineDiff(conflict.theirs.text, note.text))); }
    }
    kids.push(showPreview ? previewOf(note.text) : area);
    kids.push(...credentialBits(title));
    const meta = note.isNew ? "New note, not saved yet" : hist && hist.length ? savedLine(hist, ago) : note.updatedAt ? "Saved " + agoText(ago, note.updatedAt) : "";
    kids.push(h("div", { class: "mm-meta" }, h("span", { class: "muted mm-small" }, meta + (note.isNew ? "" : (meta ? " · " : "") + sizeText(new Blob([note.text]).size))),
      hist && hist.length > 1 ? h("button", { class: "linkbtn mm-small", type: "button", onClick: () => { histOpen = true; viewing = null; draw(); } }, "Restore") : null));
    const del = note.isNew ? [] : confirmDel
      ? [h("button", { class: "btn warn", type: "button", disabled: busy || null, onClick: remove }, "Delete for good"), h("button", { class: "btn ghost", type: "button", onClick: () => { confirmDel = false; draw(); } }, "Keep it")]
      : [h("button", { class: "btn ghost", type: "button", disabled: note.file === "MEMORY.md" || null, title: note.file === "MEMORY.md" ? "The index cannot be deleted" : null, onClick: () => { confirmDel = true; draw(); } }, "Delete")];
    kids.push(h("div", { class: "popa mm-acts" }, discard, h("span", { class: "grow" }), ...del, h("button", { class: "btn ghost", type: "button", title: "Close the note (asks first if you have unsaved edits)", onClick: close }, "Close")));
    return h("div", { class: "card det mm-edcard" }, ...kids);
  }

  function edCol() {
    if (adding && hub) return h("div", { class: "mm-ed" }, newCard());
    if (!note) return h("div", { class: "mm-ed mm-ed--none" }, h("div", { class: "card det mm-pick" }, h("p", { class: "lnote" }, notes && notes.length ? "Pick a note to read or edit it." : "Pick a project, then a note.")));
    return h("div", { class: "mm-ed" }, histOpen ? historyCard() : editorCard());
  }

  function extraBody() {
    return h("div", { class: "mm-extra" }, extra.body ? extra.body() : empty({ title: extraName(), text: "Nothing here yet." }));
  }

  // ---- a host with no memory store yet (a fresh machine): what this page is, and one button that makes the store (POST /create: the folder and a git repo in it).
  // Not an error: nothing is wrong, the store simply has not been made. The folder is the server's (~/byx-memory, or BYX_MEMORY when that is set).
  async function createStore() {
    if (creating) return; creating = true; err = ""; info = ""; draw();
    const r = await postJson(url("/create"), {});
    creating = false;
    if (r && r.ok) { info = "The memory store is ready" + (r.folder ? " (" + r.folder + ")" : "") + "."; hubs = null; await loadHubs(); return; }
    err = failText(r); draw();
  }
  function setupBody() {
    const where = folder ? [" It lives in ", h("code", null, folder), " on this computer"] : [" It lives in a folder on this computer"];
    return empty({ title: "Memory",
      text: ["The notes Claude keeps about your projects, one folder per project and one note per fact, with an index Claude reads at the start of every chat. Here you can read, edit and restore them.",
        ...where, " (set BYX_MEMORY to use another folder), kept in git so every change has a history. It has not been made yet."],
      action: h("button", { class: "btn pri", type: "button", disabled: creating || null, onClick: createStore }, creating ? "Creating…" : "Create the memory store") });
  }

  function readOnlyBody() {
    const n = reduced.counts || {};
    return empty({ title: "Memory", text: (reduced.available === false ? "There is no memory store yet. " : noteCountText(n.notes || 0) + " in " + (n.hubs === 1 ? "1 folder" : (n.hubs || 0) + " folders") + ". ") + readOnlyLine("the notes are") });
  }

  function draw() {
    if (tab === "extra" && !extraOn()) tab = "notes";
    // A redraw replaces every element, so whatever had focus (the editor, a note's row) would be lost when a late answer redraws (History loading after
    // Enter opened the note): keep it, and the caret in the editor.
    const act = globalThis.document ? document.activeElement : null;
    let caret = null;
    if (!focusNext && act && body.contains(act)) {
      if (act.classList && act.classList.contains("mm-text")) { focusNext = "editor"; caret = [act.selectionStart, act.selectionEnd]; }
      else if (act.classList && act.classList.contains("mm-note") && act.dataset && act.dataset.file) focusNext = "row:" + act.dataset.file;
    }
    const tabs = extraOn() ? h("div", { class: "mm-tabs" }, segmented({ options: [{ value: "notes", label: "Notes" }, { value: "extra", label: extraName() }], value: tab, tabs: true, label: "Memory", onChange: (v) => { tab = v; draw(); } })) : null;
    refresh.disabled = busy;
    clear(headSlot); put(headSlot, topbar({ title: "Memory", sub: SUB }, tabs, tab === "notes" && !reduced ? search : null, refresh));
    clear(body);
    const status = [err ? h("div", { class: "lib-msg", role: "alert" }, err) : null, info ? h("div", { class: "lib-msg ok", role: "status" }, info) : null].filter(Boolean);
    if (tab === "extra") { put(body, extraBody()); return; }
    if (reduced) { put(body, readOnlyBody()); return; }
    if (!hubs) { put(body, ...status, h("p", { class: "mm-empty" }, err ? "" : "Loading…")); return; }
    if (!available) { put(body, ...status, setupBody()); return; }
    if (!hubs.length) { put(body, ...status, empty({ title: "No memory yet", text: "Notes appear here once a chat saves one, one folder per project." })); return; }
    put(body, ...status, h("div", { class: "mm-cols" + (note || adding ? " has-note" : "") }, hubsCol(), notesCol(), edCol()));
    const f = focusNext; focusNext = "";
    if (f === "editor") { const a = body.querySelector(".mm-text"); if (a && a.focus) { a.focus(); if (caret && typeof caret[0] === "number" && a.setSelectionRange) { try { a.setSelectionRange(caret[0], caret[1]); } catch { /* not a text field here */ } } } }
    else if (f.startsWith("row:")) { const file = f.slice(4); const row = [...body.querySelectorAll(".mm-note")].find((r) => r.dataset.file === file); if (row && row.focus) row.focus(); }
  }

  draw();
  return {
    el,
    update(st) {                                                                  // first show, and again each time you come back to the screen
      const g = st && st.gate ? st.gate : null, before = extraOn(); gate = g;
      if (extraOn() !== before) draw();
      if (extra && extra.update) extra.update(st);
      if ((!hubs || stale) && !loading) { stale = false; loadHubs(); }
    },
    hide() { stale = true; },
  };
}
