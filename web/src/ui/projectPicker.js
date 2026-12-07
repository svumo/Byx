// The small "put this chat in a project" box the sidebar opens on a right click: a search field and a short list of projects (four rows show, the rest scroll),
// each with its colour. Arrow keys move, Enter picks, Esc or a click outside closes. Built with DOM nodes only.
import { h } from "../lib/dom.js";
import { projColor } from "../lib/projColor.js";

let openBox = null;

/** at: { x, y } (page px); projects: [{ name, path }]; current: the chat's project name; onPick(name). Returns close(). */
export function openProjectPicker({ at, projects, current, title, onPick }) {
  if (openBox) openBox.close();
  const list = h("div", { class: "ppk-list", role: "listbox", "aria-label": "Projects" });
  const input = h("input", { class: "ppk-q", type: "search", placeholder: "Search projects", "aria-label": "Search projects", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false" });
  const box = h("div", { class: "ppk", role: "dialog", "aria-label": title || "Move to project" }, title ? h("div", { class: "ppk-h" }, title) : null, input, list);
  let rows = [], at0 = 0;
  const all = (projects || []).filter((p) => p && p.name).slice().sort((a, b) => (a.name === current ? -1 : b.name === current ? 1 : a.name.localeCompare(b.name)));
  function draw() {
    const q = input.value.trim().toLowerCase();
    rows = all.filter((p) => !q || p.name.toLowerCase().includes(q));
    at0 = Math.min(at0, Math.max(0, rows.length - 1));
    list.textContent = "";
    if (!rows.length) { list.append(h("div", { class: "ppk-none" }, "No project matches")); return; }
    rows.forEach((p, i) => {
      const r = h("button", { type: "button", class: "ppk-row" + (i === at0 ? " on" : "") + (p.name === current ? " cur" : ""), role: "option", "aria-selected": String(p.name === current), title: p.path || p.name,
        onClick: () => pick(p) }, h("span", { class: "ppk-dot", style: { background: projColor(p.path) } }), h("span", { class: "ppk-n" }, p.name), p.name === current ? h("span", { class: "ppk-cur", "aria-hidden": "true" }, "✓") : null);
      r.addEventListener("mousemove", () => { if (at0 !== i) { at0 = i; mark(); } });
      list.append(r);
    });
  }
  const mark = () => { [...list.children].forEach((c, i) => c.classList.toggle("on", i === at0)); const on = list.children[at0]; if (on && on.scrollIntoView) on.scrollIntoView({ block: "nearest" }); };
  function pick(p) { close(); if (p.name !== current) onPick(p.name); }
  input.addEventListener("input", () => { at0 = 0; draw(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); at0 = Math.min(rows.length - 1, at0 + 1); mark(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); at0 = Math.max(0, at0 - 1); mark(); }
    else if (e.key === "Enter") { e.preventDefault(); if (rows[at0]) pick(rows[at0]); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
  });
  const outside = (e) => { if (!box.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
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