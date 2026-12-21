// The Files tab of the details panel: "Find a file", the folder's name and branch, "Changed in this folder" (git's changes in the chat's folder against HEAD, each
// opening a diff; read again when the tab comes into view and when a turn of the chat ends), then "All files": the folder as an indented tree, read-only. A folder expands and collapses in place (one level is fetched when it is first
// opened), a file opens a preview (markdown, text, a picture in the lightbox, or "binary") with Back, and "Use in chat" / dragging a row puts `@path` in the
// composer. In a wide folder (a home folder, a drive) the tree shows names only: no preview, no changes.
// It is one persistent element: the panel redraws its body on every store change, so this keeps its find box, tree, open folders, preview and diff across those.
// The server decides what can be seen (v2/files.js, v2/file-changes.js): this only draws what it is given and shows its refusals as sentences. Nothing here uses innerHTML.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { renderMarkdown } from "../lib/markdown.js";
import { lightboxClick } from "./lightbox.js";
import { FILE_MIME, joinPath, listUrl, fileUrl, changesUrl, diffUrl, fmtSize, previewKind, atPath, errorText } from "../lib/filesView.js";
import { changeCounts, matchesFind, parseDiff } from "../lib/detailsView.js";
import { localNet } from "../lib/net.js";

// A GET that keeps the server's error body (lib/socket.js getJson turns every failure into null, which would lose the reason). A 404 that carries no code
// (an older server with no such route answers {ok:false,error:"not found"}, a proxy a plain "not found") is "no_route", not "something unexpected".
export async function fetchJson(url, net = localNet) {
  try {
    const r = await net.request(url, { cache: "no-store" }); let j = null; try { j = await r.json(); } catch { /* not JSON */ }
    if (j && !(r && r.status === 404 && !j.code)) return j;
    return r && r.status === 404 ? { ok: false, code: "no_route", error: "This server cannot show this." } : { ok: false, error: "The server sent something unexpected." };
  } catch { return null; }
}

const INDENT = 18;
// The server could not get git's whole answer (v2/file-changes.js error): the list may be incomplete, and the tab says so in one line.
const GIT_TROUBLE = { timeout: "Git took too long to answer, so this list may be incomplete.", too_big: "Git's answer was too large, so this list may be incomplete.", failed: "Git could not list every change, so this list may be incomplete." };                                   // px per level

