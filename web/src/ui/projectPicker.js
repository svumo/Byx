// The small "put this chat in a project" box the sidebar opens on a right click: a search field and a short list of projects (four rows show, the rest scroll),
// each with its colour. Arrow keys move, Enter picks, Esc or a click outside closes. Built with DOM nodes only.
// With onCreate, "+ New project" is the top row: it (or Enter on a search with no match) turns the field into a name field.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { projColor } from "../lib/projColor.js";

let openBox = null;

/** at: { x, y } (page px); projects: [{ name, path }]; current: the chat's project name; onPick(name).
 *  onCreate(name), optional: resolves the POST /api/projects/new reply { ok, error?, project? }; a new project is then picked. Returns close(). */
export function openProjectPicker({ at, projects, current, title, onPick, onCreate }) {
  if (openBox) openBox.close();
  const list = h("div", { class: "ppk-list", role: "listbox", "aria-label": "Projects" });
  const input = h("input", { class: "ppk-q", type: "search", placeholder: "Search projects", "aria-label": "Search projects", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false" });
  const box = h("div", { class: "ppk", role: "dialog", "aria-label": title || "Move to project" }, title ? h("div", { class: "ppk-h" }, title) : null, input, list);
  const hint = h("div", { class: "ppk-m" }), err = h("div", { class: "ppk-e", role: "alert" });
  const first = onCreate ? 1 : 0;      // where the project rows start: "+ New project" sits above them
  let rows = [], at0 = first, naming = false, busy = false, chose = false;      // rows: what Enter can pick (null is "+ New project")
  const all = (projects || []).filter((p) => p && p.name).slice().sort((a, b) => (a.name === current ? -1 : b.name === current ? 1 : a.name.localeCompare(b.name)));
  function draw() {
    const q = input.value.trim().toLowerCase();
    const found = all.filter((p) => !q || p.name.toLowerCase().includes(q));
    rows = onCreate ? [null, ...found] : found;
    at0 = Math.min(at0, Math.max(0, rows.length - 1));
    list.textContent = "";
    rows.forEach((p, i) => {
      const r = p ? h("button", { type: "button", class: "ppk-row" + (i === at0 ? " on" : "") + (p.name === current ? " cur" : ""), role: "option", "aria-selected": String(p.name === current), title: p.path || p.name,
        onClick: () => pick(p) }, h("span", { class: "ppk-dot", style: { background: projColor(p.path) } }), h("span", { class: "ppk-n" }, p.name), p.name === current ? h("span", { class: "ppk-cur", "aria-hidden": "true" }, "✓") : null)
        : h("button", { type: "button", class: "ppk-row ppk-new" + (i === at0 ? " on" : ""), role: "option", "aria-selected": "false", onClick: () => nameMode() }, icon("plus", 13), h("span", { class: "ppk-n" }, "New project"));
      r.addEventListener("mousemove", () => { if (at0 !== i) { at0 = i; mark(); } });
      list.append(r);
    });
    if (!found.length) list.append(h("div", { class: "ppk-none" }, "No project matches"));
  }
  const mark = () => { [...list.children].forEach((c, i) => c.classList.toggle("on", i === at0)); const on = list.children[at0]; if (on && on.scrollIntoView) on.scrollIntoView({ block: "nearest" }); };
  function pick(p) { if (!p) return nameMode(); chose = true; close(); if (p.name !== current) onPick(p.name); }
  const field = (label) => { input.setAttribute("placeholder", label); input.setAttribute("aria-label", label); };
  const say = () => { hint.textContent = busy ? "Creating…" : "Enter to create, Esc to cancel"; };
  /** The field becomes the new project's name; what was searched for stays in it. */
  function nameMode() {
    naming = true;
    field("New project name"); input.setAttribute("type", "text"); input.setAttribute("maxlength", "64");
    list.hidden = true; say(); box.append(hint); input.focus();
  }
  function searchMode() {
    naming = false;
    field("Search projects"); input.setAttribute("type", "search"); input.removeAttribute("maxlength");
    hint.remove(); err.remove(); list.hidden = false; at0 = first; draw(); input.focus();
  }
  async function create() {
    const name = input.value.trim();
    if (!name || busy) return;
    busy = true; chose = false; err.remove(); say();
    let r = null;
    try { r = await onCreate(name); } catch { /* the fallback line below */ }
    busy = false; say();
    // the project exists now, so the chat still moves if the box was closed meanwhile; a project picked meanwhile wins
    if (r && r.ok && r.project) { close(); if (!chose) onPick(r.project.name); return; }
    if (!naming) return;
    err.textContent = (r && r.error) || "could not create the project"; box.append(err);
  }
  input.addEventListener("input", () => { if (!naming) { at0 = first; draw(); } });
  input.addEventListener("keydown", (e) => {
    if (naming) {
      if (e.key === "Enter") { e.preventDefault(); create(); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); searchMode(); }
    }
    else if (e.key === "ArrowDown") { e.preventDefault(); at0 = Math.min(rows.length - 1, at0 + 1); mark(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); at0 = Math.max(0, at0 - 1); mark(); }
    else if (e.key === "Enter") { e.preventDefault(); if (at0 < rows.length) pick(rows[at0]); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
  });
  const outside = (e) => { if (!box.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key !== "Escape") return; if (naming) searchMode(); else close(); };
  function close() {
    if (openBox !== api) return; openBox = null;
    box.remove(); document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", onKey); removeEventListener("resize", close); removeEventListener("blur", close);
  }
  draw();
  document.body.append(box);
  const W = box.offsetWidth, H = box.offsetHeight;
  box.style.left = Math.max(8, Math.min(at.x, innerWidth - W - 8)) + "px";
  box.style.top = Math.max(8, Math.min(at.y, innerHeight - H - 8)) + "px";
  setTimeout(() => { document.addEventListener("pointerdown", outside, true); document.addEventListener("keydown", onKey); addEventListener("resize", close); addEventListener("blur", close); }, 0);
  input.focus();
  const api = { close };
  openBox = api;
  return close;
}