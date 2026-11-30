// The Files tab of the details panel: the folder a terminal chat runs in as an indented tree, read-only. A folder expands and collapses in place (one level is fetched when it
// is first opened), a file opens a preview (markdown, text, a picture in the lightbox, or "binary") with a Back button to the tree, and "Use in chat" / dragging a row puts `@path`
// in the composer. In a wide folder (a home folder, a drive) the tree shows names only: no preview.
// It is one persistent element: the panel redraws its body on every store change, so this keeps its tree, open folders and preview across those.
// The server decides what can be seen (v2/files.js): this only draws what it is given and shows its refusals as sentences. Nothing here uses innerHTML.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { renderMarkdown } from "../lib/markdown.js";
import { lightboxClick } from "./lightbox.js";
import { FILE_MIME, joinPath, listUrl, fileUrl, fmtSize, previewKind, atPath, errorText } from "../lib/filesView.js";
import { localNet } from "../lib/net.js";

// A GET that keeps the server's error body (lib/socket.js getJson turns every failure into null, which would lose the reason).
async function fetchJson(url, net = localNet) {
  try { const r = await net.request(url, { cache: "no-store" }); let j = null; try { j = await r.json(); } catch { /* not JSON */ } return j || { ok: false, error: "The server sent something unexpected." }; }
  catch { return null; }
}

const INDENT = 14;                                   // px per level

