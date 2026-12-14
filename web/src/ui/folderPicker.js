// "Choose where to work" (spec 6.2, concept folderSheet / ov=folder): search, the default (home) folder, the projects the server found (GET /api/projects),
// folders your recent chats used, and a box for any other path. There is no folder-browse endpoint yet, so browsing is stubbed out; typing a path works.
// New chat (projectsOnly) with onAdd: a typed path is offered as "Add as a project". The server remembers it when it has .git or a project file
// (Settings › Project folders, POST /api/projects/folders add-extra), and only then is it picked; a refusal shows under the list and the sheet stays open.
// Keyboard: the arrows move the choice through the list (from the search box or a row), Enter uses the chosen folder, Esc closes (the sheet's own layer).
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { modal, button } from "../components.js";
import { baseName, norm } from "../lib/group.js";

const PATH = /^([a-zA-Z]:[\\/]|\/|~)/;      // what counts as a typed folder path

/**
 * The rows the sheet lists, in order, for the search text q: [{ section, path, name, sub, kind }] (section: the heading a row starts, or "").
 * projectsOnly: only the default (home) folder and the projects the server lists; no recent folders, no typed path. The new-chat screen uses it,
 * because the server starts a terminal only in home or in a project it lists. addable (with projectsOnly): a typed path that is not a listed project is offered
 * as an "add" row (kind "add"), which the sheet hands to its onAdd. noDefault: no Default folder row (Browse… asks for a folder, ui/browseFolder.js).
 */
export function folderRows({ projects = [], recent = [], projectsOnly = false, addable = false, noDefault = false, q = "" } = {}) {
  const typed = String(q || "").trim(), low = typed.toLowerCase();
  const known = new Set((projects || []).map((p) => norm(p.path)));
  const others = projectsOnly ? [] : [...new Set((recent || []).filter(Boolean))].filter((c) => !known.has(norm(c))).slice(0, 8);
  const out = [];
  if (!noDefault && (!low || "default folder home".includes(low))) out.push({ section: "", path: "", name: "Default folder", sub: "Your home folder", kind: "other" });
  (projects || []).filter((p) => p && p.path && (!low || String(p.name).toLowerCase().includes(low) || p.path.toLowerCase().includes(low)))
    .forEach((p, i) => out.push({ section: i ? "" : "Projects", path: p.path, name: p.name, sub: p.path + (p.branch ? "  ·  " + p.branch : ""), kind: "project" }));
  others.filter((c) => !low || c.toLowerCase().includes(low)).forEach((c, i) => out.push({ section: i ? "" : "Recent folders", path: c, name: baseName(c) || c, sub: c, kind: "other" }));
  if (!projectsOnly && typed && PATH.test(typed)) out.push({ section: "Other", path: typed, name: baseName(typed) || typed, sub: typed, kind: "other" });
  if (projectsOnly && addable && typed && PATH.test(typed) && !known.has(norm(typed))) out.push({ section: "Other", path: typed, name: "Add " + (baseName(typed) || typed) + " as a project", sub: typed + "  ·  a project outside your project folders", kind: "add" });
  return out;
}

/** The next chosen row for an arrow key: ArrowDown / ArrowUp step (stopping at the ends), Home / End jump. -1 when the list is empty. */
export function moveChoice(at, len, key) {
  if (!len) return -1;
  if (key === "Home") return 0;
  if (key === "End") return len - 1;
  if (at < 0) return key === "ArrowUp" ? len - 1 : 0;
  return key === "ArrowDown" ? Math.min(len - 1, at + 1) : key === "ArrowUp" ? Math.max(0, at - 1) : at;
}