/** opts.useFile(relPath): the composer takes `@relPath`. opts.net: where the chat runs (lib/net.js: this computer, or a Linked Server for a chat there). */
export function createFiles({ useFile, net = localNet } = {}) {
  let id = null, root = "", sel = null, error = "", busy = false, gen = 0, file = null, q = "";
  let dirs = new Map(), open = new Set();            // dirs: relative folder -> { entries, truncated, broad, busy, error }; open: the folders that are expanded
  let ch = null, diff = null, chGen = 0, lastStatus = "", chRun = "", chAgain = false;                        // ch: { loading, files, branch, git, error }; diff: { entry, loading, rows, truncated, error }
  const find = h("input", { class: "field ffind-in", type: "search", name: "file-find", placeholder: "Find a file", "aria-label": "Find a file", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false" });
  find.addEventListener("input", () => { q = find.value; draw(); });
  const refreshBtn = h("button", { type: "button", class: "iconbtn ffind-r", "aria-label": "Refresh", title: "Refresh", onClick: () => (diff ? openDiff(diff.entry) : sel ? preview(sel.rel, sel.name) : refresh()) }, icon("refresh", 16));
  const top = h("div", { class: "ffind" }, h("label", { class: "ffind-box" }, icon("search", 16), find), refreshBtn);
  const crumb = h("div", { class: "fcrumb2 mono" }), body = h("div", { class: "fbody" });
  const el = h("div", { class: "files" }, top, crumb, body);

  async function load(rel) {
    const tid = id, d = dirs.get(rel) || {}; d.busy = true; d.error = ""; dirs.set(rel, d); draw();
    const j = await fetchJson(listUrl(tid, rel), net);
    if (tid !== id) return;                          // another terminal came on screen meanwhile
    d.busy = false;
    if (j && j.ok) { d.entries = j.entries || []; d.truncated = !!j.truncated; d.broad = !!j.broad; if (!rel) root = j.root || root; }
    else d.error = errorText(j);
    draw();
  }
  // One read of a chat's changes at a time: a call while one is out only asks for one more read after it (a slow git is never asked again and again).
  async function loadChanges() {
    if (chRun && chRun === id) { chAgain = true; return; }
    const g = ++chGen, tid = id; chRun = tid; chAgain = false; ch = { ...(ch || {}), loading: true }; draw();
    const j = await fetchJson(changesUrl(tid), net);
    if (chRun === tid) chRun = "";
    if (g !== chGen || tid !== id) return;           // another chat came on screen (or a newer read started): this answer is old
    ch = j && j.ok ? { loading: false, files: j.files || [], branch: j.branch || "", git: !!j.git, truncated: !!j.truncated, error: "", partial: GIT_TROUBLE[j.error] || "" }
      : { loading: false, files: [], branch: "", git: false, quiet: !!(j && (j.code === "no_route" || j.code === "too_broad")), error: j && (j.code === "no_route" || j.code === "too_broad") ? "" : errorText(j) };      // an older server, or a wide folder: no list, no error
    draw();
    if (chAgain) { chAgain = false; loadChanges(); }
  }
  async function openDiff(entry) {
    const g = ++gen, tid = id; sel = null; file = null; diff = { entry, loading: true, rows: [], truncated: false, error: "" }; draw();
    const j = await fetchJson(diffUrl(tid, entry.path), net);
    if (g !== gen || tid !== id) return;
    diff = j && j.ok ? { entry, loading: false, rows: parseDiff(j.text), truncated: !!j.truncated, error: "" } : { entry, loading: false, rows: [], truncated: false, error: errorText(j) };
    draw();
  }
  function toggle(rel) {
    if (open.has(rel)) { open.delete(rel); draw(); return; }
    open.add(rel);
    const d = dirs.get(rel); if (!d || !d.entries || d.error) load(rel); else draw();
  }
  async function preview(rel, name) {
    const g = ++gen; diff = null; sel = { name, rel }; file = null; busy = true; error = ""; draw();
    const j = await fetchJson(fileUrl(id, rel), net);
    if (g !== gen) return;
    busy = false;
    if (j && j.ok) file = j; else error = errorText(j);
    draw();
  }
  const refresh = () => { const keep = [...open]; dirs = new Map(); load("").then(() => { for (const r of keep) if (open.has(r)) load(r); }); loadChanges(); };
  const back = () => { gen++; sel = null; file = null; diff = null; error = ""; busy = false; draw(); };

  const use = (rel) => { if (useFile) useFile(rel); };
  const pad = (depth) => ({ paddingLeft: 12 + depth * INDENT + "px" });
  const note = (text, depth) => h("div", { class: "frow-note", style: pad(depth + 1) }, text);
  const dragPath = (row, rel) => { row.setAttribute("draggable", "true"); row.addEventListener("dragstart", (ev) => { ev.dataTransfer.setData(FILE_MIME, rel); ev.dataTransfer.setData("text/plain", atPath(rel)); ev.dataTransfer.effectAllowed = "copy"; }); return row; };

  function rowOf(e, dir, depth, broad) {
    const rel = joinPath(dir, e.name), isDir = e.type === "dir";
    if (isDir) {
      const on = open.has(rel);
      return h("button", { type: "button", class: "frow frow--dir" + (on ? " frow--open" : ""), title: e.name, style: pad(depth), "aria-expanded": String(on), onClick: () => toggle(rel) },
        h("span", { class: "frow-c" }, icon("chevron", 14)), h("span", { class: "frow-i" }, icon("folder", 16)), h("span", { class: "frow-n" }, e.name));
    }
    const kids = [h("span", { class: "frow-c" }), h("span", { class: "frow-i" }, icon("file", 16)), h("span", { class: "frow-n" }, e.name), h("span", { class: "frow-s" }, fmtSize(e.size))];
    if (broad) return h("div", { class: "frow frow--plain", title: e.name, style: pad(depth) }, ...kids);      // structure only: no preview, no drag
    return dragPath(h("button", { type: "button", class: "frow", title: e.name + (e.size != null ? " · " + fmtSize(e.size) : ""), style: pad(depth), onClick: () => preview(rel, e.name) }, ...kids), rel);
  }
  // A loaded folder holds a match for the find box (its own name, or a file or folder under it that has been loaded).
  const holds = (dir) => { const d = dirs.get(dir); return !!(d && d.entries && d.entries.some((e) => { const rel = joinPath(dir, e.name); return matchesFind(rel, q) || (e.type === "dir" && holds(rel)); })); };
  // One folder's rows, and under each open folder its own rows one level deeper. With a find word: only matching rows and the folders that lead to them.
  function rowsFor(dir, depth) {
    const d = dirs.get(dir), out = [];
    if (!d) return out;
    if (d.error) { out.push(note(d.error, depth - 1)); return out; }
    if (!d.entries) { out.push(note("Loading...", depth - 1)); return out; }
    for (const e of d.entries) {
      const rel = joinPath(dir, e.name), isDir = e.type === "dir";
      if (q.trim() && !matchesFind(rel, q) && !(isDir && holds(rel))) continue;
      out.push(rowOf(e, dir, depth, d.broad));
      if (isDir && (open.has(rel) || (q.trim() && holds(rel)))) {
        const c = dirs.get(rel);
        if (c && c.entries && !c.error) { if (!c.entries.length) out.push(note("Empty", depth)); else out.push(...rowsFor(rel, depth + 1)); }
        else out.push(...rowsFor(rel, depth + 1));
      }
    }
    if (d.truncated) out.push(note("Only the first " + (d.broad ? 300 : 1000) + " items are listed.", depth - 1));
    return out;
  }
  const badge = (s) => h("span", { class: "fst fst--" + (/^[MADT]$/.test(s) ? s : "M"), title: { M: "Modified", A: "Added", D: "Deleted", T: "Type changed" }[s] || s }, s);
  function changedRows() {
    if (!ch || (ch.loading && !ch.files) || ch.quiet) return [];      // not known yet: no section, no jump
    if (!ch.loading && !ch.error && !ch.partial && !(ch.files || []).length) return [h("div", { class: "ov-h" }, h("span", null, "Changed in this folder")),
      h("div", { class: "empty-note" }, ch.git === false ? "This folder is not a git repository, so there are no changes to compare." : "Nothing changed since the last commit. Edits made by this chat show up here with a diff.")];
    const shown = (ch.files || []).filter((f) => matchesFind(f.path, q));
    const out = [h("div", { class: "ov-h" }, h("span", null, "Changed in this folder"), ch.files && ch.files.length ? h("span", { class: "ov-h-n" }, String(ch.files.length)) : null)];
    if (ch.error) { out.push(h("div", { class: "empty-note" }, ch.error)); return out; }
    if (ch.partial) out.push(h("div", { class: "empty-note", role: "status" }, ch.partial));
    if (ch.loading && !ch.files) { out.push(h("div", { class: "empty-note" }, "Loading...")); return out; }
    if (!shown.length && !ch.files.length) return out;
    if (!shown.length) { out.push(h("div", { class: "empty-note" }, "No changed file matches.")); return out; }
    out.push(h("div", { class: "ov-list" }, ...shown.map((f) => dragPath(h("button", { type: "button", class: "fchg", title: f.path, onClick: () => openDiff(f) },
      h("span", { class: "frow-i" }, icon("file", 16)), h("span", { class: "fchg-n" }, f.path), badge(f.status), h("span", { class: "frow-s" }, changeCounts(f))), f.path))));
    if (ch.truncated) out.push(h("div", { class: "empty-note" }, "Only the first 300 changed files are listed."));
    return out;
  }
  function diffOf() {
    const e = diff.entry, name = e.path.split("/").pop();
    const head = h("div", { class: "fprev-h" }, h("button", { type: "button", class: "btn btn--ghost fback", onClick: back }, h("span", { class: "fback-i" }, icon("chevron", 14)), "Files"),
      h("span", { class: "grow" }), h("span", { class: "frow-s" }, [changeCounts(e), { M: "modified", A: "new file", D: "deleted", T: "type changed" }[e.status]].filter(Boolean).join(" · ")));
    const out = [head, h("b", { class: "fprev-n mono", title: e.path }, e.path)];
    if (diff.error) out.push(h("div", { class: "empty-note" }, diff.error));
    else if (diff.loading) out.push(h("div", { class: "empty-note" }, "Loading..."));
    else if (!diff.rows.length) out.push(h("div", { class: "empty-note" }, "No line changes to show (a binary file, or only its mode changed)."));
    else out.push(h("div", { class: "fdiff mono", role: "region", "aria-label": "Changes in " + name, tabindex: "0" }, ...diff.rows.map((r) => h("div", { class: "fdl fdl--" + r.kind },
      h("span", { class: "fdl-n", "aria-hidden": "true" }, r.kind === "del" ? String(r.a) : r.kind === "add" || r.kind === "ctx" ? String(r.b) : ""),
      h("span", { class: "fdl-m", "aria-hidden": "true" }, r.kind === "add" ? "+" : r.kind === "del" ? "-" : ""), h("span", { class: "fdl-t" }, r.text || " ")))));
    if (diff.truncated) out.push(h("div", { class: "empty-note" }, "Only the first 512 KB of the diff is shown."));
    out.push(h("div", { class: "fprev-acts" }, h("button", { type: "button", class: "btn btn--primary", title: "Put " + atPath(e.path) + " in the message box", onClick: () => use(e.path) }, "Use in chat"),
      e.status !== "D" ? h("button", { type: "button", class: "btn", onClick: () => preview(e.path, name) }, "Open file") : null));
    return out;
  }
  function previewOf() {
    const changed = ch && (ch.files || []).find((f) => f.path === sel.rel);
    const head = h("div", { class: "fprev-h" }, h("button", { type: "button", class: "btn btn--ghost fback", "aria-label": "Back to the folder tree", onClick: back }, h("span", { class: "fback-i" }, icon("chevron", 14)), "Files"),
      h("span", { class: "grow" }), file ? h("span", { class: "frow-s" }, fmtSize(file.size)) : null);
    const acts = h("div", { class: "fprev-acts" }, h("button", { type: "button", class: "btn btn--primary", title: "Put " + atPath(sel.rel) + " in the message box", onClick: () => use(sel.rel) }, "Use in chat"),
      changed ? h("button", { type: "button", class: "btn", onClick: () => openDiff(changed) }, "Open diff") : null);
    const out = [head, h("b", { class: "fprev-n mono", title: sel.rel }, sel.rel)];
    if (error) out.push(h("div", { class: "empty-note" }, error));
    else if (!file) out.push(h("div", { class: "empty-note" }, "Loading..."));
    else {
      const k = previewKind(file);
      if (k === "image") {      // the picture: its path on a Server, a data: URL fetched with the auth header in Byx Desktop (lib/transport.js); fetched once per preview (the file can change), kept on sel across redraws
        const s = sel, img = h("img", { alt: s.name });
        if (s.src) img.src = s.src;
        else if (!s.loading) { s.loading = true; let now = true; net.mediaSrc(fileUrl(id, s.rel, true), (u) => { s.src = u; if (now) img.src = u; else if (sel === s) draw(); }, { keep: false }); now = false; }
        out.push(h("button", { type: "button", class: "pvo fprev-img", "aria-label": "View " + sel.name + " full size", onClick: (e) => { const u = img.getAttribute("src"); if (u) lightboxClick(u, sel.name)(e); } }, img));
      }
      else if (k === "binary") out.push(h("div", { class: "empty-note" }, "A binary file (" + fmtSize(file.size) + "). It cannot be shown as text."));
      else if (k === "markdown") { const box = h("div", { class: "fprev-md" }); renderMarkdown(h, box, file.text || ""); out.push(box); }
      else if (k === "text") out.push(h("pre", { class: "fprev-t mono" }, file.text || ""));
      if (file.truncated) out.push(h("div", { class: "empty-note" }, "Only the first 512 KB is shown."));
    }
    out.push(acts);
    return out;
  }
  function draw() {
    clear(body); clear(crumb);
    if (!id) { top.hidden = true; crumb.hidden = true; body.append(h("div", { class: "empty-note" }, "Open a chat to browse its folder.")); return; }
    const inView = !!(sel || diff); top.hidden = inView; crumb.hidden = inView;
    crumb.append(h("b", { title: root }, root || "Folder"));      // append() writes a null as the text "null", so the branch is added only when there is one
    if (ch && ch.branch) crumb.append(h("span", { class: "fcrumb-b" }, " · " + ch.branch));
    if (diff) { body.append(...diffOf()); return; }
    if (sel) { body.append(...previewOf()); return; }
    body.append(...changedRows());
    const topDir = dirs.get("");
    body.append(h("div", { class: "ov-h" }, h("span", null, "All files")));
    if (topDir && topDir.broad && !topDir.error) body.append(h("div", { class: "empty-note" }, "A wide folder: names only. Open a chat in a project folder to read files."));
    if (topDir && topDir.entries && !topDir.entries.length && !topDir.error) { body.append(h("div", { class: "empty-note" }, "This folder is empty.")); return; }
    const rows = rowsFor("", 0);
    body.append(rows.length ? h("div", { class: "ov-list ftree" }, ...rows) : h("div", { class: "empty-note" }, q.trim() ? "No loaded file matches. Open a folder to look inside it." : "Loading..."));
    if (!(topDir && topDir.broad)) body.append(h("div", { class: "empty-note" }, "Tap a file to preview it. Drag a file to the message box to use it."));
  }

  return {
    el,
    /**
     * Called by the panel each time it draws this tab. A different terminal starts at its folder; the same one keeps its tree. o.fresh: the tab has just come into
     * view; o.status: the chat's status (a turn that ends, running -> anything else): both read the changed files again.
     */
    show(termId, o = {}) {
      const was = lastStatus; lastStatus = o.status || "";
      if (termId === id && id && (o.fresh || (was === "running" && o.status && o.status !== "running"))) loadChanges();
      if (termId !== id) { id = termId; root = ""; dirs = new Map(); open = new Set(); error = ""; sel = null; file = null; diff = null; ch = null; busy = false; gen++; q = ""; find.value = ""; if (id) { load(""); loadChanges(); } else draw(); }
      else if (!body.firstChild) draw();
    },
  };
}
