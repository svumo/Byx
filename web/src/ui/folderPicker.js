// "Choose where to work": the projects the server found (GET /api/projects), folders your recent chats used, and a
// box for any other path. There is no folder-browse endpoint yet, so browsing is stubbed out; typing a path works.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { modal, button } from "../components.js";
import { baseName, norm } from "../lib/group.js";

// projectsOnly: offer only the default (home) folder and the projects the server lists; no recent folders, no typed path. The new-chat screen uses it,
// because the server starts a terminal only in home or in a project it lists.
export function openFolderPicker({ projects, recent, current, onPick, projectsOnly = false }) {
  let picked = current || "";
  const known = new Set((projects || []).map((p) => norm(p.path)));
  const others = projectsOnly ? [] : [...new Set((recent || []).filter(Boolean))].filter((c) => !known.has(norm(c))).slice(0, 8);
  const search = h("input", { class: "field", type: "search", name: "folder", placeholder: projectsOnly ? "Search projects" : "Search projects, or type a folder path", "aria-label": projectsOnly ? "Search projects" : "Search projects or type a path" });
  const list = h("div", { class: "fp-list" });
  const useBtn = button("Use this folder", { variant: "primary" });

  const row = (path, name, sub, kind) => {
    const on = norm(path) === norm(picked);
    return h("button", { type: "button", class: "fp-row" + (on ? " on" : ""), "aria-pressed": String(on), onClick: () => { picked = path; draw(); }, onDblclick: () => { picked = path; finish(); } },
      icon(kind === "project" ? "folder" : "desktop", 16), h("span", { class: "fp-main" }, h("b", null, name), h("small", { class: "mono" }, sub)), on ? icon("check", 16) : null);
  };
  const draw = () => {
    const q = search.value.trim().toLowerCase(); list.textContent = "";
    const ps = (projects || []).filter((p) => !q || p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q));
    const os = others.filter((c) => !q || c.toLowerCase().includes(q));
    if (!q || "default folder home".includes(q)) list.append(row("", "Default folder", "Your home folder", "other"));
    if (ps.length) { list.append(h("div", { class: "sec-title" }, "Projects")); ps.forEach((p) => list.append(row(p.path, p.name, p.path + (p.branch ? "  ·  " + p.branch : ""), "project"))); }
    if (os.length) { list.append(h("div", { class: "sec-title" }, "Recent folders")); os.forEach((c) => list.append(row(c, baseName(c) || c, c, "other"))); }
    const typed = search.value.trim();
    if (!projectsOnly && typed && /^([a-zA-Z]:[\\/]|\/|~)/.test(typed)) list.append(h("div", { class: "sec-title" }, "Other"), row(typed, baseName(typed) || typed, typed, "other"));
    if (projectsOnly && !ps.length && q) list.append(h("div", { class: "empty-note" }, "No project matches. Terminals start in the default folder or in one of the projects."));
    else if (!projectsOnly && !ps.length && !os.length && !typed.match(/^([a-zA-Z]:[\\/]|\/|~)/) && q) list.append(h("div", { class: "empty-note" }, "No match. Type a full path (like C:\\Users\\you\\projects\\app) to use any folder."));
    useBtn.textContent = picked ? "Use " + (baseName(picked) || "folder") : "Use default folder";
  };
  const finish = () => { m.close(); onPick(picked); };
  useBtn.addEventListener("click", finish);
  search.addEventListener("input", draw);
  search.addEventListener("keydown", (e) => { if (e.key === "Enter" && !projectsOnly) { const t = search.value.trim(); if (/^([a-zA-Z]:[\\/]|\/|~)/.test(t)) { picked = t; finish(); } } });
  const m = modal({ title: "Choose where to work", body: [search, list], foot: [button("Cancel", { onClick: () => m.close() }), useBtn] });
  draw(); search.focus();
}