// onAdd(path) -> Promise<{ ok, path?, error? }> (New chat): makes a typed folder path a project; on ok the sheet closes and picks the path it answers with.
// noDefault: a folder must be chosen (no Default folder row, the button waits for a choice).
export function openFolderPicker({ projects, recent, current, onPick, projectsOnly = false, onAdd = null, title = "Choose where to work", noDefault = false }) {
  let picked = current || "", rows = [], adding = false;
  const addable = projectsOnly && typeof onAdd === "function";
  const err = h("p", { class: "fp-note fp-err", role: "status", hidden: true });
  const search = h("input", { class: "field fp-q", type: "search", name: "folder", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false", placeholder: projectsOnly ? (addable ? "Search projects, or type a folder's path to add it" : "Search projects") : "Search projects, or type a folder path", "aria-label": projectsOnly ? "Search projects" : "Search projects or type a path" });
  const list = h("div", { class: "fpl", role: "listbox", "aria-label": "Folders" });
  const useBtn = button("Use this folder", { variant: "primary" });

  const row = (r) => {
    const on = norm(r.path) === norm(picked);
    const b = h("button", { type: "button", class: "fpr" + (on ? " on" : ""), role: "option", "aria-selected": String(on), tabindex: on ? "0" : "-1", title: r.sub,
      onClick: () => { picked = r.path; draw(); focusOn(); }, onDblclick: () => { picked = r.path; finish(); } },
    icon(r.kind === "project" || r.kind === "add" ? "folder" : "desktop", 16), h("span", { class: "fpm" }, h("b", null, r.name), h("small", { class: "mono" }, r.sub)), on ? icon("check", 16) : h("span", { "aria-hidden": "true" }));
    b.addEventListener("keydown", keys);
    return b;
  };
  const draw = () => {
    const q = search.value.trim(); list.textContent = "";
    rows = folderRows({ projects, recent, projectsOnly, addable, noDefault, q });
    const addRow = rows.find((r) => r.kind === "add");
    if (addRow && !rows.some((r) => norm(r.path) === norm(picked))) picked = addRow.path;      // a typed repo path that hides the chosen row: Add is the choice
    for (const r of rows) { if (r.section) list.append(h("div", { class: "fph", role: "presentation" }, r.section)); list.append(row(r)); }
    if (!rows.length && q) list.append(h("div", { class: "empty-note" }, projectsOnly ? "No project matches. Terminals start in the default folder or in one of the projects." + (addable ? " Type the full path of a project folder to add it as a project." : "") : "No match. Type a full path (like C:\\Users\\you\\projects\\app) to use any folder."));
    if (rows.length && !rows.some((r) => norm(r.path) === norm(picked))) { const first = list.querySelector(".fpr"); if (first) first.setAttribute("tabindex", "0"); }
    const adds = addable && rows.some((r) => r.kind === "add" && norm(r.path) === norm(picked));
    useBtn.textContent = adds ? "Add and use" : picked ? "Use " + (baseName(picked) || "folder") : noDefault ? "Use this folder" : "Use default folder";
    if (noDefault) useBtn.disabled = !picked;
  };
  const at = () => rows.findIndex((r) => norm(r.path) === norm(picked));
  // keep focus where it was: on the chosen row when the list had it, else in the search box
  function focusOn() { const b = list.querySelector(".fpr.on"); if (b) b.focus(); }
  function keys(e) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || ((e.key === "Home" || e.key === "End") && e.target !== search)) {
      e.preventDefault();
      const i = moveChoice(at(), rows.length, e.key); if (i < 0) return;
      picked = rows[i].path; const inList = e.target !== search; draw();
      const b = list.querySelector(".fpr.on"); if (b) { if (inList) b.focus(); else if (b.scrollIntoView) b.scrollIntoView({ block: "nearest" }); }
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (e.target === search && (!projectsOnly || addable)) { const t = search.value.trim(); if (PATH.test(t)) picked = t; }
      if (e.target === search && rows.length && at() < 0) picked = rows[0].path;      // a search that hides the chosen row: Enter takes the first match
      finish();
    }
  }
  const finish = () => {
    const add = addable && rows.find((r) => r.kind === "add" && norm(r.path) === norm(picked));
    if (!add) { if (noDefault && !picked) return; m.close(); onPick(picked); return; }
    if (adding) return;
    adding = true; useBtn.disabled = true; err.hidden = false; err.textContent = "Adding " + add.path + "…";
    Promise.resolve(onAdd(add.path)).then((r) => {
      adding = false; useBtn.disabled = false;
      if (r && r.ok) { m.close(); onPick(r.path || add.path); return; }
      err.textContent = (r && r.error) || "Could not add that folder.";
    }, () => { adding = false; useBtn.disabled = false; err.textContent = "Could not add that folder."; });
  };
  useBtn.addEventListener("click", finish);
  search.addEventListener("input", draw);
  search.addEventListener("keydown", keys);
  const note = projectsOnly ? h("p", { class: "fp-note" }, "New chat offers your home folder and the projects the engine found: a terminal starts only in one of those.") : null;
  const m = modal({ title, cls: "fp-sheet", body: [search, list, note, addable ? err : null].filter(Boolean), foot: [button("Cancel", { onClick: () => m.close() }), useBtn] });
  draw(); search.focus();
  return { close: () => m.close() };
}