/** opts.useFile(relPath): the composer takes `@relPath`. opts.net: where the chat runs (lib/net.js: this computer, or a Linked Server for a chat there). */
export function createFiles({ useFile, net = localNet } = {}) {
  let id = null, root = "", sel = null, error = "", busy = false, gen = 0, file = null;
  let dirs = new Map(), open = new Set();            // dirs: relative folder -> { entries, truncated, broad, busy, error }; open: the folders that are expanded
  const bar = h("div", { class: "fbar" }), body = h("div", { class: "fbody" });
  const el = h("div", { class: "files" }, bar, body);

  async function load(rel) {
    const tid = id, d = dirs.get(rel) || {}; d.busy = true; d.error = ""; dirs.set(rel, d); draw();
    const j = await fetchJson(listUrl(tid, rel), net);
    if (tid !== id) return;                          // another terminal came on screen meanwhile
    d.busy = false;
    if (j && j.ok) { d.entries = j.entries || []; d.truncated = !!j.truncated; d.broad = !!j.broad; if (!rel) root = j.root || root; }
    else d.error = errorText(j);
    draw();
  }
  function toggle(rel) {
    if (open.has(rel)) { open.delete(rel); draw(); return; }
    open.add(rel);
    const d = dirs.get(rel); if (!d || !d.entries || d.error) load(rel); else draw();
  }
  async function preview(rel, name) {
    const g = ++gen; sel = { name, rel }; file = null; busy = true; error = ""; draw();
    const j = await fetchJson(fileUrl(id, rel), net);
    if (g !== gen) return;
    busy = false;
    if (j && j.ok) file = j; else error = errorText(j);
    draw();
  }
  const refresh = () => { const keep = [...open]; dirs = new Map(); load("").then(() => { for (const r of keep) if (open.has(r)) load(r); }); };

  const use = (rel) => { if (useFile) useFile(rel); };
  const pad = (depth) => ({ paddingLeft: 8 + depth * INDENT + "px" });
  const note = (text, depth) => h("div", { class: "frow-note", style: pad(depth + 1) }, text);

  function rowOf(e, dir, depth, broad) {
    const rel = joinPath(dir, e.name), isDir = e.type === "dir";
    if (isDir) {
      const on = open.has(rel);
      return h("button", { type: "button", class: "frow frow--dir" + (on ? " frow--open" : ""), title: e.name, style: pad(depth), "aria-expanded": String(on), onClick: () => toggle(rel) },
        h("span", { class: "frow-c" }, icon("chevron", 14)), h("span", { class: "frow-i" }, icon("folder", 15)), h("span", { class: "frow-n" }, e.name));
    }
    const kids = [h("span", { class: "frow-c" }), h("span", { class: "frow-i" }, icon("file", 15)), h("span", { class: "frow-n" }, e.name), h("span", { class: "frow-s" }, fmtSize(e.size))];
    if (broad) return h("div", { class: "frow frow--plain", title: e.name, style: pad(depth) }, ...kids);      // structure only: no preview, no drag
    const row = h("button", { type: "button", class: "frow", title: e.name + (e.size != null ? " · " + fmtSize(e.size) : ""), style: pad(depth), draggable: "true", onClick: () => preview(rel, e.name) }, ...kids);
    row.addEventListener("dragstart", (ev) => { ev.dataTransfer.setData(FILE_MIME, rel); ev.dataTransfer.setData("text/plain", atPath(rel)); ev.dataTransfer.effectAllowed = "copy"; });
    return row;
  }
  // One folder's rows, and under each open folder its own rows one level deeper.
  function rowsFor(dir, depth) {
    const d = dirs.get(dir), out = [];
    if (!d) return out;
    if (d.error) { out.push(note(d.error, depth - 1)); return out; }
    if (!d.entries) { out.push(note("Loading...", depth - 1)); return out; }
    for (const e of d.entries) {
      out.push(rowOf(e, dir, depth, d.broad));
      if (e.type === "dir" && open.has(joinPath(dir, e.name))) {
        const rel = joinPath(dir, e.name), c = dirs.get(rel);
        if (c && c.entries && !c.error) { if (!c.entries.length) out.push(note("Empty", depth)); else out.push(...rowsFor(rel, depth + 1)); }
        else out.push(...rowsFor(rel, depth + 1));
      }
    }
    if (d.truncated) out.push(note("Only the first " + (d.broad ? 300 : 1000) + " items are listed.", depth - 1));
    return out;
  }
  function previewOf() {
    // R10 (spec 6.3): the file's name and size on top, the preview, then "Use in chat (@file)" and "Back to tree" under it (the concept's Files tab)
    const back = () => { gen++; sel = null; file = null; error = ""; busy = false; draw(); };
    const head = h("div", { class: "fprev-h" }, h("button", { type: "button", class: "iconbtn", "aria-label": "Back to the folder tree", title: "Back", onClick: back }, icon("undo", 16)),
      h("b", { class: "fprev-n", title: sel.rel }, sel.name), h("span", { class: "grow" }), file ? h("span", { class: "frow-s" }, fmtSize(file.size)) : null);
    const acts = h("div", { class: "fprev-acts" }, h("button", { type: "button", class: "btn", title: "Put " + atPath(sel.rel) + " in the message box", onClick: () => use(sel.rel) }, "Use in chat (" + atPath(sel.name) + ")"),
      h("button", { type: "button", class: "btn ghost", onClick: back }, "Back to tree"));
    const out = [head];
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
    clear(bar); clear(body);
    if (!id) { body.append(h("div", { class: "empty-note" }, "Open a chat to browse its folder.")); return; }
    bar.append(h("b", { class: "fcrumb sec-title", title: root }, root || "Folder"), h("span", { class: "grow" }), h("button", { type: "button", class: "iconbtn", "aria-label": "Refresh", title: "Refresh", onClick: () => (sel ? preview(sel.rel, sel.name) : refresh()) }, icon("refresh", 15)));
    if (sel) { body.append(...previewOf()); return; }
    const top = dirs.get("");
    if (top && top.broad && !top.error) body.append(h("div", { class: "empty-note" }, "A wide folder: names only. Open a chat in a project folder to read files."));
    if (top && top.entries && !top.entries.length && !top.error) body.append(h("div", { class: "empty-note" }, "This folder is empty."));
    else body.append(...rowsFor("", 0));
  }

  return {
    el,
    /** Called by the panel each time it draws this tab. A different terminal starts at its folder; the same one keeps its tree. */
    show(termId) { if (termId !== id) { id = termId; root = ""; dirs = new Map(); open = new Set(); error = ""; sel = null; file = null; busy = false; gen++; if (id) load(""); else draw(); } else if (!el.firstChild) draw(); },
  };
}
